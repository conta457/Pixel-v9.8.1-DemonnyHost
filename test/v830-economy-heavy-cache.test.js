import assert from 'node:assert/strict';
import test from 'node:test';
import setupEconomyV5 from '../src/cogs/economy-v5.js';
import setupEconomyV820 from '../src/cogs/economy-v820.js';
import setupEconomyV830 from '../src/cogs/economy-v830.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { TtlCache } from '../src/lib/cache.js';
import { BufferCache } from '../src/lib/buffer-cache.js';
import { recommendedRuntimeLimits } from '../src/lib/platform.js';

function fixture() {
  const chat = '120363000000000000@g.us';
  const pn = '558199434137@s.whatsapp.net';
  const lid = '203040506070809@lid';
  const state = { global: {}, groups: { [chat]: { contract: { active: true } } }, users: {} };
  const store = {
    state,
    getGroup(id) { return state.groups[id] || {}; },
    getGlobal() { return state.global; },
    snapshot() { return structuredClone(state); },
    async update(mutator) { return mutator(state); },
    async updateAtomic(mutator) { return mutator(state); },
    async updateGroupAtomic(id, mutator) {
      state.groups[id] ||= {};
      return mutator(state.groups[id]);
    },
    async updateGlobalAtomic(mutator) { return mutator(state.global); }
  };
  const registry = new CommandRegistry();
  const sent = [];
  const ctx = (patch = {}) => ({
    store, registry, chat, sender: lid, senderAliases: [lid, pn],
    registration: { id: pn, aliases: [pn, lid] },
    args: [], argText: '', isGroup: true, isOwner: false, isAdmin: false,
    config: { prefix: '!', timezone: 'America/Recife' },
    reply: async (text) => { sent.push({ text }); return { text }; },
    send: async (content) => { sent.push(content); return content; },
    ...patch
  });
  return { chat, pn, lid, state, store, registry, sent, ctx };
}

async function setup(fx) {
  await setupEconomyV5({ registry: fx.registry });
  await setupEconomyV820({ registry: fx.registry });
  await setupEconomyV830({ registry: fx.registry });
}

function account(wallet, bank = 0, createdAt = '2026-01-01T00:00:00.000Z') {
  return { wallet, bank, gold: 0, inventory: {}, materials: {}, cooldowns: {}, earned: wallet + bank, spent: 0, createdAt };
}

test('carteira consolida PN e LID e mostra o valor real', async () => {
  const fx = fixture();
  await setup(fx);
  fx.state.groups[fx.chat].economyV5 = {
    version: 2, maxSupply: 1_000_000,
    users: { [fx.pn]: account(750, 100), [fx.lid]: account(250, 50, '2026-02-01T00:00:00.000Z') },
    shop: {}
  };
  await fx.registry.resolve('carteira').execute(fx.ctx());
  const economy = fx.state.groups[fx.chat].economyV5;
  assert.equal(Object.keys(economy.users).length, 1);
  assert.equal(economy.users[fx.pn].wallet, 1_000);
  assert.equal(economy.users[fx.pn].bank, 150);
  assert.match(fx.sent.at(-1).text, /1\.000 Pétalas/);
  assert.match(fx.sent.at(-1).text, /150 Pétalas/);
});

test('carteira não dobra contas PN e LID que são espelhos exatos', async () => {
  const fx = fixture();
  await setup(fx);
  const mirrored = account(500, 100);
  fx.state.groups[fx.chat].economyV5 = {
    version: 2, maxSupply: 1_000_000,
    users: { [fx.pn]: structuredClone(mirrored), [fx.lid]: structuredClone(mirrored) },
    shop: {}
  };
  await fx.registry.resolve('saldo').execute(fx.ctx());
  const stored = fx.state.groups[fx.chat].economyV5.users[fx.pn];
  assert.equal(stored.wallet, 500);
  assert.equal(stored.bank, 100);
  assert.equal(Object.keys(fx.state.groups[fx.chat].economyV5.users).length, 1);
});

