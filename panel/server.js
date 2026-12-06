import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'panel', 'public');
const PANEL_CONFIG_FILE = path.join(ROOT, 'config', 'panel.json');
const BOT_CONFIG_FILE = path.join(ROOT, 'config', 'bot.json');
const MESSAGE_LOG_FILE = path.join(ROOT, 'data', 'panel-messages.jsonl');
const RPC_DIR = path.join(ROOT, 'data', 'panel-rpc');
const RPC_REQUESTS = path.join(RPC_DIR, 'requests');
const RPC_RESPONSES = path.join(RPC_DIR, 'responses');
const RUNTIME_FILE = path.join(RPC_DIR, 'runtime.json');
const TMP_DIR = path.join(ROOT, '.panel-tmp');
const UPLOAD_DIR = path.join(TMP_DIR, 'uploads');
const PACKAGE_VERSION = readJson(path.join(ROOT, 'package.json'), {}).version || '9.8.1';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const STATUS_CACHE_MS = 4_000;
let statusCache = { expiresAt: 0, value: null };

function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return structuredClone(fallback); }
}

const panelConfig = {
  host: '0.0.0.0',
  port: 8787,
  username: 'Drux',
  password: '',
  lanOnly: true,
  maxUploadMB: 900,
  ...readJson(PANEL_CONFIG_FILE, {})
};
panelConfig.host = process.env.SAKURA_PANEL_HOST || panelConfig.host;
panelConfig.port = Number(process.env.SAKURA_PANEL_PORT || panelConfig.port) || 8787;
panelConfig.username = process.env.SAKURA_PANEL_USER || panelConfig.username;
panelConfig.password = process.env.SAKURA_PANEL_PASSWORD || panelConfig.password;

if (!String(panelConfig.password || '').trim() || ['admin', 'change-me', 'changeme', 'altere-no-primeiro-acesso'].includes(String(panelConfig.password).trim().toLowerCase())) {
  panelConfig.password = crypto.randomBytes(18).toString('base64url');
  try {
    fs.mkdirSync(path.dirname(PANEL_CONFIG_FILE), { recursive: true });
    fs.writeFileSync(PANEL_CONFIG_FILE, `${JSON.stringify(panelConfig, null, 2)}
`, { mode: 0o600 });
    fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(ROOT, 'data', 'panel-first-access.txt'),
      `Painel Pixel
Usuário: ${panelConfig.username}
Senha: ${panelConfig.password}
`,
      { mode: 0o600 }
    );
  } catch (error) {
    console.warn(`Não foi possível salvar a senha inicial do painel: ${error.message}`);
  }
}

function send(res, status, body, contentType = 'application/json; charset=utf-8', headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...headers
  });
  res.end(payload);
}

function json(res, status, value) { send(res, status, value); }

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isLanAddress(address = '') {
  const ip = String(address).replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^169\.254\./.test(ip)) return true;
  const match = ip.match(/^172\.(\d{1,3})\./);
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true;
  return /^f[cd][0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip);
}

function authenticate(req, res) {
  if (panelConfig.lanOnly !== false && !isLanAddress(req.socket.remoteAddress)) {
    json(res, 403, { ok: false, error: 'Acesso permitido somente pela rede local.' });
    return false;
  }
  const auth = String(req.headers.authorization || '');
  if (!auth.startsWith('Basic ')) {
    send(res, 401, 'Autenticação necessária.', 'text/plain; charset=utf-8', { 'WWW-Authenticate': 'Basic realm="Pixel Panel"' });
    return false;
  }
  let decoded = '';
  try { decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8'); } catch {}
  const splitAt = decoded.indexOf(':');
  const user = splitAt >= 0 ? decoded.slice(0, splitAt) : decoded;
  const password = splitAt >= 0 ? decoded.slice(splitAt + 1) : '';
  if (!safeEqual(user, panelConfig.username) || !safeEqual(password, panelConfig.password)) {
    send(res, 401, 'Usuário ou senha incorretos.', 'text/plain; charset=utf-8', { 'WWW-Authenticate': 'Basic realm="Pixel Panel"' });
    return false;
  }
  return true;
}

function validateOrigin(req, res) {
  if (!MUTATING_METHODS.has(req.method || 'GET')) return true;
  const origin = String(req.headers.origin || '');
  if (!origin) return true;
  const host = String(req.headers.host || '');
  try {
    if (new URL(origin).host === host) return true;
  } catch {}
  json(res, 403, { ok: false, error: 'Origem da solicitação recusada.' });
  return false;
}

function run(command, args = [], { cwd = ROOT, timeoutMs = 30_000, maxBytes = 2 * 1024 * 1024, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let size = 0;
    let killedForSize = false;
    const collect = (chunk) => {
      if (size >= maxBytes) return;
      const part = Buffer.from(chunk).subarray(0, maxBytes - size);
      chunks.push(part);
      size += part.length;
      if (size >= maxBytes) { killedForSize = true; child.kill('SIGTERM'); }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    timer.unref?.();
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const output = Buffer.concat(chunks).toString('utf8');
      if (killedForSize) return reject(new Error(`A saída ultrapassou ${Math.round(maxBytes / 1024)} KB.\n${output}`));
      if (signal && code === null) return reject(new Error(`Processo encerrado por ${signal}.\n${output}`));
      resolve({ code: code ?? 0, output });
    });
  });
}

