import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerCore, buildWebMenu } from '../src/commands/core.js';
import { registerClassicCommands } from '../src/commands/classic.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function storeWithOwners() {
  const state = { global: {}, groups: {}, users: {} };
  return {
    state,
    getGlobal: () => state.global,
    snapshot: () => structuredClone(state),
    update: async (mutator) => mutator(state),
    getGroup: () => ({}),
    getUser: () => ({})
  };
}

test('!menu inclui suporte e botão de copiar sugestão', async () => {
  const registry = new CommandRegistry();
  registerCore(registry, {});
  const sent = [];
  const ctx = {
    config: {
      name: 'Aiko', version: '8.1.0', prefix: '!',
      owners: ['8199434137'], assetsPath: '/arquivo-inexistente'
    },
    store: storeWithOwners(),
    registry,
    services: {},
    isOwner: false,
    isRegistered: false,
    device: 'ios',
    argText: '',
    command: 'menu',
    send: async (content) => { sent.push(content); return content; },
    logger: { warn() {} }
  };

  await registry.resolve('menu').execute(ctx);
  const actions = sent[0].nativeFlow;
  assert.ok(actions.some((button) => button.id === '!suporte'));
  assert.ok(actions.some((button) => String(button.copy || '').startsWith('!sugestao ')));
  assert.equal(sent[0].buttons, undefined);
});

test('menuweb explica registro, suporte e sugestões e oculta dono de usuário comum', () => {
  const registry = new CommandRegistry();
  registerCore(registry, {});
  registry.register({ name: 'segredo', category: 'dono', ownerOnly: true, execute: async () => {} });
  const text = buildWebMenu({
    config: { name: 'Aiko', version: '8.1.0', prefix: '!' },
    registry,
    isOwner: false,
    isRegistered: false,
    device: 'web',
    services: {}
  });

  assert.match(text, /\*Registro rápido:\* use !rg/);
  assert.match(text, /\*Device:\* Web/);
  assert.match(text, /Para suporte, envie !suporte/);
  assert.match(text, /!sugestao sua ideia/);
  assert.doesNotMatch(text, /!segredo/);
});

test('!sugestao salva e encaminha a mensagem ao privado do dono', async () => {
  const registry = new CommandRegistry();
  registerClassicCommands(registry, { config: { rootDir: root }, legacyCommands: new Set(), assets: {} });
  const store = storeWithOwners();
  const deliveries = [];
  const replies = [];

  await registry.resolve('sugestao').execute({
    config: { prefix: '!', owners: ['8199434137'], timezone: 'America/Recife' },
    command: 'sugestao',
    argText: 'Adicionar um comando de teste',
    store,
    sender: '558199434137@s.whatsapp.net',
    senderAliases: ['558199434137@s.whatsapp.net'],
    chat: '120363000000000000@g.us',
    isGroup: true,
    metadata: { subject: 'Grupo teste' },
    sock: { sendMessage: async (jid, content) => { deliveries.push({ jid, content }); } },
    reply: async (text) => { replies.push(text); }
  });

  assert.equal(Object.keys(store.state.global.feedback).length, 1);
  assert.equal(deliveries.length, 1);
  assert.match(deliveries[0].jid, /@s\.whatsapp\.net$/);
  assert.match(deliveries[0].content.text, /Adicionar um comando de teste/);
  assert.match(replies[0], /enviada diretamente/i);
});
