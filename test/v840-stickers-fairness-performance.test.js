import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CustomStickerTriggerStore } from '../src/lib/custom-sticker-triggers.js';
import { createMessageScheduler } from '../src/lib/message-scheduler.js';
import { TaskQueueManager } from '../src/services/task-queues.js';
import { isOwnerInState } from '../src/lib/owner-identities.js';
import { createAssetCommands } from '../src/commands/assets.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerOwnerCommands } from '../src/commands/owner.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('gatilho personalizado composto substitui a reação padrão dentro de frase maior', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sakura-v840-trigger-'));
  const store = new CustomStickerTriggerStore({ rootDir: dir });
  await store.set('boa noite', Buffer.alloc(128, 7));
  await store.set('noite', Buffer.alloc(128, 8));

  const exact = await store.resolve('boa noite');
  const phrase = await store.resolve('boa noite pessoal, tudo bem?');
  assert.equal(exact?.matchedTrigger, 'boa noite');
  assert.equal(exact?.matchType, 'exact');
  assert.equal(phrase?.matchedTrigger, 'boa noite');
  assert.equal(phrase?.matchType, 'phrase');
});

test('catálogo de autorrespostas reúne gatilhos cadastrados no código', async () => {
  const registry = new CommandRegistry();
  const assets = await createAssetCommands(registry, {
    rootDir: root,
    assetsPath: path.join(root, 'assets')
  });
  const rows = assets.listAutomaticStickerTriggers();
  const triggers = new Set(rows.map((row) => row.trigger));
  assert.ok(rows.length >= 20);
  assert.ok(triggers.has('boa noite'));
  assert.ok(triggers.has('bom dia'));
  assert.ok(triggers.has('por favor'));
});

test('figpalavra listar combina personalizadas e padrões e marca substituições', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sakura-v840-list-'));
  const custom = new CustomStickerTriggerStore({ rootDir: dir });
  await custom.set('boa noite', Buffer.alloc(128, 9));
  const assetRegistry = new CommandRegistry();
  const assets = await createAssetCommands(assetRegistry, { rootDir: root, assetsPath: path.join(root, 'assets') });
  const registry = new CommandRegistry();
  registerOwnerCommands(registry);
  const replies = [];
  await registry.resolve('figpalavra').execute({
    args: ['listar'], argText: 'listar', config: { prefix: '!' },
    services: { customStickerTriggers: custom }, assets,
    reply: async (text) => replies.push(String(text))
  });
  const output = replies.join('\n');
  assert.match(output, /boa noite.*personalizada.*substitui a padrão/iu);
  assert.match(output, /bom dia.*padrão do código/iu);
});

test('scheduler entrega vaga a outro grupo antes de continuar um grupo lotado', async () => {
  const started = [];
  const scheduler = createMessageScheduler({
    classifyMessage: () => 'command',
    commandConcurrency: 4,
    globalCommandConcurrency: 2,
    handleMessage: async (_sock, message) => {
      started.push(message.key.id);
      await wait(20);
    }
  });
  const msg = (chat, id) => ({ key: { remoteJid: chat, id }, message: {} });
  await Promise.all([
    scheduler.schedule({}, msg('grupo-a@g.us', 'a1')),
    scheduler.schedule({}, msg('grupo-a@g.us', 'a2')),
    scheduler.schedule({}, msg('grupo-a@g.us', 'a3')),
    scheduler.schedule({}, msg('grupo-b@g.us', 'b1'))
  ]);
  assert.deepEqual(started.slice(0, 2), ['a1', 'b1']);
});

test('fila pesada alterna grupos e respeita concorrência global', async () => {
  const manager = new TaskQueueManager({ globalConcurrency: 1 });
  const order = [];
  const run = (chat, id, delay = 5) => manager.run({ chat, type: 'stickers' }, async () => {
    order.push(`${id}-start`);
    await wait(delay);
    order.push(`${id}-end`);
  });
  await Promise.all([
    run('grupo-a@g.us', 'a1', 20),
    run('grupo-a@g.us', 'a2'),
    run('grupo-b@g.us', 'b1')
  ]);
  assert.ok(order.indexOf('b1-start') < order.indexOf('a2-start'));
  assert.equal(manager.status().active, 0);
});

test('consulta de dono é somente leitura mesmo com muitas ligações PN e LID', () => {
  const global = { ownerJids: ['558199434137@s.whatsapp.net'], ownerAliases: {}, identityLinks: {} };
  for (let i = 0; i < 300; i += 1) {
    const lid = `${100000000000000 + i}@lid`;
    const pn = `55${8100000000 + i}@s.whatsapp.net`;
    global.identityLinks[lid] = [pn];
    global.identityLinks[pn] = [lid];
  }
  global.identityLinks['558199434137@s.whatsapp.net'] = ['48748197621848@lid'];
  global.identityLinks['48748197621848@lid'] = ['558199434137@s.whatsapp.net'];
  const before = JSON.stringify(global);
  for (let i = 0; i < 1_000; i += 1) {
    assert.equal(isOwnerInState({ owners: [] }, global, ['48748197621848@lid']), true);
  }
  assert.equal(JSON.stringify(global), before);
});

test('cooldowns de criação cobrem figurinha de vídeo, áudio e conversão', async () => {
  const media = await fs.readFile(path.join(root, 'src', 'commands', 'media.js'), 'utf8');
  const config = JSON.parse(await fs.readFile(path.join(root, 'config', 'media.json'), 'utf8'));
  assert.match(media, /videoStickerSeconds/);
  assert.match(media, /audioEffectSeconds/);
  assert.match(media, /videoEffectSeconds/);
  assert.match(media, /videoConversionSeconds/);
  assert.ok(config.cooldowns.videoStickerSeconds > 0);
  assert.ok(config.cooldowns.audioEffectSeconds > 0);
  assert.ok(config.cooldowns.videoConversionSeconds > 0);
});
