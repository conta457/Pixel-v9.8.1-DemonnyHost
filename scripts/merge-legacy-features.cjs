#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const defaultsRoot = path.join(root, 'defaults', 'legacy-v842');
const dataRoot = path.join(root, 'data');

function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return structuredClone(fallback);
    throw error;
  }
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, file);
}

function mergeMissing(current, legacy) {
  if (Array.isArray(legacy)) {
    const base = Array.isArray(current) ? current.slice() : [];
    const seen = new Set(base.map((value) => JSON.stringify(value)));
    for (const value of legacy) {
      const key = JSON.stringify(value);
      if (!seen.has(key)) {
        base.push(structuredClone(value));
        seen.add(key);
      }
    }
    return base;
  }

  if (!legacy || typeof legacy !== 'object') {
    return current === undefined ? legacy : current;
  }

  const output = current && typeof current === 'object' && !Array.isArray(current)
    ? structuredClone(current)
    : {};

  for (const [key, value] of Object.entries(legacy)) {
    if (!(key in output)) output[key] = structuredClone(value);
    else output[key] = mergeMissing(output[key], value);
  }
  return output;
}

function mergeJson(relativePath) {
  const source = path.join(defaultsRoot, relativePath);
  const destination = path.join(root, relativePath);
  if (!fs.existsSync(source)) return false;

  const legacy = readJson(source, {});
  const current = readJson(destination, {});
  const merged = mergeMissing(current, legacy);
  const before = JSON.stringify(current);
  const after = JSON.stringify(merged);
  if (before === after && fs.existsSync(destination)) return false;
  atomicWriteJson(destination, merged);
  return true;
}

function copyTreeMissing(sourceDir, destinationDir) {
  if (!fs.existsSync(sourceDir)) return 0;
  fs.mkdirSync(destinationDir, { recursive: true });
  let copied = 0;
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const source = path.join(sourceDir, entry.name);
    const destination = path.join(destinationDir, entry.name);
    if (entry.isDirectory()) copied += copyTreeMissing(source, destination);
    else if (!fs.existsSync(destination)) {
      fs.copyFileSync(source, destination);
      copied += 1;
    }
  }
  return copied;
}

fs.mkdirSync(dataRoot, { recursive: true });

const changed = [];
for (const relativePath of [
  'data/audio-triggers.json',
  'data/classic-menus.json',
  'data/figurinhas-palavras.json',
  'data/fun-images.json',
  'data/group-plugins/index.json'
]) {
  if (mergeJson(relativePath)) changed.push(relativePath);
}

const copiedStickers = copyTreeMissing(
  path.join(defaultsRoot, 'data', 'figurinhas-palavras'),
  path.join(dataRoot, 'figurinhas-palavras')
);

// Arquivos em config/ nunca são alterados pelo pacote completo.

const report = {
  version: '8.9.0',
  mergedAt: new Date().toISOString(),
  changed,
  copiedLegacyStickers: copiedStickers,
  preserved: ['data/state.json', 'data/*.db', 'sessions', 'config', 'contracts']
};

atomicWriteJson(path.join(dataRoot, 'legacy-features-v872.json'), report);
console.log(`🌸 Recursos antigos verificados: ${changed.length} arquivo(s) mesclado(s), ${copiedStickers} figurinha(s) restaurada(s).`);
