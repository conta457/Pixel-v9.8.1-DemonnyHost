import fs from 'node:fs/promises';
import {
  ANIMATED_STICKER_LIMIT_SECONDS,
  STICKER_FREE_FPS,
  STICKER_TARGET_BYTES,
  isAnimatedWebp,
  toWebp
} from './media.js';
import { addStickerMetadata as writeStickerExif } from './sticker-metadata.js';

// Adaptação do serviço de figurinhas de MRX à Aiko-MD.
// Trabalha com buffers para evitar arquivos temporários espalhados e exec(shell).
// O toWebp central já oferece fila, timeout, limite de bytes e FFmpeg seguro.
async function mediaBuffer(media) {
  if (Buffer.isBuffer(media)) return media;
  if (media instanceof Uint8Array) return Buffer.from(media);
  if (typeof media === 'string' && media.trim()) return fs.readFile(media);
  throw new TypeError('Envie um arquivo ou Buffer de mídia válido.');
}

export function normalizeStickerMetadata(metadata = {}) {
  const username = String(metadata.username || '').trim();
  const botName = String(metadata.botName || '').trim();
  return {
    packName: username || String(metadata.packName || 'Aiko').trim() || 'Aiko',
    author: botName || String(metadata.author || 'Aiko Bot').trim() || 'Aiko Bot',
    emojis: Array.isArray(metadata.categories) && metadata.categories.length
      ? metadata.categories
      : (Array.isArray(metadata.emojis) && metadata.emojis.length ? metadata.emojis : ['🌸'])
  };
}

export async function addStickerMetadata(media, metadata = {}) {
  return writeStickerExif(await mediaBuffer(media), normalizeStickerMetadata(metadata));
}

// Verifica os chunks reais de um WebP, evitando detectar palavras ANIM/ANMF
// acidentalmente em imagens estáticas ou em arquivos que não são WebP.
export async function isAnimatedSticker(media) {
  try { return isAnimatedWebp(await mediaBuffer(media)); }
  catch { return false; }
}

export async function processStaticSticker(media, metadata = {}, options = {}) {
  const input = await mediaBuffer(media);
  const converted = await toWebp(input, {
    animated: false,
    fit: options.fit || 'contain',
    maxBytes: options.maxBytes ?? STICKER_TARGET_BYTES
  });
  return addStickerMetadata(converted, metadata);
}

// Preserva os quadros de WebP animado: somente o chunk EXIF é substituído.
export async function processAnimatedSticker(media, metadata = {}) {
  const input = await mediaBuffer(media);
  if (!isAnimatedWebp(input)) throw new Error('A mídia não é uma figurinha WebP animada.');
  return addStickerMetadata(input, metadata);
}

// Compatível com GIF e vídeos; as dimensões finais são 512x512, conforme o
// WhatsApp, e o limite de duração configurado pela Aiko continua valendo.
export async function processAnimatedGifToSticker(media, metadata = {}, options = {}) {
  const input = await mediaBuffer(media);
  const converted = await toWebp(input, {
    animated: true,
    fit: options.fit || 'cover',
    fps: options.fps ?? STICKER_FREE_FPS,
    maxBytes: options.maxBytes ?? STICKER_TARGET_BYTES,
    maxDurationSeconds: options.maxDurationSeconds ?? ANIMATED_STICKER_LIMIT_SECONDS
  });
  return addStickerMetadata(converted, metadata);
}

// Usado apenas quando a opção .autofigurinha estiver ativada no grupo.
// Não transforma silenciosamente todas as fotos recebidas pelo bot.
export async function processAutoSticker({ enabled = false, isImage = false, isVideo = false, media, metadata = {}, options = {} } = {}) {
  if (!enabled || (!isImage && !isVideo)) return null;
  if (isVideo) return processAnimatedGifToSticker(media, metadata, options);
  return processStaticSticker(media, metadata, options);
}
