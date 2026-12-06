import { randomUUID } from 'node:crypto';

function assertWebp(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12
    || buffer.toString('ascii', 0, 4) !== 'RIFF'
    || buffer.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('A figurinha recebida não é um WebP válido.');
  }
}

function readUInt24LE(buffer, offset) {
  return buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
}

function writeUInt24LE(buffer, value, offset) {
  const safe = Math.max(0, Math.min(0xffffff, Number(value) || 0));
  buffer[offset] = safe & 0xff;
  buffer[offset + 1] = (safe >> 8) & 0xff;
  buffer[offset + 2] = (safe >> 16) & 0xff;
}

function readChunks(buffer) {
  assertWebp(buffer);
  const chunks = [];
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const fourCC = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > buffer.length) break;
    chunks.push({ fourCC, data: Buffer.from(buffer.subarray(dataStart, dataEnd)) });
    offset = dataEnd + (size % 2);
  }
  return chunks;
}

function chunkBuffer(fourCC, data) {
  const header = Buffer.alloc(8);
  header.write(fourCC, 0, 4, 'ascii');
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, data.length % 2 ? Buffer.from([0]) : Buffer.alloc(0)]);
}

function dimensionsFromChunks(chunks) {
  const vp8x = chunks.find((chunk) => chunk.fourCC === 'VP8X');
  if (vp8x?.data?.length >= 10) {
    return {
      width: readUInt24LE(vp8x.data, 4) + 1,
      height: readUInt24LE(vp8x.data, 7) + 1
    };
  }

  const vp8 = chunks.find((chunk) => chunk.fourCC === 'VP8 ');
  if (vp8?.data?.length >= 10) {
    return {
      width: vp8.data.readUInt16LE(6) & 0x3fff,
      height: vp8.data.readUInt16LE(8) & 0x3fff
    };
  }

  const vp8l = chunks.find((chunk) => chunk.fourCC === 'VP8L');
  if (vp8l?.data?.length >= 5 && vp8l.data[0] === 0x2f) {
    const b1 = vp8l.data[1];
    const b2 = vp8l.data[2];
    const b3 = vp8l.data[3];
    const b4 = vp8l.data[4];
    return {
      width: 1 + (((b2 & 0x3f) << 8) | b1),
      height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6))
    };
  }

  throw new Error('Não foi possível identificar as dimensões da figurinha WebP.');
}

function buildExif({ packName, author, emojis = ['🌸'] }) {
  const payload = Buffer.from(JSON.stringify({
    'sticker-pack-id': `aiko-${randomUUID()}`,
    'sticker-pack-name': String(packName || 'Aiko').slice(0, 80),
    'sticker-pack-publisher': String(author || 'Aiko Bot').slice(0, 80),
    emojis: Array.isArray(emojis) && emojis.length ? emojis.slice(0, 5) : ['🌸']
  }), 'utf8');

  // Estrutura TIFF/EXIF usada pelo WhatsApp. Os quatro bytes finais (offset 18)
  // apontam para o JSON no byte 22. A versão anterior colocava o JSON no byte
  // 18 e vários clientes ignoravam completamente o nome do pacote e o autor.
  const header = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  header.writeUInt32LE(payload.length, 14);
  return Buffer.concat([header, payload]);
}

function ensureExtendedChunk(chunks) {
  let vp8x = chunks.find((chunk) => chunk.fourCC === 'VP8X');
  if (!vp8x) {
    const { width, height } = dimensionsFromChunks(chunks);
    const data = Buffer.alloc(10);
    writeUInt24LE(data, width - 1, 4);
    writeUInt24LE(data, height - 1, 7);
    vp8x = { fourCC: 'VP8X', data };
    chunks.unshift(vp8x);
  }

  if (vp8x.data.length < 10) {
    throw new Error('O bloco VP8X da figurinha está incompleto.');
  }

  let flags = vp8x.data[0] || 0;
  if (chunks.some((chunk) => chunk.fourCC === 'ICCP')) flags |= 0x20;
  if (chunks.some((chunk) => chunk.fourCC === 'ALPH' || chunk.fourCC === 'VP8L')) flags |= 0x10;
  flags |= 0x08; // EXIF
  if (chunks.some((chunk) => chunk.fourCC === 'XMP ')) flags |= 0x04;
  if (chunks.some((chunk) => chunk.fourCC === 'ANIM' || chunk.fourCC === 'ANMF')) flags |= 0x02;
  vp8x.data[0] = flags;
}

export function addStickerMetadata(buffer, {
  packName = 'Aiko',
  author = 'Aiko Bot',
  emojis = ['🌸']
} = {}) {
  const chunks = readChunks(buffer).filter((chunk) => chunk.fourCC !== 'EXIF');
  ensureExtendedChunk(chunks);

  const exif = { fourCC: 'EXIF', data: buildExif({ packName, author, emojis }) };
  const imageEnd = Math.max(
    chunks.map((chunk, index) => ['VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF'].includes(chunk.fourCC) ? index : -1)
      .reduce((max, value) => Math.max(max, value), -1),
    0
  );
  chunks.splice(imageEnd + 1, 0, exif);

  const body = Buffer.concat(chunks.map((chunk) => chunkBuffer(chunk.fourCC, chunk.data)));
  const output = Buffer.alloc(12);
  output.write('RIFF', 0, 4, 'ascii');
  output.writeUInt32LE(body.length + 4, 4);
  output.write('WEBP', 8, 4, 'ascii');
  return Buffer.concat([output, body]);
}

export function extractStickerMetadata(buffer) {
  const exif = readChunks(buffer).find((chunk) => chunk.fourCC === 'EXIF')?.data;
  if (!exif || exif.length < 18) return null;
  const length = exif.readUInt32LE(14);

  // Formato correto: JSON no offset 22. Mantém leitura do formato antigo para
  // que !take e ferramentas de diagnóstico não parem em figurinhas anteriores.
  for (const offset of [22, 18]) {
    if (offset + length > exif.length) continue;
    const raw = exif.subarray(offset, offset + length).toString('utf8');
    try { return JSON.parse(raw); } catch { /* tenta o formato legado */ }
  }
  return null;
}
