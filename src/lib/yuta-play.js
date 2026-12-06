import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(MODULE_DIR, '../..');
const VENDOR_ROOT = path.join(PROJECT_ROOT, 'vendor', 'yuta-play');
const VENDOR_PACKAGE = path.join(VENDOR_ROOT, 'package.json');
const VREDEN_PACKAGE = path.join(VENDOR_ROOT, 'node_modules', '@vreden', 'youtube_scraper', 'package.json');
const requireVendor = createRequire(VENDOR_PACKAGE);
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/133.0.0.0 Mobile Safari/537.36';

let providerCache = null;

function getProvider() {
  if (providerCache) return providerCache;
  if (!fs.existsSync(VREDEN_PACKAGE)) {
    throw new Error('O motor de play migrado do YutaBot não foi encontrado no pacote completo.');
  }
  providerCache = requireVendor('@vreden/youtube_scraper');
  return providerCache;
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || '').trim());
}

function isYouTubeUrl(value) {
  try {
    const host = new URL(String(value)).hostname.toLocaleLowerCase('en-US');
    return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
  } catch {
    return false;
  }
}

function sanitizeFilename(value, extension) {
  const clean = String(value || 'aiko')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'aiko';
  return clean.toLocaleLowerCase('en-US').endsWith(`.${extension}`)
    ? clean
    : `${clean}.${extension}`;
}

function normalizeAudioQuality(value) {
  const quality = Number(value);
  return [92, 128, 256, 320].includes(quality) ? quality : 128;
}

function normalizeVideoQuality(value) {
  const quality = Number(value);
  return [144, 360, 480, 720, 1080].includes(quality) ? quality : 360;
}

async function resolveVideo(query) {
  const input = String(query || '').trim();
  if (!input) throw new Error('Informe o nome ou o link da música.');
  if (isHttpUrl(input)) {
    if (!isYouTubeUrl(input)) throw new Error('O motor Yuta aceita apenas links do YouTube.');
    return { url: input, title: '' };
  }

  const provider = getProvider();
  const response = await provider.search(input);
  const video = response?.results?.find((entry) => entry?.type === 'video' && entry?.url);
  if (!video) throw new Error('Não encontrei essa música no YouTube.');
  return video;
}

async function readRemoteBuffer(url, maxBytes) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'user-agent': USER_AGENT,
      accept: '*/*',
      referer: 'https://save-tube.com/'
    },
    signal: AbortSignal.timeout(4 * 60_000)
  });
  if (!response.ok || !response.body) {
    throw new Error(`O servidor de mídia respondeu HTTP ${response.status || 'desconhecido'}.`);
  }

  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new Error('O arquivo ultrapassa o limite de mídia da Aiko.');

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('O arquivo ultrapassa o limite de mídia da Aiko.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

export function yutaPlayRuntimeInfo() {
  let version = null;
  try {
    version = JSON.parse(fs.readFileSync(VREDEN_PACKAGE, 'utf8')).version || null;
  } catch {}
  return {
    available: fs.existsSync(VREDEN_PACKAGE),
    version,
    mode: 'vendor-isolado',
    python: false,
    npmInstallAtBoot: false
  };
}

export async function searchWithYutaPlay(query, limit = 8) {
  const input = String(query || '').trim();
  if (!input) throw new Error('Informe algo para pesquisar.');
  const provider = getProvider();
  const response = await provider.search(input);
  if (!response?.status || !Array.isArray(response.results)) {
    throw new Error(response?.message || 'A pesquisa do YouTube falhou.');
  }
  return response.results
    .filter((entry) => entry?.type === 'video' && entry?.url)
    .slice(0, Math.max(1, Math.min(15, Number(limit) || 8)));
}

export async function downloadWithYutaPlay(config, query, mode = 'audio', { onProgress } = {}) {
  const actualMode = mode === 'video' ? 'video' : 'audio';
  const maxBytes = Math.max(1, Number(config.maxMediaMB) || 48) * 1024 * 1024;
  const maxDuration = Math.max(30, Number(config.downloader?.maxDurationSeconds) || 900);
  onProgress?.({ percent: 8, detail: 'Pesquisando pelo motor do YutaBot...' });

  const video = await resolveVideo(query);
  const provider = getProvider();
  onProgress?.({ percent: 22, detail: 'Preparando o link de mídia...' });

  const response = actualMode === 'audio'
    ? await provider.ytmp3(video.url, normalizeAudioQuality(config.downloader?.yutaAudioQuality))
    : await provider.ytmp4(video.url, normalizeVideoQuality(config.downloader?.yutaVideoQuality));

  const download = response?.download;
  if (!response?.status || !download?.status || !download?.url) {
    throw new Error(response?.message || download?.message || 'O provedor do YutaBot não gerou o arquivo.');
  }

  const metadata = response.metadata || video || {};
  const duration = Number(metadata.seconds || metadata.duration?.seconds || 0);
  if (duration > maxDuration) throw new Error('O vídeo ultrapassa o limite de duração configurado.');

  onProgress?.({ percent: 45, detail: 'Baixando pelo servidor alternativo...' });
  const buffer = await readRemoteBuffer(download.url, maxBytes);
  onProgress?.({ percent: 96, detail: 'Preparando o envio...' });

  const extension = actualMode === 'audio' ? 'mp3' : 'mp4';
  const title = metadata.title || video.title || download.filename || 'Aiko';
  return {
    buffer,
    filename: sanitizeFilename(download.filename || title, extension),
    size: buffer.length,
    sourceKind: 'youtube',
    strategy: 'yuta-savetube',
    media: actualMode === 'video' ? {
      width: 0,
      height: normalizeVideoQuality(config.downloader?.yutaVideoQuality),
      fps: 0,
      providerQuality: download.quality || ''
    } : null,
    metadata: {
      title,
      url: metadata.url || video.url,
      duration,
      durationText: metadata.timestamp || metadata.duration?.timestamp || '',
      thumbnail: metadata.thumbnail || metadata.image || '',
      channel: metadata.author?.name || metadata.channel || metadata.uploader || ''
    }
  };
}
