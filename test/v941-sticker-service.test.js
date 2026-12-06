import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerMediaCommands } from '../src/commands/media.js';
import { webpDimensions, isAnimatedWebp, videoStickerAudio } from '../src/lib/media.js';
import { extractStickerMetadata } from '../src/lib/sticker-metadata.js';
import { runProcess } from '../src/lib/process.js';
import {
  addStickerMetadata,
  isAnimatedSticker,
  normalizeStickerMetadata,
  processAnimatedGifToSticker,
  processAnimatedSticker,
  processAutoSticker,
  processStaticSticker
} from '../src/lib/sticker-service.js';

test('serviço MRX adapta username/botName e não muda a API dos comandos', () => {
  const metadata = normalizeStickerMetadata({ username: 'Lucas mods (vini)', botName: '🌸 Aiko', categories: ['🎀'] });
  assert.deepEqual(metadata, { packName: 'Lucas mods (vini)', author: '🌸 Aiko', emojis: ['🎀'] });
  const registry = new CommandRegistry();
  registerMediaCommands(registry);
  for (const command of ['sticker', 'fig', 'figu', 'figaudio', 's', 'f']) {
    assert.equal(registry.resolve(command)?.name, 'sticker');
  }
  assert.equal(registry.resolve('fig60')?.name, 'fig60');
  assert.ok(registry.resolve('take'));
  assert.ok(registry.resolve('figefeito'));
});

test('processa imagem, GIF e vídeo com EXIF correto, quadros animados e áudio independente', { timeout: 180_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-sticker-mrx-'));
  try {
    const pngPath = path.join(dir, 'imagem.png');
    const gifPath = path.join(dir, 'animacao.gif');
    const mp4Path = path.join(dir, 'video-com-audio.mp4');
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
      '-i', 'color=c=purple:s=160x90:d=0.2', '-frames:v', '1', pngPath
    ], { timeoutMs: 20_000 });
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
      '-i', 'testsrc=size=96x64:rate=4:duration=1', '-vf', 'fps=4', gifPath
    ], { timeoutMs: 20_000 });
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=128x96:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=550:duration=1',
      '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4Path
    ], { timeoutMs: 25_000 });

    const staticSticker = await processStaticSticker(pngPath, {
      username: 'Lucas mods', botName: '🌸 Aiko', categories: ['🎀']
    });
    assert.deepEqual(webpDimensions(staticSticker), { width: 512, height: 512 });
    assert.equal(await isAnimatedSticker(staticSticker), false);
    assert.equal(extractStickerMetadata(staticSticker)['sticker-pack-name'], 'Lucas mods');
    assert.equal(extractStickerMetadata(staticSticker)['sticker-pack-publisher'], '🌸 Aiko');

    const gifSticker = await processAnimatedGifToSticker(gifPath, {
      username: 'Vini', botName: 'Aiko'
    }, { fps: 12, fit: 'contain' });
    assert.deepEqual(webpDimensions(gifSticker), { width: 512, height: 512 });
    assert.equal(isAnimatedWebp(gifSticker), true);
    assert.equal(await isAnimatedSticker(gifSticker), true);

    const renamedGif = await processAnimatedSticker(gifSticker, {
      username: 'Novo pacote', botName: 'Lucas'
    });
    assert.equal(isAnimatedWebp(renamedGif), true);
    assert.equal(extractStickerMetadata(renamedGif)['sticker-pack-name'], 'Novo pacote');
    const retagged = await addStickerMetadata(renamedGif, { username: 'Mais uma vez', botName: 'Aiko' });
    assert.equal(extractStickerMetadata(retagged)['sticker-pack-name'], 'Mais uma vez');
    assert.equal(await isAnimatedSticker(pngPath), false);

    const videoInput = await fs.readFile(mp4Path);
    const videoSticker = await processAnimatedGifToSticker(videoInput, {
      username: 'Vini', botName: 'Aiko'
    }, { fps: 12 });
    assert.equal(isAnimatedWebp(videoSticker), true);
    const audio = await videoStickerAudio(videoInput);
    assert.equal(audio.toString('ascii', 0, 4), 'OggS');

    assert.equal(await processAutoSticker({ enabled: false, isImage: true, media: pngPath }), null);
    assert.equal(await processAutoSticker({ enabled: true, isVideo: false }), null);
    const autoSticker = await processAutoSticker({
      enabled: true, isImage: true, media: pngPath,
      metadata: { username: 'Automatico', botName: 'Aiko' }
    });
    assert.equal(extractStickerMetadata(autoSticker)['sticker-pack-name'], 'Automatico');
    const autoVideo = await processAutoSticker({
      enabled: true, isVideo: true, media: videoInput,
      metadata: { username: 'Vídeo automático', botName: 'Aiko' },
      options: { fps: 12 }
    });
    assert.equal(isAnimatedWebp(autoVideo), true);
    assert.equal(extractStickerMetadata(autoVideo)['sticker-pack-name'], 'Vídeo automático');
    await assert.rejects(() => processAnimatedSticker(staticSticker), /não é uma figurinha/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
