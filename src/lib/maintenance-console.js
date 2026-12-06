import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 14_000;

function clampLines(value, fallback = 60) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.max(10, Math.min(200, parsed));
}

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let current = value;
  let index = -1;
  do { current /= 1024; index += 1; } while (current >= 1024 && index < units.length - 1);
  return `${current.toFixed(current >= 10 ? 1 : 2)} ${units[index]}`;
}

function formatDuration(seconds) {
  let remaining = Math.max(0, Math.floor(Number(seconds || 0)));
  const days = Math.floor(remaining / 86400); remaining %= 86400;
  const hours = Math.floor(remaining / 3600); remaining %= 3600;
  const minutes = Math.floor(remaining / 60);
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  parts.push(`${minutes}min`);
  return parts.join(' ');
}

async function readTemperature() {
  const candidates = [
    '/sys/class/thermal/thermal_zone0/temp',
    '/sys/class/hwmon/hwmon0/temp1_input'
  ];
  for (const file of candidates) {
    try {
      const raw = Number(String(await fs.readFile(file, 'utf8')).trim());
      if (Number.isFinite(raw)) return raw > 1000 ? raw / 1000 : raw;
    } catch {}
  }
  return null;
}

async function runFixed(program, args = []) {
  const { stdout = '', stderr = '' } = await execFileAsync(program, args, {
    timeout: 15_000,
    maxBuffer: 512 * 1024,
    env: { ...process.env, LC_ALL: 'C' }
  });
  return `${stdout}${stderr}`.trim().slice(-MAX_OUTPUT);
}

async function tailFile(file, lines) {
  try {
    return await runFixed('/usr/bin/tail', ['-n', String(lines), file]);
  } catch {
    const raw = await fs.readFile(file, 'utf8');
    return raw.split(/\r?\n/).slice(-lines).join('\n').slice(-MAX_OUTPUT);
  }
}

export function maintenanceHelp(prefix = '!') {
  return [
    '🛠️ *MANUTENÇÃO SEGURA DA RASPBERRY*',
    '',
    `${prefix}raspstatus — memória, carga, temperatura e tempo ligado`,
    `${prefix}raspdisco — espaço disponível na raiz`,
    `${prefix}rasplog [10-200] — últimas linhas do log da Aiko`,
    `${prefix}raspprocessos — processos Node relacionados à Aiko`,
    `${prefix}raspreiniciarbot — reinicia somente a Aiko`,
    '',
    '🔒 Somente o dono pode usar. Comandos arbitrários de shell não são aceitos.'
  ].join('\n');
}

export async function executeMaintenanceCommand({ command, args = [], config, controller = null }) {
  const normalized = String(command || '').toLocaleLowerCase('pt-BR');

  if (['rasp', 'raspajuda', 'terminal', 'terminalajuda'].includes(normalized)) {
    return { text: maintenanceHelp(config?.prefix || '!') };
  }

  if (['raspstatus', 'terminalstatus'].includes(normalized)) {
    const total = os.totalmem();
    const free = os.freemem();
    const used = total - free;
    const temperature = await readTemperature();
    const full = controller?.getFullStatus?.();
    const minimal = controller?.getFallbackStatus?.();
    return {
      text: [
        '🛠️ *STATUS DA RASPBERRY*',
        `Host: *${os.hostname()}*`,
        `Sistema: *${os.type()} ${os.release()}*`,
        `Arquitetura: *${os.arch()}*`,
        `Ligada há: *${formatDuration(os.uptime())}*`,
        `Processo Aiko: *${formatDuration(process.uptime())}*`,
        `Memória: *${formatBytes(used)} / ${formatBytes(total)}*`,
        `Carga: *${os.loadavg().map((value) => value.toFixed(2)).join(' / ')}*`,
        `Temperatura: *${temperature === null ? 'indisponível' : `${temperature.toFixed(1)} °C`}*`,
        ...(full ? [`Completa: *${full.status}*`] : []),
        ...(minimal ? [`Minimal: *${minimal.status}*`] : [])
      ].join('\n')
    };
  }

  if (['raspdisco', 'terminaldisco'].includes(normalized)) {
    const output = await runFixed('/bin/df', ['-h', '/']);
    return { text: `💾 *DISCO DA RASPBERRY*\n\n\`\`\`\n${output}\n\`\`\`` };
  }

  if (['rasplog', 'terminallog'].includes(normalized)) {
    const lines = clampLines(args[0], 60);
    const file = path.join(config.rootDir, 'sakura.log');
    const output = await tailFile(file, lines).catch((error) => `Não consegui ler ${file}: ${error.message}`);
    return { text: `📜 *ÚLTIMAS ${lines} LINHAS*\n\n\`\`\`\n${output || '(log vazio)'}\n\`\`\`` };
  }

  if (['raspprocessos', 'terminalprocessos'].includes(normalized)) {
    const output = await runFixed('/bin/ps', ['-eo', 'pid,etimes,%cpu,%mem,args']);
    const filtered = output.split(/\r?\n/)
      .filter((line, index) => index === 0 || /node|sakura|src\/index\.js/i.test(line))
      .slice(0, 30)
      .join('\n');
    return { text: `⚙️ *PROCESSOS DA SAKURA*\n\n\`\`\`\n${filtered || '(nenhum processo encontrado)'}\n\`\`\`` };
  }

  if (['raspreiniciarbot', 'terminalreiniciar', 'reiniciarsakura'].includes(normalized)) {
    return {
      text: '♻️ Reiniciando somente o processo da Aiko...',
      afterSend() {
        const startScript = path.join(config.rootDir, 'INICIAR-SAKURA.sh');
        const child = spawn('/bin/bash', ['-lc', `sleep 2; exec "${startScript.replaceAll('\"', '\\"')}"`], {
          cwd: config.rootDir,
          detached: true,
          stdio: 'ignore'
        });
        child.unref();
        setTimeout(() => process.exit(75), 700).unref?.();
      }
    };
  }

  return null;
}