test('saldo antigo é importado somente uma vez quando a economia atual está vazia', async () => {
  const fx = fixture();
  await setup(fx);
  fx.state.users[fx.pn] = { carteira: 800, saldo: 200 };
  await fx.registry.resolve('saldo').execute(fx.ctx());
  await fx.registry.resolve('saldo').execute(fx.ctx());
  const stored = fx.state.groups[fx.chat].economyV5.users[fx.pn];
  assert.equal(stored.wallet, 800);
  assert.equal(stored.bank, 200);
  assert.equal(fx.state.global.economyV830LegacyImports[fx.pn].wallet, 800);
});

test('materiais de craft podem ser comprados com carteira e banco', async () => {
  const fx = fixture();
  await setup(fx);
  fx.state.groups[fx.chat].economyV5 = {
    version: 3, maxSupply: 1_000_000,
    users: { [fx.pn]: account(100, 1_000) },
    shop: {}
  };
  await fx.registry.resolve('comprarmaterial').execute(fx.ctx({ args: ['pedra', '2'] }));
  const stored = fx.state.groups[fx.chat].economyV5.users[fx.pn];
  assert.equal(stored.wallet, 0);
  assert.equal(stored.bank, 860);
  assert.equal(stored.materials.pedra, 2);
  assert.match(fx.sent.at(-1).text, /2x Pedra/);
});

test('comando comprar e loja aceitam materiais de craft diretamente', async () => {
  const fx = fixture();
  await setup(fx);
  fx.state.groups[fx.chat].economyV5 = {
    version: 3, maxSupply: 1_000_000,
    users: { [fx.pn]: account(50, 2_000) },
    shop: {}
  };
  await fx.registry.resolve('comprar').execute(fx.ctx({ args: ['ferro', '2'] }));
  const stored = fx.state.groups[fx.chat].economyV5.users[fx.pn];
  assert.equal(stored.materials.ferro, 2);
  assert.equal(stored.wallet, 0);
  assert.equal(stored.bank, 650);
  await fx.registry.resolve('loja').execute(fx.ctx({ args: ['materiais'] }));
  assert.match(fx.sent.at(-1).text, /LOJA DE MATERIAIS/);
  assert.match(fx.sent.at(-1).text, /comprar pedra 2/);
});

test('economia expandida registra comandos financeiros, empresas e missões', async () => {
  const fx = fixture();
  await setup(fx);
  for (const name of [
    'patrimonio', 'investir', 'investimentos', 'resgatar', 'empresas', 'abrirempresa',
    'empresa', 'coletarempresa', 'melhorarempresa', 'missoes', 'coletarmissao',
    'raspadinha', 'caixamisteriosa', 'rankpatrimonio', 'economiastatus'
  ]) assert.ok(fx.registry.resolve(name), `comando ausente: ${name}`);
});

test('Raspberry ARM32 de 1 GB usa perfil leve e evita swap', () => {
  const limits = recommendedRuntimeLimits({ arch: 'armv7', cpuCount: 4, totalMemoryMB: 920 });
  assert.equal(limits.cacheProfile, 'lean');
  assert.equal(limits.commandConcurrency, 3);
  assert.equal(limits.metadataMaxItems, 450);
  assert.equal(limits.messageCacheMaxItems, 6_000);
  assert.equal(limits.outgoingImageCacheBytes, 20 * 1024 * 1024);
  assert.equal(limits.maxBotMemoryMB, 420);
  assert.ok(limits.maxBotMemoryMB + limits.maxPanelMemoryMB < 920);
});

test('caches LRU respeitam limites e podem ser reduzidos sob pressão', () => {
  const text = new TtlCache(60_000, 10);
  for (let index = 0; index < 20; index += 1) text.set(String(index), index);
  assert.equal(text.status().items, 10);
  assert.equal(text.trim(0.5), 5);
  assert.equal(text.status().items, 5);

  const buffers = new BufferCache({ maxBytes: 1024, ttlMs: 60_000 });
  buffers.set('a', Buffer.alloc(600));
  buffers.set('b', Buffer.alloc(600));
  assert.ok(buffers.status().bytes <= 1024);
  buffers.trim(0.25);
  assert.ok(buffers.status().bytes <= 256);
});
