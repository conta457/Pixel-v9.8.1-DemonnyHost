import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { downloadMessageMedia, mediaInfo, withTempDir } from '../lib/media.js';
import { runProcess, commandExists } from '../lib/process.js';
import { TtlCache } from '../lib/cache.js';

const EXPLICIT_TEXT = [
  /\b(?:porn[oô]?|porno(?:grafia)?|xvideos?|pornhub|xnxx|redtube|onlyfans|nudes?|pelad[oa]s?|sexo explícito|conte[uú]do adulto)\b/i,
  /\b(?:hentai|rule\s*34|r34|nsfw)\b/i
];
const ADULT_URL = /(?:pornhub|xvideos|xnxx|redtube|youporn|spankbang|rule34)\.[a-z]{2,}/i;

const GORE_TEXT = [
  /\b(?:gore|snuff|decapita(?:cao|ção|do|da)|desmembrad[oa]|corpo mutilado|cadaver|cadáver|vísceras|visceras)\b/i,
  /\b(?:sangue explícito|sangramento intenso|ferimento aberto|conteúdo gráfico|conteudo grafico)\b/i
];
const GORE_URL = /(?:goregrish|documentingreality|bestgore|kaotic)\.[a-z]{2,}/i;

function goreTextVerdict(text) {
  const value = String(text || '');
  if (!value) return null;
  if (GORE_URL.test(value)) return { blocked: true, confidence: 0.99, reason: 'link de conteúdo gráfico' };
  if (GORE_TEXT.some((pattern) => pattern.test(value))) {
    return { blocked: true, confidence: 0.9, reason: 'descrição explícita de violência gráfica' };
  }
  return null;
}

function textVerdict(text) {
  const value = String(text || '');
  if (!value) return null;
  if (ADULT_URL.test(value)) return { blocked: true, confidence: 0.99, reason: 'link adulto' };
  if (EXPLICIT_TEXT.some((pattern) => pattern.test(value))) {
    return { blocked: true, confidence: 0.92, reason: 'texto adulto explícito' };
  }
  return null;
}

function isSkinPixel(r, g, b) {
  // Combinação RGB + YCbCr usada apenas como triagem local leve.
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const rgbRule = r > 95 && g > 40 && b > 20 && (max - min) > 15 && Math.abs(r - g) > 15 && r > g && r > b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  const ycbcrRule = cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
  return rgbRule && ycbcrRule;
}

function analyzeRgb(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 96 * 96 * 3) return { skinRatio: 0, centerSkinRatio: 0, redRatio: 0, darkRedRatio: 0, darkRatio: 0 };
  let skin = 0;
  let total = 0;
  let centerSkin = 0;
  let centerTotal = 0;
  let redPixels = 0;
  let darkRedPixels = 0;
  let darkPixels = 0;
  const width = 96;
  const height = 96;
  for (let index = 0; index + 2 < buffer.length; index += 3) {
    const pixel = index / 3;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    const isCenter = x >= 20 && x < 76 && y >= 12 && y < 88;
    const r = buffer[index];
    const g = buffer[index + 1];
    const b = buffer[index + 2];
    const skinPixel = isSkinPixel(r, g, b);
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const redPixel = r > 75 && r > g * 1.38 && r > b * 1.32 && (r - Math.max(g, b)) > 28;
    const darkRedPixel = redPixel && luminance < 125;
    total += 1;
    if (redPixel) redPixels += 1;
    if (darkRedPixel) darkRedPixels += 1;
    if (luminance < 58) darkPixels += 1;
    if (skinPixel) skin += 1;
    if (isCenter) {
      centerTotal += 1;
      if (skinPixel) centerSkin += 1;
    }
  }
  return {
    skinRatio: total ? skin / total : 0,
    centerSkinRatio: centerTotal ? centerSkin / centerTotal : 0,
    redRatio: total ? redPixels / total : 0,
    darkRedRatio: total ? darkRedPixels / total : 0,
    darkRatio: total ? darkPixels / total : 0
  };
}

async function extractFrame(buffer) {
  if (!await commandExists('ffmpeg')) throw new Error('FFmpeg ausente para analisar mídia.');
  return withTempDir(async (directory) => {
    const input = path.join(directory, 'input.media');
    const output = path.join(directory, 'frame.rgb');
    await fs.writeFile(input, buffer);
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', input,
      '-frames:v', '1',
      '-vf', 'scale=96:96:force_original_aspect_ratio=decrease,pad=96:96:(ow-iw)/2:(oh-ih)/2:black',
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', output
    ], { timeoutMs: 25_000, maxOutputBytes: 256 * 1024 });
    return fs.readFile(output);
  });
}

