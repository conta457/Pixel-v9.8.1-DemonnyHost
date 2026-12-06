import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import setupSystemTools from '../src/cogs/system-tools.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { createMessageScheduler } from '../src/lib/message-scheduler.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('comando deslag executa manutenção sem reiniciar a bot', async () => {
  const registry = new CommandRegistry();
  let calls = 0;
  await setupSystemTools({
    registry,
    services: {
      async relieveLag(options) {
        calls += 1;
        assert.equal(options.aggressive, true);
        return { removedCaches: 12, prunedPassive: 3 };
      }
    }
  });
  const replies = [];
  const command = registry.resolve('deslag');
  assert.equal(command.ownerOnly, true);
  await command.execute({ reply: async (text) => replies.push(text) });
  assert.equal(calls, 1);
  assert.match(replies.at(-1), /SAKURA OTIMIZADA/);
  assert.match(replies.at(-1), /não foi reiniciada/i);
});

test('scheduler pode descartar somente mensagens passivas antigas', async () => {
  const executed = [];
  const scheduler = createMessageScheduler({
    classifyMessage: (message) => message.lane,
    globalPassiveConcurrency: 1,
    handleMessage: async (_sock, message) => {
      executed.push(message.key.id);
      if (message.key.id === 'bloqueadora') await wait(50);
    }
  });
  const msg = (id) => ({ key: { remoteJid: 'grupo@g.us', id }, message: {}, lane: 'passive' });
  const first = scheduler.schedule({}, msg('bloqueadora'));
  const stale = scheduler.schedule({}, msg('antiga'));
  await wait(8);
  const pruned = scheduler.pruneStale({ passiveMaxAgeMs: 1 });
  await Promise.all([first, stale]);
  assert.equal(pruned.passive, 1);
  assert.deepEqual(executed, ['bloqueadora']);
});

test('bridge do painel reduz escrita contínua no cartão SD', async () => {
  const source = await fs.readFile(path.join(root, 'src', 'services', 'panel-bridge.js'), 'utf8');
  assert.match(source, /RUNTIME_PUBLISH_MS = 5_000/);
  assert.match(source, /RESPONSE_CLEANUP_MS = 60_000/);
  assert.doesNotMatch(source, /const POLL_MS = 500;/);
});


test('PM2 não força cache pesado na Raspberry ARM32 de 1 GB', async () => {
  const source = await fs.readFile(path.join(root, 'ecosystem.config.cjs'), 'utf8');
  assert.match(source, /arm32 && lowMemory \? 'lean'/);
  assert.match(source, /const commandConcurrency = arm32 \? Math\.min\(3, cpuCount\)/);
  assert.match(source, /const botMemoryMB = arm32 && lowMemory \? 460/);
});

test('painel preserva a versão atual e usa cache curto no status', async () => {
  const source = await fs.readFile(path.join(root, 'panel', 'server.js'), 'utf8');
  assert.match(source, /STATUS_CACHE_MS = 4_000/);
  assert.match(source, /current\.version = String\(current\.version \|\| '8\.7\.1'\)/);
  assert.doesNotMatch(source, /current\.version = '6\.0\.2'/);
});
