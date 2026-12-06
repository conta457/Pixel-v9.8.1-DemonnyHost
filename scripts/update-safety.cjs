#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const safetyRoot = path.join(root, 'data', '.update-safety');
const snapshotsRoot = path.join(safetyRoot, 'snapshots');
const metadataFile = path.join(safetyRoot, 'metadata.json');

// Somente código e metadados de instalação entram no rollback.
// Dados, sessão, configurações reais, mídias e node_modules nunca são tocados.
const managedPaths = Object.freeze([
  'src',
  'scripts',
  'defaults',
  'package.json',
  'package-lock.json'
]);

function ensureSafetyDirs() {
  fs.mkdirSync(snapshotsRoot, { recursive: true });
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, file);
}

function readMetadata() {
  return readJson(metadataFile, {
    schema: 1,
    current: null,
    previous: null,
    history: []
  });
}

function packageVersion(base = root) {
  const pkg = readJson(path.join(base, 'package.json'), {});
  return String(pkg?.version || 'desconhecida');
}

function hashFile(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function collectManifest(base, relative = '') {
  const absolute = path.join(base, relative);
  if (!fs.existsSync(absolute)) return [];
  const stat = fs.statSync(absolute);
  if (stat.isFile()) {
    return [{ path: relative.replaceAll(path.sep, '/'), size: stat.size, sha256: hashFile(absolute) }];
  }
  const entries = fs.readdirSync(absolute, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  const output = [];
  for (const entry of entries) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) output.push(...collectManifest(base, child));
    else if (entry.isFile()) output.push(...collectManifest(base, child));
  }
  return output;
}

function copyPath(source, destination) {
  if (!fs.existsSync(source)) return false;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, {
    recursive: true,
    force: true,
    errorOnExist: false,
    preserveTimestamps: true
  });
  return true;
}

function removePath(target) {
  if (!fs.existsSync(target)) return;
  fs.rmSync(target, { recursive: true, force: true });
}

function snapshotCurrent({ version = packageVersion(), reason = 'stable-boot' } = {}) {
  ensureSafetyDirs();
  const metadata = readMetadata();
  if (metadata.current?.version === version && metadata.current?.snapshot && fs.existsSync(metadata.current.snapshot)) {
    return { created: false, entry: metadata.current };
  }

  const safeVersion = version.replace(/[^0-9A-Za-z._-]+/g, '-');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const finalDirectory = path.join(snapshotsRoot, `${safeVersion}-${stamp}`);
  const temporary = `${finalDirectory}.tmp-${process.pid}`;
  removePath(temporary);
  fs.mkdirSync(temporary, { recursive: true });

  const copied = [];
  for (const relative of managedPaths) {
    const source = path.join(root, relative);
    const destination = path.join(temporary, relative);
    if (copyPath(source, destination)) copied.push(relative);
  }

  const manifest = copied.flatMap((relative) => collectManifest(temporary, relative));
  const entry = {
    version,
    snapshot: finalDirectory,
    createdAt: new Date().toISOString(),
    reason,
    files: manifest.length,
    bytes: manifest.reduce((sum, item) => sum + item.size, 0),
    manifestSha256: crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
  };
  writeJsonAtomic(path.join(temporary, 'snapshot.json'), { ...entry, snapshot: undefined, manifest });
  fs.renameSync(temporary, finalDirectory);

  const previous = metadata.current?.snapshot && fs.existsSync(metadata.current.snapshot)
    ? metadata.current
    : metadata.previous;
  const history = [entry, ...(metadata.history || []).filter((item) => item.snapshot !== entry.snapshot)].slice(0, 5);
  writeJsonAtomic(metadataFile, {
    schema: 1,
    current: entry,
    previous: previous && previous.snapshot !== entry.snapshot ? previous : null,
    history
  });
  pruneSnapshots(new Set(history.map((item) => item.snapshot).filter(Boolean)));
  return { created: true, entry };
}

function verifySnapshot(entry) {
  if (!entry?.snapshot || !fs.existsSync(entry.snapshot)) {
    throw new Error('snapshot de recuperação não encontrado');
  }
  const info = readJson(path.join(entry.snapshot, 'snapshot.json'));
  if (!info || !Array.isArray(info.manifest)) throw new Error('manifesto do snapshot inválido');
  const currentManifest = managedPaths.flatMap((relative) => collectManifest(entry.snapshot, relative));
  const digest = crypto.createHash('sha256').update(JSON.stringify(currentManifest)).digest('hex');
  if (digest !== info.manifestSha256) throw new Error('snapshot de recuperação falhou na verificação de integridade');
  return true;
}

function restoreEntry(entry, { reason = 'automatic-rollback' } = {}) {
  verifySnapshot(entry);
  for (const relative of managedPaths) {
    const source = path.join(entry.snapshot, relative);
    const destination = path.join(root, relative);
    if (!fs.existsSync(source)) continue;
    removePath(destination);
    copyPath(source, destination);
  }
  writeJsonAtomic(path.join(safetyRoot, 'last-rollback.json'), {
    restoredVersion: entry.version,
    restoredAt: new Date().toISOString(),
    reason,
    snapshot: entry.snapshot
  });
  return entry;
}

function restoreCurrent(options = {}) {
  const metadata = readMetadata();
  if (!metadata.current) throw new Error('ainda não existe versão estável salva');
  return restoreEntry(metadata.current, options);
}

function restorePrevious(options = {}) {
  const metadata = readMetadata();
  if (!metadata.previous) throw new Error('ainda não existe versão anterior salva');
  const restored = restoreEntry(metadata.previous, options);
  writeJsonAtomic(metadataFile, {
    ...metadata,
    current: metadata.previous,
    previous: metadata.current,
    history: [metadata.previous, metadata.current, ...(metadata.history || [])]
      .filter(Boolean)
      .filter((item, index, array) => array.findIndex((other) => other.snapshot === item.snapshot) === index)
      .slice(0, 5)
  });
  return restored;
}

function pruneSnapshots(keep) {
  ensureSafetyDirs();
  for (const entry of fs.readdirSync(snapshotsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(snapshotsRoot, entry.name);
    if (!keep.has(full)) removePath(full);
  }
}

function status() {
  const metadata = readMetadata();
  return {
    root,
    safetyRoot,
    installedVersion: packageVersion(),
    current: metadata.current,
    previous: metadata.previous,
    lastRollback: readJson(path.join(safetyRoot, 'last-rollback.json'))
  };
}

module.exports = {
  root,
  safetyRoot,
  managedPaths,
  packageVersion,
  readMetadata,
  snapshotCurrent,
  restoreCurrent,
  restorePrevious,
  restoreEntry,
  verifySnapshot,
  status
};
