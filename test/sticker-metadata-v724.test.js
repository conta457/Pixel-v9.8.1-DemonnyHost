import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { stickerMetadataFor } from '../src/commands/media.js';
import { PINK_SIGILS } from '../src/lib/sakura-style.js';

 test('marca da Aiko usa descrição da figurinha, não pixels', async () => {
  const metadata = stickerMetadataFor({
    config: { name: 'Aiko' },
    sock: { user: { id: '558199434137:1@s.whatsapp.net' } }
  });
  assert.equal(metadata.packName, `${PINK_SIGILS[1]} Aiko`);
  assert.match(metadata.author, new RegExp(`^${PINK_SIGILS[0]} \\+55`));
  assert.deepEqual(metadata.emojis, ['🌸', '🎀', '🩷']);

  const commandSource = await fs.readFile(new URL('../src/commands/media.js', import.meta.url), 'utf8');
  const mediaSource = await fs.readFile(new URL('../src/lib/media.js', import.meta.url), 'utf8');
  const stickerService = await fs.readFile(new URL('../src/lib/sticker-service.js', import.meta.url), 'utf8');
  assert.doesNotMatch(commandSource, /stickerWatermarkFor|v7-512-watermark|drawtext|drawbox/);
  assert.doesNotMatch(mediaSource, /drawtext|drawbox|escapeDrawtext|stickerWatermarkFor/);
  assert.match(commandSource, /processStaticSticker\(input, metadata, settings\)/);
  assert.match(commandSource, /processAnimatedGifToSticker\(input, metadata, settings\)/);
  assert.match(stickerService, /return addStickerMetadata\(converted, metadata\)/);
});
