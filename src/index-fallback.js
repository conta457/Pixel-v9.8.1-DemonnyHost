import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Índice estático de todos os comandos nativos da Aiko.
 *
 * Diferente do modo normal, este modo não precisa varrer src/commands e
 * src/cogs para descobrir os arquivos. A ordem fica congelada neste índice,
 * reduzindo I/O no cartão SD e mantendo uma rota de recuperação caso a
 * descoberta dinâmica ou o hot reload falhem.
 */
export const INDEX_COMMAND_FILES = Object.freeze([
  './commands/assets.js',
  './commands/setup.js',
  './commands/core.js',
  './commands/group.js',
  './commands/community.js',
  './commands/fun.js',
  './commands/games.js',
  './commands/media.js',
  './commands/downloads.js',
  './commands/owner.js',
  './commands/ai.js',
  './commands/v2.js',
  './commands/classic.js',
  './commands/quizzes.js',
  './cogs/commercial-v5.js',
  './cogs/controls-v451.js',
  './cogs/donations-v451.js',
  './cogs/database-transfer-v810.js',
  './cogs/economy-v5.js',
  './cogs/economy-v820.js',
  './cogs/economy-v830.js',
  './cogs/economy-v860.js',
  './cogs/group-plugins.js',
  './cogs/group-v4.js',
  './cogs/info-v4.js',
  './cogs/menu-gif-v5.js',
  './cogs/owner-admin-v720.js',
  './cogs/owner-tools.js',
  './cogs/private-welcome-v5.js',
  './cogs/ranks-v451.js',
  './cogs/relationships-v5.js',
  './cogs/system-tools.js',
  './cogs/whatsapp-status-v810.js'
]);

function conventionSetup(module) {
  if (typeof module?.default === 'function') return module.default;
  if (typeof module?.default?.setup === 'function') return module.default.setup;
  if (typeof module?.setup === 'function') return module.setup;
  const key = Object.keys(module || {}).find((name) => /^register[A-Z]/.test(name) && typeof module[name] === 'function');
  return key ? module[key] : null;
}

async function walkPlugins(directory) {
  const output = [];
  let entries = [];
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return output; }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_') || entry.name === 'quarantine') continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) output.push(...await walkPlugins(full));
    else if (/\.(?:m?js)$/i.test(entry.name)) output.push(full);
  }
  return output.sort((a, b) => a.localeCompare(b));
}

async function registerModule({ module, source, registry, services }) {
  if (typeof module.createAssetCommands === 'function') {
    services.assets = await module.createAssetCommands(registry, services.config);
    return;
  }
  if (typeof module.registerClassicCommands === 'function') {
    module.registerClassicCommands(registry, {
      config: services.config,
      legacyCommands: services.legacyCommands,
      assets: services.assets
    });
    return;
  }

  const setup = conventionSetup(module);
  if (!setup) throw new Error('O arquivo não exporta setup/default nem register*Commands.');
  if (module.default?.setup || module.setup || typeof module.default === 'function') {
    await setup({ registry, services });
  } else {
    await setup(registry, services);
  }
}

async function loadOne({ url, source, registry, services }) {
  const module = await import(url);
  await registry.withSource(source, () => registerModule({ module, source, registry, services }));
}

/**
 * Carrega todos os comandos pelo índice único. Arquivos defeituosos são
 * isolados e os demais continuam disponíveis, que é o comportamento esperado
 * de um fallback real.
 */
export async function loadIndexCommands({
  rootDir,
  registry,
  services,
  logger,
  includePlugins = true,
  continueOnError = true
}) {
  const loaded = [];
  const errors = [];

  for (const relative of INDEX_COMMAND_FILES) {
    const source = relative.replace(/^\.\//, 'src/');
    try {
      await loadOne({
        url: new URL(relative, import.meta.url).href,
        source,
        registry,
        services
      });
      loaded.push(source);
    } catch (error) {
      errors.push({ source, message: error.message });
      logger?.error?.({ err: error, source }, 'Comando do índice falhou e foi isolado');
      if (!continueOnError) throw error;
    }
  }

  if (includePlugins) {
    const pluginFiles = await walkPlugins(path.join(rootDir, 'plugins'));
    for (const file of pluginFiles) {
      const source = path.relative(rootDir, file).replaceAll(path.sep, '/');
      try {
        const stat = await fs.stat(file);
        await loadOne({
          url: `${pathToFileURL(file).href}?index=${Math.trunc(stat.mtimeMs)}-${stat.size}`,
          source,
          registry,
          services
        });
        loaded.push(source);
      } catch (error) {
        errors.push({ source, message: error.message });
        logger?.error?.({ err: error, source }, 'Plugin do índice foi isolado');
      }
    }
  }

  if (!services.assets) throw new Error('O índice não conseguiu carregar o provedor de assets.');
  if (!registry.list().length) throw new Error('O índice não carregou nenhum comando.');

  return {
    mode: 'index',
    files: loaded.length,
    commands: registry.list().length,
    errors,
    loaded
  };
}
