import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  canProcessGroupMessage,
  contractRequired,
  contractStatus,
  isContractActive
} from '../src/services/contracts.js';

const config = {
  contracts: {
    ownerCommandsAllowedWhenExpired: ['contrato', 'statuscontrato']
  }
};

test('todo grupo sem contrato fica bloqueado por padrão', () => {
  assert.equal(contractRequired({}), true);
  assert.equal(contractRequired({ contractRequired: false }), true);
  assert.equal(isContractActive({}), false);
  assert.equal(contractStatus({}).required, true);
  assert.equal(canProcessGroupMessage({}, '', false, config), false);
  assert.equal(canProcessGroupMessage({}, 'menu', false, config), false);
  assert.equal(canProcessGroupMessage({}, 'menu', true, config), false);
});

test('somente o dono pode usar comandos de contrato em grupo inativo', () => {
  assert.equal(canProcessGroupMessage({}, 'contrato', false, config), false);
  assert.equal(canProcessGroupMessage({}, 'contrato', true, config), true);
  assert.equal(canProcessGroupMessage({}, 'ativarcontrato', true, config), true);
  assert.equal(canProcessGroupMessage({}, 'contratodias', true, config), true);
  assert.equal(canProcessGroupMessage({}, 'statuscontrato', true, config), true);
});

test('contrato ativo libera o grupo e contrato vencido bloqueia', () => {
  const active = { contract: { tipo: 'mensal', venceEm: new Date(Date.now() + 60_000).toISOString(), ativo: true } };
  const expired = { contract: { tipo: 'mensal', venceEm: new Date(Date.now() - 60_000).toISOString(), ativo: true } };
  const lifetime = { contract: { tipo: 'vitalicio', ativo: true } };

  assert.equal(canProcessGroupMessage(active, 'menu', false, config), true);
  assert.equal(canProcessGroupMessage(lifetime, 'menu', false, config), true);
  assert.equal(canProcessGroupMessage(expired, 'menu', false, config), false);
  assert.equal(canProcessGroupMessage(expired, 'contrato', true, config), true);
});


test('reentrada do bot não apaga um contrato já salvo', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = await fs.readFile(path.join(root, 'src', 'events', 'group-participants.js'), 'utf8');
  assert.match(source, /updateGroup\(groupJid, \{ contractRequired: true \}\)/);
  assert.doesNotMatch(source, /updateGroup\(groupJid, \{ contractRequired: true, contract: null \}\)/);
});
