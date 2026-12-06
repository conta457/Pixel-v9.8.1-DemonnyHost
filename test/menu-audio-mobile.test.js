import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectClassicAudio } from '../src/lib/classic-audio.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('áudio do menu vira nota de voz OGG/Opus compatível com celular', async () => {
  const result = await inspectClassicAudio(path.join(root, 'assets', 'audios-ready', 'menu.mp3'));
  assert.equal(result.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(result.ptt, true);
  assert.ok(result.size > 128);
  const header = await fs.readFile(result.path);
  assert.equal(header.subarray(0, 4).toString('ascii'), 'OggS');
});

test('menu usa apenas os três emojis rosa e mantém o áudio', async () => {
  const core = await fs.readFile(path.join(root, 'src', 'commands', 'core.js'), 'utf8');
  assert.match(core, /Categorias/);
  assert.match(core, /Escolha uma categoria abaixo\./);
  assert.doesNotMatch(core, /bonita, rápida e organizada/);
  assert.match(core, /buildClassicAudioMessage/);
  assert.match(core, /PINK_EMOJIS/);
});
