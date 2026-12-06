import { CommandRegistry } from '../lib/command-registry.js';
import { CogLoader } from '../core/cog-loader.js';
import { loadIndexCommands } from '../index-fallback.js';

function normalizeMode(value) {
  const mode = String(value || '').trim().toLocaleLowerCase('pt-BR');
  if (['index', 'indice', 'índice', 'fallback', 'yuta', 'monolitico', 'monolítico'].includes(mode)) return 'index';
  return 'normal';
}

/**
 * Alterna ao vivo entre:
 * - normal: descoberta modular + hot reload;
 * - index: índice estático de todos os comandos, sem varredura contínua.
 *
 * A conexão do WhatsApp e a sessão não são recriadas.
 */
export class CommandModeManager {
  constructor({ rootDir, registry, services, store, logger, hotReload = false, hotReloadIntervalMs = 30_000 }) {
    this.rootDir = rootDir;
    this.registry = registry;
    this.services = services;
    this.store = store;
    this.logger = logger;
    this.hotReload = Boolean(hotReload);
    this.hotReloadIntervalMs = Math.max(15_000, Number(hotReloadIntervalMs) || 30_000);
    this.mode = 'starting';
    this.loader = null;
    this.lastReport = null;
    this.lastError = null;
    this.changedAt = null;
    this.queue = Promise.resolve();
  }

  initialize(preferred = 'normal') {
    const requested = normalizeMode(preferred);
    return this.#enqueue(async () => {
      try {
        return await this.#activate(requested, { persist: false });
      } catch (error) {
        if (requested === 'index') throw error;
        this.logger?.error?.({ err: error }, 'Modo normal falhou; ativando o índice fallback');
        this.lastError = error.message;
        return this.#activate('index', { persist: true, fallbackReason: error.message });
      }
    });
  }

  switchMode(mode, { force = false } = {}) {
    const requested = normalizeMode(mode);
    return this.#enqueue(async () => {
      if (!force && requested === this.mode) return this.status();
      try {
        return await this.#activate(requested, { persist: true });
      } catch (error) {
        this.lastError = error.message;
        this.logger?.error?.({ err: error, requested }, 'Não foi possível trocar o modo de comandos');
        throw error;
      }
    });
  }

  refresh() {
    return this.switchMode(this.mode === 'index' ? 'index' : 'normal', { force: true });
  }

  status() {
    return {
      mode: this.mode,
      commands: this.registry.list().length,
      files: Number(this.lastReport?.files || 0),
      errors: Array.isArray(this.lastReport?.errors) ? this.lastReport.errors.length : 0,
      hotReload: this.mode === 'normal' && Boolean(this.loader?.watchTimer),
      changedAt: this.changedAt,
      lastError: this.lastError,
      fallbackReason: this.lastReport?.fallbackReason || null
    };
  }

  stop() {
    this.loader?.stopWatching?.();
  }

  #enqueue(task) {
    const operation = this.queue.catch(() => {}).then(task);
    this.queue = operation.catch(() => {});
    return operation;
  }

  async #build(mode) {
    const tempRegistry = new CommandRegistry();
    const serviceSnapshot = new Map(Object.entries(this.services));
    const previousRegistry = this.services.registry;
    this.services.registry = tempRegistry;
    let loader = null;

    try {
      let report;
      if (mode === 'index') {
        report = await loadIndexCommands({
          rootDir: this.rootDir,
          registry: tempRegistry,
          services: this.services,
          logger: this.logger,
          includePlugins: true,
          continueOnError: true
        });
      } else {
        loader = new CogLoader({
          rootDir: this.rootDir,
          registry: tempRegistry,
          services: this.services,
          logger: this.logger
        });
        report = { mode: 'normal', ...(await loader.loadAll()), errors: [] };
      }
      return { tempRegistry, loader, report };
    } catch (error) {
      for (const key of Object.keys(this.services)) {
        if (!serviceSnapshot.has(key)) delete this.services[key];
      }
      for (const [key, value] of serviceSnapshot) this.services[key] = value;
      throw error;
    } finally {
      this.services.registry = previousRegistry;
    }
  }

  async #activate(mode, { persist = true, fallbackReason = null } = {}) {
    const built = await this.#build(mode);

    this.loader?.stopWatching?.();
    this.registry.restore(built.tempRegistry.snapshot());
    this.services.registry = this.registry;

    if (mode === 'normal') {
      built.loader.registry = this.registry;
      built.loader.services = this.services;
      this.loader = built.loader;
      this.services.cogLoader = built.loader;
      if (this.hotReload) {
        await built.loader.startWatching({ intervalMs: this.hotReloadIntervalMs });
      }
    } else {
      this.loader = null;
      this.services.cogLoader = null;
    }

    this.mode = mode;
    this.changedAt = new Date().toISOString();
    this.lastError = fallbackReason || null;
    this.lastReport = { ...built.report, fallbackReason };

    if (persist) {
      await this.store.updateGlobalAtomic((global) => {
        global.commandRuntimeMode = mode;
        global.commandRuntimeChangedAt = this.changedAt;
        global.commandRuntimeLastError = fallbackReason || null;
      }, { immediate: true });
    }

    this.logger?.info?.({ ...this.status() }, `Modo de comandos ${mode} ativado`);
    return this.status();
  }
}
