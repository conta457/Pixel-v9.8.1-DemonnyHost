import fs from 'node:fs/promises';
import path from 'node:path';

import { CriticalDatabase } from './critical-database.js';

const EMPTY_STATE = Object.freeze({ groups: {}, users: {}, global: { startedAt: null } });

function mergeDefaults(value) {
  return {
    groups: value?.groups && typeof value.groups === 'object' ? value.groups : {},
    users: value?.users && typeof value.users === 'object' ? value.users : {},
    global: value?.global && typeof value.global === 'object' ? value.global : { startedAt: null }
  };
}

async function readJson(file) {
  return mergeDefaults(JSON.parse(await fs.readFile(file, 'utf8')));
}

/**
 * Store híbrido compatível com toda a API antiga do JsonStore.
 *
 * Fonte de verdade dos dados críticos:
 *   data/sakura.db (SQLite WAL)
 *
 * Snapshot legível e rollback:
 *   data/state.json + data/state.json.bak
 *
 * Dessa forma os comandos antigos continuam usando objetos em memória, porém
 * contratos, VIPs, advertências, economia, inventários e materiais são
 * confirmados em transação SQLite antes de o comando terminar. O JSON passa a
 * ser gravado em lote, reduzindo escrita no cartão SD.
 */
export class JsonStore {
  #file;
  #backupFile;
  #state = structuredClone(EMPTY_STATE);
  #queue = Promise.resolve();
  #writeQueue = Promise.resolve();
  #loaded = false;
  #dirty = false;
  #flushTimer = null;
  #flushDelayMs;
  #criticalDb;
  #databaseInit = null;

  constructor(file, {
    flushDelayMs = 5_000,
    criticalDbPath = null,
    criticalDbEnabled = true
  } = {}) {
    this.#file = file;
    this.#backupFile = `${file}.bak`;
    this.#flushDelayMs = Math.max(250, Math.min(30_000, Number(flushDelayMs) || 5_000));
    if (criticalDbEnabled !== false) {
      const databasePath = criticalDbPath || path.join(path.dirname(file), 'sakura.db');
      this.#criticalDb = new CriticalDatabase(databasePath);
    }
  }

