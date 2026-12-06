import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { runProcess } from './process.js';
import { BufferCache } from './buffer-cache.js';

const conversions = new Map();
const audioBufferCache = new BufferCache({ maxBytes: 48 * 1024 * 1024, ttlMs: 4 * 60 * 60_000 });

async function ensureVoiceNoteOpus(file) {
  const source = await fs.stat(file);
  if (!source.isFile() || source.size < 128) {
    throw new Error(`Áudio inválido ou vazio: ${path.basename(file)}`);
  }

  // Notas de voz do WhatsApp usam OGG/Opus. O cache fica ao lado do acervo,
  // evitando reconverter o mesmo áudio toda vez que um gatilho é disparado.
  const cacheDir = path.join(path.dirname(file), '.ptt-cache');
  const digest = crypto.createHash('sha1')
    .update(`${path.resolve(file)}:${source.size}:${source.mtimeMs}:opus-48k-voip-mobile-v2`)
    .digest('hex')
    .slice(0, 16);
  const base = path.basename(file, path.extname(file))
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 72) || 'audio';
  const output = path.join(cacheDir, `${base}-${digest}.ogg`);

  await fs.mkdir(cacheDir, { recursive: true });
  try {
    const cached = await fs.stat(output);
    if (cached.size > 128) return output;
  } catch {}

  const temporary = `${output}.${process.pid}.${Date.now()}.tmp.ogg`;
  try {
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', file,
      '-map', '0:a:0',
      '-vn',
      '-map_metadata', '-1',
      '-map_chapters', '-1',
      '-fflags', '+genpts',
      '-avoid_negative_ts', 'make_zero',
      '-c:a', 'libopus',
      '-application', 'voip',
      '-b:a', '48k',
      '-vbr', 'on',
      '-compression_level', '10',
      '-frame_duration', '20',
      '-ar', '48000',
      '-ac', '1',
      '-af', 'aresample=async=1:first_pts=0',
      '-f', 'ogg',
      temporary
    ], { timeoutMs: 120_000 });

    const converted = await fs.stat(temporary);
    if (converted.size < 128) throw new Error('O FFmpeg criou uma nota de voz vazia.');
    await fs.rename(temporary, output);
    return output;
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

/**
 * Converte os áudios clássicos para OGG/Opus e os envia como PTT.
 * No Baileys, ptt: true faz o WhatsApp exibir a mídia como nota de voz,
 * em vez do cartão laranja de áudio/música.
 */
export async function buildClassicAudioMessage(file, logger) {
  let pending = conversions.get(file);
  if (!pending) {
    pending = ensureVoiceNoteOpus(file).catch((error) => {
      conversions.delete(file);
      throw error;
    });
    conversions.set(file, pending);
  }

  try {
    const playableFile = await pending;
    const stat = await fs.stat(playableFile);
    const cacheKey = `${playableFile}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    let audio = audioBufferCache.get(cacheKey);
    if (!audio) {
      audio = await fs.readFile(playableFile);
      audioBufferCache.set(cacheKey, audio);
    }
    return {
      audio,
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true
    };
  } catch (error) {
    logger?.error?.({ err: error, file }, 'Não foi possível preparar a nota de voz clássica');
    throw new Error(`Não consegui preparar o áudio ${path.basename(file)} como nota de voz. Verifique se o FFmpeg está instalado.`);
  }
}

export async function inspectClassicAudio(file) {
  const playableFile = await ensureVoiceNoteOpus(file);
  return {
    path: playableFile,
    mimetype: 'audio/ogg; codecs=opus',
    ptt: true,
    size: (await fs.stat(playableFile)).size
  };
}


export function clearClassicAudioCache() {
  conversions.clear();
  return audioBufferCache.clear();
}

export function trimClassicAudioCache(ratio = 0.5) {
  return audioBufferCache.trim(ratio);
}

export function classicAudioCacheStatus() {
  return audioBufferCache.status();
}
