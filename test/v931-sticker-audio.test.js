import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerMediaCommands } from '../src/commands/media.js';
import { videoStickerAudio } from '../src/lib/media.js';
import { runProcess } from '../src/lib/process.js';

test('fig e figaudio são aliases do comando de figurinha', () => {
  const registry = new CommandRegistry();
  registerMediaCommands(registry);
  assert.equal(registry.resolve('fig')?.name, 'sticker');
  assert.equal(registry.resolve('figaudio')?.name, 'sticker');
  assert.match(registry.resolve('sticker')?.description || '', /áudio separado/);
});

test('vídeo com som vira nota de voz e vídeo mudo não gera áudio', { timeout: 120_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-figaudio-test-'));
  try {
    const withAudio = path.join(dir, 'com-som.mp4');
    const silent = path.join(dir, 'mudo.mp4');
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=purple:s=128x128:r=12:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-shortest', withAudio
    ], { timeoutMs: 30_000 });
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=128x128:r=12:d=1',
      '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', '-an', silent
    ], { timeoutMs: 30_000 });

    const extracted = await videoStickerAudio(await fs.readFile(withAudio));
    assert.ok(Buffer.isBuffer(extracted));
    assert.equal(extracted.toString('ascii', 0, 4), 'OggS');
    assert.ok(extracted.length > 128);

    const none = await videoStickerAudio(await fs.readFile(silent));
    assert.equal(none, null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
