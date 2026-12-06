import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerCore } from '../src/commands/core.js';
import {
  findRegisteredUser,
  registerUserInState,
  registeredUserCount
} from '../src/lib/user-registration.js';

function memoryStore(initial) {
  const state = structuredClone(initial);
  return {
    state,
    getGlobal: () => state.global,
    snapshot: () => structuredClone(state),
    update: async (mutator) => mutator(state),
    getGroup: (jid) => state.groups?.[jid] || {},
    getUser: () => ({})
  };
}

test('registro une PN e LID sem criar usuários duplicados', () => {
  const global = {};
  const pn = '558199434137@s.whatsapp.net';
  const lid = '123456789012345@lid';

  const first = registerUserInState(global, [lid, pn], { name: 'Drux', device: 'android' });
  const second = registerUserInState(global, [lid], { name: 'Drux', device: 'android' });

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(registeredUserCount(global), 1);
  assert.equal(findRegisteredUser(global, [pn])?.id, first.record.id);
  assert.equal(findRegisteredUser(global, [lid])?.id, first.record.id);
});

test('!rg preserva integralmente o contrato do grupo', async () => {
  const group = '120363000000000000@g.us';
  const contract = {
    active: true,
    startedAt: '2026-07-01T00:00:00.000Z',
    expiresAt: '2026-08-01T00:00:00.000Z',
    customer: 'Cliente teste'
  };
  const store = memoryStore({ global: {}, groups: { [group]: { contract, welcome: true } } });
  const registry = new CommandRegistry();
  registerCore(registry, {});
  const sent = [];

  await registry.resolve('rg').execute({
    config: { name: 'Aiko', version: '8.1.0', prefix: '!', owners: [], timezone: 'America/Recife' },
    store,
    registry,
    message: { pushName: 'Drux' },
    sender: '123456789012345@lid',
    senderAliases: ['123456789012345@lid', '558199434137@s.whatsapp.net'],
    aiSenderName: '',
    device: 'android',
    isGroup: true,
    chat: group,
    send: async (content) => { sent.push(content); return content; }
  });

  assert.deepEqual(store.state.groups[group].contract, contract);
  assert.equal(registeredUserCount(store.state.global), 1);
  assert.match(sent[0].text, /contrato do grupo não foi alterado/i);
  assert.ok(sent[0].nativeFlow.some((button) => button.id === '!menu'));
});
