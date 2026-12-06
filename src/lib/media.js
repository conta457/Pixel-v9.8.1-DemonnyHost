import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { downloadMediaMessage } from '@itsliaaa/baileys';
import { getMessageType, unwrapMessage } from './message.js';
import { runProcess } from './process.js';
import { platformInfo, recommendedRuntimeLimits } from './platform.js';

const cpuCount = Math.max(1, os.cpus()?.length || 1);
const runtimePlatform = platformInfo();
const runtimeLimits = recommendedRuntimeLimits(runtimePlatform);
const LOW_POWER = runtimePlatform.totalMemoryMB < 1_500 || ['armv6', 'armv7'].includes(runtimePlatform.arch);
const FFMPEG_THREADS = Math.max(1, Math.min(
  Number(process.env.SAKURA_FFMPEG_THREADS) || runtimeLimits.ffmpegThreads,
  Math.max(1, cpuCount)
));
const MEDIA_CONCURRENCY = Math.max(1, Math.min(
  Number(process.env.SAKURA_MEDIA_CONCURRENCY) || runtimeLimits.mediaConcurrency,
  4
));
let activeMediaTasks = 0;
const mediaWaiters = [];

async function acquireMediaSlot() {
  if (activeMediaTasks < MEDIA_CONCURRENCY) {
    activeMediaTasks += 1;
    return;
  }
  await new Promise((resolve) => mediaWaiters.push(resolve));
  activeMediaTasks += 1;
}

function releaseMediaSlot() {
  activeMediaTasks = Math.max(0, activeMediaTasks - 1);
  mediaWaiters.shift()?.();
}

export async function runMediaTask(task) {
  await acquireMediaSlot();
  try { return await task(); }
  finally { releaseMediaSlot(); }
}

export function mediaRuntimeStatus() {
  return {
    concurrency: MEDIA_CONCURRENCY,
    active: activeMediaTasks,
    queued: mediaWaiters.length,
    ffmpegThreads: FFMPEG_THREADS,
    platform: runtimePlatform.arch
  };
}

export function mediaInfo(message) {
  const unwrapped = unwrapMessage(message);
  const type = getMessageType(unwrapped);
  const content = type ? unwrapped[type] : null;
  return {
    type,
    content,
    mimetype: content?.mimetype || '',
    fileLength: Number(content?.fileLength || 0),
    durationSeconds: Number(content?.seconds || content?.duration || 0)
  };
}

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

export async function downloadMessageMedia(sock, message, logger, { timeoutMs = 55_000, attempts = 3 } = {}) {
  if (!message?.message) throw new Error('Envie a imagem ou o vídeo junto do comando, ou responda à mídia.');
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let timer;
    try {
      if (attempt > 1 && typeof sock?.updateMediaMessage === 'function') {
        await Promise.resolve(sock.updateMediaMessage(message)).catch(() => {});
      }
      const buffer = await Promise.race([
        downloadMediaMessage(message, 'buffer', {}, {
          logger,
          reuploadRequest: async (msg) => sock.updateMediaMessage?.(msg)
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('O WhatsApp demorou para liberar a mídia.')), timeoutMs);
          timer.unref?.();
        })
      ]);
      if (!Buffer.isBuffer(buffer) || buffer.length < 128) throw new Error('A mídia recebida veio vazia ou incompleta.');
      return buffer;
    } catch (error) {
      lastError = error;
      logger?.warn?.({ err: error, attempt }, 'Falha temporária ao receber mídia');
      if (attempt < attempts) await delay(350 * attempt);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new Error(`Não consegui baixar essa mídia. Reenvie a imagem ou vídeo e tente de novo. (${lastError?.message || 'falha de mídia'})`);
}

export function assertMediaLimit(message, maxMediaMB) {
  const { fileLength } = mediaInfo(message.message || message);
  if (fileLength && fileLength > maxMediaMB * 1024 * 1024) {
    throw new Error(`A mídia excede o limite de ${maxMediaMB} MB.`);
  }
}

export async function withTempDir(callback) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-v8-'));
  try { return await callback(dir); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}

export const ANIMATED_STICKER_LIMIT_SECONDS = 3;
export const STICKER_FREE_FPS = 24;
export const STICKER_VIP_FPS = 60;
export const STICKER_TARGET_BYTES = 1_850_000;
export const STICKER_SIZE = 512;

