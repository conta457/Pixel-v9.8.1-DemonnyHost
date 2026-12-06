import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('atualizador é dinâmico, transacional e preserva os dados antes da troca', async () => {
  const script = await fs.readFile(path.join(root, 'scripts', 'install', 'update-complete.sh'), 'utf8');
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const bot = JSON.parse(await fs.readFile(path.join(root, 'config', 'bot.json'), 'utf8'));

  assert.equal(bot.version, pkg.version);
  assert.match(script, /VERSION=.*package\.json/);
  assert.match(script, /flock -n 9/);
  assert.match(script, /CANDIDATE=/);
  assert.match(script, /PREVIOUS=/);
  assert.match(script, /OLD_MOVED=0/);
  assert.match(script, /NEW_MOVED=0/);
  assert.match(script, /rollback\(\)/);
  assert.match(script, /TARGET\/sessions/);
  assert.match(script, /TARGET\/data/);
  assert.match(script, /npm run check/);
  assert.match(script, /npm run audit:commands/);
  assert.match(script, /npm run test:install/);
  assert.ok(script.indexOf('npm run test:install') < script.indexOf('mv "$TARGET" "$PREVIOUS"'));
  assert.match(pkg.version, /^8\./);
  assert.match(script, /x64\|arm64\|armv7\|armv6/);
  assert.match(script, /sakura-anterior\.tar\.gz/);
  assert.match(script, /npm_config_cache=/);
  assert.match(script, /compact_pm2_logs/);
  assert.match(script, /pm2-logrotate/);
  assert.match(script, /cleanup_stale_update_files/);
  assert.doesNotMatch(script, /BACKUP_DIR=\"\$HOME_DIR\/sakura-backups\/aiko-v8-before-/);
});
