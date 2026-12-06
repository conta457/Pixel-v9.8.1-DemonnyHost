import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { TransformStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { runProcess, commandExists } from './process.js';
import { bundledFfmpegPath } from './toolchain.js';
import { withTempDir } from './media.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(MODULE_DIR, '../..');
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0';
const RESOLUTION_CACHE_MS = 10 * 60_000;
const MAX_BINARY_BYTES = 100 * 1024 * 1024;
let resolvedYtDlpCache = null;
let resolvedYtDlpCacheAt = 0;
let standaloneInstallPromise = null;

const AUTH_OR_BLOCK_PATTERNS = [
  /sign in to confirm/i,
  /confirm you.?re not a bot/i,
  /login required/i,
  /private video/i,
  /cookies/i,
  /http error 403/i,
  /forbidden/i,
  /po token/i,
  /bot.?check/i
];

function normalizeNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

// Executáveis independentes oficiais, gerenciados sem pip ou Python do sistema.
export function platformAssetFor(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'yt-dlp_linux';
  if (platform === 'linux' && arch === 'arm64') return 'yt-dlp_linux_aarch64';
  if (platform === 'win32' && arch === 'x64') return 'yt-dlp.exe';
  if (platform === 'win32' && arch === 'arm64') return 'yt-dlp_arm64.exe';
  if (platform === 'darwin' && ['x64', 'arm64'].includes(arch)) return 'yt-dlp_macos';
  return null;
}

export function runtimeMediaInfo() {
  return {
    platform: process.platform,
    arch: process.arch,
    installer: 'official-standalone',
    ytDlpAsset: platformAssetFor(),
    supported: Boolean(platformAssetFor())
  };
}

function standaloneDirectory(config) {
  return path.resolve(config.rootDir || PROJECT_ROOT, '.tools', 'yt-dlp');
}

function standaloneYtDlpPath(config) {
  const asset = platformAssetFor();
  if (!asset) return null;
  return path.join(standaloneDirectory(config), asset);
}

function previousStandaloneYtDlpPath(config) {
  const current = standaloneYtDlpPath(config);
  return current ? `${current}.previous` : null;
}

async function isExecutable(file) {
  try {
    await fs.access(file, fsSync.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function verifyYtDlpInvocation(command, prefixArgs = []) {
  await runProcess(command, [...prefixArgs, '--version'], {
    timeoutMs: 30_000,
    maxOutputBytes: 128 * 1024
  });
  return prefixArgs.length ? { command, prefixArgs } : command;
}

async function verifyYtDlp(file) {
  return verifyYtDlpInvocation(file);
}

export function clearYtDlpResolutionCache() {
  resolvedYtDlpCache = null;
  resolvedYtDlpCacheAt = 0;
}

function latestStandaloneUrl(asset) {
  return `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${encodeURIComponent(asset)}`;
}

async function downloadStandaloneBinary(url, destination) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'user-agent': 'Aiko-MD/9.8.1 downloader',
      accept: 'application/octet-stream'
    },
    signal: AbortSignal.timeout(8 * 60_000)
  });

  if (!response.ok || !response.body) {
    throw new Error(`GitHub respondeu HTTP ${response.status || 'desconhecido'} ao baixar o yt-dlp.`);
  }

  const declaredSize = Number(response.headers.get('content-length') || 0);
  if (declaredSize > MAX_BINARY_BYTES) {
    throw new Error('O executável recebido ultrapassou o limite de segurança.');
  }

  await fs.mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.download-${process.pid}-${Date.now()}${process.platform === 'win32' ? '.exe' : ''}`;
  let received = 0;
  const limiter = new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > MAX_BINARY_BYTES) {
        controller.error(new Error('O download do yt-dlp ultrapassou o limite de segurança.'));
        return;
      }
      controller.enqueue(chunk);
    }
  });

  try {
    const body = response.body.pipeThrough(limiter);
    await pipeline(
      Readable.fromWeb(body),
      fsSync.createWriteStream(temporary, { mode: 0o755 })
    );
    await fs.chmod(temporary, 0o755);

    // Valida o arquivo novo antes de substituir o executável funcional.
    // Assim, queda de rede ou download corrompido não quebra o !play atual.
    await verifyYtDlp(temporary);

    const previous = `${destination}.previous`;
    if (fsSync.existsSync(destination)) {
      await fs.copyFile(destination, previous).catch(() => {});
      await fs.chmod(previous, 0o755).catch(() => {});
    }
    await fs.rename(temporary, destination);
    return destination;
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function installStandaloneYtDlp(config, { force = false } = {}) {
  if (standaloneInstallPromise) return standaloneInstallPromise;

  standaloneInstallPromise = (async () => {
    const asset = platformAssetFor();
    if (!asset) {
      throw new Error(`Não há executável yt-dlp automático para ${process.platform}/${process.arch}; configure downloader.ytDlpCommand.`);
    }

    const destination = standaloneYtDlpPath(config);

    if (!force && destination && await isExecutable(destination)) {
      try {
        return await verifyYtDlp(destination);
      } catch {
        // Não apaga ainda: o arquivo anterior pode ser restaurado se o download falhar.
      }
    }

    if (!destination) throw new Error('Não foi possível definir o caminho local do yt-dlp.');
    const configuredUrl = String(config.downloader?.ytDlpDownloadUrl || '').trim();
    await downloadStandaloneBinary(configuredUrl || latestStandaloneUrl(asset), destination);

    try {
      const verified = await verifyYtDlp(destination);
      clearYtDlpResolutionCache();
      return verified;
    } catch (error) {
      const previous = previousStandaloneYtDlpPath(config);
      if (previous && await isExecutable(previous)) {
        await fs.copyFile(previous, destination).catch(() => {});
        await fs.chmod(destination, 0o755).catch(() => {});
      }
      throw new Error(`O executável do yt-dlp foi baixado, mas não iniciou: ${error.message}`);
    }
  })();

  try {
    return await standaloneInstallPromise;
  } finally {
    standaloneInstallPromise = null;
  }
}

export async function updateYtDlp(config) {
  // A instalação é atômica: o binário atual só é trocado depois que o novo
  // executável responde a --version. Não removemos a versão funcional antes.
  clearYtDlpResolutionCache();
  return installStandaloneYtDlp(config, { force: true });
}

function isLegacyCommand(value) {
  const normalized = String(value || '').replace(/\\/g, '/').toLocaleLowerCase('en-US');
  return normalized.includes('.venv-ytdlp/');
}

async function resolveConfiguredYtDlp(config) {
  const configured = String(config.downloader?.ytDlpCommand || '').trim();
  if (!configured || isLegacyCommand(configured)) return null;

  const candidate = path.isAbsolute(configured)
    ? configured
    : path.resolve(config.rootDir || PROJECT_ROOT, configured);

  if (fsSync.existsSync(candidate)) {
    await fs.chmod(candidate, 0o755).catch(() => {});
    try { return await verifyYtDlp(candidate); } catch {}
  }

  if (await commandExists(configured)) {
    try { return await verifyYtDlp(configured); } catch {}
  }
  return null;
}

async function resolveExistingYtDlp(config) {
  const configured = await resolveConfiguredYtDlp(config);
  if (configured) return configured;

  const localStandalone = standaloneYtDlpPath(config);
  if (localStandalone && await isExecutable(localStandalone)) {
    try {
      return await verifyYtDlp(localStandalone);
    } catch {
      // Tenta a cópia anterior antes de baixar novamente.
    }
  }

  const previousStandalone = previousStandaloneYtDlpPath(config);
  if (previousStandalone && await isExecutable(previousStandalone)) {
    try {
      await verifyYtDlp(previousStandalone);
      await fs.copyFile(previousStandalone, localStandalone);
      await fs.chmod(localStandalone, 0o755);
      return await verifyYtDlp(localStandalone);
    } catch {}
  }

  if (await commandExists('yt-dlp')) {
    try { return await verifyYtDlp('yt-dlp'); } catch {}
  }
  return null;
}

async function resolveYtDlpUncached(config) {
  const existing = await resolveExistingYtDlp(config);
  if (existing) return existing;

  if (config.downloader?.autoDownload !== false) {
    try {
      return await installStandaloneYtDlp(config);
    } catch (error) {
      throw new Error(`Não consegui baixar o yt-dlp oficial pelo Node.js: ${error.message}`);
    }
  }

  throw new Error('yt-dlp não encontrado. Ative downloader.autoDownload ou use !atualizarytdlp.');
}

export async function resolveYtDlp(config) {
  if (resolvedYtDlpCache && Date.now() - resolvedYtDlpCacheAt < RESOLUTION_CACHE_MS) {
    return resolvedYtDlpCache;
  }
  const resolved = await resolveYtDlpUncached(config);
  resolvedYtDlpCache = resolved;
  resolvedYtDlpCacheAt = Date.now();
  return resolved;
}

function executableParts(resolved) {
  return typeof resolved === 'string'
    ? { command: resolved, prefixArgs: [] }
    : resolved;
}

export function isTikTokUrl(value) {
  try {
    const host = new URL(String(value)).hostname.toLocaleLowerCase('en-US');
    return host === 'tiktok.com' || host.endsWith('.tiktok.com') || host === 'vm.tiktok.com';
  } catch {
    return false;
  }
}

export function isInstagramUrl(value) {
  try {
    const host = new URL(String(value)).hostname.toLocaleLowerCase('en-US');
    return host === 'instagram.com' || host.endsWith('.instagram.com') || host === 'instagr.am';
  } catch {
    return false;
  }
}

// Compartilhamentos do TikTok/Instagram costumam vir com texto antes do link.
// Entregamos ao yt-dlp apenas a URL, sem transformar o resto em pesquisa.
export function normalizeMediaQuery(value) {
  const input = String(value || '').trim();
  const match = input.match(/https?:\/\/[^\s<>"'`]+|www\.[^\s<>"'`]+/i);
  if (!match) return input;
  const url = match[0].replace(/[),.;!?]+$/g, '');
  return /^www\./i.test(url) ? `https://${url}` : url;
}

