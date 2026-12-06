/**
 * Fila global justa para tarefas pesadas. Cada grupo/tipo mantém sua ordem,
 * enquanto o agendador alterna entre grupos. Em ARM32 apenas uma conversão
 * pesada roda por vez, impedindo FFmpeg de congelar os comandos leves.
 */
export class TaskQueueManager {
  constructor({
    logger,
    maxPendingPerQueue = 8,
    defaultTimeoutMs = 240_000,
    globalConcurrency = 2
  } = {}) {
    this.logger = logger;
    this.queues = new Map();
    this.sequence = 0;
    this.maxPendingPerQueue = Math.max(2, Number(maxPendingPerQueue) || 8);
    this.defaultTimeoutMs = Math.max(30_000, Number(defaultTimeoutMs) || 240_000);
    this.globalConcurrency = Math.max(1, Number(globalConcurrency) || 1);
    this.activeGlobal = 0;
    this.ready = [];
    this.readySet = new Set();
    this.pumping = false;
  }

  async run({ chat, type = 'media', sender = '', onQueued, timeoutMs } = {}, task) {
    if (typeof task !== 'function') throw new TypeError('A tarefa da fila precisa ser uma função.');
    const key = `${String(chat || '__private__')}:${String(type || 'media')}`;
    let queue = this.queues.get(key);
    if (!queue) {
      queue = { key, chat, type, running: false, active: null, pending: [] };
      this.queues.set(key, queue);
    }

    if (queue.pending.length >= this.maxPendingPerQueue) {
      throw new Error(`A fila de ${type} deste grupo está cheia. Aguarde uma tarefa terminar.`);
    }

    const position = queue.running ? queue.pending.length + 1 : queue.pending.length;
    const completion = new Promise((resolve, reject) => {
      queue.pending.push({
        id: ++this.sequence,
        sender: String(sender || ''),
        queuedAt: Date.now(),
        timeoutMs: Math.max(30_000, Number(timeoutMs) || this.defaultTimeoutMs),
        task,
        resolve,
        reject
      });
    });

    if (position > 0 && typeof onQueued === 'function') {
      void Promise.resolve(onQueued(position)).catch((error) => {
        this.logger?.debug?.({ err: error, chat, type, position }, 'Falha ignorada ao informar posição na fila');
      });
    }

    this.#markReady(queue);
    queueMicrotask(() => this.#pump());
    return completion;
  }

  #markReady(queue) {
    if (!queue || queue.running || queue.pending.length === 0 || this.readySet.has(queue.key)) return;
    this.readySet.add(queue.key);
    this.ready.push(queue.key);
  }

  #pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.activeGlobal < this.globalConcurrency && this.ready.length > 0) {
        const key = this.ready.shift();
        this.readySet.delete(key);
        const queue = this.queues.get(key);
        if (!queue || queue.running || queue.pending.length === 0) continue;
        this.#start(queue);
      }
    } finally {
      this.pumping = false;
    }
  }

  #start(queue) {
    const next = queue.pending.shift();
    if (!next) return;
    queue.running = true;
    queue.active = next;
    this.activeGlobal += 1;

    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`A tarefa de ${queue.type} excedeu ${Math.ceil(next.timeoutMs / 1000)} segundos e foi liberada da fila.`)), next.timeoutMs);
      timer.unref?.();
    });

    Promise.race([Promise.resolve().then(next.task), timeout])
      .then(next.resolve, next.reject)
      .finally(() => {
        if (timer) clearTimeout(timer);
        queue.running = false;
        queue.active = null;
        this.activeGlobal = Math.max(0, this.activeGlobal - 1);
        if (queue.pending.length) this.#markReady(queue);
        else this.queues.delete(queue.key);
        queueMicrotask(() => this.#pump());
      });
  }

  status() {
    const now = Date.now();
    const rows = [...this.queues.values()].map((queue) => ({
      chat: queue.chat,
      type: queue.type,
      running: queue.running,
      activeSender: queue.active?.sender || '',
      activeForMs: queue.active ? Math.max(0, now - queue.active.queuedAt) : 0,
      pending: queue.pending.length,
      oldestWaitMs: queue.pending[0] ? Math.max(0, now - queue.pending[0].queuedAt) : 0
    }));
    return {
      queues: rows.length,
      active: this.activeGlobal,
      pending: rows.reduce((sum, row) => sum + row.pending, 0),
      globalConcurrency: this.globalConcurrency,
      rows
    };
  }

  clearIdle() {
    let cleared = 0;
    for (const [key, queue] of this.queues) {
      if (!queue.running && queue.pending.length === 0) {
        this.queues.delete(key);
        this.readySet.delete(key);
        cleared += 1;
      }
    }
    return cleared;
  }
}
