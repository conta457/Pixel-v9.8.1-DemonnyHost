import { performance } from 'node:perf_hooks';

function createFairLane({ name, perChat = 1, global = 8, maxPendingPerChat = 100, logger }) {
  const chats = new Map();
  const freshReady = [];
  const continuationReady = [];
  const readyKind = new Map();
  const idleWaiters = new Set();
  let activeGlobal = 0;
  let pumping = false;

  function stateFor(chat) {
    let state = chats.get(chat);
    if (!state) {
      state = { active: 0, pending: [] };
      chats.set(chat, state);
    }
    return state;
  }

  function isIdle() {
    if (activeGlobal > 0) return false;
    for (const state of chats.values()) {
      if (state.active > 0 || state.pending.length > 0) return false;
    }
    return true;
  }

  function resolveIdleWaiters() {
    if (!isIdle()) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  }

  function cleanup(chat, state) {
    if (state.active === 0 && state.pending.length === 0) {
      chats.delete(chat);
      readyKind.delete(chat);
    }
  }

  function markReady(chat, state = chats.get(chat), kind = 'fresh') {
    if (!state || state.pending.length === 0 || state.active >= perChat) return;
    const current = readyKind.get(chat);
    if (current === 'fresh' || current === kind) return;
    // Uma conversa nova sempre passa à frente da continuação de um grupo que
    // já recebeu uma vaga. Tokens antigos permanecem na lista, mas são
    // ignorados pelo pump quando a marca não corresponde mais.
    readyKind.set(chat, kind);
    (kind === 'fresh' ? freshReady : continuationReady).push(chat);
  }

  function launch(chat, state, entry) {
    state.active += 1;
    activeGlobal += 1;

    // Recoloca o grupo no fim da fila. Assim um grupo muito movimentado não
    // ocupa todas as vagas globais antes de grupos menores receberem uma vez.
    markReady(chat, state, 'continuation');

    Promise.resolve()
      .then(entry.task)
      .then(entry.resolve, entry.reject)
      .catch(() => {})
      .finally(() => {
        state.active = Math.max(0, state.active - 1);
        activeGlobal = Math.max(0, activeGlobal - 1);
        cleanup(chat, state);
        markReady(chat, state, 'continuation');
        queueMicrotask(pump);
        resolveIdleWaiters();
      });
  }

  function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (activeGlobal < global && (freshReady.length > 0 || continuationReady.length > 0)) {
        const kind = freshReady.length > 0 ? 'fresh' : 'continuation';
        const chat = (kind === 'fresh' ? freshReady : continuationReady).shift();
        if (readyKind.get(chat) !== kind) continue;
        readyKind.delete(chat);
        const state = chats.get(chat);
        if (!state) continue;
        if (state.active >= perChat || state.pending.length === 0) {
          cleanup(chat, state);
          continue;
        }
        const entry = state.pending.shift();
        launch(chat, state, entry);
      }
    } finally {
      pumping = false;
      resolveIdleWaiters();
    }
  }

  function enqueue(chat, task) {
    const state = stateFor(chat);
    if (state.pending.length >= maxPendingPerChat) {
      logger?.warn?.({ chat, lane: name, pending: state.pending.length }, 'Fila interna cheia; descartando mensagem antiga');
      const dropped = state.pending.shift();
      dropped?.resolve?.();
    }
    return new Promise((resolve, reject) => {
      state.pending.push({ task, resolve, reject, queuedAt: performance.now() });
      markReady(chat, state, 'fresh');
      queueMicrotask(pump);
    });
  }

  function drain() {
    if (isIdle()) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.add(resolve));
  }

  function prunePending(maxAgeMs = 30_000) {
    const cutoff = performance.now() - Math.max(1, Number(maxAgeMs) || 30_000);
    let removed = 0;
    for (const [chat, state] of chats) {
      if (!state.pending.length) continue;
      const keep = [];
      for (const entry of state.pending) {
        if (Number(entry.queuedAt || 0) < cutoff) {
          removed += 1;
          // Mensagens passivas antigas podem ser descartadas durante o modo
          // anti-lag. Resolver a Promise evita rejeições e não interfere em
          // comandos ou tarefas já em execução.
          entry.resolve?.();
        } else keep.push(entry);
      }
      state.pending.length = 0;
      state.pending.push(...keep);
      if (!state.pending.length) readyKind.delete(chat);
      cleanup(chat, state);
      markReady(chat, state, 'fresh');
    }
    resolveIdleWaiters();
    return removed;
  }

  function status() {
    let pending = 0;
    let active = 0;
    const rows = [];
    for (const [chat, state] of chats) {
      pending += state.pending.length;
      active += state.active;
      rows.push({ chat, active: state.active, pending: state.pending.length });
    }
    return { chats: chats.size, active, pending, perChat, global, rows };
  }

  return { enqueue, drain, status, prunePending };
}