/**
 * Filtro anti-conteúdo adulto de baixo consumo para Raspberry.
 * Ele usa texto/domínios e uma triagem visual local. A triagem visual é
 * conservadora para reduzir falsos positivos e nunca envia mídia a terceiros.
 */
export class ContentSafetyService {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this.cache = new TtlCache(30 * 60_000, 500);
  }

  clear() { this.cache.clear(); }

  async inspect({ sock, message, text }) {
    const textResult = textVerdict(text);
    if (textResult) return textResult;

    const info = mediaInfo(message?.message);
    if (!['imageMessage', 'videoMessage', 'stickerMessage'].includes(info.type)) {
      return { blocked: false, confidence: 0, reason: 'sem mídia visual' };
    }

    const settings = this.config.security?.antiPorn || {};
    const maxBytes = Math.max(1, Number(settings.maxMediaMB) || 12) * 1024 * 1024;
    if (info.fileLength && info.fileLength > maxBytes) {
      return { blocked: false, confidence: 0, reason: 'mídia grande demais para análise local' };
    }

    const buffer = await downloadMessageMedia(sock, message, this.logger, { timeoutMs: 35_000, attempts: 2 });
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const cached = this.cache.get(`porn:${hash}`);
    if (cached) return cached;

    try {
      const rgb = await extractFrame(buffer);
      const metrics = analyzeRgb(rgb);
      const blockThreshold = Number(settings.skinRatioBlockThreshold) || 0.78;
      const reviewThreshold = Number(settings.skinRatioReviewThreshold) || 0.58;
      const score = Math.max(metrics.skinRatio, metrics.centerSkinRatio * 0.92);
      const result = score >= blockThreshold
        ? { blocked: true, confidence: Math.min(0.95, score), reason: 'alta exposição de pele', metrics }
        : { blocked: false, suspicious: score >= reviewThreshold, confidence: score, reason: 'triagem visual', metrics };
      this.cache.set(`porn:${hash}`, result);
      return result;
    } catch (error) {
      this.logger?.warn?.({ err: error }, 'Anti-pornô não conseguiu analisar uma mídia');
      return { blocked: false, confidence: 0, reason: 'análise indisponível' };
    }
  }

  async inspectGore({ sock, message, text }) {
    const textResult = goreTextVerdict(text);
    if (textResult) return textResult;

    const info = mediaInfo(message?.message);
    if (!['imageMessage', 'videoMessage', 'stickerMessage'].includes(info.type)) {
      return { blocked: false, confidence: 0, reason: 'sem mídia visual' };
    }

    const settings = this.config.security?.antiGore || {};
    const maxBytes = Math.max(1, Number(settings.maxMediaMB) || 12) * 1024 * 1024;
    if (info.fileLength && info.fileLength > maxBytes) {
      return { blocked: false, confidence: 0, reason: 'mídia grande demais para análise local' };
    }

    const buffer = await downloadMessageMedia(sock, message, this.logger, { timeoutMs: 35_000, attempts: 2 });
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const cacheKey = `gore:${hash}`;
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    try {
      const rgb = await extractFrame(buffer);
      const metrics = analyzeRgb(rgb);
      const redThreshold = Number(settings.redRatioBlockThreshold) || 0.48;
      const darkRedThreshold = Number(settings.darkRedRatioBlockThreshold) || 0.28;
      // A combinação é propositalmente conservadora para não bloquear roupas,
      // desenhos e fundos vermelhos comuns. Texto explícito continua tendo
      // prioridade e não depende dessa heurística visual.
      const visuallyGraphic = (
        metrics.darkRedRatio >= darkRedThreshold
        && metrics.redRatio >= redThreshold
        && metrics.darkRatio >= 0.14
        && metrics.skinRatio < 0.62
      );
      const score = Math.min(0.94, (metrics.redRatio * 0.45) + (metrics.darkRedRatio * 0.9) + (metrics.darkRatio * 0.18));
      const result = visuallyGraphic
        ? { blocked: true, confidence: score, reason: 'possível violência gráfica', metrics }
        : { blocked: false, suspicious: score >= 0.55, confidence: score, reason: 'triagem visual', metrics };
      this.cache.set(cacheKey, result);
      return result;
    } catch (error) {
      this.logger?.warn?.({ err: error }, 'Anti-gore não conseguiu analisar uma mídia');
      return { blocked: false, confidence: 0, reason: 'análise indisponível' };
    }
  }

}
