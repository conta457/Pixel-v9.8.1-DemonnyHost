import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { loadConfig } from '../src/config.js';
import { platformAssetFor } from '../src/lib/downloader.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const require = createRequire(import.meta.url);

test('v9.3 usa o Baileys fixado e exibe a versão real do pacote', () => {
  const pkg = JSON.parse(file('package.json'));
  assert.equal(pkg.version, '9.8.1');
  assert.equal(pkg.dependencies['@itsliaaa/baileys'], '0.5.6');
  assert.equal(loadConfig().version, pkg.version);
});

test('PM2 inicia bot e painel como processos diferentes', () => {
  const { apps } = require('../ecosystem.config.cjs');
  assert.deepEqual(apps.map((app) => app.name), ['aiko-md-bot', 'aiko-md-painel']);
  assert.equal(apps[0].script, 'scripts/start-bot.cjs');
  assert.equal(apps[1].script, 'panel/server.js');
});

test('launcher preserva as ferramentas e detecta importação de bancos correta', () => {
  const launcher = file('scripts/start-bot.cjs');
  assert.match(launcher, /\.sakura-import['"],['"]pending\.sakuradb\.gz/);
  assert.doesNotMatch(launcher, /rmSync\(path\.join\(root,\s*['"]\.venv-ytdlp/);
});

test('painel protege a senha inicial e não confunde processos PM2', () => {
  const server = file('panel/server.js');
  assert.match(server, /altere-no-primeiro-acesso/);
  assert.match(server, /pm_exec_path/);
  assert.match(server, /JSON\.parse\(rawPid\)/);
  assert.match(server, /Atualização automática indisponível/);
  assert.ok(fs.statSync(path.join(root, 'panel/public/theme.css')).size > 200);
});

test('yt-dlp identifica executáveis oficiais em cada plataforma suportada', () => {
  assert.equal(platformAssetFor('linux', 'x64'), 'yt-dlp_linux');
  assert.equal(platformAssetFor('linux', 'arm64'), 'yt-dlp_linux_aarch64');
  assert.equal(platformAssetFor('win32', 'x64'), 'yt-dlp.exe');
  assert.equal(platformAssetFor('win32', 'arm64'), 'yt-dlp_arm64.exe');
  assert.equal(platformAssetFor('darwin', 'arm64'), 'yt-dlp_macos');
  assert.equal(platformAssetFor('linux', 'arm'), null);
  assert.doesNotMatch(file('src/lib/downloader.js'), /fs\.rm\(legacyEnvironmentPath/);
});
