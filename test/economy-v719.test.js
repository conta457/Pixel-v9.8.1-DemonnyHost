import assert from 'node:assert/strict';
import test from 'node:test';
import setupEconomy from '../src/cogs/economy-v5.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { isVipSubscriptionActive } from '../src/lib/vip-subscriptions.js';

async function fixture({ wallet = 0, bank = 0 } = {}) {
  const sender = '5581999999999@s.whatsapp.net';
  const chat = '120363000000000000@g.us';
  const state = {
    global: {},
    groups: {
      [chat]: {
        economyV5: {
          version: 1,
          maxSupply: 1_000_000,
          users: {
            [sender]: {
              wallet,
              bank,
              inventory: {},
              cooldowns: {},
              earned: 0,
              spent: 0
            }
          },
          shop: {}
        }
      }
    }
  };
  const store = {
    getGroup(id) { return state.groups[id] || {}; },
    async update(mutator) { return mutator(state); },
    async updateGroup(id, patch) { state.groups[id] = { ...(state.groups[id] || {}), ...patch }; }
  };
  const registry = new CommandRegistry();
  await setupEconomy({ registry });
  const sent = [];
  const base = {
    store,
    registry,
    sender,
    senderAliases: [sender, '81999999999@s.whatsapp.net'],
    chat,
    pushName: 'Teste',
    args: [],
    config: { prefix: '!', timezone: 'America/Recife' },
    reply: async (text) => { sent.push({ text }); },
    send: async (content) => { sent.push(content); }
  };
  return { sender, chat, state, store, registry, sent, ctx: (patch = {}) => ({ ...base, ...patch }) };
}

test('colher dá poucas pétalas e cria cooldown de exatamente dois minutos', async () => {
  const fx = await fixture();
  const before = Date.now();
  await fx.registry.resolve('colher').execute(fx.ctx());
  const account = fx.state.groups[fx.chat].economyV5.users[fx.sender];
  assert.ok(account.wallet >= 8 && account.wallet <= 20);
  assert.ok(account.cooldowns.colher >= before + 119_000);
  assert.ok(account.cooldowns.colher <= before + 121_000);
  await assert.rejects(() => fx.registry.resolve('colher').execute(fx.ctx()), /2 minuto|florescem/i);
});

test('loja nova inclui carros e permite comprar, equipar e listar garagem', async () => {
  const fx = await fixture({ wallet: 200_000 });
  await fx.registry.resolve('comprar').execute(fx.ctx({ args: ['carro_esportivo'] }));
  const account = fx.state.groups[fx.chat].economyV5.users[fx.sender];
  assert.equal(account.inventory.carro_esportivo, 1);
  assert.equal(account.activeVehicle, 'carro_esportivo');
  assert.equal(account.wallet, 80_000);
  await fx.registry.resolve('garagem').execute(fx.ctx());
  assert.match(fx.sent.at(-1).text, /Aiko GT/);
  assert.match(fx.sent.at(-1).text, /EM USO/);
});

test('VIP é comprado automaticamente por 200 mil pétalas usando carteira e banco', async () => {
  const fx = await fixture({ wallet: 125_000, bank: 100_000 });
  await fx.registry.resolve('comprarvip').execute(fx.ctx({ args: ['confirmar'] }));
  const account = fx.state.groups[fx.chat].economyV5.users[fx.sender];
  assert.equal(account.wallet, 0);
  assert.equal(account.bank, 25_000);
  assert.equal(account.spent, 200_000);
  assert.ok(isVipSubscriptionActive(fx.state.global, [fx.sender]));
  assert.match(fx.sent.at(-1).text, /VIP ATIVADO/);
});

test('comandos econômicos novos ficam registrados', async () => {
  const fx = await fixture();
  for (const name of ['colher', 'bico', 'lojacarros', 'garagem', 'equiparcar', 'corrida', 'vender', 'extrato', 'lojavip', 'comprarvip']) {
    assert.ok(fx.registry.resolve(name), `comando ausente: ${name}`);
  }
});
