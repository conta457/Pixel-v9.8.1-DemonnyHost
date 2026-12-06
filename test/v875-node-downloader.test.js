import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function read(relative) {
  return fs.readFile(path.join(root, relative), 'utf8');
}

test('downloader não executa Python, pip ou módulo yt_dlp', async () => {
  const source = await read('src/lib/downloader.js');
  assert.doesNotMatch(source, /runProcess\([^\n]*(?:python|pip)/i);
  assert.doesNotMatch(source, /commandExists\([^\n]*(?:python|pip)/i);
  assert.doesNotMatch(source, /-m['"],?\s*['"]yt_dlp/i);
  assert.doesNotMatch(source, /pip\s+install/i);
});

test('Node baixa somente o executável oficial de PC Linux x64', async () => {
  const source = await read('src/lib/downloader.js');
  assert.match(source, /platform === 'linux' && arch === 'x64'\) return 'yt-dlp_linux'/);
  assert.doesNotMatch(source, /yt-dlp_linux_aarch64/);
  assert.doesNotMatch(source, /yt-dlp_linux_armv7l/);
  assert.match(source, /releases\/latest\/download/);
  assert.match(source, /await fetch\(url/);
  assert.match(source, /'\.tools', 'yt-dlp'/);
});

test('atualização do executável é atômica e preserva cópia anterior', async () => {
  const source = await read('src/lib/downloader.js');
  assert.match(source, /MAX_BINARY_BYTES = 100 \* 1024 \* 1024/);
  assert.match(source, /createWriteStream\(temporary/);
  assert.match(source, /await verifyYtDlp\(temporary\)/);
  assert.match(source, /fs\.copyFile\(destination, previous\)/);
  assert.match(source, /await fs\.rename\(temporary, destination\)/);
  assert.match(source, /standaloneInstallPromise/);
});

test('configuração e comandos indicam Linux x64 sem instalação pesada', async () => {
  const [config, commands, pkgText] = await Promise.all([
    read('src/config.js'),
    read('src/commands/downloads.js'),
    read('package.json')
  ]);
  const pkg = JSON.parse(pkgText);
  assert.match(config, /ytDlpCommand: ''/);
  assert.match(config, /ytDlpDownloadUrl: ''/);
  assert.match(commands, /yt-dlp oficial Linux x64 \(PC\)/);
  assert.match(commands, /sem Python/);
  assert.equal(pkg.dependencies['youtubei.js'], undefined);
  assert.equal(pkg.dependencies['bgutils-js'], undefined);
  assert.equal(pkg.dependencies.jsdom, undefined);
});

test('inicializador remove somente o ambiente antigo do downloader', async () => {
  const source = await read('scripts/start-bot.cjs');
  assert.match(source, /fs\.rmSync\(path\.join\(root, '\.venv-ytdlp'\), \{ recursive: true, force: true \}\)/);
  assert.doesNotMatch(source, /rmSync\(path\.join\(root, 'data'/);
  assert.doesNotMatch(source, /rmSync\(path\.join\(root, 'sessions'/);
});
