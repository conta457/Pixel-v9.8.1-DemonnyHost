import { digitsFromJid } from './message.js';
import { isVipSubscriptionActive } from './vip-subscriptions.js';
import { isConfiguredOwner, isOwnerInState } from './owner-identities.js';


function storeGlobal(store) {
  try {
    if (typeof store?.getGlobal === 'function') return store.getGlobal() || {};
    return store?.snapshot?.().global || {};
  } catch {
    return {};
  }
}

export function canonicalJid(value) {
  const jid = String(value || '').trim();
  if (!jid) return '';
  if (!jid.includes('@')) return jid.replace(/\s+/g, '');
  const [rawLocal, rawDomain] = jid.split('@');
  const domain = String(rawDomain || '').toLocaleLowerCase('pt-BR');
  const local = String(rawLocal || '').split(':')[0];
  return local && domain ? `${local}@${domain}` : jid;
}

export function participantIds(participant) {
  return [participant?.id, participant?.phoneNumber, participant?.lid, participant?.jid, participant?.pn]
    .map(canonicalJid).filter(Boolean);
}

function jidDomain(value) {
  return canonicalJid(value).split('@')[1] || '';
}

export function sameUser(a, b) {
  const ca = canonicalJid(a);
  const cb = canonicalJid(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const da = digitsFromJid(ca);
  const db = digitsFromJid(cb);
  if (!da || !db || da !== db) return false;
  const domainA = jidDomain(ca);
  const domainB = jidDomain(cb);
  if (domainA === 'lid' || domainB === 'lid') return false;
  return !domainA || !domainB || domainA === 's.whatsapp.net' || domainB === 's.whatsapp.net';
}

export function uniqueIdentityJids(values = []) {
  const result = [];
  for (const value of values.flat(Infinity)) {
    const jid = canonicalJid(value);
    if (!jid) continue;
    if (!result.some((saved) => sameUser(saved, jid) || saved === jid)) result.push(jid);
  }
  return result;
}

const participantIndexCache = new WeakMap();

function participantIndex(metadata) {
  if (!metadata || typeof metadata !== 'object') return null;
  const cached = participantIndexCache.get(metadata);
  if (cached) return cached;
  const index = new Map();
  for (const participant of metadata.participants || []) {
    for (const id of participantIds(participant)) {
      index.set(id, participant);
      const digits = digitsFromJid(id);
      if (digits && !id.endsWith('@lid')) index.set(`phone:${digits}`, participant);
    }
  }
  participantIndexCache.set(metadata, index);
  return index;
}

export function findParticipant(metadata, jid) {
  const canonical = canonicalJid(jid);
  if (!canonical) return null;
  const index = participantIndex(metadata);
  const direct = index?.get(canonical);
  if (direct) return direct;
  const digits = digitsFromJid(canonical);
  if (digits && !canonical.endsWith('@lid')) {
    const phone = index?.get(`phone:${digits}`);
    if (phone) return phone;
  }
  return metadata?.participants?.find((participant) =>
    participantIds(participant).some((id) => sameUser(id, canonical) || id === canonical)
  ) || null;
}

export function isAdmin(metadata, jid) {
  return Boolean(findParticipant(metadata, jid)?.admin);
}

function phoneIdentityVariants(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return [];

  const variants = new Set([digits]);

  // Aceita números brasileiros com ou sem o código do país. Isso também
  // resolve cadastros antigos de celular que ainda não tinham o nono dígito.
  const brazilLocal = digits.startsWith('55') ? digits.slice(2) : digits;
  if (brazilLocal.length === 10 || brazilLocal.length === 11) {
    variants.add(brazilLocal);
    variants.add(`55${brazilLocal}`);

    const ddd = brazilLocal.slice(0, 2);
    const subscriber = brazilLocal.slice(2);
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

export function isOwner(config, ...jids) {
  return isConfiguredOwner(config, jids);
}

function storedJids(store, keys) {
  const global = storeGlobal(store);
  return uniqueIdentityJids(keys.flatMap((key) => global[key] || []));
}

export function expandIdentityLinks(store, ...jids) {
  const global = storeGlobal(store);
  const links = global.identityLinks && typeof global.identityLinks === 'object'
    ? global.identityLinks
    : {};
  const result = uniqueIdentityJids(jids);
  const queue = [...result];

  // As ligações normalmente são salvas nos dois sentidos, mas também fazemos
  // a busca reversa para recuperar estados antigos ou incompletos.
  while (queue.length) {
    const current = canonicalJid(queue.shift());
    if (!current) continue;

    const linked = uniqueIdentityJids(links[current] || []);
    for (const candidate of linked) {
      if (!result.some((saved) => sameUser(saved, candidate) || saved === candidate)) {
        result.push(candidate);
        queue.push(candidate);
      }
    }

    for (const [source, values] of Object.entries(links)) {
      const sourceJid = canonicalJid(source);
      if (!sourceJid) continue;
      const pointsToCurrent = uniqueIdentityJids(values)
        .some((candidate) => sameUser(candidate, current) || candidate === current);
      if (pointsToCurrent && !result.some((saved) => sameUser(saved, sourceJid) || saved === sourceJid)) {
        result.push(sourceJid);
        queue.push(sourceJid);
      }
    }
  }

  return result;
}

export function isStoredOwner(store, ...jids) {
  return isOwnerInState({ owners: [] }, storeGlobal(store), jids);
}

export function isOwnerIdentity(config, store, ...jids) {
  return isOwnerInState(config, storeGlobal(store), jids);
}

export function isVip(store, ...jids) {
  const candidates = uniqueIdentityJids(jids);
  const global = storeGlobal(store);
  const links = global.identityLinks || {};
  const expanded = uniqueIdentityJids([
    candidates,
    candidates.flatMap((jid) => links[canonicalJid(jid)] || [])
  ]);

  if (global.vipSubscriptionVersion || Object.keys(global.vipContracts || {}).length) {
    return isVipSubscriptionActive(global, expanded);
  }

  // Compatibilidade apenas antes da migração automática da V4.5.0.
  const vips = storedJids(store, ['vipJids', 'vips']);
  const vipPhones = new Set((global.vipPhones || []).map((value) => String(value).replace(/\D/g, '')).filter(Boolean));
  return vips.some((vip) => expanded.some((jid) => sameUser(vip, jid) || vip === jid))
    || expanded.some((jid) => jid.endsWith('@s.whatsapp.net') && vipPhones.has(digitsFromJid(jid)));
}

export function isCommandBlocked(store, ...jids) {
  const candidates = uniqueIdentityJids(jids);
  const blocked = storedJids(store, ['commandBlockedJids']);
  return blocked.some((saved) => candidates.some((jid) => sameUser(saved, jid) || saved === jid));
}

function personJids(values = []) {
  return uniqueIdentityJids(values).filter((jid) => {
    const value = String(jid || '');
    return value.endsWith('@s.whatsapp.net') || value.endsWith('@lid');
  });
}

export function getTargetJids(ctx) {
  const mentioned = personJids(ctx.mentionedJids || []);
  if (mentioned.length) return mentioned;

  // O WhatsApp pode entregar o autor da mensagem respondida como participant,
  // participantAlt, remoteJid ou por aliases resolvidos nos metadados. Todos os
  // comandos usam esta função, então a correção vale para ban, promover, pagar,
  // relacionamentos e qualquer outro comando por reply.
  const quoted = personJids([
    ctx.quotedSenderAliases || [],
    ctx.quoted?.participantAliases || [],
    ctx.quoted?.key?.participant,
    ctx.quoted?.key?.participantAlt,
    ctx.quoted?.key?.remoteJid
  ]);
  if (quoted.length) return quoted;

  const number = (ctx.args || []).join('').replace(/\D/g, '');
  return number ? [`${number}@s.whatsapp.net`] : [];
}

export function normalizeCommandName(value) {
  return String(value || '')
    .trim()
    .replace(/^[!./#?]+/, '')
    .toLocaleLowerCase('pt-BR');
}

export function getCommandMaintenance(store, ...names) {
  const maintenance = storeGlobal(store).commandMaintenance || {};
  for (const value of names.flat(Infinity)) {
    const name = normalizeCommandName(value);
    if (name && maintenance[name]) return { name, ...maintenance[name] };
  }
  return null;
}

export function isCommandInMaintenance(store, ...names) {
  return Boolean(getCommandMaintenance(store, names));
}
