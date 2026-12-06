import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { findParticipant, participantIds, uniqueIdentityJids } from './permissions.js';
import { runMediaTask, withTempDir } from './media.js';
import { runProcess } from './process.js';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const ANIMATED_EXTENSIONS = new Set(['.gif', '.mp4', '.webm', '.mkv', '.mov']);
const SUPPORTED_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...ANIMATED_EXTENSIONS]);
const MAX_CUSTOM_MEDIA = 80;
const CACHE_LIMIT = 120;

export function normalizeInteractionName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function interactionMediaDirectory(config, action) {
  const name = normalizeInteractionName(action);
  if (!name) throw new Error('Informe o nome da brincadeira.');
  return path.join(config.assetsPath, 'brincadeiras', name);
}

function isSupportedFile(name) {
  return SUPPORTED_EXTENSIONS.has(path.extname(String(name || '')).toLocaleLowerCase('pt-BR'));
}

export async function listInteractionMedia(config, action) {
  const dir = interactionMediaDirectory(config, action);
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isSupportedFile(entry.name)) continue;
    const file = path.join(dir, entry.name);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.size < 128) continue;
    files.push({ file, name: entry.name, size: stat.size, mtimeMs: stat.mtimeMs });
  }
  return files.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

function extensionFromMime(mimetype = '', fallback = '.jpg') {
  const mime = String(mimetype || '').toLocaleLowerCase('pt-BR');
  if (mime.includes('gif')) return '.gif';
  if (mime.includes('png')) return '.png';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('webm')) return '.webm';
  if (mime.includes('quicktime')) return '.mov';
  if (mime.includes('video')) return '.mp4';
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  return fallback;
}

export async function saveInteractionMedia(config, action, buffer, { mimetype = '', animated = false } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 128) throw new Error('A mídia recebida está vazia.');
  const dir = interactionMediaDirectory(config, action);
  await fs.mkdir(dir, { recursive: true });
  const current = await listInteractionMedia(config, action);
  if (current.length >= MAX_CUSTOM_MEDIA) {
    throw new Error(`A brincadeira já possui ${MAX_CUSTOM_MEDIA} mídias. Apague uma antes de adicionar outra.`);
  }
  const ext = extensionFromMime(mimetype, animated ? '.mp4' : '.jpg');
  const digest = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 14);
  const filename = `${Date.now()}-${digest}${ext}`;
  const destination = path.join(dir, filename);
  const temporary = `${destination}.tmp-${process.pid}`;
  await fs.writeFile(temporary, buffer, { mode: 0o640 });
  await fs.rename(temporary, destination);
  return { file: destination, name: filename, action: normalizeInteractionName(action) };
}

export async function removeInteractionMedia(config, action, requested = '') {
  const files = await listInteractionMedia(config, action);
  if (!files.length) return { removed: [], remaining: 0 };
  const normalized = String(requested || '').trim();
  let selected;
  if (!normalized || /^(?:ultima|última|last)$/i.test(normalized)) {
    selected = [files.at(-1)];
  } else if (/^(?:todas|todos|all)$/i.test(normalized)) {
    selected = files;
  } else if (/^\d+$/.test(normalized)) {
    const index = Number(normalized) - 1;
    selected = files[index] ? [files[index]] : [];
  } else {
    selected = files.filter((item) => item.name === path.basename(normalized));
  }
  if (!selected.length) throw new Error('Não encontrei essa mídia. Use !listabrincadeira para ver a numeração.');
  await Promise.all(selected.map((item) => fs.rm(item.file, { force: true })));
  return { removed: selected.map((item) => item.name), remaining: files.length - selected.length };
}

async function fallbackAvatar(config) {
  const candidates = [
    path.join(config.assetsPath, 'menu.jpg'),
    path.join(config.assetsPath, 'logos', 'logo2.jpg'),
    path.join(config.assetsPath, 'logos', 'logo.jpg')
  ];
  for (const candidate of candidates) {
    try {
      const buffer = await fs.readFile(candidate);
      if (buffer.length >= 128) return buffer;
    } catch {}
  }
  throw new Error('Não encontrei uma imagem padrão da Aiko.');
}

async function profilePictureBuffer(ctx, jid) {
  const participant = findParticipant(ctx.metadata, jid);
  const candidates = uniqueIdentityJids([jid, ...(participant ? participantIds(participant) : [])]).slice(0, 4);
  for (const candidate of candidates) {
    try {
      const url = await Promise.race([
        Promise.resolve(ctx.sock.profilePictureUrl(candidate, 'image')),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4_500))
      ]);
      if (!url) continue;
      const response = await fetch(url, { signal: AbortSignal.timeout(7_000) });
      if (!response.ok) continue;
      const raw = Buffer.from(await response.arrayBuffer());
      if (raw.length >= 128) return raw;
    } catch {}
  }
  return fallbackAvatar(ctx.config);
}

async function pruneCache(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(dir, entry.name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat) files.push({ file, mtimeMs: stat.mtimeMs });
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  await Promise.all(files.slice(CACHE_LIMIT).map((item) => fs.rm(item.file, { force: true })));
}

function cacheDirectory(config) {
  return path.join(config.rootDir, 'data', 'cache', 'brincadeiras');
}

