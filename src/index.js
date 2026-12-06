import process from 'node:process';

import { loadConfig } from './config.js';
import { createLogger } from './lib/logger.js';
import { JsonStore } from './lib/json-store.js';
import { CommandRegistry } from './lib/command-registry.js';
import { TtlCache } from './lib/cache.js';
import { GroupMetadataCache } from './lib/group-metadata-cache.js';
import { createMessageScheduler } from './lib/message-scheduler.js';
import { ActivityTracker } from './lib/activity.js';
import { loadLegacyCommands } from './lib/legacy.js';
import { SakuraAI } from './lib/sakura-ai.js';
import { createMessageHandler } from './events/message-handler.js';
import { createGroupParticipantsHandler } from './events/group-participants.js';
import { showBootScreen, showFatal } from './lib/terminal-ui.js';
import { acquireSingleInstance } from './lib/single-instance.js';
import { createDualRuntime } from './lib/dual-runtime.js';
import { getText, parseCommand } from './lib/message.js';
import { terminateAllProcesses } from './lib/process.js';
import { CommandModeManager } from './services/command-mode.js';
import { migrateContracts } from './services/contracts.js';
import { ContentSafetyService } from './services/content-safety.js';
import { SafetyLimits } from './services/safety-limits.js';
import { HealthMonitor } from './services/health-monitor.js';
import { AkinatorService } from './services/akinator.js';
import { GroupPluginManager } from './services/group-plugins.js';
import { migrateVipSubscriptions } from './lib/vip-subscriptions.js';
import { SubscriptionScheduler } from './services/subscription-scheduler.js';
import { PanelBridge } from './services/panel-bridge.js';
import { TaskQueueManager } from './services/task-queues.js';
import { MessageTemplateCache } from './lib/message-template-cache.js';
import { normalizeOwnerState } from './lib/owner-identities.js';
import { platformInfo, recommendedRuntimeLimits } from './lib/platform.js';
import { OwnerTerminal } from './lib/owner-terminal.js';
import { flushPanelMessages } from './lib/panel-journal.js';
import { clearClassicAudioCache, trimClassicAudioCache, classicAudioCacheStatus } from './lib/classic-audio.js';

const config = loadConfig();
const logger = createLogger();
const runtimePlatform = platformInfo();
const runtimeLimits = recommendedRuntimeLimits(runtimePlatform);
showBootScreen({ name: config.name, version: config.version, node: process.version, prefix: config.prefix });
let releaseInstance;
try {
  releaseInstance = await acquireSingleInstance(config.rootDir);
} catch (error) {
  console.error(`\n[ERRO] ${error.message}\n`);
  process.exit(2);
}

const store = new JsonStore(config.statePath, { flushDelayMs: runtimeLimits.storeFlushDelayMs });
await store.load();
await store.update((state) => {
  state.global.startedAt = new Date().toISOString();
  state.global.botVersion = config.version || '8.10.0';
  normalizeOwnerState(state.global);
});
await migrateContracts(store, config, logger);
await migrateVipSubscriptions(store, logger);

const registry = new CommandRegistry();
const legacyCommands = loadLegacyCommands(config.rootDir);
const ai = await new SakuraAI({ rootDir: config.rootDir, logger, config }).load();
const metadataCache = new GroupMetadataCache({
  logger,
  freshTtlMs: runtimeLimits.metadataFreshTtlMs,
  staleTtlMs: runtimeLimits.metadataStaleTtlMs,
  maxItems: runtimeLimits.metadataMaxItems
});
const messageCache = new TtlCache(runtimeLimits.messageCacheTtlMs, runtimeLimits.messageCacheMaxItems);
const messageTemplates = new MessageTemplateCache({
  ttlMs: Math.max(runtimeLimits.templateCacheTtlMs, Number(config.commands?.menuCacheTtlSeconds || 600) * 1_000),
  maxItems: runtimeLimits.templateCacheMaxItems
});
const taskQueues = new TaskQueueManager({ logger, globalConcurrency: runtimeLimits.mediaConcurrency });
const ownerTerminal = new OwnerTerminal({ rootDir: config.rootDir, logger });
const activity = new ActivityTracker(store, { flushIntervalMs: runtimeLimits.activityFlushIntervalMs });
const contentSafety = new ContentSafetyService({ config, logger });
const safetyLimits = new SafetyLimits({ config });
const akinator = new AkinatorService({ logger });
const groupPlugins = new GroupPluginManager({
  rootDir: config.rootDir,
  logger,
  registry,
  timeoutMs: Number(config.security?.groupPlugins?.timeoutMs) || 2_500,
  maxFileKB: Number(config.security?.groupPlugins?.maxFileKB) || 64
});
await groupPlugins.load();

