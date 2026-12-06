import { digitsFromJid } from './message.js';

export function canonicalIdentityJid(value) {
  const jid = String(value || '').trim();
  if (!jid) return '';
  if (!jid.includes('@')) return jid.replace(/\s+/g, '');
  const [rawLocal, rawDomain] = jid.split('@');
  const local = String(rawLocal || '').split(':')[0].trim();
  const domain = String(rawDomain || '').trim().toLocaleLowerCase('pt-BR');
  return local && domain ? `${local}@${domain}` : '';
}

export function phoneVariants(value) {
  const digits = String(digitsFromJid(value) || value || '').replace(/\D/g, '');
  if (!digits) return [];

  const variants = new Set([digits]);
  const local = digits.startsWith('55') ? digits.slice(2) : digits;
  if (local.length === 10 || local.length === 11) {
    variants.add(local);
    variants.add(`55${local}`);
    const ddd = local.slice(0, 2);
    const subscriber = local.slice(2);
    // Não invente celular com nono dígito a partir de telefone fixo
    // (assinantes que começam por 2 a 5). Isso poderia dar acesso de dono
    // a outro número brasileiro completamente diferente.
    if (subscriber.length === 8 && /^[6-9]/.test(subscriber)) {
      variants.add(`${ddd}9${subscriber}`);
      variants.add(`55${ddd}9${subscriber}`);
    } else if (subscriber.length === 9 && subscriber.startsWith('9') && /^[6-9]/.test(subscriber.slice(1))) {
      const legacy = `${ddd}${subscriber.slice(1)}`;
      variants.add(legacy);
      variants.add(`55${legacy}`);
    }
  }
  return [...variants];
}

function jidKind(jid) {
  const value = canonicalIdentityJid(jid);
  if (value.endsWith('@s.whatsapp.net')) return 'pn';
  if (value.endsWith('@lid')) return 'lid';
  return 'other';
}

function directIdentityMatch(left, right) {
  const a = canonicalIdentityJid(left);
  const b = canonicalIdentityJid(right);
  if (!a || !b) return false;
  if (a === b) return true;

  const kindA = jidKind(a);
  const kindB = jidKind(b);
  if (kindA === 'lid' || kindB === 'lid') return false;

  const aPhones = new Set(phoneVariants(a));
  return phoneVariants(b).some((phone) => aPhones.has(phone));
}

function flattenValues(values) {
  if (Array.isArray(values)) return values.flat(Infinity);
  return values == null ? [] : [values];
}

function uniqueJids(values = []) {
  const result = [];
  for (const value of flattenValues(values)) {
    const jid = canonicalIdentityJid(value);
    if (!jid) continue;
    if (!result.some((saved) => directIdentityMatch(saved, jid))) result.push(jid);
  }
  return result;
}

const adjacencyCache = new WeakMap();

function invalidateOwnerIdentityCaches(global) {
  if (global && typeof global === 'object') adjacencyCache.delete(global);
}

function adjacencyFromGlobal(global = {}) {
  if (global && typeof global === 'object') {
    const cached = adjacencyCache.get(global);
    if (cached) return cached;
  }
  const adjacency = new Map();
  const connect = (left, right) => {
    const a = canonicalIdentityJid(left);
    const b = canonicalIdentityJid(right);
    if (!a || !b || a === b) return;
    const leftSet = adjacency.get(a) || new Set();
    const rightSet = adjacency.get(b) || new Set();
    leftSet.add(b);
    rightSet.add(a);
    adjacency.set(a, leftSet);
    adjacency.set(b, rightSet);
  };

  for (const [source, values] of Object.entries(global.identityLinks || {})) {
    for (const target of Array.isArray(values) ? values : [values]) connect(source, target);
  }
  for (const [primary, values] of Object.entries(global.ownerAliases || {})) {
    for (const alias of Array.isArray(values) ? values : [values]) connect(primary, alias);
  }
  if (global && typeof global === 'object') adjacencyCache.set(global, adjacency);
  return adjacency;
}

export function expandOwnerIdentityAliases(global = {}, values = []) {
  const adjacency = adjacencyFromGlobal(global);
  const result = uniqueJids(values);
  const queue = [...result];

  while (queue.length) {
    const current = canonicalIdentityJid(queue.shift());
    if (!current) continue;
    for (const linked of adjacency.get(current) || []) {
      if (!result.some((saved) => directIdentityMatch(saved, linked) || saved === linked)) {
        result.push(linked);
        queue.push(linked);
      }
    }
  }
  return uniqueJids(result);
}

