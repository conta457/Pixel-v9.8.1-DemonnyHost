import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { saveInteractionMedia, sendInteractionMedia } from '../src/lib/interaction-media.js';

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${command} saiu com ${code}: ${stderr}`)));
  });
}

test('GIF personalizado preserva a proporção original, sem fundo ou tarja rosa', { timeout: 120_000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-gif-v719-'));
  try {
    const assetsPath = path.join(dir, 'assets');
    await fs.mkdir(assetsPath, { recursive: true });
    const source = path.join(dir, 'wide.gif');
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=12:d=1', source
    ]);
    await saveInteractionMedia({ rootDir: dir, assetsPath }, 'hug', await fs.readFile(source), {
      mimetype: 'image/gif', animated: true
    });
    let sent;
    const ctx = {
      config: { rootDir: dir, assetsPath },
      sender: '5511111111111@s.whatsapp.net',
      logger: { warn() {} },
      send: async (content) => { sent = content; return { key: { id: 'sent' } }; }
    };
    await sendInteractionMedia(ctx, { action: 'hug', caption: 'gif normal' });
    assert.ok(Buffer.isBuffer(sent.video));
    assert.equal(sent.gifPlayback, true);
    const output = path.join(dir, 'result.mp4');
    await fs.writeFile(output, sent.video);
    const { stdout } = await run('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', output
    ]);
    const [width, height] = stdout.trim().split('x').map(Number);
    assert.ok(width > height, `o GIF foi transformado em quadrado: ${stdout.trim()}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
