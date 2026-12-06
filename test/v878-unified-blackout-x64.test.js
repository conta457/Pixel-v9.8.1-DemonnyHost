import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFile(path.join(root, relative), 'utf8');

test('V8.10.0 é um patch cumulativo para a primeira base Blackout', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.version, '8.10.0');
  assert.equal(pkg.engines.node, '>=20.20.0');
  assert.equal(pkg.dependencies['@ffmpeg-installer/ffmpeg'], '^1.1.0');
  assert.equal(pkg.dependencies['youtubei.js'], undefined);
  assert.equal(pkg.dependencies['bgutils-js'], undefined);
  assert.equal(pkg.dependencies.jsdom, undefined);
});

test('recursos antigos, IA, perfil e atualização segura coexistem', async () => {
  const [core, group, start, merger] = await Promise.all([
    read('src/commands/core.js'),
    read('src/commands/group.js'),
    read('scripts/start-bot.cjs'),
    read('scripts/merge-legacy-features.cjs')
  ]);
  assert.match(core, /key: 'ia'.*title: 'IA'/);
  assert.match(group, /'🌸 \*Perfil — Aiko\*'/);
  assert.match(start, /preflight-update\.cjs/);
  assert.match(start, /stable-boot-30s/);
  assert.match(merger, /audio-triggers\.json/);
  assert.match(merger, /figurinhas-palavras/);
});

