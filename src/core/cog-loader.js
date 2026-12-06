import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PRIORITY = new Map([
  ['setup.js', 10],
  ['core.js', 20],
  ['group.js', 30],
  ['community.js', 35],
  ['fun.js', 40],
  ['games.js', 50],
  ['media.js', 60],
  ['downloads.js', 70],
  ['owner.js', 80],
  ['ai.js', 90],
  ['v2.js', 100],
  ['assets.js', 5],
  ['classic.js', 110]
]);

async function walk(directory) {
  const output = [];
  let entries = [];
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return output; }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_') || entry.name === 'quarantine') continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) output.push(...await walk(full));
    else if (/\.(?:m?js)$/i.test(entry.name) && !/helpers\.js$/i.test(entry.name)) output.push(full);
  }
  return output;
}

function priority(file) {
  if (file.includes(`${path.sep}plugins${path.sep}`)) return 1_000;
  if (file.includes(`${path.sep}cogs${path.sep}`)) return 500;
  return PRIORITY.get(path.basename(file)) ?? 400;
}

function conventionSetup(module) {
  if (typeof module?.default === 'function') return module.default;
  if (typeof module?.default?.setup === 'function') return module.default.setup;
  if (typeof module?.setup === 'function') return module.setup;
  const key = Object.keys(module || {}).find((name) => /^register[A-Z]/.test(name) && typeof module[name] === 'function');
  return key ? module[key] : null;
}

/**
 * Carrega comandos por descoberta de arquivos. Um comando novo só precisa ser
 * colocado em src/cogs ou plugins e exportar `setup({ registry, services })`.
 */
export class CogLoader {
  constructor({ rootDir, registry, services, logger }) {
    this.rootDir = rootDir;
    this.registry = registry;
    this.services = services;
    this.logger = logger;
    this.loaded = new Map();
    this.fingerprints = new Map();
    this.watchTimer = null;
    this.watchScanRunning = false;
    this.watchIntervalMs = 0;
  }