async function commandExists(name) {
  const windows = process.platform === 'win32';
  const result = await run(windows ? 'where.exe' : '/bin/sh', windows ? [name] : ['-lc', `command -v ${name}`], { timeoutMs: 3_000, maxBytes: 4096 }).catch(() => null);
  return result?.code === 0 && Boolean(result.output.trim());
}

async function detectPm2App() {
  if (!await commandExists('pm2')) return null;
  const result = await run('pm2', ['jlist'], { timeoutMs: 8_000, maxBytes: 2 * 1024 * 1024 }).catch(() => null);
  try {
    const apps = JSON.parse(result?.output || '[]');
    // Older releases mistakenly used a panel-like name for the bot itself.
    // Compare the actual script path so we never restart the control panel.
    const botScripts = new Set([
      path.join(ROOT, 'src', 'index.js'),
      path.join(ROOT, 'scripts', 'start-bot.cjs')
    ].map((file) => path.normalize(file)));
    return apps.find((app) => {
      const executable = app.pm2_env?.pm_exec_path || app.pm_exec_path || '';
      return executable && botScripts.has(path.normalize(path.resolve(executable)));
    }) || null;
  } catch { return null; }
}

async function botStatus() {
  const app = await detectPm2App();
  if (app) return { manager: 'pm2', name: app.name, status: app.pm2_env?.status || 'unknown', pid: app.pid || null, uptime: app.pm2_env?.pm_uptime || null };
  if (await commandExists('systemctl')) {
    for (const unit of ['aiko-md-bot.service', 'aiko.service', 'aiko-v8.service', 'aiko-v7.service', 'sakura.service', 'sakura-v6.service']) {
      const result = await run('systemctl', ['is-active', unit], { timeoutMs: 5_000, maxBytes: 4096 }).catch(() => null);
      if (result?.output.trim() === 'active') return { manager: 'systemd', name: unit, status: 'online', pid: null };
    }
  }
  const pidFile = path.join(ROOT, 'data', 'sakura.pid');
  const rawPid = (await fsp.readFile(pidFile, 'utf8').catch(() => '')).trim();
  let pid = 0;
  try { pid = Number(JSON.parse(rawPid)?.pid || rawPid); } catch { pid = Number(rawPid); }
  if (Number.isSafeInteger(pid) && pid > 0) {
    try { process.kill(pid, 0); return { manager: 'pid', name: 'aiko-md', status: 'online', pid }; } catch {}
  }
  return { manager: 'none', name: '', status: 'offline', pid: null };
}

async function controlBot(action) {
  const status = await botStatus();
  if (status.manager === 'pm2') return run('pm2', [action, status.name, '--update-env'], { timeoutMs: 60_000, maxBytes: 512 * 1024 });
  if (status.manager === 'systemd') return run('sudo', ['systemctl', action, status.name], { timeoutMs: 60_000, maxBytes: 512 * 1024 });
  if (status.pid && ['stop', 'restart'].includes(action)) {
    try { process.kill(status.pid, 'SIGTERM'); } catch {}
    if (action === 'stop') return { code: 0, output: 'Bot parado.' };
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (action === 'stop') throw new Error('O bot não está em execução.');
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'start-bot.cjs')], {
    cwd: ROOT, detached: true, stdio: 'ignore', env: process.env
  });
  child.unref();
  return { code: 0, output: `Inicialização solicitada (PID ${child.pid}). Aguarde a conexão.` };
}

