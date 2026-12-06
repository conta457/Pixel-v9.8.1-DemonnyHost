import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { withTempDir } from './media.js';
import { runProcess } from './process.js';
import { BufferCache } from './buffer-cache.js';

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSansBold.ttf'
];

const cardCache = new BufferCache({ maxBytes: 64 * 1024 * 1024, ttlMs: 45 * 60_000 });

async function findFont() {
  for (const file of FONT_CANDIDATES) {
    try { await fs.access(file); return file; } catch {}
  }
  throw new Error('Nenhuma fonte compatível foi encontrada. Instale fonts-dejavu-core.');
}

function normalizeTitle(value) {
  return String(value || 'LOGO')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim()
    .slice(0, 32)
    .toUpperCase() || 'LOGO';
}

function splitLogoText(value) {
  const raw = String(value || '').trim().replace(/\s+/g, ' ');
  if (!raw) return ['SAKURAJIMA'];
  const explicit = raw.split(/\s*[|/]\s*/).filter(Boolean).slice(0, 3);
  if (explicit.length > 1) return explicit;
  if (raw.length <= 18) return [raw];

  const words = raw.split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length > 18 && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
    if (lines.length === 2) break;
  }
  if (line && lines.length < 3) lines.push(line);
  return lines.slice(0, 3);
}

function bodyFontSize(lines, square) {
  const longest = Math.max(...lines.map((line) => line.length), 1);
  const base = square ? 112 : 126;
  const byLength = Math.floor((square ? 860 : 1050) / Math.max(7, longest));
  const byLines = lines.length === 1 ? base : lines.length === 2 ? base - 18 : base - 32;
  return Math.max(square ? 54 : 62, Math.min(base, byLength, byLines));
}

function styleProfile(title, variant = 0) {
  const name = String(title || '').toLocaleLowerCase('pt-BR');
  const seed = Math.abs(Number(variant) || 0);
  const defaults = [
    ['0x16031f', '0x5a123e', '0xff69b4', '0xffd1e6', 'radial'],
    ['0x050b22', '0x143a75', '0x4ed9ff', '0xd7f6ff', 'linear'],
    ['0x21040b', '0x6e101d', '0xff4d6d', '0xffd2da', 'radial'],
    ['0x071d16', '0x0e6148', '0x69ffc6', '0xdcfff2', 'linear'],
    ['0x211300', '0x6b4303', '0xffc94a', '0xfff0b2', 'radial'],
    ['0x170526', '0x4f1774', '0xd889ff', '0xf5dcff', 'spiral']
  ];

  const make = (mode, c0, c1, accent, highlight, gradient = 'radial') => ({
    mode, c0, c1, accent, highlight, gradient
  });

  if (/(?:hack|matrix|toxic|demongreen|neongreen)/.test(name)) return make('matrix', '0x010704', '0x063b1d', '0x35ff77', '0xcaffdd', 'linear');
  if (/(?:fire|lava|demonfire|blood|halloween|metalfire)/.test(name)) return make('fire', '0x120100', '0x721000', '0xff4d00', '0xffd166', 'radial');
  if (/(?:neon|glitch|thunder|electric|tetalblue)/.test(name)) return make(name.includes('glitch') ? 'glitch' : 'neon', '0x040117', '0x1c0a53', '0x19e6ff', '0xff48d7', 'spiral');
  if (/(?:romantic|love|pink|blackpink|borboleta|flor|girl)/.test(name)) return make('love', '0x240316', '0x7c164e', '0xff72bd', '0xffd6ea', 'radial');
  if (/(?:gelo|neve|vidro|wetglass|nuvem|space)/.test(name)) return make('ice', '0x071b30', '0x1e6a98', '0x8ae8ff', '0xe4fbff', 'radial');
  if (/(?:gold|luxury|marvel|escudo|steel|metal|america|transformer)/.test(name)) return make('gold', '0x120d02', '0x6d4a06', '0xffcf55', '0xfff4bc', 'linear');
  if (/(?:horror|cemiterio|ossos|asfalto|stone|smoke|shadow|joker)/.test(name)) return make('dark', '0x030305', '0x292934', '0xdcdce8', '0xffffff', 'radial');
  if (/(?:game|fps|freefire|mascote|avatar|banner)/.test(name)) return make('game', '0x041321', '0x063b60', '0x29c5ff', '0xffdc58', 'linear');
  if (/(?:papel|madeira|wood|coffe|cup|lapis|giz)/.test(name)) return make('paper', '0x24160c', '0x71462b', '0xffc98b', '0xfff0d3', 'linear');
  if (/(?:naruto|anime|loli)/.test(name)) return make('anime', '0x16051e', '0x5f1b78', '0xff7b43', '0xffe46b', 'spiral');
  if (/rainbow/.test(name)) return make('rainbow', '0x2b073c', '0x075a7c', '0xff5ba6', '0x74efff', 'spiral');

  const [c0, c1, accent, highlight, gradient] = defaults[seed % defaults.length];
  return make('classic', c0, c1, accent, highlight, gradient);
}

