import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addOwnerToState,
  isOwnerInState,
  normalizeOwnerState,
  ownerDisplayJids
} from '../src/lib/owner-identities.js';
import { normalizeArchitecture, recommendedRuntimeLimits } from '../src/lib/platform.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { MessageTemplateCache } from '../src/lib/message-template-cache.js';
import { registerCore } from '../src/commands/core.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('V8 unifica PN, LID, 55 e nono dígito em uma única entrada de dono', () => {
  const pn = '5581999434137@s.whatsapp.net';
  const legacy = '558199434137@s.whatsapp.net';
  const lid = '123456789012345@lid';
  const global = {
    ownerJids: [lid, legacy, pn],
    identityLinks: {
      [lid]: [pn],
      [pn]: [lid]
    }
  };
  normalizeOwnerState(global);
  assert.equal(global.ownerJids.length, 1);
  assert.equal(global.ownerJids[0], pn);
  assert.ok(global.ownerAliases[pn].includes(lid));
});

test('adddono é idempotente mesmo quando a segunda chamada chega por LID', () => {
  const pn = '5581999434137@s.whatsapp.net';
  const lid = '123456789012345@lid';
  const global = { ownerJids: [], identityLinks: { [pn]: [lid], [lid]: [pn] } };
  assert.equal(addOwnerToState(global, [pn, lid]).added, true);
  assert.equal(addOwnerToState(global, [lid]).added, false);
  assert.deepEqual(global.ownerJids, [pn]);
});

test('dono dinâmico é reconhecido no privado somente pelo LID', () => {
  const pn = '5581999434137@s.whatsapp.net';
  const lid = '123456789012345@lid';
  const global = { ownerJids: [pn], ownerAliases: { [pn]: [pn, lid] } };
  assert.equal(isOwnerInState({ owners: [] }, global, [lid]), true);
  assert.deepEqual(ownerDisplayJids({ owners: ['81999434137'] }, global), [pn]);
});

test('menu do dono fica disponível no PV somente para dono reconhecido', async () => {
  const registry = new CommandRegistry();
  registerCore(registry, {});
  registry.register({ name: 'segredodono', category: 'dono', ownerOnly: true, description: 'Teste.', execute: async () => {} });
  const sent = [];
  const base = {
    registry,
    config: { prefix: '!', version: '8.0.0', name: 'Aiko', owners: [], assetsPath: '/inexistente' },
    store: { snapshot: () => ({ global: {} }) },
    services: { messageTemplates: new MessageTemplateCache() },
    send: async (content) => { sent.push(content); return content; },
    argText: 'dono', command: 'menu'
  };
  await assert.rejects(() => registry.resolve('menu').execute({ ...base, isOwner: false }), /Categoria não encontrada/);
  await registry.resolve('menu').execute({ ...base, isOwner: true });
  assert.match(JSON.stringify(sent.at(-1)), /segredodono/);
});

test('detecção de plataforma cobre x64, ARM64 e ARM de 32 bits', () => {
  assert.equal(normalizeArchitecture('x86_64'), 'x64');
  assert.equal(normalizeArchitecture('aarch64'), 'arm64');
  assert.equal(normalizeArchitecture('arm', 7), 'armv7');
  assert.equal(recommendedRuntimeLimits({ arch: 'armv7', totalMemoryMB: 920, cpuCount: 4 }).mediaConcurrency, 1);
});

test('raiz da V8 não contém scripts shell soltos', async () => {
  const rootFiles = await fs.readdir(root);
  assert.deepEqual(rootFiles.filter((name) => name.endsWith('.sh')), []);
  await fs.access(path.join(root, 'scripts', 'install', 'update-complete.sh'));
});

test('handler persiste aliases antes de aplicar as travas do privado', async () => {
  const source = await fs.readFile(path.join(root, 'src', 'events', 'message-handler.js'), 'utf8');
  const linkAt = source.indexOf('const persistIdentityLink = () => typeof store.updateGlobalAtomic');
  const ownerAt = source.indexOf('senderIsOwner = Boolean(message.key.fromMe)', linkAt);
  assert.ok(linkAt >= 0 && ownerAt > linkAt);
  assert.match(source.slice(linkAt, ownerAt), /await persistIdentityLink/);
});
