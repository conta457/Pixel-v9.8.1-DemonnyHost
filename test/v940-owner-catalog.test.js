import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerCore } from '../src/commands/core.js';
import { isConfiguredOwner, isOwnerInState, ownerDisplayJids } from '../src/lib/owner-identities.js';

const creatorNumber = '558120117088';
const creatorJid = `${creatorNumber}@s.whatsapp.net`;

test('criador recebe acesso de dono a partir da configuração atual', () => {
  const config = loadConfig();
  assert.equal(config.creator.name, 'Vinício');
  assert.equal(config.creator.number, creatorNumber);
  assert.ok(config.owners.includes(creatorNumber));
  assert.equal(isConfiguredOwner(config, [creatorJid]), true);
  assert.equal(isOwnerInState(config, {}, [creatorJid]), true);
  assert.deepEqual(ownerDisplayJids(config, {}), [creatorJid]);
});

test('criador também é dono com owners vazio em instalação antiga', () => {
  const previousConfig = { owners: [], creator: { name: 'Lucas mods (vini)', number: creatorNumber } };
  assert.equal(isConfiguredOwner(previousConfig, [creatorJid]), true);
  assert.equal(isOwnerInState(previousConfig, {}, [creatorJid]), true);
  assert.deepEqual(ownerDisplayJids(previousConfig, {}), [creatorJid]);
});

test('nono dígito não converte um número fixo em um dono diferente', () => {
  const config = { owners: [creatorNumber], creator: { number: creatorNumber } };
  const injected = '5581920117088@s.whatsapp.net';
  assert.equal(isConfiguredOwner(config, [injected]), false);
  assert.equal(isOwnerInState(config, {}, [injected]), false);
  assert.equal(isConfiguredOwner(config, [creatorJid]), true);
});

test('comandos .criador e .dono apresentam nome e número do criador', async () => {
  const registry = new CommandRegistry();
  registerCore(registry);
  assert.equal(registry.resolve('criador'), registry.resolve('dono'));
  const messages = [];
  await registry.resolve('criador').execute({
    config: loadConfig(),
    store: { getGlobal: () => ({}) },
    send: async (message) => { messages.push(message); }
  });
  assert.equal(messages.length, 1);
  assert.match(messages[0].text, /Vinício/);
  assert.match(messages[0].text, /558120117088/);
  assert.ok(messages[0].mentions.includes(creatorJid));
});

test('registro central normaliza atalhos e rejeita permissões contraditórias', () => {
  const registry = new CommandRegistry();
  const execute = async () => {};
  registry.register({ name: ' TESTE ', aliases: ['  ATALHO  ', 'atalho'], execute });
  assert.equal(registry.resolve('teste'), registry.resolve('atalho'));
  assert.deepEqual(registry.resolve('teste').aliases, ['atalho']);
  assert.throws(() => registry.register({ name: 'test ruim', execute }), /nome inválido/);
  assert.throws(() => registry.register({ name: 'restrito', groupOnly: true, privateOnly: true, execute }), /permissões incompatíveis/);
});

test('catálogo gerado inclui comandos novos, dono e fig com prefixo atualizado', async () => {
  const config = loadConfig();
  const catalog = await fs.readFile(new URL('../docs/CATALOGO-COMANDOS.md', import.meta.url), 'utf8');
  const header = catalog.match(/(\d+) comandos registrados, (\d+) aliases/);
  assert.ok(header);
  assert.ok(Number(header[1]) >= 431);
  assert.ok(Number(header[2]) >= 550);
  assert.match(catalog, /\*\*`\?dono`\*\*/);
  assert.match(catalog, /\*\*`\?sticker/);
  assert.match(catalog, /`\?fig`/);
  assert.match(catalog, /`\?antirajada`/);
  assert.match(catalog, /`\?pedidosentrada`/);
  assert.equal(catalog.split('\n').filter((line) => line.startsWith('- **`')).length, Number(header[1]));
  assert.equal(config.version, '9.8.1');
  assert.equal(config.prefix, '?');
});
