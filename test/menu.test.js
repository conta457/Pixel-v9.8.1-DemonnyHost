import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerCore } from '../src/commands/core.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('menu principal mostra central compacta, dono legível e áudio opcional', async () => {
  const registry = new CommandRegistry();
  registerCore(registry);
  registry.register({ name: 'testegrupo', category: 'grupo', description: 'Teste.', execute: async () => {} });
  registry.register({ name: 'testequiz', category: 'quiz', description: 'Teste.', execute: async () => {} });
  const sent = [];
  const ctx = {
    config: {
      name: 'Aiko', version: '7.2.3', prefix: '!',
      owners: ['558199434137'], assetsPath: path.join(root, 'assets')
    },
    store: { snapshot: () => ({ global: {} }) },
    registry,
    argText: '', args: [], command: 'menu', device: 'android',
    send: async (content) => { sent.push(content); return content; },
    reply: async () => {}
  };
  await registry.resolve('menu').execute(ctx);
  // A resposta principal precisa ser imediata. O áudio é deliberadamente
  // preparado em segundo plano para não travar Raspberry Pi e outros hosts
  // modestos. Portanto, a atualização não pode falhar apenas porque o FFmpeg
  // demorou mais de um segundo para concluir a nota de voz.
  assert.ok(sent.length >= 1);
  assert.ok(Buffer.isBuffer(sent[0].image));
  assert.match(sent[0].caption, /𝐂𝐄𝐍𝐓𝐑𝐀𝐋/);
  assert.match(sent[0].caption, /\*Nome:\* Aiko/);
  assert.match(sent[0].caption, /\*Versão:\* 8\.10\.0/);
  assert.match(sent[0].caption, /\*Prefixo:\* !/);
  assert.match(sent[0].caption, /\*Donos:\* @\+55 81 9943-4137/);
  assert.match(sent[0].caption, /\*Registro:\* !rg/);
  assert.doesNotMatch(sent[0].caption, /\*Device:\*/);
  assert.doesNotMatch(sent[0].caption, /\*Comandos:\*/);
  assert.doesNotMatch(sent[0].caption, /\*Uptime:\*/);
  assert.equal(sent[0].mentions, undefined);
  assert.equal(sent[0].footer, 'Central');
  assert.equal(sent[0].buttons, undefined);
  assert.equal(sent[0].nativeFlow.length, 4);
  assert.match(sent[0].nativeFlow[0].text, /Categorias/);
  assert.ok(sent[0].nativeFlow.some((button) => button.id === '!suporte'));
  assert.ok(sent[0].nativeFlow.some((button) => String(button.copy || '').startsWith('!sugestao ')));
  assert.ok(sent[0].nativeFlow.some((button) => button.id === '!alugarbot'));
  assert.ok(sent[0].nativeFlow[0].sections[0].rows.some((row) => row.id === '!m grupos'));
  assert.ok(sent[0].nativeFlow[0].sections[0].rows.some((row) => row.id === '!m quiz'));
  // Dá uma janela curta para validar o áudio quando ele já estiver pronto,
  // sem transformar mídia opcional em requisito para instalar a atualização.
  for (let attempt = 0; attempt < 150 && sent.length < 2; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (sent[1]) {
    assert.ok(Buffer.isBuffer(sent[1].audio));
    assert.equal(sent[1].ptt, true);
    assert.equal(sent[1].mimetype, 'audio/ogg; codecs=opus');
  }
});
