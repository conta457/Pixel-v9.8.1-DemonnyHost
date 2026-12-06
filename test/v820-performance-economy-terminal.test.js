import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import setupEconomyV5 from '../src/cogs/economy-v5.js';
import setupEconomyV820 from '../src/cogs/economy-v820.js';
import setupSystemTools from '../src/cogs/system-tools.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { createMessageScheduler } from '../src/lib/message-scheduler.js';
import { JsonStore } from '../src/lib/json-store.js';
import { OwnerTerminal } from '../src/lib/owner-terminal.js';
import { registerCore } from '../src/commands/core.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function memoryFixture() {
  const chat = '120363000000000000@g.us';
  const seller = '558199434137@s.whatsapp.net';
  const buyer = '5581988888888@s.whatsapp.net';
  const state = { global: {}, groups: { [chat]: { contract: { active: true } } }, users: {} };
  const store = {
    state,
    getGroup(id) { return state.groups[id] || {}; },
    getGlobal() { return state.global; },
    snapshot() { return structuredClone(state); },
    async update(mutator) { return mutator(state); },
    async updateGroupAtomic(id, mutator) {
      state.groups[id] ||= {};
      return mutator(state.groups[id]);
    },
    async updateGlobalAtomic(mutator) { return mutator(state.global); },
    async updateGroup(id, patch) { state.groups[id] = { ...(state.groups[id] || {}), ...patch }; }
  };
  const registry = new CommandRegistry();
  const sent = [];
  const ctx = (id, patch = {}) => ({
    store, registry, chat, sender: id, senderAliases: [id], registration: { id, aliases: [id] },
    args: [], argText: '', isGroup: true, isOwner: false, isAdmin: false,
    config: { prefix: '!', timezone: 'America/Recife' },
    reply: async (text) => { sent.push({ text }); return { text }; },
    send: async (content) => { sent.push(content); return content; },
    ...patch
  });
  return { chat, seller, buyer, state, store, registry, sent, ctx };
}

async function setupEconomy(fx) {
  await setupEconomyV5({ registry: fx.registry });
  await setupEconomyV820({ registry: fx.registry });
}

test('V8.2 registra craft, mercado e evento de pétalas', async () => {
  const fx = memoryFixture();
  await setupEconomy(fx);
  for (const name of ['craft', 'equiparpicareta', 'venderitem', 'mercado', 'compraritem', 'cancelarvenda', 'eventopetalas']) {
    assert.ok(fx.registry.resolve(name), `comando ausente: ${name}`);
  }
});

test('craft preserva conta antiga, equipa picareta e reduz cooldown da mineração', async () => {
  const fx = memoryFixture();
  await setupEconomy(fx);
  fx.state.groups[fx.chat].economyV5 = {
    version: 1, maxSupply: 1_000_000, users: {
      [fx.seller]: { wallet: 100, bank: 50, inventory: {}, materials: { pedra: 20 }, cooldowns: {}, earned: 0, spent: 0 }
    }, shop: {}
  };
  await fx.registry.resolve('craft').execute(fx.ctx(fx.seller, { args: ['picareta_pedra'] }));
  const account = fx.state.groups[fx.chat].economyV5.users[fx.seller];
  assert.equal(account.wallet, 100);
  assert.equal(account.bank, 50);
  assert.equal(account.inventory.picareta_pedra, 1);
  assert.equal(account.activePickaxe, 'picareta_pedra');
  assert.equal(account.materials.pedra, 5);

  const before = Date.now();
  const originalRandom = Math.random;
  Math.random = () => 0.1;
  try { await fx.registry.resolve('minerar').execute(fx.ctx(fx.seller)); }
  finally { Math.random = originalRandom; }
  const minedAccount = fx.state.groups[fx.chat].economyV5.users[fx.seller];
  assert.ok(minedAccount.cooldowns.minerar >= before + 44 * 60_000);
  assert.ok(minedAccount.cooldowns.minerar <= before + 46 * 60_000);
  assert.ok(minedAccount.materials.pedra > 5);
});

test('evento temporário multiplica somente recompensas geradas', async () => {
  const fx = memoryFixture();
  await setupEconomy(fx);
  await fx.registry.resolve('eventopetalas').execute(fx.ctx(fx.seller, {
    args: ['2', '30'], isAdmin: true
  }));
  const originalRandom = Math.random;
  Math.random = () => 0;
  try { await fx.registry.resolve('colher').execute(fx.ctx(fx.seller)); }
  finally { Math.random = originalRandom; }
  const account = fx.state.groups[fx.chat].economyV5.users[fx.seller];
  assert.equal(account.wallet, 16);
  assert.match(fx.sent.at(-1).text, /2x/);
});

