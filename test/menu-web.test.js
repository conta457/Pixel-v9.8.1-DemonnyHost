import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerCore, buildWebMenu } from '../src/commands/core.js';

test('menuweb lista todos os comandos visíveis em texto compatível com WhatsApp Web', async () => {
  const registry = new CommandRegistry();
  registerCore(registry);
  registry.register({ name: 'testegrupo', category: 'grupo', description: 'Teste de grupo.', execute: async () => {} });
  registry.register({ name: 'testevip', category: 'vip', vipOnly: true, description: 'Teste VIP.', execute: async () => {} });
  registry.register({ name: 'testedono', category: 'dono', ownerOnly: true, description: 'Teste dono.', execute: async () => {} });
  registry.register({ name: 'interno', category: 'geral', hidden: true, execute: async () => {} });

  const sent = [];
  const ctx = {
    config: { prefix: '!', version: '8.1.0', name: 'Aiko' },
    registry,
    isOwner: true,
    isRegistered: false,
    device: 'desktop',
    send: async (content) => { sent.push(content); return content; }
  };

  const text = buildWebMenu(ctx);
  assert.match(text, /𝐌𝐄𝐍𝐔 𝐖𝐄𝐁/);
  assert.match(text, /\*Registro rápido:\* use !rg/);
  assert.match(text, /\*Device:\* Web/);
  assert.match(text, /Para suporte, envie !suporte/);
  assert.match(text, /!sugestao sua ideia/);
  assert.match(text, /!testegrupo/);
  assert.match(text, /\[VIP\] !testevip/);
  assert.match(text, /\[dono\] !testedono/);
  assert.doesNotMatch(text, /!interno/);
  assert.ok(Buffer.byteLength(text, 'utf8') < 60_000);

  await registry.resolve('menuweb').execute(ctx);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, text);
  assert.equal(sent[0].rawText, true);
});
