export class TtlCache {
  #items = new Map();
  constructor(ttlMs = 30_000, maxItems = 2_000) {
    this.ttlMs = Math.max(1_000, Number(ttlMs) || 30_000);
    this.maxItems = Math.max(10, Number(maxItems) || 2_000);
    this.hits = 0;
    this.misses = 0;
  }
  get(key) {
    const item = this.#items.get(key);
    if (!item) { this.misses += 1; return undefined; }
    if (item.expires <= Date.now()) {
      this.#items.delete(key);
      this.misses += 1;
      return undefined;
    }
    this.#items.delete(key);
    this.#items.set(key, item);
    this.hits += 1;
    return item.value;
  }
  set(key, value, ttlMs = this.ttlMs) {
    if (this.#items.has(key)) this.#items.delete(key);
    this.#items.set(key, { value, expires: Date.now() + Math.max(1_000, Number(ttlMs) || this.ttlMs) });
    this.#prune();
    return value;
  }
  delete(key) { return this.#items.delete(key); }
  clear() { const count = this.#items.size; this.#items.clear(); return count; }
  get size() { return this.#items.size; }
  trim(ratio = 0.75) {
    this.#prune();
    const target = Math.max(0, Math.floor(this.#items.size * Math.max(0, Math.min(1, Number(ratio) || 0))));
    let removed = 0;
    while (this.#items.size > target) {
      const key = this.#items.keys().next().value;
      if (key === undefined) break;
      this.#items.delete(key);
      removed += 1;
    }
    return removed;
  }
  status() {
    const total = this.hits + this.misses;
    return { items: this.#items.size, maxItems: this.maxItems, hits: this.hits, misses: this.misses, hitRate: total ? this.hits / total : 0 };
  }
  #prune() {
    const now = Date.now();
    for (const [key, item] of this.#items) if (item.expires <= now) this.#items.delete(key);
    while (this.#items.size > this.maxItems) {
      const key = this.#items.keys().next().value;
      if (key === undefined) break;
      this.#items.delete(key);
    }
  }
}