test('mercado transfere item e pétalas entre usuários sem alterar a circulação total', async () => {
  const fx = memoryFixture();
  await setupEconomy(fx);
  fx.state.groups[fx.chat].economyV5 = {
    version: 2, maxSupply: 1_000_000, users: {
      [fx.seller]: { wallet: 10, bank: 0, inventory: { cafe: 2 }, materials: {}, cooldowns: {} },
      [fx.buyer]: { wallet: 1_000, bank: 0, inventory: {}, materials: {}, cooldowns: {} }
    }, shop: {}
  };
  await fx.registry.resolve('venderitem').execute(fx.ctx(fx.seller, { args: ['cafe', '300', '1'] }));
  let economy = fx.state.groups[fx.chat].economyV5;
  const id = Object.keys(economy.market.listings)[0];
  assert.ok(id);
  await fx.registry.resolve('compraritem').execute(fx.ctx(fx.buyer, { args: [id] }));
  economy = fx.state.groups[fx.chat].economyV5;
  assert.equal(economy.users[fx.seller].wallet, 310);
  assert.equal(economy.users[fx.buyer].wallet, 700);
  assert.equal(economy.users[fx.buyer].inventory.cafe, 1);
  assert.equal(economy.users[fx.seller].inventory.cafe, 1);
  assert.equal(economy.circulation, 1_010);
});

test('scheduler permite comandos leves concorrentes e mantém mensagens passivas ordenadas', async () => {
  let active = 0;
  let maxActive = 0;
  const order = [];
  const scheduler = createMessageScheduler({
    classifyMessage: (message) => message.lane,
    commandConcurrency: 3,
    globalCommandConcurrency: 4,
    handleMessage: async (_sock, message) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, message.delay));
      order.push(message.key.id);
      active -= 1;
    }
  });
  const base = (id, lane, delay) => ({ key: { id, remoteJid: 'grupo@g.us' }, message: {}, lane, delay });
  await Promise.all([
    scheduler.schedule({}, base('c1', 'command', 40)),
    scheduler.schedule({}, base('c2', 'command', 40)),
    scheduler.schedule({}, base('c3', 'command', 40))
  ]);
  assert.ok(maxActive >= 2);

  order.length = 0;
  await Promise.all([
    scheduler.schedule({}, base('p1', 'passive', 30)),
    scheduler.schedule({}, base('p2', 'passive', 1))
  ]);
  assert.deepEqual(order, ['p1', 'p2']);
});

test('JsonStore agrupa escritas direcionadas sem perder grupos', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sakura-store-'));
  const file = path.join(dir, 'state.json');
  const store = new JsonStore(file, { flushDelayMs: 50 });
  await store.load();
  await Promise.all([
    store.updateGroupAtomic('a@g.us', (group) => { group.value = 1; }),
    store.updateGroupAtomic('b@g.us', (group) => { group.value = 2; }),
    store.updateGlobalAtomic((global) => { global.test = true; })
  ]);
  await store.flush();
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(saved.groups['a@g.us'].value, 1);
  assert.equal(saved.groups['b@g.us'].value, 2);
  assert.equal(saved.global.test, true);
});

test('terminal do dono é privado, temporário e não executa shell arbitrário', async () => {
  const terminal = new OwnerTerminal({ rootDir: root, ttlMs: 60_000 });
  const aliases = ['558199434137@s.whatsapp.net'];
  terminal.enable(aliases);
  assert.equal(terminal.isActive(aliases), true);
  const denied = await terminal.execute('rm -rf /', { aliases, services: {}, config: { version: '8.2.0' } });
  assert.match(denied.text, /não permitido/);
  await assert.rejects(
    () => terminal.execute('cat sessions/creds.json', { aliases, services: {}, config: {} }),
    /protegido/
  );
  const exit = await terminal.execute('exit', { aliases, services: {}, config: {} });
  assert.equal(exit.text, 'terminal encerrado');
  assert.equal(terminal.isActive(aliases), false);
});

test('comando terminal e ping real ficam registrados', async () => {
  const registry = new CommandRegistry();
  registerCore(registry, {});
  await setupSystemTools({ registry, services: { ownerTerminal: new OwnerTerminal({ rootDir: root }) } });
  assert.equal(registry.resolve('terminal').ownerOnly, true);
  assert.equal(registry.resolve('terminal').privateOnly, true);
  assert.equal(registry.resolve('deslag').ownerOnly, true);
  const source = await fs.readFile(path.join(root, 'src', 'commands', 'core.js'), 'utf8');
  assert.match(source, /Confirmação do WhatsApp/);
  assert.match(source, /edit: probe\.key/);
  assert.doesNotMatch(source, /sem páginas|categoria sem páginas/iu);
});

test('registro obrigatório acontece antes da consulta de metadados do grupo', async () => {
  const source = await fs.readFile(path.join(root, 'src', 'events', 'message-handler.js'), 'utf8');
  const gate = source.indexOf('registrationRequired && !preliminaryOwner');
  const metadata = source.indexOf('let metadata = null');
  assert.ok(gate >= 0 && metadata > gate);
  assert.match(source.slice(gate, metadata), /return;/);
});