function groupsMatch(left, right) {
  const a = uniqueJids(left);
  const b = uniqueJids(right);
  if (a.some((x) => b.some((y) => directIdentityMatch(x, y) || x === y))) return true;

  const phones = new Set(a.flatMap((jid) => phoneVariants(jid)));
  return b.flatMap((jid) => phoneVariants(jid)).some((phone) => phones.has(phone));
}

export function chooseOwnerPrimary(values = []) {
  const identities = uniqueJids(values);
  const phones = identities.filter((jid) => jidKind(jid) === 'pn');
  if (phones.length) {
    return phones.slice().sort((a, b) => {
      const ad = digitsFromJid(a);
      const bd = digitsFromJid(b);
      const score = (digits) => (digits.startsWith('55') ? 100 : 0) + digits.length;
      return score(bd) - score(ad) || a.localeCompare(b);
    })[0];
  }
  return identities.find((jid) => jidKind(jid) === 'lid') || identities[0] || '';
}

export function normalizeOwnerState(global = {}) {
  invalidateOwnerIdentityCaches(global);
  global.ownerJids = Array.isArray(global.ownerJids) ? global.ownerJids : [];
  global.ownerAliases = global.ownerAliases && typeof global.ownerAliases === 'object'
    ? global.ownerAliases
    : {};

  const records = [];
  for (const seed of uniqueJids(global.ownerJids)) {
    const aliases = expandOwnerIdentityAliases(global, [seed, global.ownerAliases?.[seed] || []]);
    const found = records.find((record) => groupsMatch(record.aliases, aliases));
    if (found) {
      found.aliases = uniqueJids([found.aliases, aliases]);
    } else {
      records.push({ aliases });
    }
  }

  const ownerJids = [];
  const ownerAliases = {};
  for (const record of records) {
    const aliases = uniqueJids(expandOwnerIdentityAliases(global, record.aliases));
    const primary = chooseOwnerPrimary(aliases);
    if (!primary) continue;
    const duplicateIndex = ownerJids.findIndex((saved) => groupsMatch(ownerAliases[saved] || [saved], aliases));
    if (duplicateIndex >= 0) {
      const savedPrimary = ownerJids[duplicateIndex];
      const merged = uniqueJids([ownerAliases[savedPrimary] || [savedPrimary], aliases]);
      const betterPrimary = chooseOwnerPrimary(merged);
      if (betterPrimary !== savedPrimary) {
        ownerJids[duplicateIndex] = betterPrimary;
        delete ownerAliases[savedPrimary];
      }
      ownerAliases[betterPrimary] = merged;
      continue;
    }
    ownerJids.push(primary);
    ownerAliases[primary] = aliases;
  }

  global.ownerJids = ownerJids;
  global.ownerAliases = ownerAliases;
  global.ownerIdentityVersion = 8;
  invalidateOwnerIdentityCaches(global);
  return { ownerJids, ownerAliases };
}

export function ownerRecordFor(global = {}, values = []) {
  normalizeOwnerState(global);
  const candidates = expandOwnerIdentityAliases(global, values);
  for (const primary of global.ownerJids || []) {
    const aliases = expandOwnerIdentityAliases(global, [primary, global.ownerAliases?.[primary] || []]);
    if (groupsMatch(aliases, candidates)) return { primary, aliases };
  }
  return null;
}

export function addOwnerToState(global = {}, values = []) {
  normalizeOwnerState(global);
  const candidates = expandOwnerIdentityAliases(global, values);
  if (!candidates.length) return { added: false, primary: '', aliases: [] };
  const existing = ownerRecordFor(global, candidates);
  if (existing) return { added: false, ...existing };

  const primary = chooseOwnerPrimary(candidates);
  global.ownerJids.push(primary);
  global.ownerAliases[primary] = uniqueJids(candidates);
  normalizeOwnerState(global);
  const record = ownerRecordFor(global, candidates);
  return { added: true, ...(record || { primary, aliases: candidates }) };
}

export function removeOwnerFromState(global = {}, values = []) {
  normalizeOwnerState(global);
  const candidates = expandOwnerIdentityAliases(global, values);
  const before = global.ownerJids.length;
  const keep = [];
  const aliases = {};
  for (const primary of global.ownerJids) {
    const recordAliases = expandOwnerIdentityAliases(global, [primary, global.ownerAliases?.[primary] || []]);
    if (groupsMatch(recordAliases, candidates)) continue;
    keep.push(primary);
    aliases[primary] = recordAliases;
  }
  global.ownerJids = keep;
  global.ownerAliases = aliases;
  normalizeOwnerState(global);
  return before - global.ownerJids.length;
}

