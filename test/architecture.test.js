import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function walk(dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full)); else out.push(full);
  }
  return out;
}

async function exists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}

test('código da Aiko usa somente @itsliaaa/baileys e não contém telas de carregamento automáticas', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'aiko-bot-v8');
  assert.match(pkg.version, /^8\.\d+\.\d+$/);
  const bot = JSON.parse(await fs.readFile(path.join(root, 'config', 'bot.json'), 'utf8'));
  assert.equal(bot.version, pkg.version);
  assert.equal(pkg.dependencies['@itsliaaa/baileys'], '0.3.18-final');
  assert.equal(pkg.dependencies['baileys-joss'], undefined);

  const sources = await walk(path.join(root, 'src'));
  const joined = (await Promise.all(
    sources.filter((file) => file.endsWith('.js')).map((file) => fs.readFile(file, 'utf8'))
  )).join('\n');

  assert.doesNotMatch(joined, /from\s+['"](?:baileys-joss|@whiskeysockets\/baileys)['"]/);
  assert.doesNotMatch(joined, /Estou fazendo sua figurinha|Aguarde enquanto preparo|dica aleatória/i);
});

test('distribuição é leve e instala ferramentas somente no destino', async () => {
  for (const name of [
    path.join('tools', 'bin'),
    path.join('tools', 'yt-dlp'),
    path.join('bin', 'ffmpeg'),
    path.join('bin', 'ffprobe'),
    path.join('bin', 'yt-dlp')
  ]) {
    assert.equal(await exists(path.join(root, name)), false, `${name} não deve ser distribuído`);
  }

  const installer = await fs.readFile(path.join(root, 'scripts', 'install', 'update-complete.sh'), 'utf8');
  assert.match(installer, /apt-get install/);
  assert.match(installer, /dnf install/);
  assert.match(installer, /pacman -Sy/);
  assert.match(installer, /apk add/);
  assert.doesNotMatch(installer, /python3 -m venv|yt-dlp\[default\]|python3-pip|python3-venv/);
  assert.match(installer, /install-ytdlp-x64\.mjs/);
  assert.match(installer, /npm ci/);
});
