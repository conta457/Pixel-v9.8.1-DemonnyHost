import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { canonicalJid, uniqueIdentityJids } from './permissions.js';
import { mediaRuntimeStatus } from './media.js';

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 12_000;
const DEFAULT_TTL_MS = 15 * 60_000;
const BLOCKED_PATH = /(?:^|[\\/])(?:sessions?(?:-minimal)?|auth_info_baileys|\.env(?:\.|$)|groq-keys\.json|cookies?\.txt|youtube-cookies\.txt|panel-first-access\.txt)(?:[\\/]|$)/i;

function aliasesOf(values) {
  return uniqueIdentityJids(values).map((value) => canonicalJid(value) || value).filter(Boolean);
}

function tokenize(input) {
  const tokens = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = pattern.exec(String(input || '')))) tokens.push(match[1] ?? match[2] ?? match[3]);
  return tokens;
}

function clampLines(value, fallback = 60) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.max(10, Math.min(200, parsed)) : fallback;
}

function trimOutput(value) {
  const text = String(value || '').trim();
  return text.length > MAX_OUTPUT ? `${text.slice(-MAX_OUTPUT)}\n[saída cortada]` : text;
}

function formatBytes(value) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let current = Math.max(0, Number(value) || 0);
  let index = 0;
  while (current >= 1024 && index < units.length - 1) { current /= 1024; index += 1; }
  return `${current.toFixed(index < 2 ? 0 : 1)} ${units[index]}`;
}

function formatUptime(seconds) {
  let value = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(value / 86400); value %= 86400;
  const hours = Math.floor(value / 3600); value %= 3600;
  const minutes = Math.floor(value / 60);
  return [days ? `${days}d` : '', hours ? `${hours}h` : '', `${minutes}min`].filter(Boolean).join(' ');
}

async function fixedCommand(program, args = [], options = {}) {
  const result = await execFileAsync(program, args, {
    cwd: options.cwd,
    timeout: Math.max(1_000, Math.min(30_000, Number(options.timeoutMs) || 15_000)),
    maxBuffer: 512 * 1024,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', LC_ALL: 'C' }
  });
  return trimOutput(`${result.stdout || ''}${result.stderr || ''}`);
}

function resolveSafePath(rootDir, requested = '.') {
  const relative = String(requested || '.').replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, relative);
  const root = path.resolve(rootDir);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error('caminho fora da pasta da Aiko');
  }
  const normalizedRelative = path.relative(root, resolved);
  if (BLOCKED_PATH.test(normalizedRelative)) throw new Error('arquivo protegido');
  return resolved;
}

function helpText() {
  return [
    'terminal da Aiko',
    '',
    'help',
    'status',
    'uptime',
    'memory',
    'queues',
    'media',
    'pm2',
    'logs [linhas]',
    'errors [linhas]',
    'pwd',
    'ls [pasta]',
    'cat <arquivo>',
    'tail <arquivo> [linhas]',
    'check',
    'clearcache',
    'gc',
    'restart',
    'exit',
    '',
    'somente comandos de manutenção do bot são aceitos; shell, sudo, pipes e redirecionamentos ficam bloqueados.'
  ].join('\n');
}

export class OwnerTerminal {
  constructor({ rootDir, ttlMs = DEFAULT_TTL_MS, logger } = {}) {
    this.rootDir = path.resolve(rootDir || process.cwd());
    this.ttlMs = Math.max(60_000, Number(ttlMs) || DEFAULT_TTL_MS);
    this.logger = logger;
    this.sessions = new Map();
  }

  enable(aliases) {
    const ids = aliasesOf(aliases);
    const expiresAt = Date.now() + this.ttlMs;
    for (const id of ids) this.sessions.set(id, expiresAt);
    return expiresAt;
  }

  disable(aliases) {
    let removed = false;
    for (const id of aliasesOf(aliases)) removed = this.sessions.delete(id) || removed;
    return removed;
  }

  isActive(aliases) {
    const now = Date.now();
    let active = false;
    for (const id of aliasesOf(aliases)) {
      const expiresAt = Number(this.sessions.get(id) || 0);
      if (expiresAt > now) active = true;
      else if (expiresAt) this.sessions.delete(id);
    }
    return active;
  }

  touch(aliases) {
    if (!this.isActive(aliases)) return false;
    this.enable(aliases);
    return true;
  }

