import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSyncCompat } from './sqlite-compat.js';

const SCHEMA_VERSION = 1;
const MATERIAL_KEYS = Object.freeze(['pedra', 'carvao', 'ferro', 'cristal', 'diamante']);

function nowIso() {
  return new Date().toISOString();
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function stableJson(value) {
  return JSON.stringify(stableValue(value ?? null));
}

function hash(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : stableJson(value)).digest('hex');
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return structuredClone(fallback);
  try {
    const parsed = JSON.parse(value);
    return parsed ?? structuredClone(fallback);
  } catch {
    return structuredClone(fallback);
  }
}

function integer(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : 0;
}

function booleanInteger(value) {
  return value === true ? 1 : 0;
}

function without(object, keys) {
  const ignored = new Set(keys);
  return Object.fromEntries(Object.entries(isObject(object) ? object : {}).filter(([key]) => !ignored.has(key)));
}

function ensureState(state) {
  state.groups = isObject(state.groups) ? state.groups : {};
  state.users = isObject(state.users) ? state.users : {};
  state.global = isObject(state.global) ? state.global : {};
  return state;
}

function transaction(database, action) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

/**
 * Banco híbrido da Aiko.
 *
 * O state.json continua existindo como snapshot humano/rollback, enquanto os
 * dados mais sensíveis a concorrência e corrupção passam a ser confirmados em
 * SQLite antes do comando responder:
 * - economia e inventários;
 * - contratos de grupos;
 * - VIPs;
 * - advertências.
 */
export class CriticalDatabase {
  #file;
  #db;
  #opened = false;

  constructor(file) {
    this.#file = path.resolve(file);
  }