async function readBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Corpo da solicitação muito grande.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req, maxBytes) {
  const raw = await readBody(req, maxBytes);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw new Error('JSON inválido.'); }
}

async function atomicWriteJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  await fsp.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fsp.rename(temp, file);
}

async function rpc(action, payload = {}, timeoutMs = 35_000) {
  await fsp.mkdir(RPC_REQUESTS, { recursive: true });
  await fsp.mkdir(RPC_RESPONSES, { recursive: true });
  const id = `${Date.now()}-${crypto.randomUUID()}`;
  const request = { id, action, payload, createdAt: new Date().toISOString() };
  await atomicWriteJson(path.join(RPC_REQUESTS, `${id}.json`), request);
  const responseFile = path.join(RPC_RESPONSES, `${id}.json`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fsp.readFile(responseFile, 'utf8').then(JSON.parse).catch(() => null);
    if (response) {
      await fsp.rm(responseFile, { force: true }).catch(() => {});
      if (!response.ok) throw new Error(response.error || 'Ação recusada pelo bot.');
      return response.result;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error('O bot não respondeu ao painel dentro do prazo. Verifique se o Pixel está iniciado.');
}

async function tailText(file, maxBytes = 512 * 1024) {
  const stat = await fsp.stat(file).catch(() => null);
  if (!stat) return '';
  const start = Math.max(0, stat.size - maxBytes);
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(stat.size - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } finally { await handle.close(); }
}

async function recentMessages(limit = 1000) {
  const max = Math.min(3000, Math.max(20, Number(limit) || 1000));
  const files = [`${MESSAGE_LOG_FILE}.1`, MESSAGE_LOG_FILE];
  const lines = [];
  for (const file of files) {
    const text = await tailText(file, 6 * 1024 * 1024);
    if (text) lines.push(...text.split('\n').filter(Boolean));
  }
  return lines.slice(-max).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
}

async function diskUsage() {
  const result = await run('df', ['-h', ROOT], { timeoutMs: 5_000, maxBytes: 64 * 1024 }).catch(() => null);
  return result?.output || '';
}

async function systemStatus({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && statusCache.value && statusCache.expiresAt > now) return statusCache.value;
  const botConfig = { ...readJson(BOT_CONFIG_FILE, {}), version: PACKAGE_VERSION };
  const runtime = readJson(RUNTIME_FILE, {});
  const value = {
    ok: true,
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
    node: process.version,
    uptimeSeconds: os.uptime(),
    memory: { total: os.totalmem(), free: os.freemem(), used: os.totalmem() - os.freemem() },
    load: os.loadavg(),
    disk: await diskUsage(),
    bot: await botStatus(),
    runtime,
    botConfig,
    panel: { username: panelConfig.username, lanOnly: panelConfig.lanOnly !== false, insecureDefaultPassword: panelConfig.password === 'admin' }
  };
  statusCache = { expiresAt: now + STATUS_CACHE_MS, value };
  return value;
}

async function buildCompleteZip() {
  await fsp.mkdir(TMP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const output = path.join(TMP_DIR, `aiko-md-completa-${stamp}.zip`);
  await run('zip', ['-qr', output, '.', '-x', 'node_modules/*', '.git/*', '.updates/*', '.panel-tmp/*', 'sakura-backups/*', '*.log'], { cwd: ROOT, timeoutMs: 20 * 60_000, maxBytes: 512 * 1024 });
  return output;
}

async function streamFile(res, file, downloadName, contentType, removeAfter = false) {
  const stat = await fsp.stat(file);
  res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': stat.size, 'Content-Disposition': `attachment; filename="${downloadName.replace(/["\r\n]/g, '')}"`, 'Cache-Control': 'no-store' });
  const stream = fs.createReadStream(file);
  stream.pipe(res);
  stream.on('close', () => { if (removeAfter) void fsp.rm(file, { force: true }); });
}

async function saveRawUpload(req, directory, maxMB) {
  const maxBytes = Math.max(1, Number(maxMB) || 64) * 1024 * 1024;
  const name = decodeURIComponent(String(req.headers['x-filename'] || 'arquivo.bin')).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'arquivo.bin';
  await fsp.mkdir(directory, { recursive: true });
  const file = path.join(directory, `${Date.now()}-${crypto.randomUUID()}-${name}`);
  const handle = await fsp.open(file, 'wx');
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) throw new Error(`Upload excedeu ${maxMB} MB.`);
      await handle.write(chunk);
    }
  } catch (error) {
    await handle.close().catch(() => {});
    await fsp.rm(file, { force: true }).catch(() => {});
    throw error;
  }
  await handle.close();
  if (!size) { await fsp.rm(file, { force: true }); throw new Error('Arquivo vazio.'); }
  return file;
}

