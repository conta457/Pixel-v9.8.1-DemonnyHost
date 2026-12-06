import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeArchitecture, platformInfo } from './platform.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function commandPath(command) {
  if (!command) return null;
  if (path.isAbsolute(command)) return fs.existsSync(command) ? command : null;

  const lookup = spawnSync('sh', ['-lc', `command -v ${command}`], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  });
  return String(lookup.stdout || '').trim().split(/\r?\n/)[0] || null;
}

function commandWorks(command) {
  if (!command) return false;
  const result = spawnSync(command, ['-version'], {
    cwd: ROOT,
    stdio: 'ignore',
    env: process.env
  });
  return !result.error && result.status === 0;
}

function prepareNpmFfmpeg() {
  const configured = process.env.SAKURA_FFMPEG_PATH || process.env.FFMPEG_PATH;
  if (configured && commandWorks(configured)) return configured;

  let source;
  try {
    source = require('@ffmpeg-installer/ffmpeg')?.path;
  } catch {
    return null;
  }
  if (!source || !fs.existsSync(source)) return null;

  const runtimeDir = path.join(os.tmpdir(), 'aiko-runtime-bin');
  const runtimePath = path.join(runtimeDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  fs.mkdirSync(runtimeDir, { recursive: true });

  const sourceStat = fs.statSync(source);
  const runtimeStat = fs.existsSync(runtimePath) ? fs.statSync(runtimePath) : null;
  if (!runtimeStat || runtimeStat.size !== sourceStat.size || runtimeStat.mtimeMs < sourceStat.mtimeMs) {
    const temporary = `${runtimePath}.${process.pid}.tmp`;
    fs.copyFileSync(source, temporary);
    if (process.platform !== 'win32') fs.chmodSync(temporary, 0o755);
    fs.renameSync(temporary, runtimePath);
  }
  if (process.platform !== 'win32') fs.chmodSync(runtimePath, 0o755);

  return commandWorks(runtimePath) ? runtimePath : null;
}

const NPM_FFMPEG = prepareNpmFfmpeg();

export function platformKey() {
  if (process.platform !== 'linux') return null;
  const arch = normalizeArchitecture();
  return ['x64', 'arm64', 'armv7', 'armv6'].includes(arch) ? arch : null;
}

export function bundledFfmpegPath() { return NPM_FFMPEG; }
export function bundledFfprobePath() { return commandPath('ffprobe'); }
export function bundledYtDlpPath() { return null; }

export function resolveBundledCommand(command) {
  const basename = path.basename(String(command || '')).toLocaleLowerCase('en-US');
  if ((basename === 'ffmpeg' || basename === 'ffmpeg.exe') && NPM_FFMPEG) return NPM_FFMPEG;
  if (basename === 'ffprobe' || basename === 'ffprobe.exe') return commandPath('ffprobe') || command;
  return command;
}

export function bundledToolStatus() {
  const info = platformInfo();
  return {
    platform: platformKey(),
    rawPlatform: `${info.platform}/${info.rawArch}`,
    packageManager: info.packageManager,
    ffmpeg: NPM_FFMPEG,
    ffprobe: commandPath('ffprobe'),
    ytDlp: null,
    mode: NPM_FFMPEG ? 'npm-ffmpeg-runtime-copy' : 'npm-ffmpeg-missing'
  };
}

export { ROOT as TOOLCHAIN_ROOT };