// Todos os serviços ficam neste objeto estável. Cogs carregados depois recebem
// as mesmas referências e podem ser atualizados sem recriar a conexão Baileys.
const services = {
  config,
  store,
  logger,
  registry,
  legacyCommands,
  ai,
  metadataCache,
  messageCache,
  messageTemplates,
  taskQueues,
  ownerTerminal,
  messageScheduler: null,
  activity,
  contentSafety,
  safetyLimits,
  akinator,
  groupPlugins,
  assets: null,
  cogLoader: null,
  commandMode: null,
  healthMonitor: null,
  cacheProfile: runtimeLimits,
  async clearCaches() {
    let cleared = 0;
    cleared += metadataCache.clear() || 0;
    cleared += messageCache.clear() || 0;
    cleared += messageTemplates.clear();
    cleared += taskQueues.clearIdle();
    cleared += Number(await Promise.resolve(services.clearRuntimeMessageCaches?.()).catch(() => 0)) || 0;
    cleared += Number(await Promise.resolve(services.clearStickerCaches?.()).catch(() => 0)) || 0;
    cleared += Number(await Promise.resolve(services.clearMenuAssetCache?.()).catch(() => 0)) || 0;
    cleared += Number(await Promise.resolve(services.assets?.clearStickerAssetCache?.()).catch(() => 0)) || 0;
    cleared += clearClassicAudioCache();
    contentSafety.clear?.();
    return {
      entries: cleared,
      templates: messageTemplates.status(),
      metadata: metadataCache.status?.(),
      messages: messageCache.status?.(),
      runtime: services.runtimeMessageCacheStatus?.(),
      stickerAssets: services.assets?.stickerAssetCacheStatus?.(),
      media: services.mediaCacheStatus?.(),
      automaticReactions: services.automaticReactionQueueStatus?.(),
      classicAudio: classicAudioCacheStatus(),
      queues: taskQueues.status()
    };
  },
  async trimCaches(ratio = 0.8) {
    let removed = 0;
    removed += metadataCache.trim?.(ratio) || 0;
    removed += messageCache.trim?.(ratio) || 0;
    removed += messageTemplates.trim?.(ratio) || 0;
    removed += Number(await Promise.resolve(services.trimRuntimeMessageCaches?.(ratio)).catch(() => 0)) || 0;
    removed += Number(await Promise.resolve(services.trimStickerCaches?.(ratio)).catch(() => 0)) || 0;
    removed += Number(await Promise.resolve(services.assets?.trimStickerAssetCache?.(ratio)).catch(() => 0)) || 0;
    removed += trimClassicAudioCache(ratio);
    removed += taskQueues.clearIdle();
    return removed;
  },
  async relieveLag({ aggressive = false, source = 'manual' } = {}) {
    const beforeMemory = process.memoryUsage();
    const beforeQueues = services.messageScheduler?.status?.() || {};
    const ratio = aggressive ? 0.25 : 0.6;
    const removedCaches = await services.trimCaches(ratio);
    const pruned = services.messageScheduler?.pruneStale?.({
      passiveMaxAgeMs: aggressive ? 15_000 : 35_000
    }) || { passive: 0 };
    const idleQueues = taskQueues.clearIdle();
    if (global.gc) global.gc();
    const afterMemory = process.memoryUsage();
    const result = {
      source,
      aggressive,
      removedCaches,
      prunedPassive: Number(pruned.passive || 0),
      idleQueues,
      pendingBefore: Number(beforeQueues.pending || 0),
      rssBeforeMB: beforeMemory.rss / 1024 / 1024,
      rssAfterMB: afterMemory.rss / 1024 / 1024,
      mode: services.healthMonitor?.status?.().mode || 'normal'
    };
    logger.info(result, 'Rotina anti-lag concluída');
    return result;
  }
};

const commandMode = new CommandModeManager({
  rootDir: config.rootDir,
  registry,
  services,
  store,
  logger,
  hotReload: config.commands?.hotReload === true,
  hotReloadIntervalMs: Math.max(15_000, Number(config.commands?.hotReloadIntervalMs) || 30_000)
});
services.commandMode = commandMode;
const preferredCommandMode = store.getGlobal()?.commandRuntimeMode || config.commands?.runtimeMode || 'normal';
const loaded = await commandMode.initialize(preferredCommandMode);
const assets = services.assets;
if (!assets) throw new Error('O cog de assets não foi carregado; inicialização interrompida antes de abrir a sessão.');
logger.info({ ...loaded, revision: registry.revision, platform: runtimePlatform, database: store.databaseStatus?.() }, 'Comandos da Aiko-MD V8.7 carregados');