  async discover() {
    const directories = [
      path.join(this.rootDir, 'src', 'commands'), // compatibilidade integral da V3
      path.join(this.rootDir, 'src', 'cogs'),
      path.join(this.rootDir, 'plugins')
    ];
    const files = (await Promise.all(directories.map(walk))).flat();
    return files.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b));
  }

  async loadAll() {
    const files = await this.discover();
    for (const file of files) {
      try { await this.loadFile(file); }
      catch (error) {
        if (file.includes(`${path.sep}plugins${path.sep}`)) {
          this.logger?.error?.({ err: error, file }, 'Plugin ignorado para não impedir a inicialização da Aiko');
          continue;
        }
        throw error;
      }
    }
    return { files: this.loaded.size, commands: this.registry.list().length };
  }

  async loadFile(file, { reload = false } = {}) {
    const absolute = path.resolve(file);
    const source = path.relative(this.rootDir, absolute).replaceAll(path.sep, '/');
    const snapshot = reload ? this.registry.snapshot() : null;
    if (reload) this.registry.unregisterSource(source);

    try {
      const stat = await fs.stat(absolute);
      const url = `${pathToFileURL(absolute).href}?v=${Math.trunc(stat.mtimeMs)}-${stat.size}-${reload ? Date.now() : 0}`;
      const module = await import(url);

      // assets.js é um provedor de serviços da V3, não um cog convencional.
      if (typeof module.createAssetCommands === 'function') {
        await this.registry.withSource(source, async () => {
          this.services.assets = await module.createAssetCommands(this.registry, this.services.config);
        });
      } else if (typeof module.registerClassicCommands === 'function') {
        await this.registry.withSource(source, () => module.registerClassicCommands(this.registry, {
          config: this.services.config,
          legacyCommands: this.services.legacyCommands,
          assets: this.services.assets
        }));
      } else {
        const setup = conventionSetup(module);
        if (!setup) throw new Error('O arquivo não exporta setup/default nem register*Commands.');
        await this.registry.withSource(source, async () => {
          // Cogs V4 recebem um objeto. Os módulos V3 recebem o registry como 1º argumento.
          if (module.default?.setup || module.setup || typeof module.default === 'function') {
            await setup({ registry: this.registry, services: this.services });
          } else {
            await setup(this.registry, this.services);
          }
        });
      }

      this.loaded.set(source, { file: absolute, loadedAt: new Date().toISOString() });
      this.fingerprints.set(source, `${Math.trunc(stat.mtimeMs)}:${stat.size}`);
      this.logger?.info?.({ source }, reload ? 'Cog recarregado' : 'Cog carregado');
      return source;
    } catch (error) {
      if (snapshot) this.registry.restore(snapshot);
      throw new Error(`Falha ao carregar ${source}: ${error.message}`, { cause: error });
    }
  }

  async reloadSource(source) {
    const known = this.loaded.get(source);
    const file = known?.file || path.resolve(this.rootDir, source);
    return this.loadFile(file, { reload: true });
  }

  async startWatching({ intervalMs = 1_500 } = {}) {
    if (this.watchTimer) return;
    this.watchIntervalMs = Math.max(750, Number(intervalMs) || 1_500);
    await this.#scanForChanges({ initial: true });
    this.watchTimer = setInterval(() => {
      void this.#scanForChanges().catch((error) => {
        this.logger?.warn?.({ err: error }, 'Falha ao verificar alterações de comandos');
      });
    }, this.watchIntervalMs);
    this.watchTimer.unref?.();
    this.logger?.info?.({ intervalMs: this.watchIntervalMs }, 'Hot reload automático de comandos ativado');
  }

  stopWatching() {
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
    this.watchIntervalMs = 0;
  }

  async #scanForChanges({ initial = false } = {}) {
    if (this.watchScanRunning) return;
    this.watchScanRunning = true;
    try {
      const files = await this.discover();
      const currentSources = new Set();

      for (const file of files) {
        const absolute = path.resolve(file);
        const source = path.relative(this.rootDir, absolute).replaceAll(path.sep, '/');
        currentSources.add(source);

        // assets.js cria um serviço capturado durante o boot. Os comandos e
        // cogs podem ser recarregados ao vivo; esse provedor continua estável.
        if (source === 'src/commands/assets.js') continue;

        let stat;
        try { stat = await fs.stat(absolute); } catch { continue; }
        const fingerprint = `${Math.trunc(stat.mtimeMs)}:${stat.size}`;
        const previous = this.fingerprints.get(source);

        if (initial || (!previous && this.loaded.has(source))) {
          this.fingerprints.set(source, fingerprint);
          continue;
        }

        if (!this.loaded.has(source)) {
          try {
            await this.loadFile(absolute);
            this.logger?.info?.({ source }, 'Novo comando carregado automaticamente');
          } catch (error) {
            this.logger?.error?.({ err: error, source }, 'Novo comando rejeitado; será tentado novamente');
          }
          continue;
        }

        if (previous !== fingerprint) {
          try {
            await this.loadFile(absolute, { reload: true });
            this.logger?.info?.({ source }, 'Alteração de comando aplicada sem reiniciar a Aiko');
          } catch (error) {
            this.logger?.error?.({ err: error, source }, 'Hot reload falhou; registro anterior foi restaurado');
          }
        }
      }

      for (const [source] of this.loaded) {
        if (source === 'src/commands/assets.js' || currentSources.has(source)) continue;
        const removed = this.registry.unregisterSource(source);
        this.loaded.delete(source);
        this.fingerprints.delete(source);
        if (removed) this.logger?.info?.({ source, commands: removed }, 'Arquivo removido; comandos descarregados automaticamente');
      }
    } finally {
      this.watchScanRunning = false;
    }
  }

  status() {
    return [...this.loaded.entries()].map(([source, value]) => ({
      source,
      ...value,
      hotReload: Boolean(this.watchTimer)
    }));
  }
}