/**
 * Agenda mensagens por faixas independentes com distribuição round-robin.
 * O tipo de contrato nunca altera prioridade. Grupos ativos e grupos pequenos
 * recebem vagas na mesma ordem, e tarefas pesadas possuem limite global.
 */
export function createMessageScheduler({
  handleMessage,
  classifyMessage,
  logger,
  commandConcurrency = 3,
  interactiveConcurrency = 2,
  globalCommandConcurrency = 8,
  globalInteractiveConcurrency = 6,
  globalPassiveConcurrency = 8,
  globalHeavyConcurrency = 1,
  passiveMaxPendingPerChat = 72,
  interactiveMaxPendingPerChat = 32,
  commandMaxPendingPerChat = 28
}) {
  const lanes = {
    passive: createFairLane({
      name: 'passive', perChat: 1, global: Math.max(2, globalPassiveConcurrency), maxPendingPerChat: Math.max(12, passiveMaxPendingPerChat), logger
    }),
    interactive: createFairLane({
      name: 'interactive', perChat: Math.max(1, interactiveConcurrency), global: Math.max(2, globalInteractiveConcurrency), maxPendingPerChat: Math.max(10, interactiveMaxPendingPerChat), logger
    }),
    command: createFairLane({
      name: 'command', perChat: Math.max(1, commandConcurrency), global: Math.max(2, globalCommandConcurrency), maxPendingPerChat: Math.max(10, commandMaxPendingPerChat), logger
    }),
    heavy: createFairLane({
      name: 'heavy', perChat: 1, global: Math.max(1, globalHeavyConcurrency), maxPendingPerChat: 12, logger
    })
  };

  function execute(laneName, sock, message) {
    message.__sakuraScheduledAt ||= performance.now();
    message.__sakuraLane = laneName;
    return () => handleMessage(sock, message).catch((error) => {
      logger?.error?.({ err: error, chat: message?.key?.remoteJid, lane: laneName }, 'Falha no processamento de mensagem');
    });
  }

  function schedule(sock, message) {
    const chat = message?.key?.remoteJid || '__unknown__';
    const laneName = classifyMessage?.(message) || 'passive';
    message.__sakuraScheduledAt = performance.now();
    message.__sakuraLane = laneName;
    const lane = lanes[laneName] || lanes.passive;
    return lane.enqueue(chat, execute(laneName, sock, message));
  }

  async function drain() {
    await Promise.all(Object.values(lanes).map((lane) => lane.drain()));
  }

  function pruneStale({ passiveMaxAgeMs = 30_000 } = {}) {
    return {
      passive: lanes.passive.prunePending(passiveMaxAgeMs),
      interactive: 0,
      command: 0,
      heavy: 0
    };
  }

  function status() {
    const passive = lanes.passive.status();
    const interactive = lanes.interactive.status();
    const command = lanes.command.status();
    const heavy = lanes.heavy.status();
    return {
      active: passive.active + interactive.active + command.active + heavy.active,
      pending: passive.pending + interactive.pending + command.pending + heavy.pending,
      heavyActive: heavy.active,
      passive,
      interactive,
      command,
      heavy
    };
  }

  return { schedule, drain, status, pruneStale };
}