async function updateConfig(patch) {
  const current = readJson(BOT_CONFIG_FILE, {});
  const allowed = ['name', 'prefix', 'autoRead', 'rejectCalls', 'maxMediaMB', 'privateFreeMessages', 'welcome', 'goodbye'];
  for (const key of allowed) if (Object.hasOwn(patch, key)) current[key] = patch[key];
  current.name = String(current.name || 'Pixel').trim().slice(0, 80) || 'Pixel';
  current.prefix = String(current.prefix || '!').slice(0, 4) || '!';
  current.version = PACKAGE_VERSION;
  current.maxMediaMB = Math.max(1, Math.min(2000, Number(current.maxMediaMB) || 48));
  current.privateFreeMessages = Math.max(0, Math.floor(Number(current.privateFreeMessages) || 0));
  current.autoRead = current.autoRead !== false;
  current.rejectCalls = current.rejectCalls !== false;
  await atomicWriteJson(BOT_CONFIG_FILE, current);
  return current;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
async function serveStatic(urlPath, res) {
  const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, relative);
  if (!file.startsWith(`${PUBLIC_DIR}${path.sep}`) && file !== path.join(PUBLIC_DIR, 'index.html')) return false;
  const stat = await fsp.stat(file).catch(() => null);
  if (!stat?.isFile()) return false;
  const buffer = await fsp.readFile(file);
  send(res, 200, buffer, MIME[path.extname(file)] || 'application/octet-stream');
  return true;
}

