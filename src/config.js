import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Carregador central da Aiko-MD.
 *
 * A V3 guardava quase tudo em data/config.json. A V4 divide as opções por
 * assunto, mas continua entendendo o arquivo antigo para permitir atualização
 * sem perder sessão, dono, prefixo ou ajustes de mídia.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_DIR = path.join(ROOT, 'config');
const LEGACY_CONFIG_PATH = path.join(ROOT, 'data', 'config.json');

const FILES = Object.freeze({
  bot: path.join(CONFIG_DIR, 'bot.json'),
  ai: path.join(CONFIG_DIR, 'ai.json'),
  media: path.join(CONFIG_DIR, 'media.json'),
  security: path.join(CONFIG_DIR, 'security.json'),
  contracts: path.join(CONFIG_DIR, 'contracts.json'),
  commands: path.join(CONFIG_DIR, 'commands.json'),
  groqKeys: path.join(CONFIG_DIR, 'groq-keys.json')
});

const DEFAULTS = Object.freeze({
  name: 'Pixel',
  version: '9.8.1',
  prefix: '?',
  owners: [],
  creator: {
    name: 'Vinício',
    number: '558120117088'
  },
  timezone: 'America/Recife',
  sessionDir: 'sessions',
  pairingNumber: '',
  fallback: {
    enabled: false,
    name: 'Pixel Minimal desativada',
    prefix: '?',
    sessionDir: 'sessions-minimal',
    pairingNumber: '',
    notifyOwners: true,
    takeoverGraceMs: 15_000,
    updateMode: 'guardian'
  },
  autoRead: true,
  aiAutoResponse: false,
  rejectCalls: true,
  privateVipOnly: false,
  privateFreeMessages: 20,
  maxMediaMB: 48,
  welcome: '🌸 Bem-vindo(a), @user, ao grupo *{group}*!',
  goodbye: 'Até mais, @user. 🌸',
  classicReactions: {
    enabled: true,
    stickers: true,
    audios: true,
    cooldownMs: 4_000
  },
  downloader: {
    ytDlpCommand: '',
    useYutaPlay: true,
    yutaAudioQuality: 128,
    yutaVideoQuality: 360,
    ytDlpDownloadUrl: '',
    maxDurationSeconds: 900,
    maxHeight: 1080,
    maxFps: 60,
    audioQuality: '192K',
    cookiesFile: 'data/cookies.txt',
    youtubeCookiesFile: 'data/youtube-cookies.txt',
    useBrowserCookies: false,
    browserCookies: '',
    userAgent: 'Mozilla/5.0',
    autoDownload: true,
    autoUpdate: false,
    autoUpdateDays: 7
  },
  media: {},
  security: {},
  contracts: {},
  commands: {
    interactiveMenus: true,
    requireRegistration: true,
    loadingHints: false,
    menuCacheTtlSeconds: 300,
    hotReloadIntervalMs: 1500,
    messageReactions: {
      enabled: true,
      start: '🌸',
      success: '🎀',
      error: '🥺',
      denied: '💎'
    }
  },
  ai: {}
});

function readJson(file, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return structuredClone(fallback);
    throw new Error(`Não foi possível ler ${file}: ${error.message}`, { cause: error });
  }
}

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return structuredClone(base);
  const output = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value)
      && output[key] && typeof output[key] === 'object' && !Array.isArray(output[key])) {
      output[key] = deepMerge(output[key], value);
    } else {
      output[key] = structuredClone(value);
    }
  }
  return output;
}

function normalizePhone(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  const backup = `${file}.bak`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  if (fs.existsSync(file)) fs.copyFileSync(file, backup);
  fs.renameSync(temp, file);
}