function gradientType(name) {
  return { linear: 0, radial: 1, circular: 2, spiral: 3, square: 4 }[name] ?? 1;
}

function backgroundFilters(style, square) {
  const width = square ? 1024 : 1280;
  const height = square ? 1024 : 720;
  const frame = square ? 54 : 42;
  const inner = frame + 14;
  const filters = [
    'format=rgba',
    `drawbox=x=${frame}:y=${frame}:w=iw-${frame * 2}:h=ih-${frame * 2}:color=${style.accent}@0.72:t=5`,
    `drawbox=x=${inner}:y=${inner}:w=iw-${inner * 2}:h=ih-${inner * 2}:color=${style.highlight}@0.22:t=2`,
    'vignette=PI/5'
  ];

  if (style.mode === 'matrix') {
    filters.unshift(`drawgrid=w=${square ? 56 : 64}:h=${square ? 56 : 64}:t=1:c=${style.accent}@0.22`);
    filters.push('noise=alls=3:allf=t');
  } else if (style.mode === 'fire') {
    filters.unshift(
      `drawbox=x=0:y=ih*0.70:w=iw:h=ih*0.30:color=${style.accent}@0.16:t=fill`,
      `drawbox=x=0:y=ih*0.84:w=iw:h=ih*0.16:color=${style.highlight}@0.13:t=fill`
    );
  } else if (style.mode === 'neon' || style.mode === 'glitch') {
    filters.unshift(`drawgrid=w=${square ? 120 : 150}:h=${square ? 120 : 150}:t=2:c=${style.highlight}@0.12`);
    if (style.mode === 'glitch') filters.push('noise=alls=6:allf=t');
  } else if (style.mode === 'gold') {
    filters.unshift(`drawgrid=w=${square ? 150 : 180}:h=${square ? 150 : 180}:t=1:c=${style.highlight}@0.17`);
  } else if (style.mode === 'game') {
    filters.unshift(
      `drawgrid=w=${square ? 96 : 128}:h=${square ? 96 : 128}:t=1:c=${style.accent}@0.15`,
      `drawbox=x=${Math.round(width * 0.08)}:y=${Math.round(height * 0.18)}:w=${Math.round(width * 0.84)}:h=${Math.round(height * 0.64)}:color=black@0.18:t=fill`
    );
  } else if (style.mode === 'paper') {
    filters.push('noise=alls=5:allf=t');
  } else if (style.mode === 'dark') {
    filters.push('noise=alls=7:allf=t');
  } else if (style.mode === 'rainbow') {
    filters.push(
      `drawbox=x=${frame + 8}:y=${frame + 8}:w=iw-${(frame + 8) * 2}:h=ih-${(frame + 8) * 2}:color=0xffd166@0.55:t=3`,
      `drawbox=x=${frame + 16}:y=${frame + 16}:w=iw-${(frame + 16) * 2}:h=ih-${(frame + 16) * 2}:color=0x65e6ff@0.50:t=3`
    );
  }

  return filters;
}

