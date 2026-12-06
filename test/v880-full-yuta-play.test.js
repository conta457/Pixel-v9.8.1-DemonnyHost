import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerDownloadCommands } from '../src/commands/downloads.js';
import { yutaPlayRuntimeInfo } from '../src/lib/yuta-play.js';
import { platformAssetFor } from '../src/lib/downloader.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fsPromises.readFile(path.join(root, relative), 'utf8');

test('V8.10.0 é pacote completo sem arquivos persistentes reais', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.version, '8.10.0');
  const preservation = await read('DISTRIBUTION-PRESERVATION.txt');
  assert.match(preservation, /config\/\*\.json/);
  assert.match(preservation, /data\/state\.json/);
  assert.match(preservation, /data\/\*\.db/);
  assert.match(preservation, /sessions/);
  assert.match(preservation, /Contratos, bancos, configurações, sessão, VIPs, economia e inventários existentes não são substituídos/);
});

test('motor de play do YutaBot está vendorizado e não instala no boot', () => {
  const info = yutaPlayRuntimeInfo();
  assert.equal(info.available, true);
  assert.equal(info.version, '1.2.9');
  assert.equal(info.python, false);
  assert.equal(info.npmInstallAtBoot, false);
});

test('comandos migrados do YutaBot estão registrados', () => {
  const registry = new CommandRegistry();
  registerDownloadCommands(registry);
  assert.equal(registry.resolve('play')?.name, 'play');
  assert.equal(registry.resolve('playmp3')?.name, 'play');
  assert.equal(registry.resolve('playvid')?.name, 'playvideo');
  assert.equal(registry.resolve('playdoc')?.name, 'playdoc');
  assert.equal(registry.resolve('pesquisa_yt')?.name, 'ytsearch');
});

test('fallback usa somente o executável oficial de PC Linux x64', async () => {
  assert.equal(platformAssetFor('linux', 'x64'), 'yt-dlp_linux');
  assert.equal(platformAssetFor('linux', 'arm64'), null);
  const downloader = await read('src/lib/downloader.js');
  assert.doesNotMatch(downloader, /python3|python3-venv|\.venv-ytdlp\/bin\/python/i);
});

test('mesclagem não grava em config nem substitui bancos e contratos', async () => {
  const merger = await read('scripts/merge-legacy-features.cjs');
  assert.doesNotMatch(merger, /atomicWriteJson\(botConfigPath/);
  assert.match(merger, /preserved: \['data\/state\.json', 'data\/\*\.db', 'sessions', 'config', 'contracts'\]/);
});
