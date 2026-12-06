import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('painel autentica, carrega tema e identifica versão sem expor a API', { timeout: 25_000 }, async () => {
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const password = 'senha-temporaria-para-teste';
  const child = spawn(process.execPath, ['panel/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      SAKURA_PANEL_HOST: '127.0.0.1',
      SAKURA_PANEL_PORT: String(port),
      SAKURA_PANEL_PASSWORD: password
    },
    stdio: 'ignore'
  });
  try {
    const deadline = Date.now() + 9_000;
    let unauthorized;
    while (Date.now() < deadline) {
      try {
        unauthorized = await fetch(`${origin}/api/config`);
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.ok(unauthorized, 'painel não iniciou no prazo');
    assert.equal(unauthorized.status, 401);
    const headers = { Authorization: `Basic ${Buffer.from(`Drux:${password}`).toString('base64')}` };
    const [theme, config, update] = await Promise.all([
      fetch(`${origin}/theme.css`, { headers }),
      fetch(`${origin}/api/status`, { headers }),
      fetch(`${origin}/api/update`, { method: 'PUT', headers })
    ]);
    assert.equal(theme.status, 200);
    assert.match(await theme.text(), /violeta cristalino/);
    assert.equal(config.status, 200);
    assert.equal((await config.json()).botConfig.version, '9.8.1');
    assert.equal(update.status, 501);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 1_000))
    ]);
  }
});