function textFilters({ font, bodyFiles, titleFile, style, square, fontSize }) {
  const titleSize = square ? 42 : 38;
  const lineGap = square ? 28 : 24;
  const estimatedLineHeight = Math.round(fontSize * 1.08);
  const totalHeight = bodyFiles.length * estimatedLineHeight + Math.max(0, bodyFiles.length - 1) * lineGap;
  const canvasHeight = square ? 1024 : 720;
  const startY = Math.round((canvasHeight - totalHeight) / 2 + (square ? 26 : 34));
  const filters = [
    `drawtext=fontfile=${font}:textfile=${titleFile}:fontcolor=${style.highlight}:fontsize=${titleSize}:borderw=2:bordercolor=black@0.65:shadowcolor=${style.accent}@0.75:shadowx=3:shadowy=3:x=(w-text_w)/2:y=${square ? 90 : 70}`
  ];

  bodyFiles.forEach((bodyFile, index) => {
    const y = startY + index * (estimatedLineHeight + lineGap);
    const base = `fontfile=${font}:textfile=${bodyFile}:fontsize=${fontSize}:x=(w-text_w)/2:y=${y}`;
    if (style.mode === 'glitch') {
      filters.push(
        `drawtext=${base}:fontcolor=0xff315f@0.68:borderw=2:bordercolor=0xff315f@0.45:x=(w-text_w)/2-7`,
        `drawtext=${base}:fontcolor=0x16e8ff@0.68:borderw=2:bordercolor=0x16e8ff@0.45:x=(w-text_w)/2+7`
      );
    }
    filters.push(
      `drawtext=${base}:fontcolor=black@0.55:borderw=13:bordercolor=black@0.45:shadowcolor=black@0.9:shadowx=8:shadowy=10`,
      `drawtext=${base}:fontcolor=${style.highlight}:borderw=7:bordercolor=${style.accent}@0.95:shadowcolor=${style.accent}@0.75:shadowx=3:shadowy=3`,
      `drawtext=${base}:fontcolor=white:borderw=2:bordercolor=white@0.35`
    );
  });

  filters.push(
    `drawtext=fontfile=${font}:text='SAKURAJIMA':fontcolor=${style.highlight}@0.82:fontsize=${square ? 25 : 22}:borderw=1:bordercolor=black@0.55:x=w-text_w-${square ? 78 : 62}:y=h-text_h-${square ? 70 : 50}`
  );
  return filters;
}

async function renderCard({ output, font, bodyFiles, titleFile, style, square, fontSize, gradient = true }) {
  const size = square ? '1024x1024' : '1280x720';
  const filters = [
    ...backgroundFilters(style, square),
    ...textFilters({ font, bodyFiles, titleFile, style, square, fontSize })
  ];
  const input = gradient
    ? `gradients=s=${size}:c0=${style.c0}:c1=${style.c1}:c2=${style.accent}:n=3:type=${gradientType(style.gradient)}:duration=1:seed=77`
    : `color=c=${style.c0}:s=${size}:d=1`;

  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', input,
    '-vf', filters.join(','),
    '-frames:v', '1', '-c:v', 'png', output
  ], { timeoutMs: 120_000 });
}

/**
 * Renderizador local de logos. Cada comando recebe paleta e composição próprias,
 * sem depender de APIs antigas ou imagens quebradas.
 */
export async function createClassicCard(text, { title = 'SAKURAJIMA', variant = 0, square = false } = {}) {
  const lines = splitLogoText(text).map((line) => line.slice(0, 36));
  const normalizedTitle = normalizeTitle(title);
  const cacheKey = createHash('sha256')
    .update(JSON.stringify({ lines, title: normalizedTitle, variant, square, renderer: 2 }))
    .digest('hex');
  const cached = cardCache.get(cacheKey);
  if (cached) return cached;

  const result = await withTempDir(async (dir) => {
    const font = await findFont();
    const bodyFiles = lines.map((_, index) => path.join(dir, `body-${index}.txt`));
    const titleFile = path.join(dir, 'title.txt');
    const output = path.join(dir, 'logo.png');
    const style = styleProfile(normalizedTitle, variant);
    await Promise.all(bodyFiles.map((file, index) => fs.writeFile(file, lines[index], 'utf8')));
    await fs.writeFile(titleFile, normalizedTitle, 'utf8');
    const fontSize = bodyFontSize(lines, square);

    try {
      await renderCard({
        output, font, bodyFiles, titleFile, style, square,
        fontSize, gradient: true
      });
    } catch {
      await renderCard({
        output, font, bodyFiles, titleFile, style, square,
        fontSize, gradient: false
      });
    }
    return fs.readFile(output);
  });

  cardCache.set(cacheKey, result);
  return result;
}

export async function createTextSticker(text, { variant = 0 } = {}) {
  return withTempDir(async (dir) => {
    const png = await createClassicCard(text, { title: 'SAKURAJIMA', variant, square: true });
    const input = path.join(dir, 'input.png');
    const output = path.join(dir, 'sticker.webp');
    await fs.writeFile(input, png);
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
      '-vcodec', 'libwebp', '-lossless', '0', '-q:v', '84', '-compression_level', '5',
      '-frames:v', '1', output
    ], { timeoutMs: 120_000 });
    return fs.readFile(output);
  });
}



