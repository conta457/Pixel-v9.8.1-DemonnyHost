import { digitsFromJid } from './message.js';

export const VIP_DEFAULT_DAYS = 30;
const DAY = 86_400_000;

function canonical(value) {
  const jid = String(value || '').trim();
  if (!jid) return '';
  if (!jid.includes('@')) return jid.replace(/\D/g, '') || jid;
  const [localRaw, domainRaw] = jid.split('@');
  const local = String(localRaw || '').split(':')[0];
  const domain = String(domainRaw || '').toLocaleLowerCase('pt-BR');
  return local && domain ? `${local}@${domain}` : jid;
}

function phoneOf(value) {
  const jid = canonical(value);
  if (!jid) return '';
  if (!jid.includes('@')) return jid.replace(/\D/g, '');
  if (!jid.endsWith('@s.whatsapp.net')) return '';
  return digitsFromJid(jid);
}

function identitySet(values = []) {
  const output = new Set();
  for (const value of values.flat(Infinity)) {
    const jid = canonical(value);
    if (!jid) continue;
    output.add(jid);
    const phone = phoneOf(jid);
    if (phone) output.add(`phone:${phone}`);
  }
  return output;
}

function contractIdentities(contract = {}) {
  return identitySet([contract.key, contract.jid, contract.phone, contract.aliases || []]);
}

export function vipContractActive(contract, now = Date.now()) {
  if (!contract || contract.active === false) return false;
  if (contract.lifetime === true || contract.expiresAt == null) return contract.lifetime === true;
  return Number(new Date(contract.expiresAt)) > now;
}

export function findVipContract(global = {}, aliases = [], { activeOnly = false, now = Date.now() } = {}) {
  const wanted = identitySet(aliases);
  if (!wanted.size) return null;
  for (const [key, value] of Object.entries(global.vipContracts || {})) {
    const contract = { key, ...(value || {}) };
    const ids = contractIdentities(contract);
    if (![...wanted].some((id) => ids.has(id))) continue;
    if (activeOnly && !vipContractActive(contract, now)) continue;
    return contract;
  }
  return null;
}

export function isVipSubscriptionActive(global = {}, aliases = [], now = Date.now()) {
  return Boolean(findVipContract(global, aliases, { activeOnly: true, now }));
}

function keyForAliases(aliases = []) {
  const phone = aliases.map(phoneOf).find(Boolean);
  if (phone) return `phone:${phone}`;
  return canonical(aliases.find(Boolean));
}

export function setVipContract(global, aliases, {
  days = VIP_DEFAULT_DAYS,
  lifetime = false,
  renew = true,
  now = Date.now(),
  addedBy = '',
  displayName = ''
} = {}) {
  const cleanAliases = [...identitySet(aliases)].filter((value) => !value.startsWith('phone:'));
  const key = keyForAliases(cleanAliases);
  if (!key) throw new Error('Não foi possível identificar o usuário VIP.');
  global.vipContracts ||= {};

  const existing = findVipContract(global, cleanAliases);
  if (existing) delete global.vipContracts[existing.key];

  const base = renew && existing?.expiresAt && Number(new Date(existing.expiresAt)) > now
    ? Number(new Date(existing.expiresAt))
    : now;
  const phone = cleanAliases.map(phoneOf).find(Boolean) || '';
  const jid = cleanAliases.find((value) => value.includes('@')) || (phone ? `${phone}@s.whatsapp.net` : '');
  const contract = {
    key,
    jid,
    phone,
    aliases: cleanAliases,
    displayName: String(displayName || ''),
    startedAt: existing?.startedAt || new Date(now).toISOString(),
    renewedAt: new Date(now).toISOString(),
    expiresAt: lifetime ? null : new Date(base + Math.max(1, Number(days) || VIP_DEFAULT_DAYS) * DAY).toISOString(),
    lifetime: lifetime === true,
    active: true,
    addedBy: String(addedBy || ''),
    warningFor: null,
    expiredNoticeFor: null
  };
  global.vipContracts[key] = contract;

  global.vipJids = [...new Set([...(global.vipJids || []), ...cleanAliases.filter((value) => value.includes('@'))])];
  global.vipPhones = [...new Set([...(global.vipPhones || []).map(String), phone].filter(Boolean))];
  delete global.vips;
  return contract;
}

export function removeVipContract(global, aliases = []) {
  const existing = findVipContract(global, aliases);
  const ids = identitySet(aliases);
  if (existing) {
    delete global.vipContracts?.[existing.key];
    for (const id of contractIdentities(existing)) ids.add(id);
  }
  global.vipJids = (global.vipJids || []).filter((jid) => {
    const values = identitySet([jid]);
    return ![...values].some((value) => ids.has(value));
  });
  global.vipPhones = (global.vipPhones || []).filter((phone) => !ids.has(`phone:${String(phone).replace(/\D/g, '')}`));
  delete global.vips;
  return existing || null;
}

export function activeVipContracts(global = {}, now = Date.now()) {
  return Object.entries(global.vipContracts || {})
    .map(([key, value]) => ({ key, ...(value || {}) }))
    .filter((contract) => vipContractActive(contract, now));
}

export function activeVipCount(global = {}, now = Date.now()) {
  return activeVipContracts(global, now).length;
}

export async function migrateVipSubscriptions(store, logger = null, now = Date.now()) {
  let migrated = 0;
  await store.update((state) => {
    state.global ||= {};
    state.global.vipContracts ||= {};
    const legacy = [...new Set([
      ...(state.global.vipJids || []),
      ...(state.global.vips || []),
      ...(state.global.vipPhones || []).map((phone) => `${String(phone).replace(/\D/g, '')}@s.whatsapp.net`)
    ].filter(Boolean))];
    for (const identity of legacy) {
      if (findVipContract(state.global, [identity])) continue;
      setVipContract(state.global, [identity], {
        days: VIP_DEFAULT_DAYS,
        lifetime: false,
        renew: false,
        now,
        addedBy: 'migração-v4.5.0'
      });
      migrated += 1;
    }
    state.global.vipSubscriptionVersion = 1;
    state.global.vipSubscriptionsMigratedAt ||= new Date(now).toISOString();
  });
  if (migrated) logger?.info?.({ migrated }, 'VIPs antigos migrados para contratos mensais');
  return migrated;
}

export function formatVipExpiration(contract, timezone = 'America/Recife') {
  if (!contract) return 'não cadastrado';
  if (contract.lifetime) return 'vitalício';
  if (!contract.expiresAt) return 'sem data';
  return new Date(contract.expiresAt).toLocaleString('pt-BR', { timeZone: timezone });
}
