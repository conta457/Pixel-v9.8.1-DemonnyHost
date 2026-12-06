import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerCore } from '../src/commands/core.js';

test('menus de categoria mostram atalhos curtos e preservam acesso ao comando completo', async () => {
  const registry = new CommandRegistry();
  registerCore(registry, {});
  const noop = async () => {};
  registry.register({ name: 'statuscontrato', aliases: ['sc'], category: 'dono', ownerOnly: true, description: 'Mostra o contrato.', execute: noop });
  registry.register({ name: 'recarregarcomandos', aliases: ['rc'], category: 'dono', ownerOnly: true, description: 'Recarrega comandos.', execute: noop });
  registry.register({ name: 'listarfotosbrincadeiras', aliases: ['lfb'], category: 'dono', ownerOnly: true, description: 'Lista as fotos.', execute: noop });

  const sent = [];
  const ctx = {
    registry,
    config: { prefix: '!', version: '8.7.0' },
    command: 'menu',
    argText: 'dono',
    isOwner: true,
    isRegistered: true,
    device: 'android',
    services: {},
    send: async (content) => { sent.push(content); return content; }
  };

  await registry.resolve('menu').execute(ctx);
  const sections = sent.at(-1).nativeFlow[0].sections;
  const rows = sections.flatMap((section) => section.rows).filter((row) => row.title !== 'Voltar à central');
  const selected = rows.filter((row) => ['!sc', '!rc', '!lfb'].includes(row.title));

  assert.deepEqual(selected.map((row) => row.title).sort(), ['!lfb', '!rc', '!sc']);
  assert.ok(selected.every((row) => row.id.startsWith('!aj ')));
  assert.equal(registry.resolve('sc').name, 'statuscontrato');
  assert.equal(registry.resolve('rc').name, 'recarregarcomandos');
  assert.equal(registry.resolve('lfb').name, 'listarfotosbrincadeiras');
});