const maxRssMB = Number(config.security?.memory?.maxRssMB) || runtimeLimits.maxBotMemoryMB;
const healthMonitor = new HealthMonitor({
  logger,
  maxRssMB,
  onPressure: (status) => services.relieveLag({
    aggressive: status?.mode === 'critical',
    source: `automatic-${status?.mode || 'busy'}`
  })
}).start();
services.healthMonitor = healthMonitor;

const handleMessage = createMessageHandler({
  registry,
  config,
  store,
  logger,
  metadataCache,
  activity,
  legacyCommands,
  assets,
  ai,
  services
});
const handleGroupParticipants = createGroupParticipantsHandler({
  config,
  store,
  logger,
  metadataCache
});

function classifyMessage(message) {
  const text = getText(message?.message).trim();
  const parsed = parseCommand(text, config.prefix);
  if (!parsed) {
    const context = message?.message?.extendedTextMessage?.contextInfo
      || message?.message?.imageMessage?.contextInfo
      || message?.message?.videoMessage?.contextInfo
      || null;
    if (context?.stanzaId || /(?:^|\s)(?:pixel|aiko|sakura)(?:$|\s|[,.!?])/i.test(text)) return 'interactive';
    return 'passive';
  }
  const command = registry.resolve(parsed.command);
  return command?.heavy === true ? 'heavy' : 'command';
}

const messageScheduler = createMessageScheduler({
  handleMessage,
  classifyMessage,
  logger,
  commandConcurrency: Number(process.env.SAKURA_COMMAND_CONCURRENCY) || runtimeLimits.commandConcurrency,
  interactiveConcurrency: runtimeLimits.interactiveConcurrency,
  globalCommandConcurrency: runtimeLimits.globalCommandConcurrency,
  globalInteractiveConcurrency: runtimeLimits.globalInteractiveConcurrency,
  globalPassiveConcurrency: runtimeLimits.globalPassiveConcurrency,
  passiveMaxPendingPerChat: runtimeLimits.passiveMaxPendingPerChat,
  interactiveMaxPendingPerChat: runtimeLimits.interactiveMaxPendingPerChat,
  commandMaxPendingPerChat: runtimeLimits.commandMaxPendingPerChat,
  globalHeavyConcurrency: runtimeLimits.mediaConcurrency
});
services.messageScheduler = messageScheduler;
const runtime = createDualRuntime({
  config,
  logger,
  store,
  registry,
  assets,
  metadataCache,
  messageCache,
  scheduleMessage: messageScheduler.schedule,
  handleGroupParticipants
});
const subscriptionScheduler = new SubscriptionScheduler({
  store,
  config,
  logger,
  getSocket: () => runtime.controller.getFullSocket?.()
});
services.subscriptionScheduler = subscriptionScheduler;

const panelBridge = new PanelBridge({
  rootDir: config.rootDir,
  logger,
  getSocket: () => runtime.controller.getFullSocket?.(),
  config,
  store,
  registry
});
services.panelBridge = panelBridge;
await panelBridge.start();

let shuttingDown = false;
async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Encerrando Aiko-MD V8 sem apagar a sessão');
  healthMonitor.stop();
  subscriptionScheduler.stop();
  await panelBridge.stop().catch(() => {});
  commandMode.stop();
  await runtime.stop().catch((error) => logger.error({ err: error }, 'Falha ao encerrar as conexões'));
  await terminateAllProcesses().catch(() => {});
  await messageScheduler.drain();
  await activity.flush().catch(() => {});
  await flushPanelMessages().catch(() => {});
  await ai.flush?.().catch(() => {});
  await store.close?.().catch(() => store.flush?.().catch(() => {}));
  await releaseInstance?.().catch(() => {});
  process.exit(exitCode);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('beforeExit', () => { if (!shuttingDown) void shutdown('beforeExit'); });
process.on('unhandledRejection', (error) => {
  logger.error({ err: error }, 'Promise rejeitada sem tratamento');
  showFatal(error);
});
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'Exceção não tratada');
  showFatal(error);
  void shutdown('uncaughtException', 1);
});

await runtime.start().then(() => {
  subscriptionScheduler.start();
}).catch(async (error) => {
  showFatal(error);
  await runtime.stop().catch(() => {});
  await releaseInstance?.().catch(() => {});
  process.exitCode = 1;
});
