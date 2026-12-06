const DEFAULTS = Object.freeze({
  enabled: true,
  antiPorn: true,
  antiSpam: true,
  antiFlood: true,
  action: 'block',
  floodLimit: 7,
  floodWindowSeconds: 8,
  spamRepeatLimit: 3,
  spamWindowSeconds: 45
});

function canonicalJid(value) {
  const jid = String(value || '').trim();
  if (!jid) return '';
  if (!jid.includes('@')) return jid.replace(/\s+/g, '');
  const [rawLocal, rawDomain] = jid.split('@');
  const local = String(rawLocal || '').split(':')[0];
  const domain = String(rawDomain || '').toLocaleLowerCase('pt-BR');
  return local && domain ? `${local}@${domain}` : jid;
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.floor(number))) : fallback;
}

function settingsFrom(config = {}) {
  const raw = config.security?.privateSafety || {};
  return {
    enabled: raw.enabled !== false,
    antiPorn: raw.antiPorn !== false,
    antiSpam: raw.antiSpam !== false,
    antiFlood: raw.antiFlood !== false,
    action: raw.action === 'warn' ? 'warn' : 'block',
    floodLimit: clamp(raw.floodLimit, 3, 30, DEFAULTS.floodLimit),
    floodWindowSeconds: clamp(raw.floodWindowSeconds, 3, 60, DEFAULTS.floodWindowSeconds),
    spamRepeatLimit: clamp(raw.spamRepeatLimit, 2, 10, DEFAULTS.spamRepeatLimit),
    spamWindowSeconds: clamp(raw.spamWindowSeconds, 10, 300, DEFAULTS.spamWindowSeconds)
  };
}

function normalizeSpamText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/https?:\/\/\S+/g, '<link>')
    .replace(/[^a-z0-9<>\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

function privateChat(chat) {
  const value = String(chat || '');
  return value.endsWith('@s.whatsapp.net') || value.endsWith('@lid');
}

export function createPrivateProtectionGuard({ logger = null } = {}) {
  const users = new Map();

  function stateFor(key) {
    let state = users.get(key);
    if (!state) {
      state = { messages: [], repeated: new Map(), lastSeen: Date.now() };
      users.set(key, state);
    }
    state.lastSeen = Date.now();
    return state;
  }

  function prune() {
    const limit = Date.now() - 30 * 60_000;
    for (const [key, state] of users) if (state.lastSeen < limit) users.delete(key);
  }

  async function punish({ sock, chat, message, reason, action }) {
    const text = action === 'block'
      ? `🚫 Segurança do privado ativada. Motivo: *${reason}*. O contato foi bloqueado.`
      : `[AVISO] Segurança do privado ativada. Motivo: *${reason}*. A mensagem foi ignorada.`;

    await sock.sendMessage(chat, { text }, { quoted: message }).catch(() => {});
    if (action === 'block' && privateChat(chat) && typeof sock.updateBlockStatus === 'function') {
      await sock.updateBlockStatus(chat, 'block').catch((error) => {
        logger?.warn?.({ err: error, chat, reason }, 'Não foi possível bloquear contato pela segurança do PV');
      });
    }
    return true;
  }

  return async function privateProtectionGuard({
    sock,
    config,
    services = {},
    chat,
    sender,
    senderAliases = [],
    message,
    text,
    isGroup,
    senderIsOwner,
    senderIsVip,
    canTreatAsHumanMessage
  }) {
    if (
      isGroup
      || !privateChat(chat)
      || message?.key?.fromMe
      || senderIsOwner
      || senderIsVip
      || !canTreatAsHumanMessage
    ) return false;

    const settings = settingsFrom(config);
    if (!settings.enabled) return false;

    prune();
    const key = canonicalJid(senderAliases[0] || sender || chat) || String(chat);
    const state = stateFor(key);
    const now = Date.now();

    if (settings.antiFlood) {
      const windowMs = settings.floodWindowSeconds * 1000;
      state.messages = state.messages.filter((timestamp) => now - timestamp <= windowMs);
      state.messages.push(now);
      if (state.messages.length > settings.floodLimit) {
        return punish({
          sock,
          chat,
          message,
          reason: `flood (${state.messages.length} mensagens em ${settings.floodWindowSeconds}s)`,
          action: settings.action
        });
      }
    }

    if (settings.antiSpam) {
      const normalized = normalizeSpamText(text);
      if (normalized.length >= 2) {
        const windowMs = settings.spamWindowSeconds * 1000;
        const entries = (state.repeated.get(normalized) || []).filter((timestamp) => now - timestamp <= windowMs);
        entries.push(now);
        state.repeated.set(normalized, entries);
        if (entries.length >= settings.spamRepeatLimit) {
          return punish({
            sock,
            chat,
            message,
            reason: `spam repetido (${entries.length} vezes)`,
            action: settings.action
          });
        }
      }
    }

    if (settings.antiPorn && services.contentSafety?.inspect) {
      const verdict = await services.contentSafety.inspect({ sock, message, text });
      if (verdict?.blocked) {
        return punish({
          sock,
          chat,
          message,
          reason: `conteúdo adulto: ${verdict.reason || 'conteúdo impróprio'}`,
          action: settings.action
        });
      }
    }

    return false;
  };
}

export { DEFAULTS as PRIVATE_SAFETY_DEFAULTS, normalizeSpamText, settingsFrom as privateSafetySettings };
