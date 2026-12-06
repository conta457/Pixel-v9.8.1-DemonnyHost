function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Cache de metadados de grupo com duas camadas:
 * - fresh: usado diretamente pelo Baileys e pelo handler;
 * - stale: cópia antiga usada enquanto uma atualização ocorre em segundo plano.
 *
 * Isso evita que várias mensagens do mesmo grupo disparem groupMetadata()
 * simultaneamente e impede que uma consulta lenta congele os comandos.
 */
export class GroupMetadataCache {
  #items = new Map();
  #pending = new Map();
  #freshTtlMs;
  #staleTtlMs;
  #maxItems;
  #logger;
  #hits = 0;
  #misses = 0;

  constructor({
    freshTtlMs = 30 * 60_000,
    staleTtlMs = 24 * 60 * 60_000,
    maxItems = 500,
    logger = null
  } = {}) {
    this.#freshTtlMs = Math.max(60_000, Number(freshTtlMs) || 30 * 60_000);
    this.#staleTtlMs = Math.max(this.#freshTtlMs, Number(staleTtlMs) || 24 * 60 * 60_000);
    this.#maxItems = Math.max(10, Number(maxItems) || 500);
    this.#logger = logger;
  }

  get(jid) {
    const item = this.#items.get(jid);
    if (!item) { this.#misses += 1; return undefined; }
    if (item.staleUntil <= Date.now()) {
      this.#items.delete(jid);
      this.#misses += 1;
      return undefined;
    }
    if (item.freshUntil <= Date.now()) { this.#misses += 1; return undefined; }
    this.#hits += 1;
    this.#touch(jid, item);
    return item.value;
  }

  getStale(jid) {
    const item = this.#items.get(jid);
    if (!item) return undefined;
    if (item.staleUntil <= Date.now()) {
      this.#items.delete(jid);
      return undefined;
    }
    this.#touch(jid, item);
    return item.value;
  }

  set(jid, value, ttlMs = this.#freshTtlMs) {
    if (!jid || !value) return value;
    const now = Date.now();
    const freshTtl = Math.max(60_000, Number(ttlMs) || this.#freshTtlMs);
    const item = {
      value,
      freshUntil: now + freshTtl,
      staleUntil: now + Math.max(this.#staleTtlMs, freshTtl)
    };
    this.#items.delete(jid);
    this.#items.set(jid, item);
    this.#prune();
    return value;
  }

  // Invalida apenas a camada fresca. A cópia stale continua disponível como
  // fallback até a atualização assíncrona concluir.
  delete(jid) {
    const item = this.#items.get(jid);
    if (!item) return false;
    item.freshUntil = 0;
    return true;
  }

  clear() {
    const count = this.#items.size;
    this.#items.clear();
    this.#pending.clear();
    return count;
  }

  get size() {
    return this.#items.size;
  }

  trim(ratio = 0.8) {
    this.#prune();
    const target = Math.max(0, Math.floor(this.#items.size * Math.max(0, Math.min(1, Number(ratio) || 0))));
    let removed = 0;
    while (this.#items.size > target) {
      const oldest = this.#items.keys().next().value;
      if (oldest === undefined) break;
      this.#items.delete(oldest);
      removed += 1;
    }
    return removed;
  }

  status() {
    const total = this.#hits + this.#misses;
    return {
      items: this.#items.size,
      pending: this.#pending.size,
      maxItems: this.#maxItems,
      freshTtlMs: this.#freshTtlMs,
      staleTtlMs: this.#staleTtlMs,
      hits: this.#hits,
      misses: this.#misses,
      hitRate: total ? this.#hits / total : 0
    };
  }

  refresh(sock, jid, { timeoutMs = 10_000 } = {}) {
    if (!jid || !sock?.groupMetadata) return Promise.resolve(this.getStale(jid));
    const existing = this.#pending.get(jid);
    if (existing) return existing;

    const task = withTimeout(
      Promise.resolve(sock.groupMetadata(jid)),
      timeoutMs,
      'O WhatsApp demorou para carregar os dados do grupo.'
    )
      .then((metadata) => {
        if (metadata) this.set(jid, metadata);
        return metadata;
      })
      .finally(() => {
        if (this.#pending.get(jid) === task) this.#pending.delete(jid);
      });

    this.#pending.set(jid, task);
    return task;
  }

  async resolve(sock, jid, {
    timeoutMs = 10_000,
    allowStale = true,
    backgroundRefresh = true
  } = {}) {
    const fresh = this.get(jid);
    if (fresh) return fresh;

    const stale = this.getStale(jid);
    if (stale && allowStale) {
      if (backgroundRefresh) {
        void this.refresh(sock, jid, { timeoutMs }).catch((error) => {
          this.#logger?.debug?.({ err: error, jid }, 'Atualização de metadados do grupo falhou; mantendo cache anterior');
        });
      }
      return stale;
    }

    try {
      return await this.refresh(sock, jid, { timeoutMs });
    } catch (error) {
      const fallback = this.getStale(jid);
      if (fallback) {
        this.#logger?.warn?.({ err: error, jid }, 'Metadados atuais indisponíveis; usando cache anterior do grupo');
        return fallback;
      }
      throw error;
    }
  }

  #touch(jid, item) {
    this.#items.delete(jid);
    this.#items.set(jid, item);
  }

  #prune() {
    const now = Date.now();
    for (const [jid, item] of this.#items) {
      if (item.staleUntil <= now) this.#items.delete(jid);
    }
    while (this.#items.size > this.#maxItems) {
      const oldest = this.#items.keys().next().value;
      if (oldest === undefined) break;
      this.#items.delete(oldest);
    }
  }
}
