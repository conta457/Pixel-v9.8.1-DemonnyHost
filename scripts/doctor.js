import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess } from '../src/lib/process.js';
import { platformKey } from '../src/lib/toolchain.js';
import { platformInfo, recommendedRuntimeLimits } from '../src/lib/platform.js';
import { loadConfig } from '../src/config.js';
import { resolveYtDlp } from '../src/lib/downloader.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
check('Node.js >= 20.20', nodeMajor > 20 || (nodeMajor === 20 && nodeMinor >= 20), process.version);

try {
  const mod = await import('@itsliaaa/baileys');
  check('@itsliaaa/baileys', Boolean(mod.default && mod.downloadMediaMessage), '0.5.6');
} catch (error) {
  check('@itsliaaa/baileys', false, error.message);
}

for (const [name, command, args] of [
  ['FFmpeg', 'ffmpeg', ['-version']],
  ['FFprobe', 'ffprobe', ['-version']]
]) {
  try {
    const { stdout, stderr } = await runProcess(command, args, { timeoutMs: 20_000, maxOutputBytes: 256 * 1024 });
    check(name, true, String(stdout || stderr).split(/\r?\n/)[0]);
  } catch (error) {
    check(name, false, error.message);
  }
}

try {
  // A verificação não deve baixar ferramentas nem alterar a instalação.
  const config = loadConfig();
  const resolved = await resolveYtDlp({ ...config, downloader: { ...config.downloader, autoDownload: false } });
  const parts = typeof resolved === 'string' ? { command: resolved, prefixArgs: [] } : resolved;
  const { stdout, stderr } = await runProcess(parts.command, [...parts.prefixArgs, '--version'], {
    timeoutMs: 30_000,
    maxOutputBytes: 256 * 1024
  });
  check('yt-dlp', true, String(stdout || stderr).split(/\r?\n/)[0]);
} catch (error) {
  check('yt-dlp', false, error.message);
}

try {
  const stat = await fs.stat(path.join(root, 'assets', 'menu.jpg'));
  check('Foto do menu', stat.size > 1024, `${Math.round(stat.size / 1024)} KB`);
} catch (error) {
  check('Foto do menu', false, error.message);
}

const info = platformInfo();
const limits = recommendedRuntimeLimits(info);
check('Arquitetura de mídia', Boolean(platformKey()) || ['win32', 'darwin'].includes(info.platform), `${info.platform}/${info.arch} (${info.bits} bits)`);
check('Gerenciador de pacotes detectado', info.packageManager !== 'unknown', info.packageManager);
check('Perfil de mídia', true, `${limits.mediaConcurrency} tarefa(s), ${limits.ffmpegThreads} thread(s) FFmpeg`);

for (const row of results) {
  console.log(`${row.ok ? '✅' : '❌'} ${row.name}${row.detail ? ` — ${row.detail}` : ''}`);
}
if (results.some((row) => !row.ok)) process.exit(1);