export async function probeMediaDuration(buffer) {
  return withTempDir(async (dir) => {
    const input = path.join(dir, `probe-${crypto.randomUUID()}`);
    await fs.writeFile(input, buffer);
    try {
      const result = await runProcess('ffmpeg', [
        '-hide_banner', '-i', input,
        '-map', '0:v:0?', '-frames:v', '1', '-f', 'null', '-'
      ], { timeoutMs: 25_000, maxOutputBytes: 512 * 1024 });
      const text = `${result.stdout}\n${result.stderr}`;
      const match = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
      if (!match) return 0;
      return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    } catch (error) {
      const text = String(error?.message || '');
      const match = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
      return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
    }
  });
}

export function assertAnimatedStickerDuration(seconds, limitSeconds = ANIMATED_STICKER_LIMIT_SECONDS) {
  const duration = Number(seconds || 0);
  if (duration > limitSeconds + 0.15) {
    throw new Error(`O vídeo precisa ter no máximo ${limitSeconds} segundos para virar figurinha.`);
  }
}

export function webpDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 30 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') return null;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const data = offset + 8;
    if (type === 'VP8X' && data + 10 <= buffer.length) {
      const width = 1 + buffer[data + 4] + (buffer[data + 5] << 8) + (buffer[data + 6] << 16);
      const height = 1 + buffer[data + 7] + (buffer[data + 8] << 8) + (buffer[data + 9] << 16);
      return { width, height };
    }
    if (type === 'VP8 ' && data + 10 <= buffer.length) {
      return {
        width: buffer.readUInt16LE(data + 6) & 0x3fff,
        height: buffer.readUInt16LE(data + 8) & 0x3fff
      };
    }
    if (type === 'VP8L' && data + 5 <= buffer.length && buffer[data] === 0x2f) {
      const b1 = buffer[data + 1];
      const b2 = buffer[data + 2];
      const b3 = buffer[data + 3];
      const b4 = buffer[data + 4];
      return {
        width: 1 + (((b2 & 0x3f) << 8) | b1),
        height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6))
      };
    }
    offset = data + size + (size % 2);
  }
  return null;
}

function qualityProfiles(animated, fps) {
  if (!animated) return [88, 78, 68, 56];
  return Number(fps) >= 60 ? [50, 42, 34, 27, 21] : [72, 62, 52, 42, 32];
}

function squareFilter(fit, fps, animated) {
  const resize = fit === 'contain'
    ? `scale=${STICKER_SIZE}:${STICKER_SIZE}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${STICKER_SIZE}:${STICKER_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`
    : `scale=${STICKER_SIZE}:${STICKER_SIZE}:force_original_aspect_ratio=increase:flags=lanczos,crop=${STICKER_SIZE}:${STICKER_SIZE}`;
  return [resize, ...(animated ? [`fps=${fps}`] : []), 'format=yuva420p', 'setsar=1'].join(',');
}

export async function toWebp(buffer, {
  animated = false,
  fps = STICKER_FREE_FPS,
  maxDurationSeconds = ANIMATED_STICKER_LIMIT_SECONDS,
  maxBytes = STICKER_TARGET_BYTES,
  fit = 'cover'
} = {}) {
  return runMediaTask(() => withTempDir(async (dir) => {
    const input = path.join(dir, `input-${crypto.randomUUID()}`);
    await fs.writeFile(input, buffer);
    const safeFps = animated ? Math.max(8, Math.min(STICKER_VIP_FPS, Number(fps) || STICKER_FREE_FPS)) : 1;
    const qualities = qualityProfiles(animated, safeFps);
    let smallest = null;

    for (let index = 0; index < qualities.length; index += 1) {
      const output = path.join(dir, `sticker-${index}.webp`);
      const quality = qualities[index];
      await runProcess('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', input,
        ...(animated ? ['-t', String(maxDurationSeconds)] : ['-frames:v', '1']),
        '-vf', squareFilter(fit, safeFps, animated),
        '-map_metadata', '-1', '-an', '-sn',
        '-c:v', animated ? 'libwebp_anim' : 'libwebp',
        '-preset', 'picture',
        '-lossless', '0',
        '-compression_level', animated ? '3' : '5',
        '-q:v', String(quality),
        '-loop', '0',
        '-threads', String(FFMPEG_THREADS),
        '-vsync', '0',
        output
      ], {
        timeoutMs: safeFps >= 60 ? 180_000 : 100_000,
        maxOutputBytes: 2 * 1024 * 1024
      });

      const result = await fs.readFile(output);
      const dimensions = webpDimensions(result);
      if (result.length < 128 || dimensions?.width !== STICKER_SIZE || dimensions?.height !== STICKER_SIZE) continue;
      if (!smallest || result.length < smallest.length) smallest = result;
      if (!maxBytes || result.length <= Number(maxBytes)) return result;
    }

    if (smallest) return smallest;
    throw new Error('O FFmpeg não conseguiu gerar uma figurinha quadrada 512×512.');
  }));
}

