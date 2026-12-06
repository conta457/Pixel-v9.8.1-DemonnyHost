import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerCore, listMenuRows } from '../src/commands/core.js';
import { convertInteractiveForWeb } from '../src/events/message-handler.js';
import { getText, parseCommand } from '../src/lib/message.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fixture({ isOwner = false, isAdmin = false, device = 'ios' } = {}) {
  const registry = new CommandRegistry();
  registerCore(registry, {});
  for (let i = 1; i <= 29; i += 1) {
    registry.register({ name: `brincadeira${i}`, category: 'diversão',
      description: `Brincadeira divertida ${i}`, execute: async () => {} });
  }
  for (let i = 1; i <= 10; i += 1) {
    registry.register({ name: `extras${i}`, category: `extra${i}`,
      description: `Categoria adicional ${i}`, execute: async () => {} });
  }
  registry.register({ name: 'modsecret', category: 'admin', adminOnly: true,
    description: 'Administração secreta de teste.', execute: async () => {} });
  registry.register({ name: 'owneronly', category: 'dono', ownerOnly: true,
    description: 'Dono exclusivo.', execute: async () => {} });

  const messages = [];
  const users = {};
  const sender = '5581999999999@s.whatsapp.net';
  const store = {
    getUser: (jid) => users[jid] || {},
    updateUser: async (jid, mutator) => { users[jid] = await mutator({ ...(users[jid] || {}) }); },
    getGlobal: () => ({}), getGroup: () => ({}), snapshot: () => ({ global: {}, groups: {}, users })
  };
  const ctx = {
    registry, store, sender,
    config: { name: 'Aiko-MD', prefix: '?', version: '9.8.1', assetsPath: '/inexistente' },
    device, isOwner, isAdmin, isVip: false, isGroup: true, isRegistered: true,
    args: [], argText: '', command: 'menu',
    services: {}, logger: { warn() {} },
    reply: async (text) => { messages.push({ text }); },
    send: async (payload) => { messages.push(payload); return payload; }
  };
  return { ctx, registry, messages, users };
}

test('?menu abre lista nativa com fallback escrito, sem áudio ou mídia bloqueante', async () => {
  const { ctx, registry, messages } = fixture();
  await registry.resolve('menu').execute(ctx);
  assert.equal(messages.length, 1);
  assert.ok(messages[0].text.includes('AIKO-MD'));
  assert.ok(messages[0].text.includes('Se não aparecer'));
  assert.equal(messages[0].image, undefined);
  assert.equal(messages[0].audio, undefined);
  const buttons = messages[0].nativeFlow;
  assert.ok(Array.isArray(buttons?.[0]?.sections));
  assert.ok(buttons.some((button) => button.id === '?suporte'));
  assert.ok(buttons.some((button) => button.copy?.startsWith('?sugestao')));
});

test('menu usa o nome e o prefixo escolhidos na primeira instalação', async () => {
  const { ctx, registry, messages } = fixture();
  ctx.config.name = 'Estrela-MD';
  ctx.config.prefix = '!';
  await registry.resolve('menu').execute(ctx);
  assert.match(messages[0].text, /ESTRELA-MD/);
  assert.match(messages[0].text, /Prefixo: !/);
  assert.ok(messages[0].nativeFlow[0].sections[0].rows.every((row) => row.id.startsWith('!')));
});

test('categorias e páginas da lista respeitam limite de linhas para WhatsApp', () => {
  const { ctx } = fixture({ isAdmin: true });
  const first = listMenuRows(ctx);
  const second = listMenuRows(ctx, 'pagina', 2);
  assert.ok(first.pages >= 2);
  assert.ok(first.rows.length <= 10);
  assert.ok(second.rows.length <= 10);
  assert.ok(first.rows.some((row) => row.id === '?lista pagina 2'));
  assert.ok(second.rows.some((row) => row.id === '?lista pagina 1'));
  const category = listMenuRows(ctx, 'jogos', 2);
  assert.equal(category.page, 2);
  assert.ok(category.rows.length <= 10);
  assert.ok(category.rows.some((row) => row.id.startsWith('?aj brincadeira')));
});

test('comandos de dono ou de administração não aparecem para usuários comuns', () => {
  const { ctx } = fixture();
  const main = listMenuRows(ctx);
  assert.ok(!main.rows.some((row) => row.id === '?lista dono' || row.id === '?lista adm'));
  const search = listMenuRows(ctx, 'buscar secret');
  assert.equal(search.total, 0);
  assert.throws(() => listMenuRows(ctx, 'adm'), /Categoria não encontrada|Categoria/);
  const owner = fixture({ isOwner: true, isAdmin: true }).ctx;
  assert.equal(listMenuRows(owner, 'buscar owneronly').total, 1);
});

test('busca ignora acentos e mostra somente comandos autorizados com navegação', async () => {
  const { ctx, registry, messages } = fixture();
  ctx.argText = 'buscar BRINCADEIRA 2';
  await registry.resolve('lista').execute(ctx);
  assert.equal(messages.length, 1);
  const list = messages[0].nativeFlow[0].sections[0].rows;
  assert.ok(list.length <= 10);
  assert.ok(list.some((row) => row.id.startsWith('?aj brincadeira2')));
  assert.ok(list.some((row) => row.id === '?lista'));
  const result = listMenuRows(ctx, 'buscar brincadéira');
  assert.ok(result.total > 0);
});

test('favoritos permitem adicionar, remover e abrir lista pessoal sem expor dono', async () => {
  const { ctx, registry, users, messages } = fixture();
  ctx.args = ['add', 'brincadeira1'];
  await registry.resolve('favoritos').execute(ctx);
  assert.deepEqual(users[ctx.sender].menuFavorites, ['brincadeira1']);
  assert.match(messages.at(-1).text, /adicionado/);
  ctx.args = [];
  await registry.resolve('favoritos').execute(ctx);
  assert.ok(messages.at(-1).nativeFlow[0].sections[0].rows.some((row) => row.id === '?aj brincadeira1'));
  ctx.args = ['add', 'owneronly'];
  await assert.rejects(registry.resolve('favoritos').execute(ctx), /sem permissão/);
  ctx.args = ['del', 'brincadeira1'];
  await registry.resolve('favoritos').execute(ctx);
  assert.deepEqual(users[ctx.sender].menuFavorites, []);
});

test('clique em opção de lista chega como comando no iPhone e há fallback Web', async () => {
  const { ctx, registry, messages } = fixture();
  await registry.resolve('lista').execute(ctx);
  const list = messages[0];
  const row = list.nativeFlow[0].sections[0].rows[0];
  const reply = { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: row.id }) } } };
  assert.equal(getText(reply), row.id);
  assert.equal(parseCommand(getText(reply), '?').command, 'lista');
  const web = convertInteractiveForWeb(list);
  assert.equal(web.nativeFlow, undefined);
  assert.ok(web.text.includes('?lista'));
});

test('arquivo de início para host aponta para o inicializador oficial e protege sessão', async () => {
  const entry = await fs.readFile(path.join(root, 'index.js'), 'utf8');
  const deploy = await fs.readFile(path.join(root, 'DEMONNYHOST.md'), 'utf8');
  const ignore = await fs.readFile(path.join(root, '.gitignore'), 'utf8');
  assert.match(entry, /scripts\/start-bot\.cjs/);
  assert.match(deploy, /SAKURA_PAIRING_NUMBER/);
  assert.match(deploy, /node index\.js/);
  assert.match(ignore, /sessions\/\*/);
  assert.match(ignore, /config\/\*\.json/);
});
