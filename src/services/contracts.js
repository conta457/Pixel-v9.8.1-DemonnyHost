const DAY_MS = 86_400_000;
const MAX_CUSTOM_DAYS = 3650;

export const LEGACY_CONTRACT_COMMANDS = new Set([
  'contrato', 'ativarcontrato', 'renovarcontrato',
  'grupoalugado', 'contratomensal',
  'grupovitalicio', 'contratovitalicio',
  'statuscontrato', 'removercontrato',
  'testeggratis', 'contratoteste', 'testegroup',
  'contrato7dias', 'grupo7dias', 'semanal',
  'contrato2meses', 'grupobimestral', 'bimestral',
  'contratodias', 'contratopersonalizado', 'alugardias',
  'nuke', 'nukear', 'bloqueartodos', 'removercontratostodos',
  'unnuke', 'desnuke', 'restaurarcontratos', 'nukestatus', 'statusnuke'
]);

const PLAN_ALIASES = Object.freeze({
  teste: 'teste', gratis: 'teste', gratuito: 'teste', free: 'teste', trial: 'teste',
  '1dia': 'teste', '24h': 'teste',
  '7': '7dias', semana: '7dias', semanal: '7dias', '7dias': '7dias',
  mes: 'mensal', mensal: 'mensal', '30dias': 'mensal',
  bimestral: 'bimestral', '2meses': 'bimestral', '60dias': 'bimestral',
  trimestral: 'trimestral', '3meses': 'trimestral', '90dias': 'trimestral',
  semestral: 'semestral', '6meses': 'semestral', '180dias': 'semestral',
  anual: 'anual', ano: 'anual', '1ano': 'anual', '365dias': 'anual',
  vitalicio: 'vitalicio', vitalícia: 'vitalicio', vitalicia: 'vitalicio', permanente: 'vitalicio'
});

function normalizedToken(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]/g, '');
}

export function normalizePlanName(value, plans = {}) {
  const normalized = normalizedToken(value);
  const alias = PLAN_ALIASES[normalized] || normalized;
  return Object.prototype.hasOwnProperty.call(plans, alias) ? alias : null;
}

export function normalizeCustomDays(value) {
  const normalized = normalizedToken(value);
  const match = normalized.match(/^(?:dias?)?(\d{1,4})(?:dias?)?$/);
  if (!match) return null;
  const days = Number.parseInt(match[1], 10);
  return Number.isInteger(days) && days >= 1 && days <= MAX_CUSTOM_DAYS ? days : null;
}

/**
 * Entende: !contrato 45, !contrato 45dias, !contrato dias 45,
 * !contrato personalizado 45 e os nomes de plano tradicionais.
 */
export function resolveContractRequest(args = [], plans = {}, defaultPlan = 'mensal') {
  const tokens = (Array.isArray(args) ? args : String(args || '').split(/\s+/))
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  const meaningful = tokens.filter((token) => !['dias', 'dia', 'personalizado', 'personalizada', 'custom'].includes(normalizedToken(token)));
  for (const token of meaningful) {
    const days = normalizeCustomDays(token);
    if (days) return { kind: 'custom', days, label: `${days} dia${days === 1 ? '' : 's'}` };
  }
  const requested = meaningful[0] || defaultPlan;
  const planName = normalizePlanName(requested, plans);
  return planName ? { kind: 'plan', planName } : null;
}

export function contractRequired() {
  // Desde a V7.1.6 todo grupo exige contrato. Flags legadas como
  // contractRequired:false não podem liberar o bot acidentalmente.
  return true;
}

export function contractStatus(group = {}, now = Date.now()) {
  const contract = group?.contract;
  if (!contract || contract.ativo === false) {
    return { required: contractRequired(group), active: false, expired: false, contract: contract || null, reason: 'sem contrato' };
  }
  if (['vitalicio', 'vitalício'].includes(String(contract.tipo || contract.plano || '').toLocaleLowerCase('pt-BR'))) {
    return { required: true, active: true, expired: false, contract: { ...contract, tipo: 'vitalicio', plano: 'vitalicio', ativo: true }, reason: null };
  }
  const expiresAt = Date.parse(contract.venceEm || contract.expiresAt || '');
  const active = Number.isFinite(expiresAt) && expiresAt > now;
  return {
    required: true,
    active,
    expired: Number.isFinite(expiresAt) && expiresAt <= now,
    contract,
    reason: active ? null : (Number.isFinite(expiresAt) ? 'vencido' : 'data inválida')
  };
}

export function isContractActive(group = {}, now = Date.now()) {
  return contractStatus(group, now).active;
}

export function canProcessGroupMessage(group = {}, commandName = '', senderIsOwner = false, config = {}) {
  if (isContractActive(group)) return true;
  if (!commandName) return false;
  return canRunCommandWithContract(group, commandName, senderIsOwner, config);
}

export function canRunCommandWithContract(group = {}, commandName, senderIsOwner = false, config = {}) {
  if (isContractActive(group)) return true;
  const configured = config?.contracts?.ownerCommandsAllowedWhenExpired || [];
  const allowed = new Set([...LEGACY_CONTRACT_COMMANDS, ...configured.map((name) => String(name).toLocaleLowerCase('pt-BR'))]);
  return Boolean(senderIsOwner) && allowed.has(String(commandName || '').toLocaleLowerCase('pt-BR'));
}

