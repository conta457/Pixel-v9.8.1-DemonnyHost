import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFile(path.join(root, relative), 'utf8');

test('V8.10.0 mostra a categoria apenas como IA', async () => {
  const core = await read('src/commands/core.js');
  assert.match(core, /key: 'ia'.*title: 'IA'/);
  assert.doesNotMatch(core, /title: 'Inteligência artificial'/);
  assert.match(core, /'inteligencia artificial'.*return 'ia'/);
});

test('perfil usa layout limpo e sem molduras', async () => {
  const group = await read('src/commands/group.js');
  const start = group.indexOf("'🌸 *Perfil — Aiko*'");
  const end = group.indexOf("].join('\\n');", start);
  assert.ok(start >= 0 && end > start);
  const block = group.slice(start, end);
  assert.doesNotMatch(block, /╭|╰|┃|▢|━━/);
  assert.match(block, /Identidade/);
  assert.match(block, /Atividade geral/);
  assert.match(block, /Neste grupo/);
});

test('patch adiciona preflight e rollback sem tocar dados privados', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.version, '8.10.0');
  assert.equal(pkg.scripts.preflight, 'node scripts/preflight-update.cjs');
  assert.equal(pkg.scripts.rollback, 'node scripts/rollback-update.cjs');
  const safety = await read('scripts/update-safety.cjs');
  assert.match(safety, /data', '\.update-safety'/);
  assert.match(safety, /const managedPaths/);
  assert.doesNotMatch(safety, /managedPaths[\s\S]{0,400}'sessions'/);
  assert.doesNotMatch(safety, /managedPaths[\s\S]{0,400}'config'/);
  assert.doesNotMatch(safety, /managedPaths[\s\S]{0,400}'node_modules'/);
});

test('inicializador executa preflight e prepara rollback automático', async () => {
  const start = await read('scripts/start-bot.cjs');
  assert.match(start, /preflight-update\.cjs/);
  assert.match(start, /restoreCurrent/);
  assert.match(start, /stable-boot-30s/);
  assert.match(start, /early-crash/);
});
