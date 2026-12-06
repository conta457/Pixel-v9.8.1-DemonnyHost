import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledFfmpegPath, bundledToolStatus } from '../src/lib/toolchain.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('V8.10.0 mantém FFmpeg fornecido por dependência npm', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '8.10.0');
  assert.equal(pkg.dependencies['@ffmpeg-installer/ffmpeg'], '^1.1.0');
  const binary = bundledFfmpegPath();
  assert.ok(binary);
  assert.equal((await fs.stat(binary)).isFile(), true);
  assert.equal(bundledToolStatus().mode, 'npm-ffmpeg-runtime-copy');
});

test('recursos automáticos antigos permanecem no projeto', async () => {
  const legacy = path.join(root, 'defaults', 'legacy-v842', 'data');
  const triggers = JSON.parse(await fs.readFile(path.join(legacy, 'audio-triggers.json'), 'utf8'));
  const funImages = JSON.parse(await fs.readFile(path.join(legacy, 'fun-images.json'), 'utf8'));
  const wordStickers = JSON.parse(await fs.readFile(path.join(legacy, 'figurinhas-palavras.json'), 'utf8'));
  assert.ok(Object.keys(triggers).length >= 120);
  assert.ok(Object.keys(funImages).length >= 70);
  assert.deepEqual(Object.keys(wordStickers).sort(), ['banho', 'sim']);
  await fs.stat(path.join(legacy, 'figurinhas-palavras', wordStickers.banho.file));
  await fs.stat(path.join(legacy, 'figurinhas-palavras', wordStickers.sim.file));
});