export async function normalizeImageForWhatsApp(buffer) {
  return runMediaTask(() => withTempDir(async (dir) => {
    const input = path.join(dir, `input-${crypto.randomUUID()}`);
    const output = path.join(dir, 'output.jpg');
    await fs.writeFile(input, buffer);
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-threads', String(FFMPEG_THREADS), '-frames:v', '1', '-map_metadata', '-1',
      '-vf', 'format=yuvj420p', '-q:v', '3', output
    ], { timeoutMs: 90_000, maxOutputBytes: 2 * 1024 * 1024 });
    const result = await fs.readFile(output);
    if (result.length < 128) throw new Error('O FFmpeg criou uma imagem vazia.');
    return result;
  }));
}


export async function normalizeProfilePreview(buffer, {
  width = 640,
  height = 640,
  padding = 16
} = {}) {
  return runMediaTask(() => withTempDir(async (dir) => {
    const input = path.join(dir, `profile-${crypto.randomUUID()}`);
    const output = path.join(dir, 'profile-preview.jpg');
    await fs.writeFile(input, buffer);

    const safeWidth = Math.max(480, Math.min(1280, Number(width) || 640));
    const safeHeight = Math.max(480, Math.min(1280, Number(height) || 640));
    const safePadding = Math.max(0, Math.min(64, Number(padding) || 0));
    const innerWidth = Math.max(1, safeWidth - (safePadding * 2));
    const innerHeight = Math.max(1, safeHeight - (safePadding * 2));

    // "decrease" mantém a proporção e garante que nenhum pedaço da foto seja
    // cortado. O quadro quadrado também evita a miniatura horizontal pequena
    // que o WhatsApp costumava mostrar no comando !perfil.
    const filter = [
      `scale=${innerWidth}:${innerHeight}:force_original_aspect_ratio=decrease:flags=lanczos`,
      `pad=${safeWidth}:${safeHeight}:(ow-iw)/2:(oh-ih)/2:color=0xFFF4F9`,
      'format=yuvj420p'
    ].join(',');

    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-frames:v', '1', '-map_metadata', '-1', '-vf', filter,
      '-q:v', '3', '-threads', String(FFMPEG_THREADS), output
    ], { timeoutMs: 90_000, maxOutputBytes: 2 * 1024 * 1024 });

    const result = await fs.readFile(output);
    if (result.length < 128) throw new Error('O FFmpeg criou uma prévia de perfil vazia.');
    return result;
  }));
}

export function isAnimatedWebp(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20) return false;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') return false;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (type === 'ANIM' || type === 'ANMF') return true;
    offset += 8 + size + (size % 2);
  }
  return false;
}

async function runImageMagick(args, options = {}) {
  let lastError;
  for (const command of ['magick', 'convert']) {
    try {
      return await runProcess(command, args, options);
    } catch (error) {
      lastError = error;
      if (!/ENOENT|not found|spawn/i.test(String(error?.message || ''))) throw error;
    }
  }
  throw new Error(`ImageMagick não está instalado. (${lastError?.message || 'comando ausente'})`);
}

export async function webpToPng(buffer) {
  return runMediaTask(() => withTempDir(async (dir) => {
    const input = path.join(dir, 'input.webp');
    const output = path.join(dir, 'output.png');
    await fs.writeFile(input, buffer);

    if (isAnimatedWebp(buffer)) {
      await runImageMagick([`${input}[0]`, output], {
        timeoutMs: 90_000,
        maxOutputBytes: 2 * 1024 * 1024
      });
    } else {
      await runProcess('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
        '-threads', String(FFMPEG_THREADS), '-frames:v', '1',
        '-map_metadata', '-1', '-f', 'image2', output
      ], { timeoutMs: 90_000, maxOutputBytes: 2 * 1024 * 1024 });
    }

    const result = await fs.readFile(output);
    if (result.length < 128 || result.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
      throw new Error('Não consegui converter a figurinha para PNG.');
    }
    return result;
  }));
}

