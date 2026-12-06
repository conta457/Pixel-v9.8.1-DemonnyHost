#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
let failed = false;
function fail(message) { failed = true; console.error(`[PREFLIGHT] ${message}`); }
for (const relative of ['package.json','src/index.js','src/index-fallback.js','src/config.js','src/lib/logger.js','src/events/message-handler.js','src/commands/core.js','src/commands/group.js']) {
  if (!fs.existsSync(path.join(root, relative))) fail(`arquivo obrigatório ausente: ${relative}`);
}
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const name = String(pkg.name || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*-md$/.test(name)) fail('package.json deve usar o padrão exemplo-md');
  if (!pkg.version) fail('package.json não possui versão');
} catch (error) { fail(`package.json inválido: ${error.message}`); }
for (const relative of ['pino/package.json','@ffmpeg-installer/ffmpeg/package.json','@itsliaaa/baileys/package.json','qrcode-terminal/package.json','@cacheable/node-cache/package.json','@hapi/boom/package.json','node-sqlite3-wasm/package.json']) {
  if (!fs.existsSync(path.join(root, 'node_modules', relative))) fail(`dependência ausente: ${relative.replace('/package.json','')}`);
}
const ffmpeg = String(process.env.SAKURA_FFMPEG_PATH || process.env.FFMPEG_PATH || 'ffmpeg').trim();
const check = spawnSync(ffmpeg, ['-version'], { cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','pipe'], env: process.env });
if (check.error || check.status !== 0) fail(`FFmpeg indisponível: ${check.error?.message || String(check.stderr || '').trim() || check.status}`);
if (failed) process.exit(1);
