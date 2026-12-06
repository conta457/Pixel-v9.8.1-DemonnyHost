import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { JsonStore } from '../src/lib/json-store.js';

function initialState() {
  return {
    groups: {
      'grupo@g.us': {
        contractRequired: true,
        contract: { active: true, expiresAt: '2030-01-01T00:00:00.000Z' },
        warnings: { '5511999999999': { count: 2, reason: 'teste' } },
        economyV5: {
          version: 3,
          currency: 'Pétalas',
          symbol: '🌸',
          maxSupply: 1_000_000,
          circulation: 150,
          shop: { cafe: { name: 'Café', price: 10 } },
          market: { nextId: 1, listings: {} },
          petalEvent: {},
          users: {
            'user@s.whatsapp.net': {
              wallet: 100,
              bank: 50,
              gold: 1,
              inventory: { cafe: 2 },
              materials: { pedra: 3, carvao: 0, ferro: 1, cristal: 0, diamante: 0 },
              cooldowns: {},
              earned: 200,
              spent: 50,
              xp: 9,
              level: 1,
              reputation: 0,
              activeVehicle: '',
              activePickaxe: '',
              investments: {},
              business: {},
              missions: {},
              stats: {},
              migrations: {}
            }
          }
        }
      }
    },
    users: {},
    global: {
      vipContracts: {
        'phone:5511999999999': {
          key: 'phone:5511999999999',
          jid: '5511999999999@s.whatsapp.net',
          phone: '5511999999999',
          active: true,
          lifetime: false,
          expiresAt: '2030-01-01T00:00:00.000Z'
        }
      }
    }
  };
}

async function workspace(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sakura-db-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const statePath = path.join(dir, 'state.json');
  await fs.writeFile(statePath, `${JSON.stringify(initialState())}\n`);
  return { dir, statePath };
}

test('migra economia, contratos, VIPs e advertências para SQLite WAL', async (t) => {
  const { dir, statePath } = await workspace(t);
  const store = new JsonStore(statePath, { flushDelayMs: 50 });
  await store.load();

  const status = store.databaseStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.mode, 'sqlite-wal');
  assert.equal(status.contracts, 1);
  assert.equal(status.vipContracts, 1);
  assert.equal(status.warnings, 1);
  assert.equal(status.economyGroups, 1);
  assert.equal(status.economyAccounts, 1);
  assert.equal(store.databaseIntegrityCheck().ok, true);
  assert.equal(await fs.stat(path.join(dir, 'sakura.db')).then(() => true), true);
  await store.close();
});

test('SQLite é a fonte de verdade e o JSON permanece como snapshot compatível', async (t) => {
  const { statePath } = await workspace(t);
  const first = new JsonStore(statePath, { flushDelayMs: 50 });
  await first.load();
  await first.updateGroupAtomic('grupo@g.us', (group) => {
    group.contract.active = false;
    group.warnings['5511999999999'].count = 3;
    const account = group.economyV5.users['user@s.whatsapp.net'];
    account.wallet = 777;
    account.materials.ferro = 8;
  }, { immediate: true });
  await first.updateGlobalAtomic((global) => {
    global.vipContracts['phone:5511999999999'].active = false;
  }, { immediate: true });
  await first.close();

  const stale = initialState();
  stale.groups['grupo@g.us'].economyV5.users['user@s.whatsapp.net'].wallet = 1;
  stale.groups['grupo@g.us'].warnings['5511999999999'].count = 0;
  stale.global.vipContracts['phone:5511999999999'].active = true;
  await fs.writeFile(statePath, `${JSON.stringify(stale)}\n`);

  const second = new JsonStore(statePath, { flushDelayMs: 50 });
  await second.load();
  const group = second.getGroup('grupo@g.us');
  assert.equal(group.economyV5.users['user@s.whatsapp.net'].wallet, 777);
  assert.equal(group.economyV5.users['user@s.whatsapp.net'].materials.ferro, 8);
  assert.equal(group.warnings['5511999999999'].count, 3);
  assert.equal(group.contract.active, false);
  assert.equal(second.getGlobal().vipContracts['phone:5511999999999'].active, false);
  await second.close();
});

test('backup SQLite é íntegro e reconstrução preserva os dados críticos', async (t) => {
  const { dir, statePath } = await workspace(t);
  const store = new JsonStore(statePath, { flushDelayMs: 50 });
  await store.load();
  const rebuilt = store.rebuildCriticalDatabase();
  assert.equal(rebuilt.economyAccounts, 1);
  const backup = path.join(dir, 'backup.sqlite');
  assert.equal(store.backupDatabase(backup), backup);
  assert.ok((await fs.stat(backup)).size > 0);
  assert.equal(store.databaseIntegrityCheck().ok, true);
  await store.close();
});

test('atualizador preserva o SQLite com backup consistente e permite reset de sessão', async () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const updater = await fs.readFile(path.join(root, 'scripts', 'install', 'update-complete.sh'), 'utf8');
  assert.match(updater, /--reset-session/);
  assert.match(updater, /backup-sqlite\.mjs/);
  assert.match(updater, /npm run db:migrate/);
  assert.match(updater, /npm run db:check/);
  assert.match(updater, /--exclude='sakura\.db'/);
  assert.match(updater, /rm -rf "\$CANDIDATE\/sessions"/);
});

test('pacote distribuído não contém credencial de sessão, chave real ou senha fixa do painel', async (t) => {
  if (!process.env.SAKURA_DISTRIBUTION_ROOT) {
    t.skip('auditoria de distribuição ignorada na instalação ativa; informe SAKURA_DISTRIBUTION_ROOT');
    return;
  }
  const root = path.resolve(process.env.SAKURA_DISTRIBUTION_ROOT);
  const sessionFiles = await fs.readdir(path.join(root, 'sessions'));
  assert.deepEqual(sessionFiles.sort(), ['.gitkeep']);
  const groqPath = await fs.stat(path.join(root, 'config', 'groq-keys.json')).then(() => path.join(root, 'config', 'groq-keys.json')).catch(() => path.join(root, 'config', 'groq-keys.example.json'));
  const groq = JSON.parse(await fs.readFile(groqPath, 'utf8'));
  assert.deepEqual(groq.keys, ['COLOQUE_SUA_CHAVE_AQUI']);
  await assert.rejects(fs.stat(path.join(root, 'config', 'panel.json')));
  await assert.rejects(fs.stat(path.join(root, 'data', 'panel-first-access.txt')));
  await assert.rejects(fs.stat(path.join(root, 'data', 'state.json')));
  await assert.rejects(fs.stat(path.join(root, 'data', 'sakura.db')));
});
