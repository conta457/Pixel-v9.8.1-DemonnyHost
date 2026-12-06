import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

const BLOCKED_SOURCE = Object.freeze([
  [/\b(?:import|require)\s*(?:\(|['"])/i, 'imports externos'],
  [/\b(?:eval|Function|WebAssembly)\b/i, 'execução dinâmica'],
  [/\b(?:process|globalThis|Deno|Bun)\b/i, 'acesso ao processo global'],
  [/\b(?:fetch|WebSocket|XMLHttpRequest|EventSource)\b/i, 'acesso à rede'],
  [/\b(?:child_process|worker_threads|cluster|node:fs|node:net|node:tls|node:dgram|node:vm)\b/i, 'módulo de sistema'],
  [/\b(?:constructor|__proto__|prototype)\b/i, 'manipulação de protótipos'],
  [/\b(?:SharedArrayBuffer|Atomics|Proxy|Reflect)\b/i, 'primitiva avançada bloqueada'],
  [/\b(?:setInterval|setImmediate)\b/i, 'tarefa persistente'],
  [/\.\.\//, 'caminho fora do container']
]);

function clean(value, max = 300) {
  return String(value || '').replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeFileName(value) {
  const base = path.basename(String(value || 'plugin.mjs')).replace(/[^a-zA-Z0-9._-]/g, '-');
  return /\.(?:m?js)$/i.test(base) ? base.replace(/\.js$/i, '.mjs') : `${base}.mjs`;
}

function groupDirectoryName(groupId) {
  return createHash('sha256').update(String(groupId || '')).digest('hex').slice(0, 20);
}

export function validateGroupPluginSource(source, { maxBytes = 64 * 1024 } = {}) {
  const code = String(source || '');
  if (!code.trim()) throw new Error('O arquivo do plugin está vazio.');
  if (Buffer.byteLength(code) > maxBytes) throw new Error(`O plugin deve ter no máximo ${Math.round(maxBytes / 1024)} KB.`);
  if (!/export\s+default\s*\{/i.test(code)) throw new Error('Use “export default { ... }” conforme o manual de plugins.');
  if (!/\bname\s*:/i.test(code) || !/\brun\s*\(/i.test(code)) throw new Error('O plugin precisa declarar name e async run(ctx).');
  for (const [rule, label] of BLOCKED_SOURCE) {
    if (rule.test(code)) throw new Error(`Plugin rejeitado: ${label} não é permitido.`);
  }
  return true;
}

function bwrapPath(explicit = '') {
  const candidates = [explicit, process.env.SAKURA_BWRAP, '/usr/bin/bwrap', '/bin/bwrap'].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) || '';
}

function nodePath() {
  return process.execPath;
}

function bindIfExists(args, source, target = source) {
  if (existsSync(source)) args.push('--ro-bind', source, target);
}

export class GroupPluginManager {
  #rootDir;
  #baseDir;
  #indexFile;
  #runnerFile;
  #logger;
  #registry;
  #bwrap;
  #index = { groups: {} };
  #timeoutMs;
  #maxFileBytes;

  constructor({ rootDir, logger = null, registry = null, bwrap = '', timeoutMs = 2_500, maxFileKB = 64 } = {}) {
    this.#rootDir = path.resolve(rootDir || process.cwd());
    this.#baseDir = path.join(this.#rootDir, 'data', 'group-plugins');
    this.#indexFile = path.join(this.#baseDir, 'index.json');
    this.#runnerFile = path.join(this.#rootDir, 'src', 'services', 'group-plugin-runner.mjs');
    this.#logger = logger;
    this.#registry = registry;
    this.#bwrap = bwrapPath(bwrap);
    this.#timeoutMs = Math.max(500, Math.min(5_000, Number(timeoutMs) || 2_500));
    this.#maxFileBytes = Math.max(16, Math.min(128, Number(maxFileKB) || 64)) * 1024;
  }

  get available() { return Boolean(this.#bwrap); }
  get status() {
    const groups = Object.keys(this.#index.groups || {});
    const plugins = groups.reduce((total, group) => total + Object.keys(this.#index.groups[group]?.plugins || {}).length, 0);
    return { available: this.available, groups: groups.length, plugins, timeoutMs: this.#timeoutMs };
  }

  async load() {
    await fs.mkdir(this.#baseDir, { recursive: true });
    try {
      const parsed = JSON.parse(await fs.readFile(this.#indexFile, 'utf8'));
      this.#index = parsed && typeof parsed === 'object' ? parsed : { groups: {} };
      this.#index.groups ||= {};
    } catch (error) {
      if (error.code !== 'ENOENT') this.#logger?.warn?.({ err: error }, 'Índice de plugins de grupo inválido; recriando');
      this.#index = { groups: {} };
      await this.#save();
    }
    return this.status;
  }

  list(groupId) {
    return Object.values(this.#index.groups?.[groupId]?.plugins || {}).sort((a, b) => a.name.localeCompare(b.name));
  }

  resolve(groupId, commandName) {
    const normalized = clean(commandName, 40).toLocaleLowerCase('pt-BR');
    return this.list(groupId).find((plugin) => plugin.name === normalized || plugin.aliases?.includes(normalized)) || null;
  }

  async install({ groupId, groupName = '', source, fileName = 'plugin.mjs', installedBy = '' } = {}) {
    if (!groupId) throw new Error('Grupo inválido.');
    if (!this.available) throw new Error('O isolamento bubblewrap não está instalado. Rode a atualização novamente e aceite instalar o pacote bubblewrap.');
    validateGroupPluginSource(source, { maxBytes: this.#maxFileBytes });

    const groupDir = path.join(this.#baseDir, 'files', groupDirectoryName(groupId));
    await fs.mkdir(groupDir, { recursive: true });
    const safeName = safeFileName(fileName);
    const temp = path.join(groupDir, `.${Date.now()}-${safeName}`);
    await fs.writeFile(temp, String(source), { mode: 0o600 });

    try {
      const inspected = await this.#runSandbox(temp, { action: 'inspect' });
      const metadata = inspected.metadata || {};
      const names = [metadata.name, ...(metadata.aliases || [])];
      for (const name of names) {
        if (this.#registry?.resolve?.(name)) throw new Error(`O nome “${name}” já pertence a um comando oficial da Aiko.`);
      }
      const existing = this.resolve(groupId, metadata.name);
      const target = path.join(groupDir, `${metadata.name}.mjs`);
      await fs.rename(temp, target);

      this.#index.groups[groupId] ||= { groupName: clean(groupName, 120), plugins: {} };
      this.#index.groups[groupId].groupName = clean(groupName || this.#index.groups[groupId].groupName, 120);
      if (existing && existing.file !== target) await fs.rm(existing.file, { force: true }).catch(() => {});
      this.#index.groups[groupId].plugins[metadata.name] = {
        ...metadata,
        file: target,
        installedBy: clean(installedBy, 100),
        installedAt: new Date().toISOString(),
        isolated: true
      };
      await this.#save();
      return this.#index.groups[groupId].plugins[metadata.name];
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async remove(groupId, name) {
    const plugin = this.resolve(groupId, name);
    if (!plugin) return false;
    delete this.#index.groups[groupId].plugins[plugin.name];
    await fs.rm(plugin.file, { force: true }).catch(() => {});
    if (!Object.keys(this.#index.groups[groupId].plugins).length) delete this.#index.groups[groupId];
    await this.#save();
    return true;
  }

  async execute(groupId, commandName, input = {}) {
    const plugin = this.resolve(groupId, commandName);
    if (!plugin) return null;
    try {
      const result = await this.#runSandbox(plugin.file, { action: 'run', input });
      return { plugin, output: result.output };
    } catch (error) {
      this.#logger?.warn?.({ err: error, groupId, plugin: plugin.name }, 'Plugin de grupo foi interrompido pelo container');
      throw new Error(`O plugin “${plugin.name}” foi bloqueado pelo container: ${clean(error?.message || error, 220)}`);
    }
  }

  async #save() {
    await fs.mkdir(path.dirname(this.#indexFile), { recursive: true });
    const temporary = `${this.#indexFile}.tmp-${process.pid}`;
    await fs.writeFile(temporary, `${JSON.stringify(this.#index, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temporary, this.#indexFile);
  }

  #runSandbox(pluginFile, request) {
    if (!this.available) return Promise.reject(new Error('bubblewrap indisponível.'));
    const args = [
      '--unshare-all',
      ...(process.env.SAKURA_PLUGIN_TEST_SHARE_NET === '1' ? ['--share-net'] : []),
      '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/sandbox', '--dir', '/work', '--chdir', '/work',
      '--clearenv', '--setenv', 'HOME', '/tmp', '--setenv', 'PATH', '/sandbox'
    ];
    bindIfExists(args, nodePath(), '/sandbox/node');
    bindIfExists(args, '/lib');
    bindIfExists(args, '/lib64');
    bindIfExists(args, '/usr/lib');
    bindIfExists(args, '/usr/lib64');
    bindIfExists(args, '/usr/share/zoneinfo');
    bindIfExists(args, '/etc/ssl/certs');
    args.push('--ro-bind', path.resolve(pluginFile), '/sandbox/plugin.mjs');
    args.push('--ro-bind', this.#runnerFile, '/sandbox/runner.mjs');
    args.push('/sandbox/node', '--max-old-space-size=48', '--disable-proto=throw', '--permission', '--allow-fs-read=/sandbox', '/sandbox/runner.mjs');

    return new Promise((resolve, reject) => {
      const child = spawn(this.#bwrap, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve(value);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(new Error(`tempo máximo de ${this.#timeoutMs} ms excedido`));
      }, this.#timeoutMs);
      timer.unref?.();
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        if (stdout.length > 32_000) child.kill('SIGKILL');
      });
      child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4_000); });
      child.on('error', (error) => finish(error));
      child.on('exit', (code, signal) => {
        if (settled) return;
        let parsed;
        try { parsed = JSON.parse(stdout.trim().split(/\n/).filter(Boolean).at(-1) || '{}'); }
        catch { return finish(new Error(clean(stderr || stdout || `container encerrou com código ${code}`, 500))); }
        if (code !== 0 || !parsed.ok) return finish(new Error(clean(parsed.error || stderr || `container encerrou com ${signal || code}`, 500)));
        finish(null, parsed);
      });
      child.stdin.end(`${JSON.stringify(request)}\n`);
    });
  }
}