  async load() {
    if (this.#loaded) return this.#state;
    await fs.mkdir(path.dirname(this.#file), { recursive: true });
    try {
      this.#state = await readJson(this.#file);
    } catch (error) {
      if (error.code === 'ENOENT') {
        await this.#writeState(this.#state, false);
      } else {
        try {
          this.#state = await readJson(this.#backupFile);
          await fs.rename(this.#file, `${this.#file}.corrompido-${Date.now()}`).catch(() => {});
          await this.#writeState(this.#state, false);
        } catch {
          throw new Error(`Não foi possível ler ${this.#file} nem o backup: ${error.message}`, { cause: error });
        }
      }
    }

    if (this.#criticalDb) {
      this.#databaseInit = this.#criticalDb.initializeFromState(this.#state);
      this.#state = mergeDefaults(this.#state);
    }

    this.#loaded = true;
    return this.#state;
  }

  snapshot() { return structuredClone(this.#state); }
  getGroup(jid) { return this.#state.groups[jid] ?? {}; }
  getUser(jid) { return this.#state.users[jid] ?? {}; }

  // Referência somente para leitura; evita clonar todo o state em cada mensagem.
  getGlobal() { return this.#state.global ?? {}; }

  async update(mutator) {
    const task = this.#queue.catch(() => {}).then(async () => {
      const draft = structuredClone(this.#state);
      const result = await mutator(draft);
      const next = mergeDefaults(draft);
      this.#criticalDb?.syncAll(next);
      this.#state = next;
      this.#dirty = true;
      this.#scheduleFlush();
      return result;
    });
    this.#queue = task.catch(() => {});
    return task;
  }

  async updateAtomic(mutator, { immediate = false, critical = true } = {}) {
    const task = this.#queue.catch(() => {}).then(async () => {
      const result = await mutator(this.#state);
      this.#state = mergeDefaults(this.#state);
      if (critical) this.#criticalDb?.syncAll(this.#state);
      this.#dirty = true;
      if (immediate && !this.#criticalDb) await this.#flushNow();
      else this.#scheduleFlush();
      return result;
    });
    this.#queue = task.catch(() => {});
    return task;
  }

  async updateGroupAtomic(jid, mutator, { immediate = false } = {}) {
    const task = this.#queue.catch(() => {}).then(async () => {
      const current = structuredClone(this.#state.groups[jid] || {});
      const result = await mutator(current);
      const previous = this.#state.groups[jid];
      this.#state.groups[jid] = current;
      try {
        this.#criticalDb?.syncGroup(this.#state, jid);
      } catch (error) {
        if (previous === undefined) delete this.#state.groups[jid];
        else this.#state.groups[jid] = previous;
        throw error;
      }
      this.#dirty = true;
      if (immediate && !this.#criticalDb) await this.#flushNow();
      else this.#scheduleFlush();
      return result;
    });
    this.#queue = task.catch(() => {});
    return task;
  }

  async updateGlobalAtomic(mutator, { immediate = false } = {}) {
    const task = this.#queue.catch(() => {}).then(async () => {
      const current = structuredClone(this.#state.global || {});
      const result = await mutator(current);
      const previous = this.#state.global;
      this.#state.global = current;
      try {
        this.#criticalDb?.syncGlobal(this.#state);
      } catch (error) {
        this.#state.global = previous;
        throw error;
      }
      this.#dirty = true;
      if (immediate && !this.#criticalDb) await this.#flushNow();
      else this.#scheduleFlush();
      return result;
    });
    this.#queue = task.catch(() => {});
    return task;
  }

  updateGroup(jid, patch) {
    return this.updateGroupAtomic(jid, (current) => {
      Object.assign(current, patch);
      return current;
    });
  }

  updateUser(jid, patchOrMutator) {
    const task = this.#queue.catch(() => {}).then(async () => {
      const current = structuredClone(this.#state.users[jid] || {});
      const next = typeof patchOrMutator === 'function'
        ? (await patchOrMutator(current)) || current
        : { ...current, ...patchOrMutator };
      this.#state.users[jid] = next;
      this.#dirty = true;
      this.#scheduleFlush();
      return next;
    });
    this.#queue = task.catch(() => {});
    return task;
  }

  databaseStatus() {
    if (!this.#criticalDb) return { enabled: false, mode: 'json-only' };
    return { ...this.#criticalDb.status(), mode: 'sqlite-wal', initialization: this.#databaseInit };
  }

  databaseIntegrityCheck() {
    return this.#criticalDb?.integrityCheck() || { ok: false, message: 'SQLite desativado.' };
  }

  backupDatabase(destination) {
    if (!this.#criticalDb) throw new Error('SQLite está desativado.');
    return this.#criticalDb.backup(destination);
  }

  rebuildCriticalDatabase() {
    if (!this.#criticalDb) throw new Error('SQLite está desativado.');
    return this.#criticalDb.rebuildFromState(this.#state);
  }

  recordEconomyTransaction(transaction) {
    if (!this.#criticalDb) return null;
    return this.#criticalDb.recordTransaction(transaction);
  }

  async flush() {
    await this.#queue.catch(() => {});
    this.#criticalDb?.syncAll(this.#state);
    await this.#flushNow();
    this.#criticalDb?.checkpoint({ truncate: false });
    await this.#writeQueue.catch(() => {});
  }

  async close() {
    await this.flush().catch(() => {});
    this.#criticalDb?.close();
  }

  #scheduleFlush() {
    if (this.#flushTimer) return;
    this.#flushTimer = setTimeout(() => {
      this.#flushTimer = null;
      void this.#flushNow();
    }, this.#flushDelayMs);
    this.#flushTimer.unref?.();
  }

  async #flushNow() {
    if (this.#flushTimer) {
      clearTimeout(this.#flushTimer);
      this.#flushTimer = null;
    }
    if (!this.#dirty) return;
    this.#dirty = false;
    const serialized = `${JSON.stringify(this.#state)}\n`;
    const write = this.#writeQueue.catch(() => {}).then(() => this.#writeSerialized(serialized, true));
    this.#writeQueue = write.catch(() => {
      this.#dirty = true;
    });
    await write;
  }

  async #writeState(state, preserveBackup = true) {
    return this.#writeSerialized(`${JSON.stringify(state)}\n`, preserveBackup);
  }

  async #writeSerialized(serialized, preserveBackup = true) {
    const temp = `${this.#file}.tmp-${process.pid}`;
    await fs.writeFile(temp, serialized, 'utf8');
    if (preserveBackup) await fs.copyFile(this.#file, this.#backupFile).catch(() => {});
    try {
      await fs.rename(temp, this.#file);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }
}
