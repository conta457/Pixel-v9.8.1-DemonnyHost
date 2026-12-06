/** Cache LRU limitado por bytes, adequado para imagens, áudios e figurinhas. */
export class BufferCache {
  constructor({ maxBytes = 64 * 1024 * 1024, ttlMs = 20 * 60_000 } = {}) {
    this.maxBytes = Math.max(1024, Number(maxBytes) || 64 * 1024 * 1024);
    this.ttlMs = Math.max(1_000, Number(ttlMs) || 20 * 60_000);
    this.items = new Map();
    this.bytes = 0;
    this.hits = 0;
    this.misses = 0;
  }
  get(key) {
    const item = this.items.get(key);
    if (!item) { this.misses += 1; return null; }
    if (item.expiresAt <= Date.now()) {
      this.delete(key);
      this.misses += 1;
      return null;
    }
    this.items.delete(key);
    this.items.set(key, item);
    this.hits += 1;
    return item.value;
  }
  set(key, value) {
    if (!Buffer.isBuffer(value) || value.length > this.maxBytes) return value;
    this.delete(key);
    this.items.set(key, { value, size: value.length, expiresAt: Date.now() + this.ttlMs });
    this.bytes += value.length;
    this.#pruneExpired();
    while (this.bytes > this.maxBytes && this.items.size) this.delete(this.items.keys().next().value);
    return value;
  }
  delete(key) {
    const item = this.items.get(key);
    if (!item) return false;
    this.items.delete(key);
    this.bytes = Math.max(0, this.bytes - item.size);
    return true;
  }
  clear() { const count = this.items.size; this.items.clear(); this.bytes = 0; return count; }
  trim(ratio = 0.75) {
    this.#pruneExpired();
    const targetBytes = Math.max(0, Math.floor(this.maxBytes * Math.max(0, Math.min(1, Number(ratio) || 0))));
    let removed = 0;
    while (this.bytes > targetBytes && this.items.size) {
      if (this.delete(this.items.keys().next().value)) removed += 1;
    }
    return removed;
  }
  status() {
    const total = this.hits + this.misses;
    return { items: this.items.size, bytes: this.bytes, maxBytes: this.maxBytes, hits: this.hits, misses: this.misses, hitRate: total ? this.hits / total : 0 };
  }
  #pruneExpired() {
    const now = Date.now();
    for (const [key, item] of this.items) if (item.expiresAt <= now) this.delete(key);
  }
}
