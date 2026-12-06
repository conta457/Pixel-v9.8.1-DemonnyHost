import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerMediaCommands } from '../src/commands/media.js';
import { runProcess } from '../src/lib/process.js';
import { isAnimatedWebp, toWebp, webpToMp4, webpToPng } from '../src/lib/media.js';

test('toimg e tomp4 ficam registrados na categoria de figurinhas', () => {
  const registry = new CommandRegistry();
  registerMediaCommands(registry, {});
  assert.equal(registry.resolve('toimg')?.category, 'figurinhas');
  assert.equal(registry.resolve('sticker2png')?.name, 'toimg');
  assert.equal(registry.resolve('tomp4')?.category, 'figurinhas');
  assert.equal(registry.resolve('sticker2mp4')?.name, 'tomp4');
});

test('toimg gera PNG e tomp4 gera vídeo H.264 a partir de figurinha', { timeout: 240_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-converters-'));
  try {
    const sourceImage = path.join(dir, 'source.png');
    const sourceVideo = path.join(dir, 'source.mp4');
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=pink:s=512x512:d=1',
      '-frames:v', '1', sourceImage
    ]);
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=512x512:rate=24:duration=1',
      '-pix_fmt', 'yuv420p', sourceVideo
    ]);

    const staticSticker = await toWebp(await fs.readFile(sourceImage), { animated: false });
    const animatedSticker = await toWebp(await fs.readFile(sourceVideo), { animated: true, fps: 24 });
    assert.equal(isAnimatedWebp(staticSticker), false);
    assert.equal(isAnimatedWebp(animatedSticker), true);

    const png = await webpToPng(animatedSticker);
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');

    for (const [name, sticker] of [['static', staticSticker], ['animated', animatedSticker]]) {
      const mp4 = await webpToMp4(sticker);
      assert.ok(mp4.length > 256);
      assert.ok(mp4.subarray(4, 12).includes(Buffer.from('ftyp')));
      const file = path.join(dir, `${name}.mp4`);
      await fs.writeFile(file, mp4);
      const { stdout } = await runProcess('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=codec_name,width,height',
        '-of', 'default=noprint_wrappers=1', file
      ]);
      assert.match(stdout, /codec_name=h264/);
      assert.match(stdout, /width=512/);
      assert.match(stdout, /height=512/);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