  get file() { return this.#file; }
  get enabled() { return this.#opened && Boolean(this.#db); }

  open() {
    if (this.enabled) return this;
    fs.mkdirSync(path.dirname(this.#file), { recursive: true });
    try {
      this.#db = new DatabaseSyncCompat(this.#file);
      this.#configure();
      this.#createSchema();
      const integrity = this.integrityCheck();
      if (!integrity.ok) throw new Error(`Falha de integridade SQLite: ${integrity.message}`);
    } catch (error) {
      try { this.#db?.close(); } catch {}
      this.#db = null;
      if (fs.existsSync(this.#file)) {
        const corrupt = `${this.#file}.corrompido-${Date.now()}`;
        try { fs.renameSync(this.#file, corrupt); } catch {}
        try { fs.rmSync(`${this.#file}-wal`, { force: true }); } catch {}
        try { fs.rmSync(`${this.#file}-shm`, { force: true }); } catch {}
      }
      this.#db = new DatabaseSyncCompat(this.#file);
      this.#configure();
      this.#createSchema();
      this.setMeta('recovered_from_error', String(error?.message || error));
      this.setMeta('recovered_at', nowIso());
    }
    this.#opened = true;
    return this;
  }

  #configure() {
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -8192;
      PRAGMA wal_autocheckpoint = 500;
    `);
  }

  #createSchema() {
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS contracts (
        group_jid TEXT PRIMARY KEY,
        required INTEGER NOT NULL DEFAULT 0,
        contract_json TEXT,
        expired_notice_at TEXT,
        row_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS vip_contracts (
        contract_key TEXT PRIMARY KEY,
        jid TEXT,
        phone TEXT,
        expires_at TEXT,
        lifetime INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        row_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_vip_jid ON vip_contracts(jid);
      CREATE INDEX IF NOT EXISTS idx_vip_phone ON vip_contracts(phone);
      CREATE INDEX IF NOT EXISTS idx_vip_expiration ON vip_contracts(expires_at);

      CREATE TABLE IF NOT EXISTS warnings (
        group_jid TEXT NOT NULL,
        user_key TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        row_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (group_jid, user_key)
      );

      CREATE INDEX IF NOT EXISTS idx_warnings_group ON warnings(group_jid);

      CREATE TABLE IF NOT EXISTS economy_groups (
        group_jid TEXT PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 0,
        currency TEXT,
        symbol TEXT,
        max_supply INTEGER NOT NULL DEFAULT 0,
        circulation INTEGER NOT NULL DEFAULT 0,
        shop_json TEXT NOT NULL,
        market_json TEXT NOT NULL,
        petal_event_json TEXT NOT NULL,
        extras_json TEXT NOT NULL,
        row_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS economy_accounts (
        group_jid TEXT NOT NULL,
        user_jid TEXT NOT NULL,
        wallet INTEGER NOT NULL DEFAULT 0,
        bank INTEGER NOT NULL DEFAULT 0,
        gold INTEGER NOT NULL DEFAULT 0,
        earned INTEGER NOT NULL DEFAULT 0,
        spent INTEGER NOT NULL DEFAULT 0,
        xp INTEGER NOT NULL DEFAULT 0,
        level INTEGER NOT NULL DEFAULT 1,
        reputation INTEGER NOT NULL DEFAULT 0,
        inventory_json TEXT NOT NULL,
        materials_json TEXT NOT NULL,
        cooldowns_json TEXT NOT NULL,
        profile_json TEXT NOT NULL,
        row_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (group_jid, user_jid),
        FOREIGN KEY (group_jid) REFERENCES economy_groups(group_jid) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_economy_wallet ON economy_accounts(group_jid, wallet DESC);
      CREATE INDEX IF NOT EXISTS idx_economy_total ON economy_accounts(group_jid, bank DESC, wallet DESC);

      CREATE TABLE IF NOT EXISTS economy_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tx_key TEXT UNIQUE,
        group_jid TEXT NOT NULL,
        user_jid TEXT,
        type TEXT NOT NULL,
        amount INTEGER NOT NULL DEFAULT 0,
        balance_before INTEGER,
        balance_after INTEGER,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_transactions_group_date ON economy_transactions(group_jid, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON economy_transactions(user_jid, created_at DESC);
    `);
    this.setMeta('schema_version', String(SCHEMA_VERSION));
  }

  getMeta(key) {
    this.open();
    return this.#db.prepare('SELECT value FROM meta WHERE key = ?').get(String(key))?.value ?? null;
  }

  setMeta(key, value) {
    this.#db.prepare(`
      INSERT INTO meta(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(String(key), String(value));
  }

  initializeFromState(state) {
    this.open();
    const imported = this.getMeta('critical_import_complete') === '1';
    const rowCount = Number(this.#db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM contracts) +
        (SELECT COUNT(*) FROM vip_contracts) +
        (SELECT COUNT(*) FROM warnings) +
        (SELECT COUNT(*) FROM economy_groups) +
        (SELECT COUNT(*) FROM economy_accounts) AS total
    `).get()?.total || 0);

    if (!imported || rowCount === 0) {
      this.rebuildFromState(state);
      return { imported: true, hydrated: false, ...this.status() };
    }

    this.hydrateState(state);
    return { imported: false, hydrated: true, ...this.status() };
  }

  rebuildFromState(state) {
    this.open();
    transaction(this.#db, () => {
      this.#db.exec(`
        DELETE FROM economy_accounts;
        DELETE FROM economy_groups;
        DELETE FROM warnings;
        DELETE FROM contracts;
        DELETE FROM vip_contracts;
      `);
      this.#syncContracts(state, null, true);
      this.#syncWarnings(state, null, true);
      this.#syncEconomy(state, null, true);
      this.#syncVip(state, true);
      this.setMeta('critical_import_complete', '1');
      this.setMeta('critical_imported_at', nowIso());
      this.setMeta('last_sync_at', nowIso());
    });
    return this.status();
  }

  hydrateState(rawState) {
    this.open();
    const state = ensureState(rawState);

    // O banco é a fonte de verdade destes recortes. Remover primeiro evita que
    // dados apagados no SQLite reapareçam por causa de um snapshot JSON antigo.
    for (const group of Object.values(state.groups)) {
      if (!isObject(group)) continue;
      delete group.contractRequired;
      delete group.contract;
      delete group.contractExpiredNoticeAt;
      delete group.warnings;
      delete group.economyV5;
    }

    for (const row of this.#db.prepare('SELECT * FROM contracts').all()) {
      const group = state.groups[row.group_jid] ||= {};
      group.contractRequired = row.required === 1;
      group.contract = parseJson(row.contract_json, null);
      if (row.expired_notice_at) group.contractExpiredNoticeAt = row.expired_notice_at;
      else delete group.contractExpiredNoticeAt;
    }

    const warningsByGroup = new Map();
    for (const row of this.#db.prepare('SELECT * FROM warnings ORDER BY group_jid, user_key').all()) {
      const warnings = warningsByGroup.get(row.group_jid) || {};
      warnings[row.user_key] = parseJson(row.payload_json, { count: row.count });
      warningsByGroup.set(row.group_jid, warnings);
    }
    for (const [groupJid, warnings] of warningsByGroup) {
      const group = state.groups[groupJid] ||= {};
      group.warnings = warnings;
    }

    const accountsByGroup = new Map();
    for (const row of this.#db.prepare('SELECT * FROM economy_accounts ORDER BY group_jid, user_jid').all()) {
      const accounts = accountsByGroup.get(row.group_jid) || {};
      const profile = parseJson(row.profile_json, {});
      accounts[row.user_jid] = {
        ...profile,
        wallet: integer(row.wallet),
        bank: integer(row.bank),
        gold: integer(row.gold),
        earned: integer(row.earned),
        spent: integer(row.spent),
        xp: integer(row.xp),
        level: Math.max(1, integer(row.level)),
        reputation: integer(row.reputation),
        inventory: parseJson(row.inventory_json, {}),
        materials: parseJson(row.materials_json, Object.fromEntries(MATERIAL_KEYS.map((key) => [key, 0]))),
        cooldowns: parseJson(row.cooldowns_json, {})
      };
      accountsByGroup.set(row.group_jid, accounts);
    }

    for (const row of this.#db.prepare('SELECT * FROM economy_groups').all()) {
      const group = state.groups[row.group_jid] ||= {};
      group.economyV5 = {
        ...parseJson(row.extras_json, {}),
        version: integer(row.version),
        currency: row.currency || 'Pétalas',
        symbol: row.symbol || '₱',
        maxSupply: integer(row.max_supply),
        circulation: integer(row.circulation),
        users: accountsByGroup.get(row.group_jid) || {},
        shop: parseJson(row.shop_json, {}),
        market: parseJson(row.market_json, { nextId: 1, listings: {} }),
        petalEvent: parseJson(row.petal_event_json, {})
      };
    }

    const vipContracts = {};
    for (const row of this.#db.prepare('SELECT * FROM vip_contracts ORDER BY contract_key').all()) {
      vipContracts[row.contract_key] = parseJson(row.payload_json, {
        key: row.contract_key,
        jid: row.jid,
        phone: row.phone,
        expiresAt: row.expires_at,
        lifetime: row.lifetime === 1,
        active: row.active === 1
      });
    }
    state.global.vipContracts = vipContracts;
    this.setMeta('last_hydrated_at', nowIso());
    return state;
  }

  syncAll(state) {
    this.open();
    transaction(this.#db, () => {
      this.#syncContracts(state);
      this.#syncWarnings(state);
      this.#syncEconomy(state);
      this.#syncVip(state);
      this.setMeta('last_sync_at', nowIso());
    });
  }

  syncGroup(state, groupJid) {
    this.open();
    transaction(this.#db, () => {
      this.#syncContracts(state, groupJid);
      this.#syncWarnings(state, groupJid);
      this.#syncEconomy(state, groupJid);
      this.setMeta('last_sync_at', nowIso());
    });
  }

  syncGlobal(state) {
    this.open();
    transaction(this.#db, () => {
      this.#syncVip(state);
      this.setMeta('last_sync_at', nowIso());
    });
  }

  #syncContracts(rawState, onlyGroup = null, force = false) {
    const state = ensureState(rawState);
    const desired = new Map();
    for (const [groupJid, group] of Object.entries(state.groups)) {
      if (onlyGroup && groupJid !== onlyGroup) continue;
      const hasContractData = group?.contractRequired !== undefined || group?.contract || group?.contractExpiredNoticeAt;
      if (!hasContractData) continue;
      const payload = {
        required: group.contractRequired === true,
        contract: group.contract ?? null,
        expiredNoticeAt: group.contractExpiredNoticeAt || null
      };
      desired.set(groupJid, { payload, rowHash: hash(payload) });
    }

    const existingRows = onlyGroup
      ? this.#db.prepare('SELECT group_jid, row_hash FROM contracts WHERE group_jid = ?').all(onlyGroup)
      : this.#db.prepare('SELECT group_jid, row_hash FROM contracts').all();
    const existing = new Map(existingRows.map((row) => [row.group_jid, row.row_hash]));
    const upsert = this.#db.prepare(`
      INSERT INTO contracts(group_jid, required, contract_json, expired_notice_at, row_hash, updated_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(group_jid) DO UPDATE SET
        required = excluded.required,
        contract_json = excluded.contract_json,
        expired_notice_at = excluded.expired_notice_at,
        row_hash = excluded.row_hash,
        updated_at = excluded.updated_at
    `);
    const timestamp = nowIso();
    for (const [groupJid, row] of desired) {
      if (!force && existing.get(groupJid) === row.rowHash) continue;
      upsert.run(groupJid, booleanInteger(row.payload.required), stableJson(row.payload.contract), row.payload.expiredNoticeAt, row.rowHash, timestamp);
    }
    const remove = this.#db.prepare('DELETE FROM contracts WHERE group_jid = ?');
    for (const groupJid of existing.keys()) if (!desired.has(groupJid)) remove.run(groupJid);
  }

  #syncWarnings(rawState, onlyGroup = null, force = false) {
    const state = ensureState(rawState);
    const desired = new Map();
    for (const [groupJid, group] of Object.entries(state.groups)) {
      if (onlyGroup && groupJid !== onlyGroup) continue;
      const warnings = isObject(group?.warnings) ? group.warnings : {};
      for (const [userKey, payloadValue] of Object.entries(warnings)) {
        const payload = isObject(payloadValue) ? payloadValue : { count: integer(payloadValue) };
        const composite = `${groupJid}\u0000${userKey}`;
        desired.set(composite, { groupJid, userKey, payload, rowHash: hash(payload) });
      }
    }
    const existingRows = onlyGroup
      ? this.#db.prepare('SELECT group_jid, user_key, row_hash FROM warnings WHERE group_jid = ?').all(onlyGroup)
      : this.#db.prepare('SELECT group_jid, user_key, row_hash FROM warnings').all();
    const existing = new Map(existingRows.map((row) => [`${row.group_jid}\u0000${row.user_key}`, row.row_hash]));
    const upsert = this.#db.prepare(`
      INSERT INTO warnings(group_jid, user_key, count, payload_json, row_hash, updated_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(group_jid, user_key) DO UPDATE SET
        count = excluded.count,
        payload_json = excluded.payload_json,
        row_hash = excluded.row_hash,
        updated_at = excluded.updated_at
    `);
    const timestamp = nowIso();
    for (const [composite, row] of desired) {
      if (!force && existing.get(composite) === row.rowHash) continue;
      upsert.run(row.groupJid, row.userKey, integer(row.payload.count), stableJson(row.payload), row.rowHash, timestamp);
    }
    const remove = this.#db.prepare('DELETE FROM warnings WHERE group_jid = ? AND user_key = ?');
    for (const composite of existing.keys()) {
      if (desired.has(composite)) continue;
      const [groupJid, userKey] = composite.split('\u0000');
      remove.run(groupJid, userKey);
    }
  }

  #syncEconomy(rawState, onlyGroup = null, force = false) {
    const state = ensureState(rawState);
    const desiredGroups = new Map();
    const desiredAccounts = new Map();

    for (const [groupJid, group] of Object.entries(state.groups)) {
      if (onlyGroup && groupJid !== onlyGroup) continue;
      if (!isObject(group?.economyV5)) continue;
      const economy = group.economyV5;
      const extras = without(economy, ['version', 'currency', 'symbol', 'maxSupply', 'circulation', 'users', 'shop', 'market', 'petalEvent']);
      const groupPayload = {
        version: integer(economy.version),
        currency: String(economy.currency || 'Pétalas'),
        symbol: String(economy.symbol || '₱'),
        maxSupply: integer(economy.maxSupply),
        circulation: integer(economy.circulation),
        shop: isObject(economy.shop) ? economy.shop : {},
        market: isObject(economy.market) ? economy.market : { nextId: 1, listings: {} },
        petalEvent: isObject(economy.petalEvent) ? economy.petalEvent : {},
        extras
      };
      desiredGroups.set(groupJid, { payload: groupPayload, rowHash: hash(groupPayload) });

      const users = isObject(economy.users) ? economy.users : {};
      for (const [userJid, rawAccount] of Object.entries(users)) {
        const account = isObject(rawAccount) ? rawAccount : {};
        const profile = without(account, [
          'wallet', 'bank', 'gold', 'earned', 'spent', 'xp', 'level', 'reputation',
          'inventory', 'materials', 'cooldowns'
        ]);
        const accountPayload = {
          wallet: integer(account.wallet),
          bank: integer(account.bank),
          gold: integer(account.gold),
          earned: integer(account.earned),
          spent: integer(account.spent),
          xp: integer(account.xp),
          level: Math.max(1, integer(account.level || 1)),
          reputation: integer(account.reputation),
          inventory: isObject(account.inventory) ? account.inventory : {},
          materials: isObject(account.materials) ? account.materials : Object.fromEntries(MATERIAL_KEYS.map((key) => [key, 0])),
          cooldowns: isObject(account.cooldowns) ? account.cooldowns : {},
          profile
        };
        const composite = `${groupJid}\u0000${userJid}`;
        desiredAccounts.set(composite, { groupJid, userJid, payload: accountPayload, rowHash: hash(accountPayload) });
      }
    }

    const existingGroupRows = onlyGroup
      ? this.#db.prepare('SELECT group_jid, row_hash FROM economy_groups WHERE group_jid = ?').all(onlyGroup)
      : this.#db.prepare('SELECT group_jid, row_hash FROM economy_groups').all();
    const existingGroups = new Map(existingGroupRows.map((row) => [row.group_jid, row.row_hash]));
    const upsertGroup = this.#db.prepare(`
      INSERT INTO economy_groups(
        group_jid, version, currency, symbol, max_supply, circulation,
        shop_json, market_json, petal_event_json, extras_json, row_hash, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(group_jid) DO UPDATE SET
        version = excluded.version,
        currency = excluded.currency,
        symbol = excluded.symbol,
        max_supply = excluded.max_supply,
        circulation = excluded.circulation,
        shop_json = excluded.shop_json,
        market_json = excluded.market_json,
        petal_event_json = excluded.petal_event_json,
        extras_json = excluded.extras_json,
        row_hash = excluded.row_hash,
        updated_at = excluded.updated_at
    `);
    const timestamp = nowIso();
    for (const [groupJid, row] of desiredGroups) {
      if (!force && existingGroups.get(groupJid) === row.rowHash) continue;
      const p = row.payload;
      upsertGroup.run(groupJid, p.version, p.currency, p.symbol, p.maxSupply, p.circulation,
        stableJson(p.shop), stableJson(p.market), stableJson(p.petalEvent), stableJson(p.extras), row.rowHash, timestamp);
    }

    const existingAccountRows = onlyGroup
      ? this.#db.prepare('SELECT group_jid, user_jid, row_hash FROM economy_accounts WHERE group_jid = ?').all(onlyGroup)
      : this.#db.prepare('SELECT group_jid, user_jid, row_hash FROM economy_accounts').all();
    const existingAccounts = new Map(existingAccountRows.map((row) => [`${row.group_jid}\u0000${row.user_jid}`, row.row_hash]));
    const upsertAccount = this.#db.prepare(`
      INSERT INTO economy_accounts(
        group_jid, user_jid, wallet, bank, gold, earned, spent, xp, level, reputation,
        inventory_json, materials_json, cooldowns_json, profile_json, row_hash, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(group_jid, user_jid) DO UPDATE SET
        wallet = excluded.wallet,
        bank = excluded.bank,
        gold = excluded.gold,
        earned = excluded.earned,
        spent = excluded.spent,
        xp = excluded.xp,
        level = excluded.level,
        reputation = excluded.reputation,
        inventory_json = excluded.inventory_json,
        materials_json = excluded.materials_json,
        cooldowns_json = excluded.cooldowns_json,
        profile_json = excluded.profile_json,
        row_hash = excluded.row_hash,
        updated_at = excluded.updated_at
    `);
    for (const [composite, row] of desiredAccounts) {
      if (!force && existingAccounts.get(composite) === row.rowHash) continue;
      const p = row.payload;
      upsertAccount.run(row.groupJid, row.userJid, p.wallet, p.bank, p.gold, p.earned, p.spent, p.xp, p.level, p.reputation,
        stableJson(p.inventory), stableJson(p.materials), stableJson(p.cooldowns), stableJson(p.profile), row.rowHash, timestamp);
    }

    const removeAccount = this.#db.prepare('DELETE FROM economy_accounts WHERE group_jid = ? AND user_jid = ?');
    for (const composite of existingAccounts.keys()) {
      if (desiredAccounts.has(composite)) continue;
      const [groupJid, userJid] = composite.split('\u0000');
      removeAccount.run(groupJid, userJid);
    }
    const removeGroup = this.#db.prepare('DELETE FROM economy_groups WHERE group_jid = ?');
    for (const groupJid of existingGroups.keys()) if (!desiredGroups.has(groupJid)) removeGroup.run(groupJid);
  }

  #syncVip(rawState, force = false) {
    const state = ensureState(rawState);
    const contracts = isObject(state.global.vipContracts) ? state.global.vipContracts : {};
    const desired = new Map();
    for (const [contractKey, rawPayload] of Object.entries(contracts)) {
      const payload = isObject(rawPayload) ? rawPayload : {};
      desired.set(contractKey, { payload, rowHash: hash(payload) });
    }
    const existing = new Map(this.#db.prepare('SELECT contract_key, row_hash FROM vip_contracts').all().map((row) => [row.contract_key, row.row_hash]));
    const upsert = this.#db.prepare(`
      INSERT INTO vip_contracts(contract_key, jid, phone, expires_at, lifetime, active, payload_json, row_hash, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(contract_key) DO UPDATE SET
        jid = excluded.jid,
        phone = excluded.phone,
        expires_at = excluded.expires_at,
        lifetime = excluded.lifetime,
        active = excluded.active,
        payload_json = excluded.payload_json,
        row_hash = excluded.row_hash,
        updated_at = excluded.updated_at
    `);
    const timestamp = nowIso();
    for (const [contractKey, row] of desired) {
      if (!force && existing.get(contractKey) === row.rowHash) continue;
      const p = row.payload;
      upsert.run(contractKey, p.jid || null, p.phone || null, p.expiresAt || null,
        booleanInteger(p.lifetime), p.active === false ? 0 : 1, stableJson(p), row.rowHash, timestamp);
    }
    const remove = this.#db.prepare('DELETE FROM vip_contracts WHERE contract_key = ?');
    for (const contractKey of existing.keys()) if (!desired.has(contractKey)) remove.run(contractKey);
  }

  recordTransaction({ txKey = null, groupJid, userJid = null, type, amount = 0, balanceBefore = null, balanceAfter = null, metadata = {} }) {
    this.open();
    const statement = this.#db.prepare(`
      INSERT OR IGNORE INTO economy_transactions(
        tx_key, group_jid, user_jid, type, amount, balance_before, balance_after, metadata_json, created_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    return statement.run(txKey, String(groupJid), userJid ? String(userJid) : null, String(type), integer(amount),
      balanceBefore === null ? null : integer(balanceBefore), balanceAfter === null ? null : integer(balanceAfter),
      stableJson(metadata), nowIso());
  }

  integrityCheck() {
    if (!this.#db) return { ok: false, message: 'Banco não aberto.' };
    const rows = this.#db.prepare('PRAGMA integrity_check').all();
    const messages = rows.map((row) => String(Object.values(row)[0] || '')).filter(Boolean);
    return { ok: messages.length === 1 && messages[0].toLowerCase() === 'ok', message: messages.join('; ') || 'sem resposta' };
  }

  checkpoint({ truncate = false } = {}) {
    this.open();
    this.#db.exec(`PRAGMA wal_checkpoint(${truncate ? 'TRUNCATE' : 'PASSIVE'})`);
  }

  backup(destination) {
    this.open();
    const target = path.resolve(destination);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    this.checkpoint({ truncate: true });
    const temporary = `${target}.tmp-${process.pid}`;
    fs.copyFileSync(this.#file, temporary);
    fs.renameSync(temporary, target);
    return target;
  }

  status() {
    this.open();
    const counts = this.#db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM contracts) AS contracts,
        (SELECT COUNT(*) FROM vip_contracts) AS vipContracts,
        (SELECT COUNT(*) FROM warnings) AS warnings,
        (SELECT COUNT(*) FROM economy_groups) AS economyGroups,
        (SELECT COUNT(*) FROM economy_accounts) AS economyAccounts,
        (SELECT COUNT(*) FROM economy_transactions) AS transactions
    `).get();
    let sizeBytes = 0;
    try { sizeBytes += fs.statSync(this.#file).size; } catch {}
    try { sizeBytes += fs.statSync(`${this.#file}-wal`).size; } catch {}
    return {
      enabled: this.enabled,
      file: this.#file,
      schemaVersion: Number(this.getMeta('schema_version') || SCHEMA_VERSION),
      importedAt: this.getMeta('critical_imported_at'),
      lastSyncAt: this.getMeta('last_sync_at'),
      sizeBytes,
      ...Object.fromEntries(Object.entries(counts || {}).map(([key, value]) => [key, Number(value || 0)]))
    };
  }

  close() {
    if (!this.#db) return;
    try { this.checkpoint({ truncate: true }); } catch {}
    try { this.#db.close(); } catch {}
    this.#db = null;
    this.#opened = false;
  }
}