async function route(req, res) {
  if (!authenticate(req, res) || !validateOrigin(req, res)) return;
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      if (await serveStatic(url.pathname, res)) return;
    }
    if (req.method === 'GET' && url.pathname === '/api/status') return json(res, 200, await systemStatus());
    if (req.method === 'GET' && url.pathname === '/api/config') return json(res, 200, { ok: true, config: readJson(BOT_CONFIG_FILE, {}) });
    if (req.method === 'POST' && url.pathname === '/api/config') return json(res, 200, { ok: true, config: await updateConfig(await readJsonBody(req, 64 * 1024)) });
    if (req.method === 'GET' && url.pathname === '/api/logs') {
      let output = '';
      const app = await detectPm2App();
      if (app) output = await run('pm2', ['logs', app.name, '--nostream', '--lines', '220'], { timeoutMs: 10_000, maxBytes: 768 * 1024 }).then((r) => r.output).catch(() => '');
      if (!output) output = await tailText(path.join(ROOT, 'sakura.log'), 768 * 1024);
      return json(res, 200, { ok: true, output });
    }
    if (req.method === 'GET' && url.pathname === '/api/messages') return json(res, 200, { ok: true, messages: await recentMessages(url.searchParams.get('limit')) });
    if (req.method === 'POST' && url.pathname === '/api/send') return json(res, 200, { ok: true, result: await rpc('send_message', await readJsonBody(req, 256 * 1024)) });
    if (req.method === 'POST' && url.pathname === '/api/poll') return json(res, 200, { ok: true, result: await rpc('send_poll', await readJsonBody(req, 256 * 1024)) });
    if (req.method === 'PUT' && url.pathname === '/api/media') {
      const file = await saveRawUpload(req, UPLOAD_DIR, Math.min(200, Number(panelConfig.maxUploadMB) || 200));
      const payload = {
        file,
        jid: decodeURIComponent(String(req.headers['x-jid'] || '')),
        type: String(req.headers['x-type'] || 'document'),
        caption: decodeURIComponent(String(req.headers['x-caption'] || '')),
        fileName: decodeURIComponent(String(req.headers['x-filename'] || path.basename(file))),
        mimetype: String(req.headers['x-mimetype'] || 'application/octet-stream'),
        ptt: String(req.headers['x-ptt'] || '') === 'true'
      };
      try { return json(res, 200, { ok: true, result: await rpc('send_media', payload, 120_000) }); }
      catch (error) { await fsp.rm(file, { force: true }).catch(() => {}); throw error; }
    }
    if (req.method === 'GET' && url.pathname === '/api/groups') return json(res, 200, { ok: true, groups: await rpc('list_groups', {}, 60_000) });
    if (req.method === 'POST' && url.pathname === '/api/group/action') return json(res, 200, { ok: true, result: await rpc('group_action', await readJsonBody(req, 256 * 1024), 60_000) });
    if (req.method === 'GET' && url.pathname === '/api/commands') return json(res, 200, { ok: true, commands: await rpc('list_commands') });
    if (req.method === 'POST' && url.pathname === '/api/commands/toggle') return json(res, 200, { ok: true, result: await rpc('toggle_command', await readJsonBody(req, 64 * 1024)) });
    if (req.method === 'GET' && url.pathname === '/api/vips') return json(res, 200, { ok: true, vips: await rpc('list_vips') });
    if (req.method === 'POST' && url.pathname === '/api/vips/add') return json(res, 200, { ok: true, result: await rpc('add_vip', await readJsonBody(req, 64 * 1024)) });
    if (req.method === 'POST' && url.pathname === '/api/vips/remove') return json(res, 200, { ok: true, result: await rpc('remove_vip', await readJsonBody(req, 64 * 1024)) });
    if (req.method === 'POST' && url.pathname === '/api/terminal') {
      const body = await readJsonBody(req, 64 * 1024);
      const command = String(body.command || '').trim();
      if (!command) throw new Error('Digite um comando.');
      const windows = process.platform === 'win32';
      const result = await run(windows ? 'cmd.exe' : '/bin/bash', windows ? ['/d', '/s', '/c', command] : ['-lc', command], { timeoutMs: 90_000, maxBytes: 4 * 1024 * 1024 });
      return json(res, result.code === 0 ? 200 : 400, { ok: result.code === 0, code: result.code, output: result.output });
    }
    const botAction = url.pathname.match(/^\/api\/bot\/(start|stop|restart)$/)?.[1];
    if (req.method === 'POST' && botAction) {
      const result = await controlBot(botAction);
      return json(res, result.code === 0 ? 200 : 500, { ok: result.code === 0, output: result.output, code: result.code });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/qr/')) {
      const kind = url.pathname.endsWith('/minimal') ? 'minimal' : 'full';
      const file = path.join(ROOT, 'data', `qr-${kind}.png`);
      if (!fs.existsSync(file)) return send(res, 404, 'QR indisponível.', 'text/plain; charset=utf-8');
      return send(res, 200, await fsp.readFile(file), 'image/png');
    }
    if (req.method === 'GET' && url.pathname === '/api/download') {
      const file = await buildCompleteZip();
      return streamFile(res, file, path.basename(file), 'application/zip', true);
    }
    if (req.method === 'PUT' && url.pathname === '/api/update') {
      return json(res, 501, { ok: false, error: 'Atualização automática indisponível: preserve config/, data/ e sessions/ e atualize os arquivos com o bot parado.' });
    }
    return json(res, 404, { ok: false, error: 'Rota não encontrada.' });
  } catch (error) {
    return json(res, 500, { ok: false, error: String(error?.message || error).slice(0, 8000) });
  }
}

await fsp.mkdir(TMP_DIR, { recursive: true });
await fsp.mkdir(UPLOAD_DIR, { recursive: true });
const server = http.createServer((req, res) => void route(req, res));
server.requestTimeout = 30 * 60_000;
server.headersTimeout = 65_000;
server.listen(panelConfig.port, panelConfig.host, () => {
  console.log(`Painel Pixel disponível em http://${panelConfig.host}:${panelConfig.port}`);
  console.log(`Usuário: ${panelConfig.username}`);
  if (panelConfig.password === 'admin') console.warn('AVISO: troque a senha padrão do painel em config/panel.json.');
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
