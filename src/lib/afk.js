import { displayTag } from './message.js';
import { canonicalJid, sameUser, uniqueIdentityJids } from './permissions.js';
import { sakuraText, sakuraWidthForDevice } from './sakura-style.js';

function identitiesFor(key, record = {}) {
  return uniqueIdentityJids([key, record.jid, record.aliases, record.ids]);
}

export function normalizeAfkMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const output = {};
  for (const [key, raw] of Object.entries(value)) {
    const record = raw && typeof raw === 'object' ? raw : {};
    const aliases = identitiesFor(key, record);
    const primary = canonicalJid(record.jid || aliases[0] || key);
    if (!primary) continue;
    output[primary] = {
      jid: primary,
      aliases,
      name: String(record.name || '').trim(),
      reason: String(record.reason || 'Sem motivo informado.').trim().slice(0, 300),
      since: Number(record.since || Date.now())
    };
  }
  return output;
}

export function findAfkRecord(value, identities = []) {
  const records = normalizeAfkMap(value);
  const candidates = uniqueIdentityJids(identities);
  for (const [key, record] of Object.entries(records)) {
    const aliases = identitiesFor(key, record);
    if (aliases.some((saved) => candidates.some((candidate) => saved === candidate || sameUser(saved, candidate)))) {
      return { key, record };
    }
  }
  return null;
}

export function removeAfkRecord(value, identities = []) {
  const records = normalizeAfkMap(value);
  const found = findAfkRecord(records, identities);
  if (!found) return { records, removed: null };
  delete records[found.key];
  return { records, removed: found.record };
}

export function setAfkRecord(value, { identities = [], name = '', reason = '', since = Date.now() } = {}) {
  const cleaned = removeAfkRecord(value, identities).records;
  const aliases = uniqueIdentityJids(identities);
  const primary = canonicalJid(aliases.find((jid) => jid.endsWith('@s.whatsapp.net')) || aliases[0]);
  if (!primary) throw new Error('Não foi possível identificar o JID para ativar o AFK.');
  cleaned[primary] = {
    jid: primary,
    aliases,
    name: String(name || '').trim(),
    reason: String(reason || 'Sem motivo informado.').trim().slice(0, 300),
    since: Number(since || Date.now())
  };
  return { records: cleaned, record: cleaned[primary] };
}

export function formatAfkDuration(since, now = Date.now()) {
  const start = Number.isFinite(Number(since)) ? Number(since) : Number(now);
  const totalSeconds = Math.max(0, Math.floor((Number(now) - start) / 1000));
  if (totalSeconds < 60) return `${Math.max(1, totalSeconds)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) return remainingMinutes ? `${hours}h ${remainingMinutes}min` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours ? `${days}d ${remainingHours}h` : `${days}d`;
}

function afkFrame(lines, device) {
  return sakuraText(lines.join('\n'), {
    title: '𝐀𝐅𝐊',
    width: sakuraWidthForDevice(device)
  });
}

export function buildAfkReturnText(jid, since, { device = '' } = {}) {
  return afkFrame([
    `${displayTag(jid)} voltou após *${formatAfkDuration(since)}* de AFK.`
  ], device);
}

export function buildAfkActiveText(jid, reason, { device = '' } = {}) {
  return afkFrame([
    `${displayTag(jid)} agora está AFK.`,
    `*Motivo:* ${String(reason || 'Sem motivo informado.').trim()}`,
    'O AFK será desativado automaticamente quando você mandar outra mensagem.'
  ], device);
}

export function buildAfkNoticeText(entries = [], { device = '' } = {}) {
  const lines = [];
  for (const entry of entries) {
    if (!entry?.jid) continue;
    if (lines.length) lines.push('');
    lines.push(`${displayTag(entry.jid)} está AFK há *${formatAfkDuration(entry.since)}*.`);
    lines.push(`*Motivo:* ${String(entry.reason || 'Sem motivo informado.').trim()}`);
  }
  return afkFrame(lines.length ? lines : ['Nenhum usuário está AFK.'], device);
}