export function isConfiguredOwner(config = {}, values = []) {
  const candidates = uniqueJids(values);
  const phones = new Set(candidates.flatMap((jid) => phoneVariants(jid)));
  const configured = [...(config.owners || []), config.creator?.number].filter(Boolean);
  return configured.some((owner) => phoneVariants(owner).some((phone) => phones.has(phone)));
}

export function isOwnerInState(config = {}, global = {}, values = []) {
  // Caminho somente-leitura usado em toda mensagem. A implementação antiga
  // chamava ownerRecordFor(), que normalizava e mutava uma cópia completa do
  // estado global a cada evento. Em grupos movimentados isso reconstruía o
  // grafo PN/LID centenas de vezes por minuto.
  const candidates = expandOwnerIdentityAliases(global, values);
  if (isConfiguredOwner(config, candidates)) return true;
  if (!candidates.length) return false;

  for (const primary of Array.isArray(global.ownerJids) ? global.ownerJids : []) {
    const aliases = expandOwnerIdentityAliases(global, [
      primary,
      global.ownerAliases?.[primary] || []
    ]);
    if (groupsMatch(aliases, candidates)) return true;
  }
  return false;
}

function configuredOwnerDisplayJid(value) {
  const digits = String(digitsFromJid(value) || value || '').replace(/\D/g, '');
  if (!digits) return '';

  // A lista e o menu precisam respeitar exatamente o número configurado.
  // O nono dígito continua existindo como alias para reconhecimento, mas não
  // deve ser inventado na apresentação do dono.
  const withCountry = digits.startsWith('55')
    ? digits
    : (digits.length === 10 || digits.length === 11 ? `55${digits}` : digits);
  return `${withCountry}@s.whatsapp.net`;
}

export function ownerDisplayJids(config = {}, global = {}) {
  normalizeOwnerState(global);
  const records = [];
  const push = (jid, aliases = [], { configured = false } = {}) => {
    const preferred = canonicalIdentityJid(jid);
    const base = uniqueJids([preferred, aliases]);
    if (!base.length) return;
    const phoneAliases = base.flatMap((value) => {
      if (jidKind(value) !== 'pn') return [];
      return phoneVariants(value).map((digits) => `${digits}@s.whatsapp.net`);
    });
    const group = uniqueJids([base, phoneAliases, expandOwnerIdentityAliases(global, base)]);
    const existing = records.find((record) => groupsMatch(record.aliases, group));
    if (existing) {
      existing.aliases = uniqueJids([existing.aliases, group]);
      if (configured) {
        existing.primary = preferred;
        existing.configured = true;
      } else if (!existing.configured) {
        existing.primary = chooseOwnerPrimary(existing.aliases);
      }
      return;
    }
    records.push({
      primary: configured ? preferred : chooseOwnerPrimary(group),
      aliases: group,
      configured
    });
  };

  for (const number of [...(config.owners || []), config.creator?.number].filter(Boolean)) {
    const preferred = configuredOwnerDisplayJid(number);
    if (preferred) push(preferred, [], { configured: true });
  }
  for (const primary of global.ownerJids || []) push(primary, global.ownerAliases?.[primary] || []);
  return records.map((record) => record.primary).filter(Boolean);
}

export function linkIdentitiesInState(global = {}, values = []) {
  invalidateOwnerIdentityCaches(global);
  const aliases = uniqueJids(values);
  if (aliases.length < 2) return false;
  global.identityLinks ||= {};
  let changed = false;
  for (const alias of aliases) {
    const current = uniqueJids(global.identityLinks[alias] || []);
    const next = uniqueJids([current, aliases.filter((candidate) => candidate !== alias)]);
    if (JSON.stringify(current) !== JSON.stringify(next)) {
      global.identityLinks[alias] = next;
      changed = true;
    }
  }
  if (changed && (global.ownerJids?.length || Object.keys(global.ownerAliases || {}).length)) normalizeOwnerState(global);
  else if (changed) invalidateOwnerIdentityCaches(global);
  return changed;
}

export const __ownerIdentityInternals = { directIdentityMatch, groupsMatch, uniqueJids };