function contractBaseTime(currentGroup, now) {
  const current = contractStatus(currentGroup, now.getTime());
  if (!current.active || !current.contract?.venceEm) return now.getTime();
  const existing = Date.parse(current.contract.venceEm);
  return Number.isFinite(existing) ? Math.max(now.getTime(), existing) : now.getTime();
}

function buildContract({ groupId, groupName, key, plan, currentGroup, now }) {
  const previous = currentGroup?.contract && typeof currentGroup.contract === 'object'
    ? currentGroup.contract
    : {};
  const baseTime = contractBaseTime(currentGroup, now);
  const days = plan.days == null ? null : Number(plan.days);
  const expiresAt = days == null ? null : new Date(baseTime + days * DAY_MS).toISOString();

  // Campos desconhecidos do contrato antigo são mantidos para não perder
  // informações criadas por versões anteriores ou plugins do usuário.
  return {
    ...previous,
    schemaVersion: 3,
    grupo: groupId,
    nome: groupName || previous.nome || groupId,
    tipo: key,
    plano: key,
    label: plan.label || key,
    dias: days,
    personalizado: key === 'personalizado',
    gratis: plan.free === true,
    ativadoEm: previous.ativadoEm || previous.renovadoEm || now.toISOString(),
    renovadoEm: now.toISOString(),
    venceEm: expiresAt,
    expiresAt,
    ativo: true
  };
}

export function createContract({ groupId, groupName, planName, plans, currentGroup = {}, now = new Date() }) {
  const key = normalizePlanName(planName, plans);
  if (!key) throw new Error(`Plano inválido: ${planName || 'não informado'}.`);
  return buildContract({ groupId, groupName, key, plan: plans[key], currentGroup, now });
}

export function createCustomContract({ groupId, groupName, days, currentGroup = {}, now = new Date() }) {
  const normalizedDays = normalizeCustomDays(days);
  if (!normalizedDays) throw new Error(`Informe uma duração entre 1 e ${MAX_CUSTOM_DAYS} dias.`);
  return buildContract({
    groupId,
    groupName,
    key: 'personalizado',
    plan: { days: normalizedDays, label: `${normalizedDays} dia${normalizedDays === 1 ? '' : 's'} (personalizado)` },
    currentGroup,
    now
  });
}

export function formatContractDate(value, timezone = 'America/Recife') {
  if (!value) return 'nunca';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'data inválida';
  return date.toLocaleString('pt-BR', { timeZone: timezone });
}

/** Normaliza contratos antigos sem apagar grupos, datas ou campos extras. */
export async function migrateContracts(store, config, logger) {
  let changed = 0;
  await store.update((state) => {
    state.groups ||= {};
    for (const [groupId, group] of Object.entries(state.groups)) {
      if (!group || typeof group !== 'object') continue;
      const next = { ...group };
      if (next.contract && typeof next.contract === 'object') {
        const original = next.contract;
        const rawType = original.plano || original.tipo;
        const customDays = normalizeCustomDays(original.dias || original.days || '');
        const type = normalizePlanName(rawType, config.contracts?.plans || {})
          || (String(rawType || '').startsWith('vital') ? 'vitalicio' : null)
          || (customDays ? 'personalizado' : 'mensal');
        const configuredDays = type === 'personalizado'
          ? customDays
          : config.contracts?.plans?.[type]?.days;
        const normalized = {
          ...original,
          schemaVersion: 3,
          grupo: original.grupo || groupId,
          nome: original.nome || group.subject || group.name || groupId,
          tipo: type,
          plano: type,
          label: original.label
            || (type === 'personalizado' && configuredDays ? `${configuredDays} dias (personalizado)` : config.contracts?.plans?.[type]?.label)
            || type,
          dias: type === 'vitalicio' ? null : (customDays || Number(configuredDays) || original.dias || null),
          personalizado: type === 'personalizado',
          gratis: original.gratis === true || type === 'teste',
          ativadoEm: original.ativadoEm || original.renovadoEm || new Date().toISOString(),
          renovadoEm: original.renovadoEm || original.ativadoEm || new Date().toISOString(),
          venceEm: type === 'vitalicio' ? null : (original.venceEm || original.expiresAt || null),
          expiresAt: type === 'vitalicio' ? null : (original.expiresAt || original.venceEm || null),
          ativo: original.ativo !== false
        };
        next.contract = normalized;
        next.contractRequired = true;
        if (JSON.stringify(normalized) !== JSON.stringify(original) || group.contractRequired !== true) changed += 1;
      }
      state.groups[groupId] = next;
    }
    state.global ||= {};
    state.global.contractSchemaVersion = 3;
    state.global.lastContractMigrationAt = new Date().toISOString();
  });
  if (changed) logger?.info?.({ changed }, 'Contratos antigos migrados sem remover grupos');
  return changed;
}

export function contractNotice(group, config) {
  const status = contractStatus(group);
  const prefix = config.prefix || '!';
  if (!status.contract) {
    return `🎀 O contrato deste grupo não está ativo. O dono pode usar *${prefix}contrato mensal* ou *${prefix}contrato 45*.`;
  }
  const date = formatContractDate(status.contract.venceEm, config.timezone);
  return [
    '🎀 *CONTRATO EXPIRADO*',
    '',
    `O contrato venceu em *${date}* e os comandos estão pausados.`,
    'O dono da Aiko precisa renovar para reativar o grupo.',
    `Planos: *${prefix}contrato 7dias*, *${prefix}contrato mensal*, *${prefix}contrato bimestral* ou dias personalizados, como *${prefix}contrato 45*.`
  ].join('\n');
}
