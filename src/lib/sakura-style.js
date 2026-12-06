export const SAKURAJIMA_BRAND = "AIKO-MD";
// Nome antigo mantido para plugins e módulos legados.
export const SAKURA_BRAND = SAKURAJIMA_BRAND;

export const PINK_EMOJIS = Object.freeze(["💜", "🔮", "✦"]);
export const PINK_SIGILS = Object.freeze(["◆⃞⵿፝֟͡░͡", "◇⃞⵿፝֟͡░͡", "✦⃞⵿፝֟͡░͡"]);

export const SAKURA_BODY_WIDTH = 96;
export const SAKURA_MOBILE_BODY_WIDTH = 96;
export const SAKURA_WEB_BODY_WIDTH = 120;

const FRAME_START_RE = /^\s*╭.*?(?:⪩|═|─)/u;
const FRAME_END_RE = /^\s*╰/u;
const EMOJI_RE = /\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier})?)*/gu;
const OLD_MARKERS = [
  '╭━━⪩', '╭═•', '╭─❀', '╭━━', '╰━━', '╰━',
  '▢ •', '▢', SAKURAJIMA_BRAND, '𝐒𝐀𝐊𝐔𝐑𝐀'
];

export function compactPetalValues(value) {
  return String(value ?? '')
    // Ex.: "3.656 Pétalas" -> "₱3.656". O nome continua disponível
    // em descrições e títulos; somente valores monetários são abreviados.
    .replace(/(\*?)(\d[\d.]*?(?:,\d+)?)(?:\s+)(?:Pétalas|Petalas)(\*?)/giu, '$1₱$2$3')
    .replace(/(\*?)₱\s+(\d)/gu, '$1₱$2');
}

function cleanWhitespace(value) {
  const lines = compactPetalValues(value).replace(/\r\n?/g, '\n').split('\n');
  const output = [];
  for (const raw of lines) {
    const line = String(raw || '').trimEnd();
    if (!line.trim()) {
      if (output.length && output.at(-1) !== '') output.push('');
      continue;
    }
    output.push(line);
  }
  while (output[0] === '') output.shift();
  while (output.at(-1) === '') output.pop();
  return output.join('\n');
}