  async execute(input, { aliases, services = {}, config = {} } = {}) {
    if (!this.isActive(aliases)) return null;
    this.touch(aliases);
    const tokens = tokenize(input);
    const command = String(tokens.shift() || '').toLocaleLowerCase('pt-BR');
    const args = tokens;
    if (!command) return { text: '' };

    if (['exit', 'sair', 'logout', 'off'].includes(command)) {
      this.disable(aliases);
      return { text: 'terminal encerrado' };
    }
    if (['help', 'ajuda', '?'].includes(command)) return { text: helpText() };

    if (command === 'pwd') return { text: this.rootDir };

    if (command === 'uptime') {
      return { text: `host ${formatUptime(os.uptime())}\nbot ${formatUptime(process.uptime())}` };
    }

    if (['memory', 'mem'].includes(command)) {
      const memory = process.memoryUsage();
      return {
        text: [
          `rss ${formatBytes(memory.rss)}`,
          `heap ${formatBytes(memory.heapUsed)} / ${formatBytes(memory.heapTotal)}`,
          `system ${formatBytes(os.totalmem() - os.freemem())} / ${formatBytes(os.totalmem())}`
        ].join('\n')
      };
    }

    if (command === 'queues') {
      const task = services.taskQueues?.status?.() || {};
      const scheduler = services.messageScheduler?.status?.() || {};
      return { text: trimOutput(JSON.stringify({ task, scheduler }, null, 2)) };
    }

    if (command === 'media') return { text: trimOutput(JSON.stringify(mediaRuntimeStatus(), null, 2)) };

    if (command === 'status') {
      const health = services.healthMonitor?.status?.() || {};
      const queues = services.taskQueues?.status?.() || {};
      const scheduler = services.messageScheduler?.status?.() || {};
      const media = mediaRuntimeStatus();
      return {
        text: [
          `version ${config.version || 'desconhecida'}`,
          `pid ${process.pid}`,
          `arch ${process.platform}/${process.arch}`,
          `uptime ${formatUptime(process.uptime())}`,
          `health ${health.mode || 'normal'}`,
          `event-loop-p95 ${Number(health.eventLoopP95Ms || 0).toFixed(1)} ms`,
          `load ${Number(health.load1 || os.loadavg()[0] || 0).toFixed(2)}`,
          `rss ${Number(health.rssMB || process.memoryUsage().rss / 1024 / 1024).toFixed(1)} MB`,
          `task-queues ${queues.active || 0} active / ${queues.pending || 0} pending`,
          `scheduler ${scheduler.active || 0} active`,
          `media ${media.active}/${media.concurrency} active / ${media.queued} pending / ${media.ffmpegThreads} threads`
        ].join('\n')
      };
    }

    if (command === 'pm2') {
      try {
        const raw = await fixedCommand('pm2', ['jlist'], { cwd: this.rootDir });
        const list = JSON.parse(raw || '[]');
        return {
          text: list.map((item) => `${item.name} ${item.pm2_env?.status || '?'} pid=${item.pid || 0} restarts=${item.pm2_env?.restart_time || 0}`).join('\n') || 'nenhum processo'
        };
      } catch (error) {
        return { text: `pm2 indisponível: ${error.message}` };
      }
    }

    if (['logs', 'errors'].includes(command)) {
      const lines = clampLines(args[0]);
      const suffix = command === 'errors' ? 'error' : 'out';
      const file = path.join(os.homedir(), '.pm2', 'logs', `aiko-v8-${suffix}.log`);
      const output = await fixedCommand('/usr/bin/tail', ['-n', String(lines), file]).catch(async () => {
        const raw = await fs.readFile(file, 'utf8');
        return raw.split(/\r?\n/).slice(-lines).join('\n');
      });
      return { text: trimOutput(output || '(vazio)') };
    }

    if (command === 'ls') {
      const target = resolveSafePath(this.rootDir, args[0] || '.');
      const entries = await fs.readdir(target, { withFileTypes: true });
      return {
        text: trimOutput(entries
          .filter((entry) => !BLOCKED_PATH.test(entry.name))
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
          .map((entry) => `${entry.isDirectory() ? 'd' : '-'} ${entry.name}`)
          .join('\n') || '(vazio)')
      };
    }

    if (command === 'cat') {
      if (!args[0]) throw new Error('uso: cat <arquivo>');
      const target = resolveSafePath(this.rootDir, args[0]);
      const stat = await fs.stat(target);
      if (!stat.isFile()) throw new Error('não é um arquivo');
      if (stat.size > 128 * 1024) throw new Error('arquivo muito grande; use tail');
      return { text: trimOutput(await fs.readFile(target, 'utf8')) };
    }

    if (command === 'tail') {
      if (!args[0]) throw new Error('uso: tail <arquivo> [linhas]');
      const target = resolveSafePath(this.rootDir, args[0]);
      const lines = clampLines(args[1]);
      return { text: await fixedCommand('/usr/bin/tail', ['-n', String(lines), target]) };
    }

    if (command === 'check') {
      const output = await fixedCommand(process.execPath, ['scripts/check-project.js'], {
        cwd: this.rootDir,
        timeoutMs: 30_000
      }).catch((error) => error.stderr || error.stdout || error.message);
      return { text: trimOutput(output) };
    }

    if (['clearcache', 'cache'].includes(command)) {
      const result = await services.clearCaches?.() || { entries: 0 };
      return { text: `cache limpo\nentries ${Number(result.entries || 0)}` };
    }

    if (command === 'gc') {
      if (global.gc) global.gc();
      return { text: global.gc ? 'garbage collector executado' : 'garbage collector não foi iniciado com --expose-gc' };
    }

    if (['restart', 'reiniciar'].includes(command)) {
      return {
        text: 'reiniciando aiko-v8',
        afterSend() {
          setTimeout(() => process.exit(75), 700).unref?.();
        }
      };
    }

    return { text: `comando não permitido: ${command}\ndigite help` };
  }
}

export { helpText as ownerTerminalHelp };
