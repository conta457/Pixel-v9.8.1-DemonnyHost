import { canonicalJid, sameUser, uniqueIdentityJids } from './permissions.js';
import { digitsFromJid } from './message.js';

const SCHEMA_VERSION = 1;

export function safeStoreSnapshot(store) {
  try {
    const value = typeof store?.snapshot === 'function' ? store.snapshot() : null;
    return {
      groups: value?.groups && typeof value.groups === 'object' ? value.groups : {},
      users: value?.users && typeof value.users === 'object' ? value.users : {},
      global: value?.global && typeof value.global === 'object' ? value.global : {}
    };
  } catch {
    return { groups: {}, users: {}, global: {} };
  }
}

function linkedAliases(global, aliases) {
  const links = global?.identityLinks && typeof global.identityLinks === 'object'
    ? global.identityLinks
    : {};
  const queue = uniqueIdentityJids(aliases).map(canonicalJid).filter(Boolean);
  const seen = new Set(queue);
  while (queue.length) {
    const current = queue.shift();
    for (const linked of uniqueIdentityJids(links[current] || [])) {
      const canonical = canonicalJid(linked);
      if (!canonical || seen.has(canonical)) continue;
      seen.add(canonical);
      queue.push(canonical);
    }
  }
  return [...seen];
}

export function privateWelcomeIdentityKeys(global, aliases = []) {
  const keys = new Set();
  for (const jid of linkedAliases(global, aliases)) {
    keys.add(`jid:${jid}`);
    if (jid.endsWith('@s.whatsapp.net')) {
      const phone = digitsFromJid(jid);
      if (phone) keys.add(`phone:${phone}`);
    }
  }
  return [...keys];
}

function welcomeState(global) {
  const source = global?.privateWelcomeV5;
  return {
    version: SCHEMA_VERSION,
    migratedAt: source?.migratedAt || null,
    users: source?.users && typeof source.users === 'object' ? source.users : {}
  };
}

export function hasPrivateWelcome(global, aliases = []) {
  const state = welcomeState(global);
  const keys = privateWelcomeIdentityKeys(global, aliases);
  if (keys.some((key) => Boolean(state.users[key]?.sentAt))) return true;

  const candidates = linkedAliases(global, aliases);
  return Object.values(state.users).some((record) =>
    Array.isArray(record?.aliases)
    && record.aliases.some((saved) => candidates.some((candidate) => sameUser(saved, candidate) || saved === candidate))
  );
}

export async function markPrivateWelcome(store, aliases = [], {
  sentAt = new Date().toISOString(),
  source = 'message'
} = {}) {
  if (typeof store?.update !== 'function') return false;
  await store.update((state) => {
    state.global ||= {};
    const current = welcomeState(state.global);
    const expandedAliases = linkedAliases(state.global, aliases);
    const keys = privateWelcomeIdentityKeys(state.global, expandedAliases);
    if (!keys.length) return false;
    const record = { sentAt, source, aliases: expandedAliases };
    current.version = SCHEMA_VERSION;
    current.users ||= {};
    for (const key of keys) current.users[key] = record;
    state.global.privateWelcomeV5 = current;
    return true;
  });
  return true;
}

export async function resetPrivateWelcome(store, aliases = [], { all = false } = {}) {
  if (typeof store?.update !== 'function') return 0;
  return store.update((state) => {
    state.global ||= {};
    const current = welcomeState(state.global);
    if (all) {
      const count = Object.keys(current.users).length;
      current.users = {};
      state.global.privateWelcomeV5 = current;
      return count;
    }

    const targets = linkedAliases(state.global, aliases);
    const directKeys = new Set(privateWelcomeIdentityKeys(state.global, targets));
    let removed = 0;
    for (const [key, record] of Object.entries(current.users)) {
      const recordAliases = Array.isArray(record?.aliases) ? record.aliases : [];
      const matches = directKeys.has(key) || recordAliases.some((saved) =>
        targets.some((target) => sameUser(saved, target) || saved === target)
      );
      if (!matches) continue;
      delete current.users[key];
      removed += 1;
    }
    state.global.privateWelcomeV5 = current;
    return removed;
  });
}

export function privateWelcomeStats(store) {
  const snapshot = safeStoreSnapshot(store);
  const current = welcomeState(snapshot.global);
  const unique = new Set();
  for (const record of Object.values(current.users)) {
    const aliases = Array.isArray(record?.aliases) ? record.aliases : [];
    const phone = aliases.find((jid) => String(jid).endsWith('@s.whatsapp.net'));
    unique.add(phone || JSON.stringify([...aliases].sort()));
  }
  return {
    records: Object.keys(current.users).length,
    people: [...unique].filter(Boolean).length,
    migratedAt: current.migratedAt
  };
}

/**
 * A V4 guardava somente privateQuota em memória persistente. Quem possui esse
 * campo já conversou no PV e é migrado como recepcionado, evitando uma nova
 * apresentação após instalar ou reiniciar a V6.
 */
export async function ensurePrivateWelcomeMigration(store, logger = null) {
  const snapshot = safeStoreSnapshot(store);
  if (snapshot.global?.privateWelcomeV5?.migratedAt) return false;
  if (typeof store?.update !== 'function') return false;

  const migratedAt = new Date().toISOString();
  let migratedPeople = 0;
  await store.update((state) => {
    state.global ||= {};
    const current = welcomeState(state.global);
    if (current.migratedAt) return false;
    current.users ||= {};

    for (const [jid, user] of Object.entries(state.users || {})) {
      if (!user?.privateQuota) continue;
      const aliases = linkedAliases(state.global, [jid]);
      const keys = privateWelcomeIdentityKeys(state.global, aliases);
      if (!keys.length) continue;
      const record = {
        sentAt: user.firstSeenAt || migratedAt,
        source: 'migration-v4-private-quota',
        aliases
      };
      for (const key of keys) current.users[key] = record;
      migratedPeople += 1;
    }

    current.version = SCHEMA_VERSION;
    current.migratedAt = migratedAt;
    state.global.privateWelcomeV5 = current;
    state.global.botVersion = '6.0.2';
    return true;
  });

  logger?.info?.({ migratedPeople }, 'Recepções antigas do PV migradas para o registro persistente da V6');
  return true;
}