function bratLines(value) {
  const clean = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 180);
  if (!clean) return ['brat'];
  const words = clean.split(' ');
  const lines = [];
  let current = '';
  const limit = clean.length > 85 ? 18 : clean.length > 45 ? 14 : 11;
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && candidate.length > limit) {
      lines.push(current);
      current = word;
    } else current = candidate;
  }
  if (current) lines.push(current);
  return lines.slice(0, 7);
}

const BRAT_BITMAP_FONT = Object.freeze({
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  B: ['11110','10001','10001','11110','10001','10001','11110'],
  C: ['01111','10000','10000','10000','10000','10000','01111'],
  D: ['11110','10001','10001','10001','10001','10001','11110'],
  E: ['11111','10000','10000','11110','10000','10000','11111'],
  F: ['11111','10000','10000','11110','10000','10000','10000'],
  G: ['01111','10000','10000','10111','10001','10001','01111'],
  H: ['10001','10001','10001','11111','10001','10001','10001'],
  I: ['11111','00100','00100','00100','00100','00100','11111'],
  J: ['00111','00010','00010','00010','10010','10010','01100'],
  K: ['10001','10010','10100','11000','10100','10010','10001'],
  L: ['10000','10000','10000','10000','10000','10000','11111'],
  M: ['10001','11011','10101','10101','10001','10001','10001'],
  N: ['10001','11001','10101','10011','10001','10001','10001'],
  O: ['01110','10001','10001','10001','10001','10001','01110'],
  P: ['11110','10001','10001','11110','10000','10000','10000'],
  Q: ['01110','10001','10001','10001','10101','10010','01101'],
  R: ['11110','10001','10001','11110','10100','10010','10001'],
  S: ['01111','10000','10000','01110','00001','00001','11110'],
  T: ['11111','00100','00100','00100','00100','00100','00100'],
  U: ['10001','10001','10001','10001','10001','10001','01110'],
  V: ['10001','10001','10001','10001','10001','01010','00100'],
  W: ['10001','10001','10001','10101','10101','10101','01010'],
  X: ['10001','10001','01010','00100','01010','10001','10001'],
  Y: ['10001','10001','01010','00100','00100','00100','00100'],
  Z: ['11111','00001','00010','00100','01000','10000','11111'],
  0: ['01110','10001','10011','10101','11001','10001','01110'],
  1: ['00100','01100','00100','00100','00100','00100','01110'],
  2: ['01110','10001','00001','00010','00100','01000','11111'],
  3: ['11110','00001','00001','01110','00001','00001','11110'],
  4: ['00010','00110','01010','10010','11111','00010','00010'],
  5: ['11111','10000','10000','11110','00001','00001','11110'],
  6: ['01110','10000','10000','11110','10001','10001','01110'],
  7: ['11111','00001','00010','00100','01000','01000','01000'],
  8: ['01110','10001','10001','01110','10001','10001','01110'],
  9: ['01110','10001','10001','01111','00001','00001','01110'],
  '!': ['00100','00100','00100','00100','00100','00000','00100'],
  '?': ['01110','10001','00001','00010','00100','00000','00100'],
  '.': ['00000','00000','00000','00000','00000','00110','00110'],
  ',': ['00000','00000','00000','00000','00110','00110','00100'],
  ':': ['00000','00110','00110','00000','00110','00110','00000'],
  '-': ['00000','00000','00000','11111','00000','00000','00000'],
  '+': ['00000','00100','00100','11111','00100','00100','00000'],
  '/': ['00001','00010','00010','00100','01000','01000','10000'],
  '(': ['00010','00100','01000','01000','01000','00100','00010'],
  ')': ['01000','00100','00010','00010','00010','00100','01000'],
  '#': ['01010','11111','01010','01010','11111','01010','01010'],
  '@': ['01110','10001','10111','10101','10111','10000','01110'],
  '&': ['01100','10010','10100','01000','10101','10010','01101'],
  "'": ['00100','00100','00000','00000','00000','00000','00000'],
  ' ': ['00000','00000','00000','00000','00000','00000','00000']
});

function normalizeBitmapText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 !?.,:+\-/'()#@&]/g, '?');
}