async function convertAnimatedFile(config, entry) {
  const cacheDir = cacheDirectory(config);
  await fs.mkdir(cacheDir, { recursive: true });
  const key = crypto.createHash('sha256')
    .update(entry.file)
    .update(String(entry.size))
    .update(String(Math.floor(entry.mtimeMs)))
    .update('preserve-original-aspect-v2')
    .digest('hex');
  const output = path.join(cacheDir, `custom-${key}.mp4`);
  try {
    const ready = await fs.readFile(output);
    if (ready.length >= 512) return ready;
  } catch {}

  const temp = `${output}.tmp-${process.pid}.mp4`;
  await runMediaTask(() => runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', entry.file,
    '-t', '8',
    '-an', '-sn', '-dn',
    '-vf', 'scale=720:720:force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=24,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24',
    '-movflags', '+faststart', '-pix_fmt', 'yuv420p',
    temp
  ], { timeoutMs: 90_000, maxOutputBytes: 3 * 1024 * 1024 }));
  await fs.rename(temp, output);
  const result = await fs.readFile(output);
  if (result.length < 512) throw new Error('O GIF/vídeo personalizado ficou vazio após a conversão.');
  void pruneCache(cacheDir);
  return result;
}

async function createPersonalizedAnimation(ctx, action, sender, target) {
  const cacheDir = cacheDirectory(ctx.config);
  await fs.mkdir(cacheDir, { recursive: true });
  const hourBucket = Math.floor(Date.now() / (60 * 60_000));
  const cacheKey = crypto.createHash('sha256')
    .update(`${normalizeInteractionName(action)}:${sender}:${target}:${hourBucket}`)
    .digest('hex');
  const cached = path.join(cacheDir, `generated-${cacheKey}.mp4`);
  try {
    const ready = await fs.readFile(cached);
    if (ready.length >= 512) return ready;
  } catch {}

  const [senderPhoto, targetPhoto] = await Promise.all([
    profilePictureBuffer(ctx, sender),
    profilePictureBuffer(ctx, target)
  ]);

  const result = await runMediaTask(() => withTempDir(async (dir) => {
    const first = path.join(dir, 'sender.jpg');
    const second = path.join(dir, 'target.jpg');
    const output = path.join(dir, 'interaction.mp4');
    await Promise.all([fs.writeFile(first, senderPhoto), fs.writeFile(second, targetPhoto)]);

    const filter = [
      '[0:v]scale=310:310:force_original_aspect_ratio=increase:flags=lanczos,crop=310:310,format=rgba[p1]',
      '[1:v]scale=310:310:force_original_aspect_ratio=increase:flags=lanczos,crop=310:310,format=rgba[p2]',
      '[2:v]drawbox=x=0:y=0:w=iw:h=ih:color=0xffd7e8:t=fill,drawbox=x=0:y=0:w=iw:h=95:color=0xff7bad@0.85:t=fill,drawbox=x=0:y=625:w=iw:h=95:color=0xc72f76@0.80:t=fill[bg]',
      "[bg][p1]overlay=x='45+18*sin(2*PI*t/2.4)':y='205+12*cos(2*PI*t/2.4)'[a]",
      "[a][p2]overlay=x='365-18*sin(2*PI*t/2.4)':y='205-12*cos(2*PI*t/2.4)'[out]"
    ].join(';');

    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-loop', '1', '-i', first,
      '-loop', '1', '-i', second,
      '-f', 'lavfi', '-i', 'color=c=0xffd7e8:s=720x720:r=24:d=2.4',
      '-filter_complex', filter,
      '-map', '[out]', '-t', '2.4', '-r', '24',
      '-an', '-sn', '-dn', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output
    ], { timeoutMs: 90_000, maxOutputBytes: 3 * 1024 * 1024 });

    const video = await fs.readFile(output);
    if (video.length < 512) throw new Error('A animação personalizada ficou vazia.');
    return video;
  }));

  const temp = `${cached}.tmp-${process.pid}`;
  await fs.writeFile(temp, result);
  await fs.rename(temp, cached);
  void pruneCache(cacheDir);
  return result;
}

async function customMediaPayload(config, entry) {
  const ext = path.extname(entry.file).toLocaleLowerCase('pt-BR');
  if (IMAGE_EXTENSIONS.has(ext)) {
    return { image: await fs.readFile(entry.file) };
  }
  return {
    video: await convertAnimatedFile(config, entry),
    gifPlayback: true,
    mimetype: 'video/mp4'
  };
}

export async function sendInteractionMedia(ctx, {
  action,
  caption,
  mentions = [],
  sender = ctx.sender,
  target = ctx.sender
}) {
  const media = await listInteractionMedia(ctx.config, action);
  try {
    let payload;
    if (media.length) {
      const selected = media[Math.floor(Math.random() * media.length)];
      payload = await customMediaPayload(ctx.config, selected);
    } else {
      payload = {
        video: await createPersonalizedAnimation(ctx, action, sender, target),
        gifPlayback: true,
        mimetype: 'video/mp4'
      };
    }
    return await ctx.send({
      ...payload,
      caption,
      mentions: [...new Set(mentions.filter(Boolean))],
      sakuraStyle: false
    });
  } catch (error) {
    ctx.logger?.warn?.({ err: error, action }, 'Falha ao montar mídia da brincadeira; enviando texto como fallback');
    return ctx.send({
      text: caption,
      mentions: [...new Set(mentions.filter(Boolean))]
    });
  }
}

export const INTERACTION_MEDIA_EXTENSIONS = Object.freeze([...SUPPORTED_EXTENSIONS]);
