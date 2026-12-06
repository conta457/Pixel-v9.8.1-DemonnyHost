/** Cache LRU de textos e payloads estáticos de menus/ajudas. */
export class MessageTemplateCache {
  constructor({ ttlMs = 10 * 60_000, maxItems = 750 } = {}) {
    this.ttlMs = Math.max(5_000, Number(ttlMs) || 10 * 60_000);
    this.maxItems = Math.max(25, Number(maxItems) || 750);
    this.items = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const item = this.items.get(String(key));
    if (!item) {
      this.misses += 1;
      return undefined;
    }
    if (item.expiresAt <= Date.now()) {
      this.items.delete(String(key));
      this.misses += 1;
      return undefined;
    }
    this.items.delete(String(key));
    this.items.set(String(key), item);
    this.hits += 1;
    return structuredClone(item.value);
  }

  set(key, value, ttlMs = this.ttlMs) {
    const normalized = String(key);
    this.items.delete(normalized);
    this.items.set(normalized, {
      value: structuredClone(value),
      expiresAt: Date.now() + Math.max(5_000, Number(ttlMs) || this.ttlMs)
    });
    while (this.items.size > this.maxItems) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
    }
    return value;
  }

  getOrCreate(key, factory, ttlMs = this.ttlMs) {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    const value = factory();
    this.set(key, value, ttlMs);
    return structuredClone(value);
  }

  clear() {
    const count = this.items.size;
    this.items.clear();
    return count;
  }

  trim(ratio = 0.8) {
    const target = Math.max(0, Math.floor(this.items.size * Math.max(0, Math.min(1, Number(ratio) || 0))));
    let removed = 0;
    while (this.items.size > target) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
      removed += 1;
    }
    return removed;
  }

  status() {
    const total = this.hits + this.misses;
    return {
      items: this.items.size,
      maxItems: this.maxItems,
      hits: this.hits,
      misses: this.misses,
      hitRate: total ? this.hits / total : 0
    };
  }
}