async function renderBratBitmapPpm(file, lines, variant) {
  const width = 512;
  const height = 512;
  const background = Number(variant) === 2 ? [255, 211, 230] : [138, 206, 0];
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = background[0];
    pixels[i + 1] = background[1];
    pixels[i + 2] = background[2];
  }

  const normalized = lines.map(normalizeBitmapText);
  const longest = Math.max(...normalized.map((line) => line.length), 1);
  const scaleByWidth = Math.floor(456 / Math.max(1, longest * 6));
  const scaleByHeight = Math.floor(438 / Math.max(1, normalized.length * 9));
  const scale = Math.max(4, Math.min(14, scaleByWidth, scaleByHeight));
  const lineHeight = 9 * scale;
  const totalHeight = normalized.length * lineHeight - 2 * scale;
  const startY = Math.max(12, Math.floor((height - totalHeight) / 2));

  const fillRect = (x, y, w, h) => {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(width, x + w);
    const y1 = Math.min(height, y + h);
    for (let yy = y0; yy < y1; yy += 1) {
      for (let xx = x0; xx < x1; xx += 1) {
        const offset = (yy * width + xx) * 3;
        pixels[offset] = 0;
        pixels[offset + 1] = 0;
        pixels[offset + 2] = 0;
      }
    }
  };

  normalized.forEach((line, lineIndex) => {
    const lineWidth = Math.max(0, line.length * 6 * scale - scale);
    const startX = Math.max(8, Math.floor((width - lineWidth) / 2));
    const y = startY + lineIndex * lineHeight;
    [...line].forEach((char, charIndex) => {
      const glyph = BRAT_BITMAP_FONT[char] || BRAT_BITMAP_FONT['?'];
      const x = startX + charIndex * 6 * scale;
      glyph.forEach((row, rowIndex) => {
        [...row].forEach((bit, columnIndex) => {
          if (bit === '1') fillRect(x + columnIndex * scale, y + rowIndex * scale, scale, scale);
        });
      });
    });
  });

  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
  await fs.writeFile(file, Buffer.concat([header, pixels]));
}

async function renderBratWithFont(dir, lines, variant, webp) {
  const bodyFiles = lines.map((_, index) => path.join(dir, `brat-${index}.txt`));
  const png = path.join(dir, 'brat.png');
  await Promise.all(bodyFiles.map((file, index) => fs.writeFile(file, lines[index], 'utf8')));
  const background = Number(variant) === 2 ? '0xffd3e6' : '0x8ace00';
  const longest = Math.max(...lines.map((line) => line.length), 1);
  const fontSize = Math.max(48, Math.min(112, Math.floor(720 / Math.max(7, longest))));
  const lineHeight = Math.round(fontSize * 1.02);
  const totalHeight = lines.length * lineHeight;
  const startY = Math.round((512 - totalHeight) / 2);
  const filters = ['format=rgba', 'noise=alls=3:allf=t'];
  bodyFiles.forEach((file, index) => {
    const y = startY + index * lineHeight;
    filters.push(`drawtext=font='sans-serif':textfile=${file}:fontcolor=black:fontsize=${fontSize}:x=(w-text_w)/2:y=${y}`);
  });
  if (Number(variant) === 2) filters.push('vignette=PI/7');
  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${background}:s=512x512:d=1`,
    '-vf', filters.join(','), '-frames:v', '1', '-c:v', 'png', png
  ], { timeoutMs: 90_000 });
  await runProcess('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', png,
    '-c:v', 'libwebp', '-lossless', '0', '-q:v', '86', '-compression_level', '5',
    '-frames:v', '1', webp
  ], { timeoutMs: 90_000 });
}

export async function createBratSticker(text, { variant = 1 } = {}) {
  const normalized = String(text || '').trim().toLocaleLowerCase('pt-BR').slice(0, 180);
  const cacheKey = createHash('sha256').update(`brat:v2:${variant}:${normalized}`).digest('hex');
  const cached = cardCache.get(cacheKey);
  if (cached) return cached;

  const result = await withTempDir(async (dir) => {
    const lines = bratLines(normalized);
    const webp = path.join(dir, 'brat.webp');
    try {
      await renderBratWithFont(dir, lines, variant, webp);
    } catch {
      const ppm = path.join(dir, 'brat.ppm');
      await renderBratBitmapPpm(ppm, lines, variant);
      await runProcess('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', ppm,
        '-c:v', 'libwebp', '-lossless', '0', '-q:v', '88', '-compression_level', '5',
        '-frames:v', '1', webp
      ], { timeoutMs: 90_000 });
    }
    return fs.readFile(webp);
  });
  cardCache.set(cacheKey, result);
  return result;
}

export function clearClassicCardCache() { cardCache.clear(); }
