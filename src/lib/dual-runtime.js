import fs from 'node:fs/promises';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState
} from '@itsliaaa/baileys';
import { Boom } from '@hapi/boom';
import NodeCache from '@cacheable/node-cache';
import qrcode from 'qrcode-terminal';

import { instrumentSocketForPanel } from './panel-journal.js';
import { formatPairingCode, resolvePairingTarget } from './pairing-code.js';
import { showConnected, showDisconnected, showPairingCode, showQrNotice } from './terminal-ui.js';
import { maybePublishAutomaticStatus } from './whatsapp-status.js';

function disconnectReason(lastDisconnect) {
  try { return new Boom(lastDisconnect?.error).output.statusCode; }
  catch { return lastDisconnect?.error?.output?.statusCode; }
}

function reconnectDelayMs(attempt) {
  return Math.min(30_000, 1_500 * (2 ** Math.min(attempt, 4))) + Math.floor(Math.random() * 500);
}

function disposeSocket(sock) {
  if (!sock) return;
  try { sock.ev?.removeAllListeners?.(); } catch {}
  try { sock.ws?.close?.(); } catch {}
}

function publicState(runtime) {
  return {
    status: runtime.status,
    lastReason: runtime.lastReason,
    connectedAt: runtime.connectedAt,
    user: runtime.socket?.user?.id || null
  };
}

