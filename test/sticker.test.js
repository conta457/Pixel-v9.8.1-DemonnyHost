import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from '../src/lib/process.js';
import { toWebp, webpDimensions } from '../src/lib/media.js';
import { addStickerMetadata, extractStickerMetadata } from '../src/lib/sticker-metadata.js';

test('figurinhas estáticas e animadas saem exatamente em 512×512', { timeout: 240_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sakura-v7-test-'));
  try {
    const image = path.join(dir, 'wide.png');
    const video = path.join(dir, 'wide.mp4');
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=magenta:s=900x300:d=1', '-frames:v', '1', image]);
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=900x300:rate=60:duration=1', '-pix_fmt', 'yuv420p', video]);
    const staticSticker = await toWebp(await fs.readFile(image), { animated: false });
    const freeSticker = await toWebp(await fs.readFile(video), { animated: true, fps: 24 });
    const vipSticker = await toWebp(await fs.readFile(video), { animated: true, fps: 60 });
    for (const sticker of [staticSticker, freeSticker, vipSticker]) assert.deepEqual(webpDimensions(sticker), { width: 512, height: 512 });
    assert.ok(staticSticker.length > 128 && freeSticker.length > 128 && vipSticker.length > 128);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});


test('take troca pacote e autor sem corromper o WebP', { timeout: 120_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-take-test-'));
  try {
    const image = path.join(dir, 'square.png');
    await runProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=pink:s=512x512:d=1', '-frames:v', '1', image]);
    const sticker = await toWebp(await fs.readFile(image), { animated: false });
    const renamed = addStickerMetadata(sticker, { packName: 'Aiko', author: 'Drux', emojis: ['🌸'] });
    assert.deepEqual(webpDimensions(renamed), { width: 512, height: 512 });
    const metadata = extractStickerMetadata(renamed);
    assert.equal(metadata['sticker-pack-name'], 'Aiko');
    assert.equal(metadata['sticker-pack-publisher'], 'Drux');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

import { resolveMediaSource } from '../src/commands/media.js';

test('figurinha prioriza imagem ou vídeo enviado na mesma mensagem do comando', () => {
  const directVideo = {
    key: { id: 'direct-video' },
    message: {
      videoMessage: {
        caption: '!s',
        mimetype: 'video/mp4',
        seconds: 1,
        contextInfo: {
          stanzaId: 'quoted-text',
          quotedMessage: { conversation: 'mensagem anterior' }
        }
      }
    }
  };
  const quotedText = {
    key: { id: 'quoted-text' },
    message: { conversation: 'mensagem anterior' }
  };

  assert.equal(
    resolveMediaSource({ message: directVideo, quoted: quotedText }, ['imageMessage', 'videoMessage']),
    directVideo
  );
});

test('figurinha usa a mídia respondida quando o comando está em mensagem de texto', () => {
  const command = { key: { id: 'command' }, message: { extendedTextMessage: { text: '!s' } } };
  const quotedImage = {
    key: { id: 'quoted-image' },
    message: { imageMessage: { mimetype: 'image/jpeg' } }
  };

  assert.equal(
    resolveMediaSource({ message: command, quoted: quotedImage }, ['imageMessage', 'videoMessage']),
    quotedImage
  );
});
