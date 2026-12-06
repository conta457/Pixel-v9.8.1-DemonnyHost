import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);
const MAGIC = 'SAKURAJIMA_DATABASE_PACKAGE';
const VERSION = 1;
const ALLOWED_EXTENSIONS = new Set(['.json', '.jsonl', '.db', '.sqlite', '.sqlite3']);
const MAX_PACKAGE_BYTES = 160 * 1024 * 1024;
const MAX_FILE_BYTES = 96 * 1024 * 1024;

function digest(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function safeRelative(relative) {
  const normalized = String(relative || '').replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized.startsWith('data/') || normalized.includes('../') || normalized.includes('\0')) {
    throw new Error(`Caminho inválido no pacote: ${relative}`);
  }
  return normalized;
}

async function walk(directory) {
  const output = [];
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name.startsWith('.') || /(?:\.tmp-|\.bak$)/i.test(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) output.push(...await walk(full));
    else if (entry.isFile() && ALLOWED_EXTENSIONS.has(path.extname(entry.name).toLocaleLowerCase('pt-BR'))) output.push(full);
  }
  return output;
}

export async function createDatabasePackage(rootDir, { botVersion = '' } = {}) {
  const dataDir = path.join(rootDir, 'data');
  const files = await walk(dataDir);
  const records = [];
  let totalBytes = 0;

  for (const file of files.sort()) {
    const buffer = await fs.readFile(file);
    if (buffer.length > MAX_FILE_BYTES) throw new Error(`${path.basename(file)} excede o limite de segurança.`);
    totalBytes += buffer.length;
    if (totalBytes > MAX_PACKAGE_BYTES) throw new Error('Os bancos excedem o limite de 160 MB para envio pelo WhatsApp.');
    const relative = safeRelative(path.relative(rootDir, file));
    records.push({
      path: relative,
      size: buffer.length,
      sha256: digest(buffer),
      data: buffer.toString('base64')
    });
  }

  const payload = {
    magic: MAGIC,
    version: VERSION,
    botVersion: String(botVersion || ''),
    createdAt: new Date().toISOString(),
    files: records
  };
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  return gzipAsync(raw, { level: 9 });
}

export async function inspectDatabasePackage(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_PACKAGE_BYTES) {
    throw new Error('Pacote de bancos vazio ou grande demais.');
  }
  let payload;
  try {
    payload = JSON.parse((await gunzipAsync(buffer, { maxOutputLength: 224 * 1024 * 1024 })).toString('utf8'));
  } catch {
    throw new Error('Arquivo inválido. Envie um backup .sakuradb.gz criado pela própria Aiko.');
  }
  if (payload?.magic !== MAGIC || payload?.version !== VERSION || !Array.isArray(payload.files)) {
    throw new Error('Formato de backup não reconhecido.');
  }

  let total = 0;
  const files = payload.files.map((entry) => {
    const relative = safeRelative(entry?.path);
    const data = Buffer.from(String(entry?.data || ''), 'base64');
    total += data.length;
    if (data.length !== Number(entry?.size) || digest(data) !== entry?.sha256) {
      throw new Error(`O arquivo ${relative} está corrompido.`);
    }
    if (data.length > MAX_FILE_BYTES || total > MAX_PACKAGE_BYTES) throw new Error('Backup excede os limites de segurança.');
    return { path: relative, data };
  });

  return { metadata: payload, files, totalBytes: total };
}

export async function restoreDatabasePackage(rootDir, buffer) {
  const inspected = await inspectDatabasePackage(buffer);
  const staging = path.join(rootDir, `.sakura-db-import-${process.pid}-${Date.now()}`);
  await fs.mkdir(staging, { recursive: true });
  try {
    for (const entry of inspected.files) {
      const staged = path.join(staging, entry.path);
      await fs.mkdir(path.dirname(staged), { recursive: true });
      await fs.writeFile(staged, entry.data, { mode: 0o600 });
    }
    for (const entry of inspected.files) {
      const target = path.join(rootDir, entry.path);
      const staged = path.join(staging, entry.path);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.import-${process.pid}`;
      await fs.copyFile(staged, temporary);
      await fs.rename(temporary, target);
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
  return inspected;
}

export function databaseBackupFileName(date = new Date()) {
  return `aiko-bancos-${date.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.sakuradb.gz`;
}
