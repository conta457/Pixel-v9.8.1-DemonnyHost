import { canonicalJid, sameUser, uniqueIdentityJids } from './permissions.js';

export const USER_REGISTRATION_VERSION = 1;

function normalizeName(value) {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 64);
}

function normalizeDevice(value) {
  return String(value || 'unknown').trim().toLocaleLowerCase('pt-BR').slice(0, 32) || 'unknown';
}

function choosePrimary(aliases = []) {
  const values = uniqueIdentityJids(aliases);
  return values.find((jid) => jid.endsWith('@s.whatsapp.net'))
    || values.find((jid) => !jid.endsWith('@lid'))
    || values[0]
    || '';
}

function readRegistry(global = {}) {
  const value = global?.userRegistryV1;
  return {
    version: USER_REGISTRATION_VERSION,
    users: value?.users && typeof value.users === 'object' ? value.users : {},
    index: value?.index && typeof value.index === 'object' ? value.index : {}
  };
}

export function ensureUserRegistry(global = {}) {
  const current = readRegistry(global);
  global.userRegistryV1 = current;
  return current;
}

function recordAliases(record = {}, fallback = '') {
  return uniqueIdentityJids([fallback, record.id, record.aliases || []]);
}

function recordsMatch(record, aliases) {
  const left = recordAliases(record);
  const right = uniqueIdentityJids(aliases);
  return left.some((a) => right.some((b) => a === b || sameUser(a, b)));
}

export function findRegisteredUser(global = {}, aliases = []) {
  const registry = readRegistry(global);
  const candidates = uniqueIdentityJids(aliases);
  if (!candidates.length) return null;

  for (const candidate of candidates) {
    const primary = canonicalJid(registry.index[candidate]);
    const record = primary && registry.users[primary];
    if (record) return { ...record, id: primary, aliases: recordAliases(record, primary) };
  }

  for (const [primary, record] of Object.entries(registry.users)) {
    if (recordsMatch(record, candidates)) {
      return { ...record, id: primary, aliases: recordAliases(record, primary) };
    }
  }
  return null;
}

function rebuildIndex(registry) {
  const index = {};
  for (const [primary, record] of Object.entries(registry.users || {})) {
    for (const alias of recordAliases(record, primary)) index[alias] = primary;
  }
  registry.index = index;
}

export function registerUserInState(global = {}, aliases = [], profile = {}) {
  const registry = ensureUserRegistry(global);
  const candidates = uniqueIdentityJids(aliases);
  if (!candidates.length) throw new Error('Não foi possível identificar o usuário para concluir o registro.');

  const matchingKeys = Object.entries(registry.users)
    .filter(([primary, record]) => recordsMatch({ ...record, id: primary }, candidates))
    .map(([primary]) => primary);

  const previousRecords = matchingKeys.map((key) => registry.users[key]).filter(Boolean);
  const mergedAliases = uniqueIdentityJids([
    candidates,
    matchingKeys,
    previousRecords.flatMap((record) => recordAliases(record))
  ]);
  const primary = choosePrimary(mergedAliases);
  const now = new Date().toISOString();
  const oldestRegisteredAt = previousRecords
    .map((record) => record?.registeredAt)
    .filter(Boolean)
    .sort()[0];
  const existingName = previousRecords.map((record) => normalizeName(record?.name)).find(Boolean) || '';
  const incomingName = normalizeName(profile.name);
  const previousGroups = previousRecords.flatMap((record) => Array.isArray(record?.groups) ? record.groups : []);
  const currentGroup = String(profile.group || '').trim();
  const groups = [...new Set([...previousGroups, ...(currentGroup ? [currentGroup] : [])])].slice(-50);

  for (const key of matchingKeys) delete registry.users[key];

  const record = {
    id: primary,
    aliases: mergedAliases,
    name: incomingName || existingName || 'Pessoa',
    registeredAt: oldestRegisteredAt || now,
    updatedAt: now,
    lastSeenAt: now,
    lastDevice: normalizeDevice(profile.device || previousRecords.at(-1)?.lastDevice),
    lastGroup: currentGroup || previousRecords.at(-1)?.lastGroup || '',
    groups,
    registrationCount: Math.max(1, ...previousRecords.map((record) => Number(record?.registrationCount || 1)))
      + (previousRecords.length ? 0 : 0)
  };

  registry.users[primary] = record;
  rebuildIndex(registry);
  global.userRegistryV1 = registry;

  return {
    created: previousRecords.length === 0,
    merged: Math.max(0, previousRecords.length - 1),
    record: { ...record, aliases: [...record.aliases] }
  };
}

export function touchRegisteredUserInState(global = {}, aliases = [], profile = {}) {
  const found = findRegisteredUser(global, aliases);
  if (!found) return null;
  const registry = ensureUserRegistry(global);
  const key = found.id;
  const current = registry.users[key] || found;
  const name = normalizeName(profile.name);
  const group = String(profile.group || '').trim();
  const groups = [...new Set([...(Array.isArray(current.groups) ? current.groups : []), ...(group ? [group] : [])])].slice(-50);
  registry.users[key] = {
    ...current,
    aliases: uniqueIdentityJids([current.aliases || [], aliases]),
    name: name || current.name || 'Pessoa',
    updatedAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    lastDevice: normalizeDevice(profile.device || current.lastDevice),
    lastGroup: group || current.lastGroup || '',
    groups
  };
  rebuildIndex(registry);
  return { ...registry.users[key], id: key, aliases: [...registry.users[key].aliases] };
}

export function registeredUserCount(global = {}) {
  return Object.keys(readRegistry(global).users).length;
}

export const __userRegistrationInternals = { choosePrimary, readRegistry, recordsMatch };