export function createDualRuntime({
  config,
  logger,
  store,
  registry,
  assets,
  metadataCache,
  messageCache,
  scheduleMessage,
  handleGroupParticipants
}) {
  const runtime = {
    socket: null,
    generation: 0,
    status: 'starting',
    lastReason: null,
    connectedAt: null,
    reconnectAttempts: 0,
    reconnectTimer: null,
    startPromise: null,
    latestQr: null,
    qrVersion: 0,
    qrWaiters: new Set(),
    pairingRequested: false,
    pairingTarget: null,
    pairingTimer: null,
    credsSaveQueue: Promise.resolve(),
    statusTimer: null
  };
  const retryCache = new NodeCache({ stdTTL: 5 * 60, useClones: false, maxKeys: 10_000 });
  let shuttingDown = false;
  let controlQueue = Promise.resolve();

  function enqueue(task) {
    const operation = controlQueue.catch(() => {}).then(task);
    controlQueue = operation;
    return operation;
  }

  function clearReconnect() {
    clearTimeout(runtime.reconnectTimer);
    runtime.reconnectTimer = null;
  }

  function clearPairingTimer() {
    clearTimeout(runtime.pairingTimer);
    runtime.pairingTimer = null;
  }

  function clearStatusTimer() {
    clearInterval(runtime.statusTimer);
    runtime.statusTimer = null;
  }

  function startStatusTimer(sock) {
    clearStatusTimer();
    const publish = () => maybePublishAutomaticStatus(sock, { config, store, registry }).catch((error) => {
      logger?.debug?.({ err: error }, 'Status automático não publicado');
    });
    void publish();
    runtime.statusTimer = setInterval(publish, 30 * 60_000);
    runtime.statusTimer.unref?.();
  }

  function publishQr(qr) {
    runtime.latestQr = qr;
    runtime.qrVersion += 1;
    runtime.status = 'waiting_qr';
    for (const waiter of [...runtime.qrWaiters]) {
      if (runtime.qrVersion <= waiter.afterVersion) continue;
      runtime.qrWaiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(qr);
    }
  }

  function waitForQr(afterVersion, timeoutMs = 90_000) {
    if (runtime.latestQr && runtime.qrVersion > afterVersion) return Promise.resolve(runtime.latestQr);
    return new Promise((resolve, reject) => {
      const waiter = {
        afterVersion,
        resolve,
        reject,
        timer: setTimeout(() => {
          runtime.qrWaiters.delete(waiter);
          reject(new Error('O WhatsApp não gerou um novo QR dentro do prazo.'));
        }, timeoutMs)
      };
      waiter.timer.unref?.();
      runtime.qrWaiters.add(waiter);
    });
  }

  async function stopSocket({ logout = false } = {}) {
    runtime.generation += 1;
    clearReconnect();
    clearPairingTimer();
    clearStatusTimer();
    const sock = runtime.socket;
    runtime.socket = null;
    if (logout && sock) await sock.logout().catch(() => {});
    disposeSocket(sock);
    if (runtime.startPromise) await runtime.startPromise.catch(() => {});
  }

  async function startSocket() {
    if (shuttingDown) return null;
    if (runtime.startPromise) return runtime.startPromise;

    const operation = (async () => {
      clearReconnect();
      clearPairingTimer();
      const generation = ++runtime.generation;
      runtime.status = 'connecting';
      runtime.pairingRequested = false;
      runtime.latestQr = null;
      disposeSocket(runtime.socket);
      runtime.socket = null;

      await fs.mkdir(config.sessionPath, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(config.sessionPath);
      if (generation !== runtime.generation || shuttingDown) return null;
      // An already registered session must never ask for a new code.
      if (!state.creds.registered && !runtime.pairingTarget) {
        runtime.pairingTarget = await resolvePairingTarget(config);
      }
      if (generation !== runtime.generation || shuttingDown) return null;
      const pairingEnabled = !state.creds.registered && runtime.pairingTarget?.enabled;

      const sock = makeWASocket({
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger)
        },
        logger,
        browser: Browsers.ubuntu(config.name),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 45_000,
        keepAliveIntervalMs: 20_000,
        retryRequestDelayMs: 1_000,
        defaultQueryTimeoutMs: 45_000,
        emitOwnEvents: false,
        msgRetryCounterCache: retryCache,
        cachedGroupMetadata: async (jid) => metadataCache.get(jid),
        getMessage: async (key) => messageCache.get(`${key.remoteJid || ''}:${key.id || ''}`)
      });
      instrumentSocketForPanel(sock, config.rootDir, logger);
      if (generation !== runtime.generation || shuttingDown) {
        disposeSocket(sock);
        return null;
      }
      runtime.socket = sock;

      function requestPairingWhenReady() {
        if (!pairingEnabled || runtime.pairingRequested || runtime.pairingTimer || sock.authState.creds.registered) return;
        runtime.status = 'waiting_code';
        // Baileys requests the code after the socket emits connecting/QR, not at socket construction.
        runtime.pairingTimer = setTimeout(async () => {
          runtime.pairingTimer = null;
          if (generation !== runtime.generation || shuttingDown || sock.authState.creds.registered) return;
          runtime.pairingRequested = true;
          try {
            const code = await sock.requestPairingCode(runtime.pairingTarget.number);
            if (generation !== runtime.generation || shuttingDown) return;
            console.log('\n[PAREAMENTO] No WhatsApp, abra Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone.');
            showPairingCode(formatPairingCode(code), config.name);
            console.log('[PAREAMENTO] Digite o código no celular. A sessão ficará salva após conectar.\n');
          } catch (error) {
            if (generation !== runtime.generation || shuttingDown) return;
            logger.error({ err: error }, 'Não foi possível gerar o código de pareamento');
            console.error(`[PAREAMENTO] Falha ao gerar código: ${error.message || error}. Tente reiniciar com npm run pair.`);
            // Keep QR as a fallback when the WhatsApp server rejects the pairing-code request.
            if (runtime.latestQr) {
              runtime.status = 'waiting_qr';
              showQrNotice(config.name);
              qrcode.generate(runtime.latestQr, { small: true });
            }
          }
        }, 1_500);
        runtime.pairingTimer.unref?.();
      }

      sock.ev.on('creds.update', () => {
        runtime.credsSaveQueue = runtime.credsSaveQueue
          .catch(() => {})
          .then(() => saveCreds())
          .catch((error) => logger.error(
            { err: error },
            'Falha ao salvar credenciais da sessão'
          ));
      });
      sock.ev.on('messages.upsert', ({ messages, type }) => {
        if (generation !== runtime.generation || type === 'append') return;
        for (const message of messages || []) {
          if (message?.key?.id && message?.message) {
            messageCache.set(`${message.key.remoteJid || ''}:${message.key.id}`, message.message);
          }
          void scheduleMessage(sock, message);
        }
      });
      sock.ev.on('group-participants.update', (update) => {
        if (generation !== runtime.generation) return;
        void handleGroupParticipants(sock, update)
          .catch((error) => logger.error({ err: error }, 'Falha no evento de participantes'));
      });
      sock.ev.on('group.join-request', (update) => {
        if (generation !== runtime.generation) return;
        void handleGroupParticipants.handleJoinRequest?.(sock, update)
          .catch((error) => logger.error({ err: error }, 'Falha no evento de solicitação de entrada'));
      });
      sock.ev.on('groups.update', (updates) => {
        if (generation !== runtime.generation) return;
        for (const update of updates || []) if (update.id) metadataCache.delete(update.id);
      });
      sock.ev.on('call', async (calls) => {
        if (generation !== runtime.generation || !config.rejectCalls) return;
        for (const call of calls || []) {
          if (call.status !== 'offer') continue;
          await sock.rejectCall(call.id, call.from).catch(() => {});
          await sock.sendMessage(call.from, { text: '🌸 A Aiko não recebe ligações.' }).catch(() => {});
        }
      });
      sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        if (generation !== runtime.generation) return;
        if (qr) {
          publishQr(qr);
          if (pairingEnabled) {
            requestPairingWhenReady();
          } else {
            showQrNotice(config.name);
            qrcode.generate(qr, { small: true });
          }
        }
        if (connection === 'connecting') requestPairingWhenReady();
        if (connection === 'open') {
          clearPairingTimer();
          runtime.status = 'online';
          runtime.lastReason = null;
          runtime.connectedAt = new Date().toISOString();
          runtime.reconnectAttempts = 0;
          runtime.pairingRequested = true;
          runtime.latestQr = null;
          logger.info({ user: sock.user?.id, commands: registry.list().length }, `${config.name} conectada`);
          showConnected({ name: config.name, user: sock.user?.id, commands: registry.list().length });
          startStatusTimer(sock);
          return;
        }
        if (connection !== 'close') return;

        clearPairingTimer();

        const reason = disconnectReason(lastDisconnect);
        await runtime.credsSaveQueue.catch((error) =>
          logger.error(
            { err: error },
            'Falha ao concluir a gravação da sessão antes da reconexão'
          )
        );
        runtime.lastReason = reason || null;
        clearStatusTimer();
        runtime.connectedAt = null;
        disposeSocket(sock);
        if (runtime.socket === sock) runtime.socket = null;
        if (shuttingDown || generation !== runtime.generation) return;

        if (reason === DisconnectReason.loggedOut) {
          runtime.status = 'logged_out';
          runtime.latestQr = null;
          logger.warn({ reason }, 'Sessão desconectada; use o instalador ou reset do painel para parear novamente');
          return;
        }
        if (reason === DisconnectReason.connectionReplaced || reason === 440) {
          runtime.status = 'replaced';
          logger.warn({ reason }, 'Sessão substituída por outra conexão');
          return;
        }

        runtime.status = 'reconnecting';
        showDisconnected(reason || 'desconhecido');
        runtime.reconnectAttempts += 1;
        const delay =
          reason === DisconnectReason.restartRequired || reason === 515
            ? 1_000
            : reconnectDelayMs(runtime.reconnectAttempts);
        runtime.reconnectTimer = setTimeout(() => {
          runtime.reconnectTimer = null;
          void startSocket().catch((error) => logger.error({ err: error }, 'Falha ao reconectar'));
        }, delay);
      });

      return sock;
    })();

    runtime.startPromise = operation;
    try { return await operation; }
    finally { if (runtime.startPromise === operation) runtime.startPromise = null; }
  }

  const disabledFallback = Object.freeze({ status: 'disabled', lastReason: null, connectedAt: null, user: null });
  const controller = {
    getFullStatus: () => publicState(runtime),
    getFallbackStatus: () => disabledFallback,
    getFullSocket: () => runtime.socket,
    getLatestFullQr: () => runtime.latestQr,
    canFallbackTakeOver: () => false,
    restartFull: () => enqueue(async () => {
      if (shuttingDown) throw new Error('A Aiko está encerrando.');
      runtime.reconnectAttempts = 0;
      runtime.pairingRequested = false;
      await stopSocket();
      return startSocket();
    }),
    resetFullSession: () => enqueue(async () => {
      if (shuttingDown) throw new Error('A Aiko está encerrando.');
      const afterVersion = runtime.qrVersion;
      runtime.latestQr = null;
      runtime.pairingRequested = false;
      await stopSocket({ logout: true });
      await fs.rm(config.sessionPath, { recursive: true, force: true });
      await fs.mkdir(config.sessionPath, { recursive: true });
      await startSocket();
      return waitForQr(afterVersion);
    })
  };

  async function start() {
    await fs.mkdir(config.sessionPath, { recursive: true });
    await startSocket();
  }

  async function stop() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const waiter of runtime.qrWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('A Aiko está encerrando.'));
    }
    runtime.qrWaiters.clear();
    await stopSocket();
    runtime.status = 'offline';
  }

  return { start, stop, controller };
}