function stripEmoji(value) {
  return String(value || '')
    .replace(EMOJI_RE, '')
    .replace(/[\uFE0E\uFE0F]/gu, '')
    .replace(/[⃞⵿፝֟͡░]+/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripBullet(value) {
  return String(value || '')
    .replace(/^\s*(?:▢\s*(?:[•·]\s*)?|[┃│├└┏┗]\s*|[-–—]\s*)/u, '')
    .trim();
}

function extractFrameTitle(lines) {
  const first = lines.find((line) => FRAME_START_RE.test(line));
  if (!first) return '';
  const match = String(first).match(/(?:⪩|═|─)\s*(.*?)\s*(?:⪨|═|─)(?:━━|━)?\s*$/u);
  const candidate = stripEmoji(match?.[1] || '')
    .replace(/^\*+|\*+$/g, '')
    .trim();
  if (!candidate || /^aiko(?:\s+v?\d[\d.]*)?$/i.test(candidate)) return '';
  return candidate;
}

function bodyLines(value) {
  const original = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
  const extracted = [];
  let previousSigil = -1;

  for (const raw of original) {
    const line = String(raw || '').trimEnd();
    if (FRAME_START_RE.test(line) || FRAME_END_RE.test(line)) continue;
    if (/^\s*[│┃]\s*$/u.test(line)) {
      if (extracted.length && extracted.at(-1) !== '') extracted.push('');
      previousSigil = -1;
      continue;
    }
    if (!line.trim()) {
      if (extracted.length && extracted.at(-1) !== '') extracted.push('');
      previousSigil = -1;
      continue;
    }

    const isFramedBody = /^\s*[│┃]/u.test(line);
    const sigilIndex = isFramedBody
      ? PINK_SIGILS.findIndex((sigil) => line.includes(sigil))
      : -1;
    const cleaned = stripEmoji(stripBullet(line));
    if (!cleaned) continue;

    const isContinuation = isFramedBody
      && sigilIndex < 0
      && previousSigil >= 0
      && extracted.length
      && extracted.at(-1) !== '';

    if ((sigilIndex >= 0 && sigilIndex === previousSigil) || isContinuation) {
      extracted[extracted.length - 1] = `${extracted.at(-1)} ${cleaned}`.replace(/\s+/g, ' ').trim();
    } else {
      extracted.push(cleaned);
    }

    // Linhas de continuação mantêm somente a barra "┃". Não zeramos o
    // ornamento anterior para que uma mensagem já formatada continue sendo
    // reconstruída como uma única frase ao passar pelo normalizador de novo.
    if (sigilIndex >= 0) previousSigil = sigilIndex;
    else if (!isContinuation) previousSigil = -1;
  }

  while (extracted[0] === '') extracted.shift();
  while (extracted.at(-1) === '') extracted.pop();
  return extracted;
}

function normalizeTitle(value) {
  const clean = stripEmoji(value || SAKURAJIMA_BRAND)
    .replace(/^\*+|\*+$/g, '')
    .trim();
  return clean || SAKURAJIMA_BRAND;
}

function visibleTextLength(value) {
  return Array.from(String(value || '').normalize('NFC'))
    .filter((char) => !/[\u0300-\u036f\uFE0E\uFE0F\u200D*_~`]/u.test(char))
    .length;
}

function splitOuterMarkdown(value) {
  const text = String(value || '');
  const match = text.match(/^([*_~])(.+)\1$/u);
  if (!match) return { marker: '', text };
  return { marker: match[1], text: match[2].trim() };
}

export function sakuraWidthForDevice(device) {
  const value = String(device || '').toLocaleLowerCase('pt-BR');
  return /(?:web|desktop|windows|mac|electron)/i.test(value)
    ? SAKURA_WEB_BODY_WIDTH
    : SAKURA_MOBILE_BODY_WIDTH;
}

export function wrapSakuraLine(value, {
  width = SAKURA_BODY_WIDTH
} = {}) {
  const clean = String(value || '').replace(/\s+/g, ' ').trim();
  const limit = Math.max(16, Number(width) || SAKURA_BODY_WIDTH);
  if (!clean) return [];

  const outer = splitOuterMarkdown(clean);
  const source = outer.text;
  if (visibleTextLength(source) <= limit) return [clean];

  const words = source.split(' ');
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (!current || visibleTextLength(candidate) <= limit) {
      current = candidate;
      continue;
    }
    lines.push(current);
    current = word;
  }

  if (current) lines.push(current);
  if (!outer.marker) return lines;
  return lines.map((part) => `${outer.marker}${part}${outer.marker}`);
}

function themedLines(line, index, width) {
  const clean = stripEmoji(stripBullet(line));
  if (!clean) return [];
  const sigil = PINK_SIGILS[index % PINK_SIGILS.length];
  return wrapSakuraLine(clean, { width }).map((part, partIndex) => (
    partIndex === 0
      ? `┃ ${sigil} ${part}`
      : `┃ ${part}`
  ));
}

function buildFrame(lines, title, width = SAKURA_BODY_WIDTH) {
  const output = [`╭━━━〔 💜 *{title}* 💜 〕━━━╮`.replace('{title}', normalizeTitle(title))];
  let visualIndex = 0;
  let blankPending = false;

  for (const line of lines) {
    if (!String(line || '').trim()) { blankPending = true; continue; }
    if (blankPending && output.at(-1) !== '┃') output.push('┃');
    blankPending = false;
    const themed = themedLines(line, visualIndex, width);
    if (themed.length) { output.push(...themed); visualIndex += 1; }
  }

  if (output.length === 1) output.push(`┃ ${PINK_SIGILS[1]} Pronta para ajudar.`);
  output.push(`╰━━━〔 ✦ {emoji} ✦ 〕━━━╯`.replace('{emoji}', PINK_EMOJIS[1]));
  return output.join('\n');
}


export function pinkTextEmoji(index = 0) {
  const safe = Math.abs(Number(index) || 0) % PINK_SIGILS.length;
  return PINK_SIGILS[safe];
}

export function decoratePinkText(value) {
  let index = 0;
  return String(value || '').replace(EMOJI_RE, () => {
    const sigil = PINK_SIGILS[index % PINK_SIGILS.length];
    index += 1;
    return sigil;
  });
}

export function isSakuraStyled(value) {
  const text = String(value || '');
  return OLD_MARKERS.some((marker) => text.includes(marker))
    || FRAME_START_RE.test(text.split('\n')[0] || '');
}

/**
 * Normaliza qualquer moldura antiga para o tema atual. Textos comuns apenas
 * recebem limpeza de espaços, evitando que chamadas legadas criem estilos
 * diferentes entre si.
 */
export function normalizeSakuraLayout(value, { width = SAKURA_BODY_WIDTH } = {}) {
  const text = cleanWhitespace(value);
  if (!text) return text;
  if (!isSakuraStyled(text)) return text;
  const sourceLines = text.split('\n');
  return buildFrame(bodyLines(text), extractFrameTitle(sourceLines) || SAKURAJIMA_BRAND, width);
}

/**
 * Tema global: somente 🌸, 🎀 e 🩷 aparecem como emojis decorativos.
 * As linhas internas, botões e alternativas do WhatsApp Web recebem a
 * assinatura ornamental “⃞⵿፝֟͡░͡”. Os emojis das molduras ficam limpos.
 */
export function sakuraText(value, {
  title,
  name = 'Aiko',
  version = '',
  compact = false,
  width = SAKURA_BODY_WIDTH
} = {}) {
  const text = cleanWhitespace(value);
  if (!text) return text;
  const sourceLines = text.split('\n');
  const inferred = extractFrameTitle(sourceLines);
  const brand = /aiko/i.test(String(name || ''))
    ? SAKURAJIMA_BRAND
    : String(name || SAKURAJIMA_BRAND).toUpperCase();
  const resolvedTitle = title || inferred || (version && compact ? `${brand} V${version}` : brand);
  return buildFrame(bodyLines(text), resolvedTitle, width);
}

export function mapCuteReaction(emoji) {
  const value = String(emoji || '');
  if (['✅', '🎀', '👍', '✔️', '✔'].includes(value)) return '🎀';
  if (['❌', '🥺', '💎', '🚫', '⚠️', '⚠'].includes(value)) return '🩷';
  return '🌸';
}

export function randomCuteReaction(seed = '') {
  let hash = 0;
  for (const char of String(seed)) {
    hash = ((hash << 5) - hash + char.codePointAt(0)) | 0;
  }
  return PINK_EMOJIS[Math.abs(hash) % PINK_EMOJIS.length];
}

export function styleOutgoingContent(content, config = {}) {
  if (!content || typeof content !== 'object') return content;
  const output = { ...content };
  const enabled = output.rawText !== true;
  const requestedWidth = Number(output.sakuraWidth);
  const width = Number.isFinite(requestedWidth) && requestedWidth > 0
    ? requestedWidth
    : SAKURA_BODY_WIDTH;
  delete output.sakuraStyle;
  delete output.rawText;
  delete output.sakuraWidth;

  const format = (value) => {
    if (typeof value !== 'string') return value;
    if (!enabled) return cleanWhitespace(value);
    return sakuraText(value, { name: config.name, version: config.version, width });
  };

  if (typeof output.text === 'string') output.text = format(output.text);
  if (typeof output.caption === 'string') output.caption = format(output.caption);
  if (typeof output.footer === 'string') output.footer = stripEmoji(output.footer);
  return output;
}