export function buildYtSearchArgs(query, limit = 6) {
  const size = Math.max(1, Math.min(15, Math.floor(Number(limit) || 6)));
  const term = String(query || '').trim();
  if (!term) throw new Error('Informe um nome para pesquisar no YouTube.');
  return [
    '--ignore-config', '--no-warnings', '--skip-download',
    '--flat-playlist', '--dump-json', '--force-ipv4',
    '--js-runtimes', `node:${process.execPath}`,
    '--remote-components', 'ejs:github',
    `ytsearch${size}:${term}`
  ];
}

export function parseYtSearchResults(output, limit = 6) {
  const size = Math.max(1, Math.min(15, Math.floor(Number(limit) || 6)));
  const results = [];
  for (const row of String(output || '').split(/\r?\n/)) {
    if (!row.trim()) continue;
    let item;
    try { item = JSON.parse(row); } catch { continue; }
    const id = String(item.id || '').trim();
    const url = /^https?:\/\//i.test(String(item.webpage_url || ''))
      ? item.webpage_url
      : (/^[\w-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : '');
    if (!url || !isYouTubeUrl(url)) continue;
    const duration = Math.max(0, Math.floor(Number(item.duration) || 0));
    const minutes = Math.floor(duration / 60);
    const seconds = String(duration % 60).padStart(2, '0');
    results.push({
      title: String(item.title || 'Sem título'),
      url,
      timestamp: duration ? `${minutes}:${seconds}` : '',
      views: Number(item.view_count || item.viewCount || 0),
      author: { name: String(item.channel || item.uploader || '') }
    });
    if (results.length >= size) break;
  }
  return results;
}

export async function searchWithYtDlp(config, query, limit = 6) {
  const resolved = executableParts(await resolveYtDlp(config));
  const { stdout } = await runProcess(resolved.command, [
    ...resolved.prefixArgs,
    ...buildYtSearchArgs(query, limit)
  ], { timeoutMs: 90_000, maxOutputBytes: 3 * 1024 * 1024 });
  const results = parseYtSearchResults(stdout, limit);
  if (!results.length) throw new Error('O yt-dlp local não encontrou resultados para essa pesquisa.');
  return results;
}

export function isYouTubeUrl(value) {
  try {
    const host = new URL(String(value)).hostname.toLocaleLowerCase('en-US');
    return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
  } catch {
    return false;
  }
}

function resolveConfiguredFile(config, configured) {
  if (!configured) return null;
  const file = path.isAbsolute(configured)
    ? configured
    : path.resolve(config.rootDir || PROJECT_ROOT, configured);
  return fsSync.existsSync(file) ? file : null;
}

function cookieFile(config, sourceKind) {
  if (sourceKind === 'tiktok' || sourceKind === 'instagram') {
    return resolveConfiguredFile(config, config.downloader?.cookiesFile);
  }
  if (sourceKind === 'youtube') {
    return resolveConfiguredFile(config, config.downloader?.youtubeCookiesFile);
  }
  return null;
}

function sourceFor(query, sourceKind) {
  if (/^https?:\/\//i.test(query)) return query;
  if (sourceKind === 'tiktok') throw new Error('Use um link completo do TikTok.');
  if (sourceKind === 'instagram') throw new Error('Use um link completo do Instagram.');
  return `ytsearch1:${query}`;
}

function firefoxCookieSources(config) {
  if (config.downloader?.useBrowserCookies === false) return [];

  const configured = String(config.downloader?.browserCookies || '').trim();
  const candidates = [];
  if (configured) candidates.push(configured);

  const home = os.homedir();
  const flatpak = path.join(home, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox');
  const native = path.join(home, '.mozilla', 'firefox');

  if (fsSync.existsSync(flatpak)) candidates.push(`firefox:${flatpak}`);
  if (fsSync.existsSync(native)) candidates.push(`firefox:${native}`);
  return [...new Set(candidates.filter((value) => value && value !== 'firefox'))];
}

function commonArgs(config, outputTemplate, sourceKind, {
  impersonate = true,
  browserCookies = null,
  extractorArgs = null,
  forceIpv4 = true,
  useCookieFile = false
} = {}) {
  const maxDuration = normalizeNumber(config.downloader?.maxDurationSeconds, 900);
  const maxMediaMB = normalizeNumber(config.maxMediaMB, 48);
  const args = [
    '--ignore-config',
    '--no-playlist',
    '--no-warnings',
    '--newline',
    '--progress-template', 'download:SAKURA_PROGRESS:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--restrict-filenames',
    '--no-part',
    '--write-info-json',
    '--retries', '6',
    '--fragment-retries', '6',
    '--extractor-retries', '3',
    '--socket-timeout', '25',
    '--retry-sleep', 'http:exp=1:8',
    '--retry-sleep', 'fragment:exp=1:8',
    '--concurrent-fragments', '3',
    '--http-chunk-size', '9M',
    '--max-filesize', `${maxMediaMB}M`,
    '--match-filter', `duration <= ${maxDuration}`,
    '--js-runtimes', `node:${process.execPath}`,
    '--remote-components', 'ejs:github',
    '--user-agent', String(config.downloader?.userAgent || DEFAULT_USER_AGENT),
    '-o', outputTemplate
  ];

  if (forceIpv4) args.push('--force-ipv4');

  // O yt-dlp cria o processo FFmpeg por conta própria. Por isso, apenas
  // mapear `ffmpeg` em runProcess() não basta: precisamos informar ao yt-dlp
  // o caminho do binário fornecido pelo pacote npm.
  const npmFfmpeg = bundledFfmpegPath();
  if (npmFfmpeg) args.push('--ffmpeg-location', npmFfmpeg);

  const cookies = useCookieFile ? cookieFile(config, sourceKind) : null;
  if (cookies) args.push('--cookies', cookies);
  if (browserCookies) args.push('--cookies-from-browser', browserCookies);
  if (sourceKind === 'tiktok' && impersonate) args.push('--impersonate', 'chrome');
  if (extractorArgs) args.push('--extractor-args', extractorArgs);

  return args;
}

function modeArgs(config, mode, strategy = 'default', sourceKind = 'generic') {
  const maxHeight = normalizeNumber(config.downloader?.maxHeight, 1080);
  const maxFps = normalizeNumber(config.downloader?.maxFps, 60);

  if (mode === 'audio') {
    const format = strategy === 'youtube-hls'
      ? 'ba[protocol^=m3u8]/ba/b'
      : 'ba/b';
    return [
      '-f', format,
      '-x',
      '--audio-format', 'mp3',
      '--audio-quality', String(config.downloader?.audioQuality || '192K'),
      '--postprocessor-args', 'ffmpeg:-vn -ar 44100 -ac 2'
    ];
  }

  if (sourceKind === 'tiktok' || sourceKind === 'instagram') {
    return [
      '-f', 'b[ext=mp4]/b',
      '--remux-video', 'mp4',
      '--postprocessor-args', 'ffmpeg:-movflags +faststart'
    ];
  }

  const format = strategy === 'youtube-hls'
    ? `b[protocol^=m3u8][height<=${maxHeight}][fps<=${maxFps}]/b[height<=${maxHeight}][fps<=${maxFps}]/bv*[height<=${maxHeight}][fps<=${maxFps}]+ba`
    : `bv*[height<=${maxHeight}][fps<=${maxFps}]+ba/b[height<=${maxHeight}][fps<=${maxFps}]/b`;

  const args = [
    '-f', format,
    '-S', `res:${maxHeight},fps:${maxFps},vcodec:h264,acodec:aac,ext:mp4:m4a`,
    '--merge-output-format', 'mp4',
    '--remux-video', 'mp4',
    '--postprocessor-args', 'Merger+ffmpeg_o:-movflags +faststart'
  ];

  if (strategy === 'youtube-hls') {
    args.push('--downloader', 'm3u8:ffmpeg');
  }

  return args;
}

/**
 * Monta uma chamada isolada do yt-dlp. `strategy` é usado internamente para
 * tentar rotas diferentes quando o YouTube responde 403.
 */
export function buildYtDlpArgs(config, query, mode, outputTemplate, {
  impersonate = true,
  strategy = 'default',
  browserCookies = null,
  useCookieFile = false
} = {}) {
  const sourceKind = mode === 'tiktok'
    ? 'tiktok'
    : (isTikTokUrl(query)
        ? 'tiktok'
        : (isInstagramUrl(query)
            ? 'instagram'
            : (isYouTubeUrl(query) || !/^https?:\/\//i.test(query) ? 'youtube' : 'generic')));
  const source = sourceFor(query, sourceKind);
  let extractorArgs = null;

  if (sourceKind === 'youtube') {
    if (strategy === 'youtube-hls') {
      // O cliente web_safari oferece HLS que atualmente não exige PO Token
      // para o download GVS, servindo como fallback para erros 403.
      extractorArgs = 'youtube:player_client=web_safari';
    } else if (strategy === 'youtube-android-vr') {
      extractorArgs = 'youtube:player_client=android_vr';
    } else {
      // A rota principal usa os padrões atuais do yt-dlp. Clientes específicos
      // entram somente nos fallbacks HLS/Android VR.
      extractorArgs = null;
    }
  }

  return {
    sourceKind,
    strategy,
    args: [
      ...commonArgs(config, outputTemplate, sourceKind, {
        impersonate,
        browserCookies,
        extractorArgs,
        useCookieFile
      }),
      ...modeArgs(config, mode === 'tiktok' ? 'video' : mode, strategy, sourceKind),
      source
    ]
  };
}

function rationalToNumber(value) {
  const [numerator, denominator] = String(value || '0/1').split('/').map(Number);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return 0;
  return numerator / denominator;
}

export async function inspectDownloadedVideo(file) {
  const { stdout } = await runProcess('ffprobe', [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate,codec_name',
    '-of', 'json',
    file
  ], { timeoutMs: 30_000, maxOutputBytes: 512 * 1024 });

  const stream = JSON.parse(stdout)?.streams?.[0];
  if (!stream) throw new Error('O arquivo baixado não possui faixa de vídeo.');

  const width = Number(stream.width || 0);
  const height = Number(stream.height || 0);
  const fps = rationalToNumber(stream.avg_frame_rate || stream.r_frame_rate);
  return {
    width,
    height,
    shortSide: Math.min(width, height),
    fps,
    codec: stream.codec_name || ''
  };
}

function rawError(error) {
  return String(error?.message || error || '').replace(/\s+/g, ' ').trim();
}

function isYouTubeRetryable(error) {
  const raw = rawError(error);
  return AUTH_OR_BLOCK_PATTERNS.some((pattern) => pattern.test(raw))
    || /requested format is not available/i.test(raw)
    || /unable to download video data/i.test(raw)
    || /unable to extract/i.test(raw)
    || /connection reset|timed out|temporary failure/i.test(raw);
}

function friendlyError(error, sourceKind) {
  const raw = rawError(error);

  if (/impersonate target .* not available/i.test(raw)) return null;
  if (/requested format is not available/i.test(raw)) {
    return new Error('Não encontrei um formato compatível de até 1080p e 60 FPS.');
  }
  if (/larger than max-filesize|file is larger/i.test(raw)) {
    return new Error('O arquivo ultrapassa o limite de tamanho configurado para o bot.');
  }
  if (/duration.*does not pass filter/i.test(raw)) {
    return new Error('O vídeo ultrapassa o limite de duração configurado.');
  }
  if (/private video|members-only|login required/i.test(raw)) {
    return new Error('Esse conteúdo é privado ou exige uma conta com acesso.');
  }
  if (sourceKind === 'tiktok' && AUTH_OR_BLOCK_PATTERNS.some((pattern) => pattern.test(raw))) {
    return new Error('O TikTok recusou o acesso. Atualize o yt-dlp com !atualizarytdlp e, se o vídeo exigir login, renove data/cookies.txt.');
  }
  if (sourceKind === 'instagram' && AUTH_OR_BLOCK_PATTERNS.some((pattern) => pattern.test(raw))) {
    return new Error('O Instagram restringiu esse conteúdo. Use um Reel público ou configure cookies válidos de uma conta com acesso.');
  }
  if (sourceKind === 'youtube' && /403|forbidden|po token|not a bot/i.test(raw)) {
    return new Error('O YouTube bloqueou o arquivo. A Aiko tentou as rotas normal, HLS, Android VR e cookies do Firefox, mas todas foram recusadas.');
  }
  if (/unsupported url/i.test(raw)) {
    return new Error('Esse link não é reconhecido pelo downloader.');
  }
  if (/ffmpeg.*not found|ffmpeg.*not installed|postprocessing.*ffmpeg/i.test(raw)) {
    return new Error('O conversor de áudio não foi localizado pelo yt-dlp. Reinicie a Aiko e tente novamente.');
  }
  if (/executável independente|github respondeu http|não há executável/i.test(raw)) {
    return new Error('Não consegui preparar o downloader pelo Node.js. Use !atualizarytdlp no privado do bot e tente novamente.');
  }

  return new Error('Não consegui baixar essa mídia agora. Tente novamente em alguns minutos.');
}

async function clearAttemptFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  await Promise.all(entries.map((entry) => fs.rm(path.join(dir, entry.name), {
    recursive: true,
    force: true
  })));
}

function createProgressParser(onProgress) {
  let pending = '';
  return (chunk) => {
    if (typeof onProgress !== 'function') return;
    pending += chunk.toString('utf8');
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() || '';
    for (const line of lines) {
      const match = line.match(/SAKURA_PROGRESS:\s*([0-9.,]+)%?\|([^|]*)\|([^|]*)/i);
      if (!match) continue;
      const percent = Number(match[1].replace(',', '.'));
      if (!Number.isFinite(percent)) continue;
      onProgress({
        percent: Math.max(0, Math.min(94, Math.round(percent * 0.94))),
        speed: match[2].trim(),
        eta: match[3].trim(),
        rawPercent: percent
      });
    }
  };
}

async function runAttempt(resolved, built, onProgress) {
  const parser = createProgressParser(onProgress);
  await runProcess(resolved.command, [...resolved.prefixArgs, ...built.args], {
    timeoutMs: 10 * 60_000,
    maxOutputBytes: 10 * 1024 * 1024,
    onStdout: parser,
    onStderr: parser
  });
}

function youtubeAttempts(config, query, mode, outputTemplate) {
  const attempts = [
    buildYtDlpArgs(config, query, mode, outputTemplate, { strategy: 'default' }),
    buildYtDlpArgs(config, query, mode, outputTemplate, { strategy: 'youtube-hls' }),
    buildYtDlpArgs(config, query, mode, outputTemplate, { strategy: 'youtube-android-vr' })
  ];

  if (cookieFile(config, 'youtube')) {
    attempts.push(buildYtDlpArgs(config, query, mode, outputTemplate, {
      strategy: 'youtube-cookie-file', useCookieFile: true
    }));
  }

  for (const browserCookies of firefoxCookieSources(config)) {
    attempts.push(buildYtDlpArgs(config, query, mode, outputTemplate, {
      strategy: 'youtube-browser', browserCookies
    }));
  }
  return attempts;
}

function genericAttempts(config, query, mode, outputTemplate, first) {
  if (first.sourceKind === 'instagram') {
    const attempts = [first];
    if (cookieFile(config, 'instagram')) {
      attempts.push(buildYtDlpArgs(config, query, mode, outputTemplate, {
        strategy: 'instagram-cookie', useCookieFile: true
      }));
    }
    for (const browserCookies of firefoxCookieSources(config)) {
      attempts.push(buildYtDlpArgs(config, query, mode, outputTemplate, {
        strategy: 'instagram-browser', browserCookies
      }));
    }
    return attempts;
  }
  if (first.sourceKind !== 'tiktok') return [first];

  const attempts = [
    buildYtDlpArgs(config, query, mode, outputTemplate, {
      strategy: 'tiktok-direct', impersonate: false
    }),
    buildYtDlpArgs(config, query, mode, outputTemplate, {
      strategy: 'tiktok-impersonate', impersonate: true
    })
  ];

  if (cookieFile(config, 'tiktok')) {
    attempts.push(
      buildYtDlpArgs(config, query, mode, outputTemplate, {
        strategy: 'tiktok-cookie', impersonate: false, useCookieFile: true
      }),
      buildYtDlpArgs(config, query, mode, outputTemplate, {
        strategy: 'tiktok-cookie-impersonate', impersonate: true, useCookieFile: true
      })
    );
  }

  for (const browserCookies of firefoxCookieSources(config)) {
    attempts.push(
      buildYtDlpArgs(config, query, mode, outputTemplate, {
        strategy: 'tiktok-browser', impersonate: false, browserCookies
      }),
      buildYtDlpArgs(config, query, mode, outputTemplate, {
        strategy: 'tiktok-browser-impersonate', impersonate: true, browserCookies
      })
    );
  }

  const seen = new Set();
  return attempts.filter((attempt) => {
    const key = attempt.args.join('\u0000');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}


function formatDurationText(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${minutes}:${String(secs).padStart(2, '0')}`;
}

async function readDownloadedMetadata(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const infoName = entries
      .filter((entry) => entry.isFile() && /\.info\.json$/i.test(entry.name))
      .map((entry) => entry.name)[0];
    if (!infoName) return null;

    const info = JSON.parse(await fs.readFile(path.join(dir, infoName), 'utf8'));
    const thumbnails = Array.isArray(info.thumbnails) ? info.thumbnails : [];
    const thumbnail = info.thumbnail
      || [...thumbnails].reverse().find((item) => item?.url)?.url
      || '';
    const duration = Number(info.duration || 0);

    return {
      title: info.title || info.fulltitle || '',
      url: info.webpage_url || info.original_url || '',
      duration,
      durationText: info.duration_string || formatDurationText(duration),
      thumbnail,
      channel: info.channel || info.uploader || info.artist || info.creator || ''
    };
  } catch {
    return null;
  }
}

async function findOutput(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const candidates = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => !/\.(part|ytdl|json|description|jpg|jpeg|png|webp)$/i.test(name));

  if (!candidates.length) throw new Error('O download não gerou arquivo de mídia.');

  const stats = await Promise.all(candidates.map(async (name) => ({
    name,
    stat: await fs.stat(path.join(dir, name))
  })));
  stats.sort((a, b) => b.stat.size - a.stat.size);
  return {
    file: path.join(dir, stats[0].name),
    filename: stats[0].name,
    stat: stats[0].stat
  };
}

async function assertMediaToolchain(mode = 'audio') {
  const hasFfmpeg = await commandExists('ffmpeg');
  if (!hasFfmpeg) {
    throw new Error(
      'O FFmpeg npm não foi encontrado. Reinicie a Aiko para que as dependências sejam verificadas.'
    );
  }

  // Áudio não precisa de ffprobe. A versão anterior bloqueava !play mesmo
  // com o FFmpeg npm funcionando, pois exigia ffprobe antes do download.
  if (mode === 'audio') return { ffmpeg: true, ffprobe: false };

  const hasFfprobe = await commandExists('ffprobe');
  return { ffmpeg: true, ffprobe: hasFfprobe };
}

const DOWNLOAD_CONCURRENCY = 2;
let activeDownloads = 0;
const downloadWaiters = [];

async function acquireDownloadSlot() {
  if (activeDownloads < DOWNLOAD_CONCURRENCY) { activeDownloads += 1; return; }
  await new Promise((resolve) => downloadWaiters.push(resolve));
  activeDownloads += 1;
}
function releaseDownloadSlot() {
  activeDownloads = Math.max(0, activeDownloads - 1);
  downloadWaiters.shift()?.();
}

export async function diagnoseYtDlp(config, { install = false } = {}) {
  const found = install ? await resolveYtDlp(config) : await resolveExistingYtDlp(config);
  const [ffmpeg, ffprobe] = await Promise.all([commandExists('ffmpeg'), commandExists('ffprobe')]);
  if (!found) {
    return {
      installed: false,
      version: '',
      command: standaloneYtDlpPath(config) || 'yt-dlp_linux',
      ffmpeg,
      ffprobe,
      concurrency: DOWNLOAD_CONCURRENCY,
      runtime: runtimeMediaInfo()
    };
  }
  const resolved = executableParts(found);
  const { stdout } = await runProcess(resolved.command, [...resolved.prefixArgs, '--version'], {
    timeoutMs: 20_000, maxOutputBytes: 128 * 1024
  });
  return {
    installed: true,
    version: stdout.trim(),
    command: [resolved.command, ...resolved.prefixArgs].join(' '),
    ffmpeg,
    ffprobe,
    concurrency: DOWNLOAD_CONCURRENCY,
    runtime: runtimeMediaInfo()
  };
}

export async function downloadWithYtDlp(config, query, mode = 'audio', { onProgress } = {}) {
  onProgress?.({ percent: 1, detail: 'Aguardando vaga na fila...' });
  await acquireDownloadSlot();
  onProgress?.({ percent: 3, detail: 'Preparando o yt-dlp...' });
  try {

  const actualMode = mode === 'tiktok' ? 'video' : mode;
  const mediaTools = await assertMediaToolchain(actualMode);
  let resolved = executableParts(await resolveYtDlp(config));

  return withTempDir(async (dir) => {
    const outputTemplate = path.join(dir, '%(title).120B [%(id)s].%(ext)s');
    const first = buildYtDlpArgs(config, query, mode, outputTemplate, { impersonate: mode !== 'tiktok' });
    const attempts = first.sourceKind === 'youtube'
      ? youtubeAttempts(config, query, mode, outputTemplate)
      : genericAttempts(config, query, mode, outputTemplate, first);

    let successful = null;
    let lastError = null;

    for (let index = 0; index < attempts.length; index += 1) {
      const built = attempts[index];
      await clearAttemptFiles(dir);
      try {
        onProgress?.({ percent: Math.min(12, 4 + index * 2), detail: `Tentativa ${index + 1} de ${attempts.length}...` });
        await runAttempt(resolved, built, onProgress);
        successful = built;
        break;
      } catch (error) {
        lastError = error;
        if (index === 0 && /ENOENT|permission denied|exec format|cannot execute/i.test(rawError(error))) {
          clearYtDlpResolutionCache();
          resolved = executableParts(await resolveYtDlp(config));
        }

        if (built.sourceKind === 'tiktok' && /impersonate target .* not available/i.test(rawError(error))) {
          const withoutImpersonation = buildYtDlpArgs(config, query, mode, outputTemplate, {
            strategy: `${built.strategy}-no-impersonation`,
            impersonate: false,
            useCookieFile: built.args.includes('--cookies')
          });
          await clearAttemptFiles(dir);
          try {
            onProgress?.({ percent: 10, detail: 'Tentando rota alternativa...' });
            await runAttempt(resolved, withoutImpersonation, onProgress);
            successful = withoutImpersonation;
            break;
          } catch (secondError) {
            lastError = secondError;
          }
        }

        // Antes o laço parava na primeira falha do TikTok, mesmo com rotas
        // alternativas já montadas. As tentativas agora são realmente usadas.
        if (built.sourceKind === 'youtube' && !isYouTubeRetryable(error)) break;
        if (!['youtube', 'tiktok', 'instagram'].includes(built.sourceKind)) break;
      }
    }

    if (!successful) throw friendlyError(lastError, first.sourceKind);

    onProgress?.({ percent: 95, detail: 'Finalizando o arquivo...' });
    const output = await findOutput(dir);
    if (output.stat.size > config.maxMediaMB * 1024 * 1024) {
      throw new Error(`O arquivo excedeu ${config.maxMediaMB} MB.`);
    }

    let media = null;
    if (actualMode === 'video' && mediaTools.ffprobe) {
      onProgress?.({ percent: 97, detail: 'Verificando resolução e FPS...' });
      media = await inspectDownloadedVideo(output.file);
      const maxHeight = normalizeNumber(config.downloader?.maxHeight, 1080);
      const maxFps = normalizeNumber(config.downloader?.maxFps, 60);

      if (media.shortSide > maxHeight) {
        throw new Error(`O vídeo resultou em ${media.width}x${media.height}; o limite é 1080p.`);
      }
      if (media.fps > maxFps + 0.25) {
        throw new Error(`O vídeo resultou em ${media.fps.toFixed(2)} FPS; o limite é ${maxFps} FPS.`);
      }
    }

    onProgress?.({ percent: 99, detail: 'Carregando a mídia para envio...' });
    const metadata = await readDownloadedMetadata(dir);
    return {
      buffer: await fs.readFile(output.file),
      filename: output.filename,
      size: output.stat.size,
      sourceKind: successful.sourceKind,
      strategy: successful.strategy,
      media,
      metadata
    };
  });
  } finally {
    releaseDownloadSlot();
  }
}
