import { spawn } from 'node:child_process';
import os from 'node:os';
import { resolveBundledCommand } from './toolchain.js';

const activeChildren = new Set();

function killProcessTree(child, signal = 'SIGTERM') {
  if (!child?.pid) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    try { child.kill(signal); } catch {}
  }
}

export function activeProcessCount() { return activeChildren.size; }

export async function terminateAllProcesses({ graceMs = 1_200 } = {}) {
  const children = [...activeChildren];
  for (const child of children) killProcessTree(child, 'SIGTERM');
  if (!children.length) return;
  await new Promise((resolve) => setTimeout(resolve, graceMs));
  for (const child of children) if (activeChildren.has(child)) killProcessTree(child, 'SIGKILL');
}

export function runProcess(command, args = [], options = {}) {
  const executable = resolveBundledCommand(command);
  const {
    timeoutMs = 120_000,
    cwd,
    env,
    input,
    maxOutputBytes = 2 * 1024 * 1024,
    killGraceMs = 1_200,
    niceLevel,
    onStdout,
    onStderr
  } = options;

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(executable, args, {
        cwd,
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32'
      });
    } catch (error) {
      reject(error);
      return;
    }

    activeChildren.add(child);
    const inferredNice = /(?:^|[\\/])(ffmpeg|yt-dlp(?:_linux(?:_aarch64|_armv7l)?|\.exe)?|yt-dlp_macos)$/i.test(String(executable)) ? 3 : null;
    const requestedNice = Number.isFinite(Number(niceLevel)) ? Number(niceLevel) : inferredNice;
    if (process.platform !== 'win32' && requestedNice !== null) {
      try { os.setPriority(child.pid, Math.max(0, Math.min(19, requestedNice))); } catch {}
    }

    const stdout = [];
    const stderr = [];
    let total = 0;
    let settled = false;
    let terminationError = null;
    let forcedKillTimer;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forcedKillTimer);
      activeChildren.delete(child);
      if (error) reject(error);
      else resolve(result);
    };

    const terminate = (error) => {
      if (settled || terminationError) return;
      terminationError = error;
      killProcessTree(child, 'SIGTERM');
      forcedKillTimer = setTimeout(() => {
        killProcessTree(child, 'SIGKILL');
        finish(terminationError);
      }, killGraceMs);
      forcedKillTimer.unref?.();
    };

    const timer = setTimeout(() => terminate(new Error(`${command} excedeu ${Math.ceil(timeoutMs / 1000)} segundos.`)), timeoutMs);
    timer.unref?.();

    const collect = (target, callback) => (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxOutputBytes) {
        terminate(new Error(`${command} gerou saída demais e foi encerrado.`));
        return;
      }
      target.push(chunk);
      try { callback?.(chunk); } catch {}
    };

    child.stdout.on('data', collect(stdout, onStdout));
    child.stderr.on('data', collect(stderr, onStderr));
    child.on('error', (error) => finish(terminationError || error));
    child.on('close', (code, signal) => {
      if (terminationError) return finish(terminationError);
      if (code === 0) {
        return finish(null, {
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          code,
          signal,
          executable
        });
      }
      const details = Buffer.concat(stderr).toString('utf8').trim();
      const error = new Error(`${pathless(executable)} terminou com código ${code ?? signal}.${details ? ` ${details}` : ''}`);
      error.code = code;
      finish(error);
    });

    child.stdin.on('error', () => {});
    if (input !== undefined && input !== null) child.stdin.end(input);
    else child.stdin.end();
  });
}

function pathless(value) {
  return String(value || '').split(/[\\/]/).at(-1) || String(value || 'processo');
}

export async function commandExists(command) {
  const resolved = resolveBundledCommand(command);
  if (resolved !== command) return true;
  try {
    await runProcess('sh', ['-c', 'command -v "$1" >/dev/null 2>&1', 'sh', command], {
      timeoutMs: 5_000,
      maxOutputBytes: 64 * 1024
    });
    return true;
  } catch {
    return false;
  }
}
