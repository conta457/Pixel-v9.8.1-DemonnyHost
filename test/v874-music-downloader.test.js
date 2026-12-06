import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function read(relative) {
  return fs.readFile(path.join(root, relative), 'utf8');
}

test('downloader informa ao yt-dlp o FFmpeg instalado via npm', async () => {
  const source = await read('src/lib/downloader.js');
  assert.match(source, /import \{ bundledFfmpegPath \} from '\.\/toolchain\.js'/);
  assert.match(source, /args\.push\('--ffmpeg-location', npmFfmpeg\)/);
});

test('download de áudio não exige ffprobe', async () => {
  const source = await read('src/lib/downloader.js');
  assert.match(source, /if \(mode === 'audio'\) return \{ ffmpeg: true, ffprobe: false \}/);
  assert.match(source, /assertMediaToolchain\(actualMode\)/);
});

test('vídeo continua funcionando sem bloquear a música quando ffprobe está ausente', async () => {
  const source = await read('src/lib/downloader.js');
  assert.match(source, /actualMode === 'video' && mediaTools\.ffprobe/);
});
