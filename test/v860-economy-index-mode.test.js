import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import setupEconomyV860, { CRAFT_RECIPES_V860 } from '../src/cogs/economy-v860.js';
import { loadConfig } from '../src/config.js';
import { INDEX_COMMAND_FILES } from '../src/index-fallback.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { loadLegacyCommands } from '../src/lib/legacy.js';
import { CommandModeManager } from '../src/services/command-mode.js';

class FakeRegistry {
  constructor() { this.map = new Map(); }
  register(command) {
    if (command.override) {
      const existing = new Set([command.name, ...(command.aliases || [])].map((name) => this.map.get(name)).filter(Boolean));
      for (const old of existing) for (const name of [old.name, ...(old.aliases || [])]) this.map.delete(name);
    }
    for (const name of [command.name, ...(command.aliases || [])]) this.map.set(name, command);
    return this;
  }
  resolve(name) { return this.map.get(name); }
}

function createStore() {
  const state = {
    groups: {
      'grupo@g.us': {
        economyV5: {
          maxSupply: 1_000_000,
          circulation: 50_000,
          users: {
            'user@s.whatsapp.net': {
              wallet: 100_000,
              bank: 0,
              materials: { pedra: 4, carvao: 1, ferro: 0, cristal: 0, diamante: 0 },
              inventory: {},
              cooldowns: {},
              stats: {},
              investments: {},
              business: {},
              missions: {},
              migrations: {}
            }
          },
          shop: {}
        }
      }
    },
    users: {},
    global: {}
  };
  return {
    state,
    getGroup(jid) { return state.groups[jid] || {}; },
    async updateGroupAtomic(jid, mutator) {
      state.groups[jid] ||= {};
      mutator(state.groups[jid]);
    }
  };
}

function createContext(store, args = []) {
  const replies = [];
  return {
    chat: 'grupo@g.us',
    sender: 'user@s.whatsapp.net',
    senderAliases: ['user@s.whatsapp.net'],
    registration: { id: 'user@s.whatsapp.net', aliases: [] },
    args,
    config: { prefix: '!' },
    store,
    replies,
    async reply(text) { replies.push(String(text)); },
    async send(payload) { replies.push(String(payload?.text || payload)); }
  };
}

async function buildRegistry() {
  const registry = new FakeRegistry();
  registry.register({
    name: 'comprar', aliases: ['buy'], category: 'economia',
    execute: async (ctx) => ctx.reply('loja antiga')
  });
  registry.register({
    name: 'loja', aliases: ['shop'], category: 'economia',
    execute: async (ctx) => ctx.reply('itens antigos')
  });
  await setupEconomyV860({ registry });
  return registry;
}

test('mineração V8.6 não entrega materiais e mantém o estoque antigo', async () => {
  const registry = await buildRegistry();
  const store = createStore();
  const before = structuredClone(store.state.groups['grupo@g.us'].economyV5.users['user@s.whatsapp.net'].materials);
  const ctx = createContext(store);
  await registry.resolve('minerar').execute(ctx);
  const after = store.state.groups['grupo@g.us'].economyV5.users['user@s.whatsapp.net'].materials;
  assert.deepEqual(after, before);
  assert.match(ctx.replies.at(-1), /Materiais de craft/i);
  assert.doesNotMatch(ctx.replies.at(-1), /encontrou.*pedra/i);
});

test('materiais podem ser comprados por número e quantidade', async () => {
  const registry = await buildRegistry();
  const store = createStore();
  const ctx = createContext(store, ['3', '2']);
  await registry.resolve('cmat').execute(ctx);
  const account = store.state.groups['grupo@g.us'].economyV5.users['user@s.whatsapp.net'];
  assert.equal(account.materials.ferro, 2);
  assert.equal(account.wallet, 98_600);
  assert.match(ctx.replies.at(-1), /2x Ferro/i);
});

test('craft mostra lista numerada, compra kit e preserva receitas antigas', async () => {
  const registry = await buildRegistry();
  const store = createStore();
  const listCtx = createContext(store);
  await registry.resolve('craft').execute(listCtx);
  assert.match(listCtx.replies.at(-1), /CRAFT INTUITIVO/);
  assert.match(listCtx.replies.at(-1), /\*1\.\*.*Picareta de Pedra/s);
  assert.equal(Object.keys(CRAFT_RECIPES_V860).length, 6);

  const kitCtx = createContext(store, ['1']);
  await registry.resolve('kitcraft').execute(kitCtx);
  const accountAfterKit = store.state.groups['grupo@g.us'].economyV5.users['user@s.whatsapp.net'];
  assert.equal(accountAfterKit.materials.pedra, 15);

  const craftCtx = createContext(store, ['1']);
  await registry.resolve('craft').execute(craftCtx);
  const accountAfterCraft = store.state.groups['grupo@g.us'].economyV5.users['user@s.whatsapp.net'];
  assert.equal(accountAfterCraft.inventory.picareta_pedra, 1);
  assert.equal(accountAfterCraft.materials.pedra, 0);
});

test('índice fallback lista todos os módulos nativos de comandos e cogs', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const collect = async (directory) => {
    const output = [];
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name.startsWith('_') || entry.name === 'quarantine') continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) output.push(...await collect(full));
      else if (/\.(?:m?js)$/i.test(entry.name) && entry.name !== 'helpers.js') output.push(full);
    }
    return output;
  };
  const actual = (await Promise.all([
    collect(path.join(root, 'src', 'commands')),
    collect(path.join(root, 'src', 'cogs'))
  ])).flat().map((file) => `./${path.relative(path.join(root, 'src'), file).replaceAll(path.sep, '/')}`).sort();
  assert.deepEqual([...INDEX_COMMAND_FILES].sort(), actual);
});


test('dono pode alternar ao vivo entre normal e index sem perder comandos', async () => {
  const config = loadConfig();
  const registry = new CommandRegistry();
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const state = { global: {} };
  const store = {
    snapshot: () => state,
    async updateGlobalAtomic(mutator) { mutator(state.global); }
  };
  const services = {
    config,
    registry,
    logger,
    store,
    legacyCommands: loadLegacyCommands(config.rootDir),
    assets: null,
    ai: { async addApiKey() {}, maskedKeys: () => [], async removeApiKey() {}, async flush() {} },
    groupPlugins: {
      status: { available: false, plugins: 0, groups: 0, timeoutMs: 0 },
      list: () => [],
      async install() {},
      async remove() {}
    },
    safetyLimits: { assertAddAllowed() {}, async waitBulkStep() {}, assertReviverAllowed() {} },
    clearCaches: () => 0
  };
  const manager = new CommandModeManager({
    rootDir: config.rootDir,
    registry,
    services,
    store,
    logger,
    hotReload: false
  });
  services.commandMode = manager;

  const normal = await manager.initialize('normal');
  const normalNames = registry.names({ includeGenerated: false }).sort();
  const index = await manager.switchMode('index');
  const indexNames = registry.names({ includeGenerated: false }).sort();
  const restored = await manager.switchMode('normal');

  assert.ok(normal.commands >= 400);
  assert.equal(index.commands, normal.commands);
  assert.deepEqual(indexNames, normalNames);
  assert.equal(restored.commands, normal.commands);
  assert.equal(state.global.commandRuntimeMode, 'normal');
  manager.stop();
});