export async function webpToMp4(buffer) {
  return runMediaTask(() => withTempDir(async (dir) => {
    const input = path.join(dir, 'input.webp');
    const intermediate = path.join(dir, 'animation.gif');
    const output = path.join(dir, 'output.mp4');
    const animated = isAnimatedWebp(buffer);
    await fs.writeFile(input, buffer);

    if (animated) {
      await runImageMagick([input, '-coalesce', intermediate], {
        timeoutMs: 120_000,
        maxOutputBytes: 2 * 1024 * 1024
      });
    }

    const videoFilter = [
      ...(!animated ? ['tpad=stop_mode=clone:stop_duration=2.95'] : []),
      'fps=30',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos',
      'format=yuv420p'
    ].join(',');

    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', animated ? intermediate : input,
      ...(!animated ? ['-t', '3'] : ['-t', '15']),
      '-vf', videoFilter,
      '-an', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
      '-c:v', 'libx264', '-preset', LOW_POWER ? 'ultrafast' : 'veryfast',
      '-crf', '24', '-profile:v', 'baseline', '-level', '3.1',
      '-movflags', '+faststart', '-threads', String(FFMPEG_THREADS),
      output
    ], { timeoutMs: 150_000, maxOutputBytes: 2 * 1024 * 1024 });

    const result = await fs.readFile(output);
    if (result.length < 256 || !result.subarray(4, 12).includes(Buffer.from('ftyp'))) {
      throw new Error('Não consegui converter a figurinha para MP4.');
    }
    return result;
  }));
}



export const STICKER_IMAGE_EFFECTS = Object.freeze({
  cinza: 'format=gray',
  sepia: 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131',
  negativo: 'negate',
  espelho: 'hflip',
  desfoque: 'gblur=sigma=10',
  pixel: 'scale=64:64:flags=neighbor,scale=512:512:flags=neighbor',
  vintage: 'curves=vintage,vignette=PI/5',
  neon: 'edgedetect=low=0.08:high=0.35,colorbalance=rs=.25:bs=.45'
});

export async function applyStickerImageEffect(buffer, effectName) {
  const name = String(effectName || '').trim().toLocaleLowerCase('pt-BR');
  const effect = STICKER_IMAGE_EFFECTS[name];
  if (!effect) throw new Error(`Efeito inválido. Use: ${Object.keys(STICKER_IMAGE_EFFECTS).join(', ')}.`);
  return runMediaTask(() => withTempDir(async (dir) => {
    const input = path.join(dir, `effect-input-${crypto.randomUUID()}`);
    const output = path.join(dir, 'effect-output.png');
    await fs.writeFile(input, buffer);
    const filter = [
      'scale=512:512:force_original_aspect_ratio=increase:flags=lanczos',
      'crop=512:512',
      effect,
      'format=rgba'
    ].join(',');
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-frames:v', '1', '-vf', filter, '-map_metadata', '-1', '-an', '-sn',
      '-c:v', 'png', output
    ], { timeoutMs: 100_000, maxOutputBytes: 3 * 1024 * 1024 });
    const result = await fs.readFile(output);
    if (result.length < 128) throw new Error('O FFmpeg não conseguiu criar o efeito.');
    return result;
  }));
}

export async function transformAudio(buffer, filter, extension = 'mp3') {
  return runMediaTask(() => withTempDir(async (dir) => {
    const normalizedExtension = String(extension || 'mp3').toLocaleLowerCase('pt-BR');
    const input = path.join(dir, 'input');
    const output = path.join(dir, `output.${normalizedExtension}`);
    await fs.writeFile(input, buffer);
    const args = [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-threads', String(FFMPEG_THREADS), '-map', '0:a:0', '-vn',
      '-map_metadata', '-1', '-map_chapters', '-1'
    ];
    if (filter) args.push('-af', filter);
    if (['ogg', 'opus'].includes(normalizedExtension)) {
      args.push('-c:a', 'libopus', '-b:a', '64k', '-vbr', 'on', '-compression_level', '8', '-application', 'voip', '-ar', '48000', '-ac', '1', '-f', 'ogg', output);
    } else {
      args.push('-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', '-ac', '1', '-write_xing', '0', output);
    }
    await runProcess('ffmpeg', args, { timeoutMs: 100_000, maxOutputBytes: 2 * 1024 * 1024 });
    const result = await fs.readFile(output);
    if (result.length < 128) throw new Error('O FFmpeg criou um áudio vazio.');
    return result;
  }));
}

// Figurinhas WebP não possuem trilha de áudio no WhatsApp. Quando a origem
// é um vídeo, podemos enviar o áudio como nota de voz separada. Vídeos mudos
// são normais e não devem impedir o envio da figurinha animada.
export async function videoStickerAudio(buffer) {
  try {
    return await transformAudio(buffer, null, 'ogg');
  } catch (error) {
    const details = String(error?.message || error);
    if (/stream map .* matches no streams|output file .* does not contain any stream|no audio streams/i.test(details)) {
      return null;
    }
    throw error;
  }
}
