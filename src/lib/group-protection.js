import { displayTag } from './message.js';
import { sameUser } from './permissions.js';
import { sakuraText } from './sakura-style.js';

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

export function antiFloodSettings(groupState = {}) {
  return {
    enabled: groupState.antiflood === true,
    limit: clamp(groupState.antifloodLimit, 3, 20, 6),
    windowSeconds: clamp(groupState.antifloodWindowSeconds, 3, 60, 8),
    duplicateLimit: clamp(groupState.antispamDuplicateLimit, 2, 10, 3),
    action: ['apagar', 'banir'].includes(groupState.antifloodAction) ? groupState.antifloodAction : 'apagar'
  };
}

export function antiRaidSettings(groupState = {}) {
  return {
    enabled: groupState.antiraid === true,
    limit: clamp(groupState.antiraidLimit, 3, 30, 5),
    windowSeconds: clamp(groupState.antiraidWindowSeconds, 5, 120, 15),
    action: ['fechar', 'remover'].includes(groupState.antiraidAction) ? groupState.antiraidAction : 'fechar'
  };
}

export function createAntiFloodGuard({ logger }) {
  const buckets = new Map();
  const blockedUntil = new Map();
  const noticeCooldown = new Map();

  return async function guard({ sock, config, groupState, chat, sender, message, text = '', senderIsAdmin, senderIsOwner, botIsAdmin }) {
    const settings = antiFloodSettings(groupState);
    if (!settings.enabled || senderIsAdmin || senderIsOwner || message?.key?.fromMe) return false;
    const now = Date.now();
    const key = `${chat}:${sender}`;
    // Evita que grupos muito movimentados acumulem janelas antigas na memória.
    if (buckets.size > 1_000) {
      for (const [id, rows] of buckets) {
        if (now - (rows.at(-1)?.at || 0) > 120_000) buckets.delete(id);
      }
      for (const [id, until] of blockedUntil) if (until <= now) blockedUntil.delete(id);
      for (const [id, until] of noticeCooldown) if (until <= now) noticeCooldown.delete(id);
    }

    if ((blockedUntil.get(key) || 0) > now) {
      if (botIsAdmin) await sock.sendMessage(chat, { delete: message.key }).catch(() => {});
      return true;
    }

    const windowMs = settings.windowSeconds * 1000;
    const entries = (buckets.get(key) || []).filter((entry) => now - entry.at <= windowMs);
    const fingerprint = String(text || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('pt-BR').replace(/\s+/g, ' ').trim().slice(0, 500);
    entries.push({ at: now, key: message.key, fingerprint });
    buckets.set(key, entries);
    const duplicateCount = fingerprint.length >= 8
      ? entries.filter((entry) => entry.fingerprint === fingerprint).length
      : 0;
    const isBurst = entries.length >= settings.limit;
    const isRepeatedSpam = duplicateCount >= settings.duplicateLimit;
    if (!isBurst && !isRepeatedSpam) return false;

    buckets.delete(key);
    blockedUntil.set(key, now + Math.max(10_000, windowMs));

    if (!botIsAdmin) {
      const noticeKey = `${chat}:no-admin`;
      if ((noticeCooldown.get(noticeKey) || 0) <= now) {
        noticeCooldown.set(noticeKey, now + 60_000);
        await sock.sendMessage(chat, {
          text: sakuraText('Detectei flood, mas preciso ser administradora para apagar as mensagens.', { name: config.name, icon: '🥺' })
        }, { quoted: message }).catch(() => {});
      }
      return true;
    }

    for (const entry of entries) await sock.sendMessage(chat, { delete: entry.key }).catch(() => {});
    if (settings.action === 'banir') {
      await sock.groupParticipantsUpdate(chat, [sender], 'remove').catch((error) => {
        logger?.warn?.({ err: error, chat, sender }, 'Não foi possível remover usuário pelo antiflood');
      });
    }
    await sock.sendMessage(chat, {
      text: sakuraText(
        settings.action === 'banir'
          ? `${displayTag(sender)} foi removido por spam/flood.`
          : (isRepeatedSpam
              ? `${displayTag(sender)}, pare de repetir a mesma mensagem.`
              : `${displayTag(sender)}, diminua a velocidade das mensagens.`),
        { name: config.name, icon: '🌺' }
      ),
      mentions: [sender]
    }).catch(() => {});
    return true;
  };
}

export function createAntiRaidGuard({ config, store, logger }) {
  const windows = new Map();
  const cooldowns = new Map();

  return async function guard({ sock, groupJid, groupState, metadata, participants }) {
    const settings = antiRaidSettings(groupState);
    if (!settings.enabled || !participants.length) return { triggered: false, removed: new Set() };

    const now = Date.now();
    const windowMs = settings.windowSeconds * 1000;
    const recent = (windows.get(groupJid) || []).filter((entry) => now - entry.at <= windowMs);
    // Só registra novas entradas de pessoas identificadas nos metadados.
    // Nunca considera admins, criador do grupo ou o próprio bot como rajada.
    const permitted = (metadata?.participants || []).filter((entry) => !entry.admin &&
      ![sock.user?.id, sock.user?.lid, metadata.owner].some((protectedJid) =>
        protectedJid && [entry.id, entry.phoneNumber, entry.lid].filter(Boolean).some((id) => sameUser(id, protectedJid))));
    for (const jid of participants) {
      const entry = permitted.find((person) =>
        [person.id, person.phoneNumber, person.lid].filter(Boolean).some((id) => sameUser(id, jid)));
      if (!entry) continue;
      const canonical = entry.id || entry.phoneNumber || entry.lid;
      if (!recent.some((item) => sameUser(item.jid, canonical))) recent.push({ jid: canonical, at: now });
    }
    windows.set(groupJid, recent);

    if (recent.length < settings.limit || (cooldowns.get(groupJid) || 0) > now) {
      return { triggered: false, removed: new Set() };
    }

    cooldowns.set(groupJid, now + Math.max(60_000, windowMs * 4));
    windows.set(groupJid, []);
    const unique = [...new Set(recent.map((entry) => entry.jid).filter(Boolean))];
    const removed = new Set();

    try {
      await sock.groupSettingUpdate(groupJid, 'announcement');
      if (settings.action === 'remover') {
        const removable = unique.filter((jid) => permitted.some((entry) =>
          [entry.id, entry.phoneNumber, entry.lid].filter(Boolean).some((id) => sameUser(id, jid))));
        if (removable.length) {
          await sock.groupParticipantsUpdate(groupJid, removable, 'remove');
          removable.forEach((jid) => removed.add(jid));
        }
      }
      await store.updateGroup(groupJid, {
        antiraidLastTriggerAt: new Date(now).toISOString(),
        antiraidLastCount: unique.length
      }).catch(() => {});
      await sock.sendMessage(groupJid, {
        text: sakuraText([
          'Anti-raid acionado automaticamente.',
          `Entradas detectadas: *${unique.length}* em *${settings.windowSeconds}s*.`,
          settings.action === 'remover'
            ? 'O grupo foi fechado e as entradas recentes foram removidas.'
            : 'O grupo foi fechado para somente administradores.',
          `Use ${config.prefix}antiraid reabrir quando estiver seguro.`
        ].join('\n'), { name: config.name, icon: '🚨' }),
        mentions: unique
      }).catch(() => {});
      return { triggered: true, removed };
    } catch (error) {
      logger?.warn?.({ err: error, groupJid }, 'Falha ao executar o anti-raid');
      return { triggered: true, removed };
    }
  };
}