function validate(config) {
  config.name = String(config.name || DEFAULTS.name).trim() || DEFAULTS.name;
  config.version = String(config.version || DEFAULTS.version).trim() || DEFAULTS.version;
  config.prefix = String(config.prefix || '!');
  if (config.prefix.length < 1 || config.prefix.length > 4) {
    throw new Error('config/bot.json: "prefix" precisa ter entre 1 e 4 caracteres.');
  }

  if (!Array.isArray(config.owners)) {
    throw new Error('config/bot.json: "owners" precisa ser uma lista de números.');
  }
  const creator = config.creator && typeof config.creator === 'object' && !Array.isArray(config.creator)
    ? config.creator : {};
  config.creator = {
    name: String(creator.name || DEFAULTS.creator.name).trim().slice(0, 80),
    number: normalizePhone(creator.number || DEFAULTS.creator.number)
  };
  // O criador tem acesso permanente aos comandos de dono, mesmo ao atualizar
  // uma instalação antiga que tinha owners: [] em config/bot.json.
  config.owners = [...new Set([
    ...config.owners.map(normalizePhone),
    config.creator.number
  ].filter(Boolean))];
  if (process.env.SAKURA_OWNER) {
    config.owners = [...new Set([...config.owners, normalizePhone(process.env.SAKURA_OWNER)].filter(Boolean))];
  }

  config.pairingNumber = normalizePhone(process.env.SAKURA_PAIRING_NUMBER || config.pairingNumber);
  config.fallback = deepMerge(DEFAULTS.fallback, config.fallback || {});
  config.fallback.enabled = false;
  config.fallback.prefix = String(config.fallback.prefix || config.prefix).slice(0, 4) || config.prefix;
  config.fallback.pairingNumber = normalizePhone(
    process.env.SAKURA_FALLBACK_PAIRING_NUMBER || config.fallback.pairingNumber
  );
  config.fallback.takeoverGraceMs = Math.max(5_000, Number(config.fallback.takeoverGraceMs) || 15_000);

  config.autoRead = config.autoRead !== false;
  config.rejectCalls = config.rejectCalls !== false;
  config.privateFreeMessages = Math.max(0, Math.floor(Number(config.privateFreeMessages) || 20));
  config.privateVipOnly = config.privateFreeMessages === 0 && config.privateVipOnly === true;
  config.maxMediaMB = Math.max(1, Number(config.maxMediaMB) || Number(config.media?.maxMediaMB) || 48);

  config.classicReactions = deepMerge(DEFAULTS.classicReactions, config.classicReactions || {});
  config.classicReactions.cooldownMs = Math.max(1_000, Number(config.classicReactions.cooldownMs) || 4_000);

  config.downloader = deepMerge(DEFAULTS.downloader, config.downloader || config.media?.downloader || {});
  config.downloader.maxDurationSeconds = Math.max(30, Number(config.downloader.maxDurationSeconds) || 900);
  config.downloader.maxHeight = Math.min(2160, Math.max(144, Number(config.downloader.maxHeight) || 1080));
  config.downloader.maxFps = Math.min(120, Math.max(1, Number(config.downloader.maxFps) || 60));
  config.downloader.autoUpdateDays = Math.max(1, Number(config.downloader.autoUpdateDays) || 7);
  config.downloader.autoDownload = config.downloader.autoDownload !== false;
  config.downloader.autoUpdate = config.downloader.autoUpdate === true;
  config.downloader.useYutaPlay = config.downloader.useYutaPlay !== false;
  config.downloader.yutaAudioQuality = [92, 128, 256, 320].includes(Number(config.downloader.yutaAudioQuality)) ? Number(config.downloader.yutaAudioQuality) : 128;
  config.downloader.yutaVideoQuality = [144, 360, 480, 720, 1080].includes(Number(config.downloader.yutaVideoQuality)) ? Number(config.downloader.yutaVideoQuality) : 360;

  config.aiAutoResponse = config.ai?.autoResponse ?? config.aiAutoResponse ?? false;
  return config;
}

/** Lê a configuração V8 e importa somente campos antigos ainda compatíveis. */
export function loadConfig() {
  const legacy = readJson(LEGACY_CONFIG_PATH, {});
  const bot = readJson(FILES.bot, {});
  const media = readJson(FILES.media, {});
  const security = readJson(FILES.security, {});
  const contracts = readJson(FILES.contracts, {});
  const commands = readJson(FILES.commands, {});
  const ai = readJson(FILES.ai, {});

  let config = deepMerge(DEFAULTS, legacy);
  config = deepMerge(config, bot);
  config.media = deepMerge(config.media || {}, media);
  config.security = deepMerge(config.security || {}, security);
  config.contracts = deepMerge(config.contracts || {}, contracts);
  config.commands = deepMerge(config.commands || {}, commands);
  config.ai = deepMerge(config.ai || {}, ai);
  config.downloader = deepMerge(config.downloader || {}, media.downloader || {});
  config.maxMediaMB = media.maxMediaMB ?? config.maxMediaMB;
  validate(config);
  // A versão do código instalado prevalece sobre metadados antigos em bot.json.
  // Não reescrevemos as configurações nem as chaves do usuário.
  config.version = readJson(path.join(ROOT, 'package.json'), {}).version || config.version;

  config.rootDir = ROOT;
  config.configDir = CONFIG_DIR;
  config.configPath = FILES.bot;
  config.aiConfigPath = FILES.ai;
  config.groqKeysPath = FILES.groqKeys;
  config.sessionPath = path.resolve(ROOT, config.sessionDir);
  config.fallbackSessionPath = path.resolve(ROOT, config.fallback.sessionDir);
  if (config.fallback.enabled && config.fallbackSessionPath === config.sessionPath) {
    throw new Error('config/bot.json: fallback.sessionDir precisa ser diferente de sessionDir.');
  }
  config.assetsPath = path.join(ROOT, 'assets');
  config.statePath = path.join(ROOT, 'data', 'state.json');
  config.pluginPath = path.join(ROOT, 'plugins');
  return config;
}

/**
 * Salva somente os campos centrais. Configurações específicas continuam nos
 * seus arquivos próprios, o que evita transformar bot.json em um arquivo enorme.
 */
export function saveConfig(config) {
  const bot = {
    name: config.name,
    version: config.version || DEFAULTS.version,
    prefix: config.prefix,
    owners: config.owners || [],
    creator: config.creator || DEFAULTS.creator,
    authors: config.authors || [],
    theme: config.theme || {},
    timezone: config.timezone,
    sessionDir: config.sessionDir,
    pairingNumber: config.pairingNumber || '',
    autoRead: config.autoRead !== false,
    rejectCalls: config.rejectCalls !== false,
    privateFreeMessages: Number(config.privateFreeMessages) || 0,
    maxMediaMB: Number(config.maxMediaMB) || 48,
    fallback: config.fallback,
    welcome: config.welcome,
    goodbye: config.goodbye
  };
  atomicWriteJson(FILES.bot, bot);

  const ai = { ...(config.ai || {}) };
  ai.autoResponse = config.aiAutoResponse === true;
  atomicWriteJson(FILES.ai, ai);
}

export { ROOT, CONFIG_DIR, FILES as CONFIG_FILES, normalizePhone, atomicWriteJson, deepMerge };
