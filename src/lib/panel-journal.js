import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const FLUSH_DELAY_MS = 1_500;
const FLUSH_BATCH_SIZE = 200;
let queue = Promise.resolve();
let checkedAt = 0;
let timer = null;
const pending = [];
const instrumented = new WeakSet();

function clean(value, max = 4000) {
  return String(value || '').replace(/\u0000/g, '').trim().slice(0, max);
}

async function rotateIfNeeded(file) {
  if (Date.now() - checkedAt < 30_000) return;
  checkedAt = Date.now();
  const stat = await fs.stat(file).catch(() => null);
  if (!stat || stat.size < MAX_FILE_BYTES) return;
  const previous = `${file}.1`;
  await fs.rm(previous, { force: true }).catch(() => {});
  await fs.rename(file, previous).catch(() => {});
}

function scheduleFlush() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flushPanelMessages();
  }, FLUSH_DELAY_MS);
  timer.unref?.();
}

export function flushPanelMessages() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!pending.length) return queue;
  const batch = pending.splice(0, pending.length);
  queue = queue.catch(() => {}).then(async () => {
    const groups = new Map();
    for (const item of batch) {
      const rows = groups.get(item.file) || [];
      rows.push(item.line);
      groups.set(item.file, rows);
    }
    for (const [file, rows] of groups) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await rotateIfNeeded(file);
      await fs.appendFile(file, `${rows.join('\n')}\n`, 'utf8');
    }
  });
  return queue;
}

export function appendPanelMessage(rootDir, entry = {}) {
  if (!rootDir || typeof rootDir !== 'string') return Promise.resolve();
  const file = path.join(rootDir, 'data', 'panel-messages.jsonl');
  const record = {
    at: new Date().toISOString(),
    direction: entry.direction === 'out' ? 'out' : 'in',
    chat: clean(entry.chat, 180),
    chatType: entry.chatType === 'group' ? 'group' : 'private',
    chatName: clean(entry.chatName, 180),
    sender: clean(entry.sender, 180),
    senderName: clean(entry.senderName, 180),
    messageType: clean(entry.messageType, 80),
    text: clean(entry.text || `[${entry.messageType || 'mensagem'}]`, 4000),
    command: clean(entry.command, 100),
    id: clean(entry.id, 180),
    participant: clean(entry.participant, 180),
    fromMe: entry.fromMe === true
  };
  pending.push({ file, line: JSON.stringify(record) });
  if (pending.length >= FLUSH_BATCH_SIZE) void flushPanelMessages();
  else scheduleFlush();
  return Promise.resolve();
}

function outgoingType(content = {}) {
  return ['text', 'image', 'video', 'audio', 'sticker', 'document', 'poll', 'contacts', 'location', 'react', 'delete']
    .find((key) => content?.[key] != null) || Object.keys(content || {})[0] || 'message';
}

export function instrumentSocketForPanel(sock, rootDir, logger = null) {
  if (!sock || instrumented.has(sock) || typeof sock.sendMessage !== 'function') return sock;
  instrumented.add(sock);
  const original = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, content, options) => {
    const result = await original(jid, content, options);
    void appendPanelMessage(rootDir, {
      direction: 'out',
      chat: jid,
      chatType: String(jid || '').endsWith('@g.us') ? 'group' : 'private',
      chatName: '',
      sender: sock.user?.id || '',
      senderName: 'Aiko',
      messageType: outgoingType(content),
      text: content?.text || content?.caption || content?.poll?.name || '',
      command: '',
      id: result?.key?.id || '',
      participant: result?.key?.participant || '',
      fromMe: true
    }).catch((error) => logger?.debug?.({ err: error }, 'Falha ao registrar saída no painel'));
    return result;
  };
  return sock;
}
