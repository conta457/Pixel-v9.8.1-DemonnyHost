import { displayTag, digitsFromJid } from '../lib/message.js';
import { isAdmin, sameUser } from '../lib/permissions.js';
import { sakuraText } from '../lib/sakura-style.js';
import { createAntiRaidGuard } from '../lib/group-protection.js';
import { isContractActive } from '../services/contracts.js';

function renderMany(template, participants, groupName) {
  const tags = participants.map(displayTag).join(', ');
  return String(template)
    .replaceAll('@user', tags)
    .replaceAll('{group}', groupName || 'grupo');
}

function participantIds(value) {
  if (!value) return [];
  if (typeof value === 'string') return [value];
  return [value.id, value.phoneNumber, value.lid, value.jid, value.pn].filter(Boolean);
}

function findPhoneJid(...values) {
  return values.flatMap(participantIds).find((jid) => String(jid).endsWith('@s.whatsapp.net')) || null;
}

function matchesBot(rawIds, sock) {
  return rawIds.some((rawId) =>
    [sock.user?.id, sock.user?.lid].filter(Boolean)
      .some((botId) => sameUser(rawId, botId) || rawId === botId)
  );
}

function appendMenuHelp(text, prefix) {
  const value = String(text || '').trim();
  if (/\b(?:menu|ajuda)\b/i.test(value)) return value;
  return `${value}\n\n🌸 Para conhecer a Aiko, use *${prefix}menu* ou o atalho *${prefix}m*.`;
}

function botArrivalText(config, groupName) {
  const prefix = config.prefix || '!';
  return [
    `🌸 *${config.name || 'Aiko V8'} chegou ao ${groupName || 'grupo'}!*`,
    '',
    `• Veja os comandos: *${prefix}menu* ou *${prefix}m*`,
    `• Ajuda de um comando: *${prefix}aj comando*`,
    `• Status do bot: *${prefix}bot*`,
    `• Fale comigo: *${prefix}aiko sua pergunta*`,
    `• Administradores: usem *${prefix}menu adm* para moderação.`,
    '',
    '🎀 Este grupo fica pausado até o dono ativar o contrato. Depois disso, os comandos ficam disponíveis normalmente.'
  ].join('\n');
}

export function groupAuditNotice(update, rows, previousMetadata) {
  const action = update?.action;
  if (!['promote', 'demote', 'remove'].includes(action)) return null;
  const author = findPhoneJid(update.authorPn, update.author) ||
    (typeof update.author === 'string' ? update.author : participantIds(update.author)[0]);
  const targets = rows.filter((row) => {
    if (!row.participant) return false;
    if (action === 'remove') {
      const prior = previousMetadata?.participants?.find((entry) =>
        participantIds(entry).some((id) => row.rawIds.some((raw) => sameUser(raw, id))));
      // Saídas voluntárias não são ações de moderação, nem há motivo para
      // insinuar que alguém foi removido se não conseguimos verificar.
      return Boolean(author && !row.rawIds.some((id) => sameUser(id, author)) && prior?.admin);
    }
    return true;
  });
  if (!targets.length) return null;
  const affected = targets.map((row) => row.phoneJid || row.participant);
  const actor = author && !targets.some((row) => row.rawIds.some((id) => sameUser(id, author)))
    ? author : null;
  const label = action === 'promote' ? '🔼 Promoção a administrador'
    : action === 'demote' ? '🔽 Rebaixamento de administrador'
      : '🚫 Administrador removido do grupo';
  return {
    text: `🛡️ *AUDITORIA DO GRUPO*\n${label}\nPessoa(s): ${affected.map(displayTag).join(', ')}\nResponsável: ${actor ? displayTag(actor) : 'não identificado pelo WhatsApp'}`,
    mentions: [...affected, ...(actor ? [actor] : [])],
    affected,
    actor
  };
}

/**
 * Mudanças de participantes são tratadas em lote. Assim, quando várias pessoas
 * entram ou saem juntas, a Aiko envia somente uma mensagem com todas marcadas.
 */
export function createGroupParticipantsHandler({ config, store, logger, metadataCache }) {
  const antiRaidGuard = createAntiRaidGuard({ config, store, logger });

  async function handleGroupParticipants(sock, update) {
    const groupJid = update?.id;
    if (!groupJid || !Array.isArray(update.participants) || !update.participants.length) return;

    const previousMetadata = metadataCache.getStale?.(groupJid);
    metadataCache.delete(groupJid);
    let metadata;
    try {
      metadata = await sock.groupMetadata(groupJid);
      metadataCache.set(groupJid, metadata);
    } catch (error) {
      logger.warn({ err: error, groupJid }, 'Não foi possível obter metadados após mudança de participantes');
      return;
    }

    const groupState = store.getGroup(groupJid);
    const botIsAdmin = isAdmin(metadata, sock.user?.id) || isAdmin(metadata, sock.user?.lid);
    const normalized = update.participants.map((rawParticipant) => {
      const rawIds = participantIds(rawParticipant);
      const entry = metadata.participants.find((candidate) =>
        participantIds(candidate).some((entryId) => rawIds.some((rawId) => sameUser(entryId, rawId)))
      );
      return {
        rawParticipant,
        rawIds,
        entry,
        participant: rawIds[0] || participantIds(entry)[0],
        phoneJid: findPhoneJid(rawParticipant, entry)
      };
    }).filter((row) => row.rawIds.length && row.participant);

    if (isContractActive(groupState) && groupState.auditGroupChanges !== false) {
      const notice = groupAuditNotice(update, normalized, previousMetadata);
      if (notice) {
        await sock.sendMessage(groupJid, { text: notice.text, mentions: notice.mentions })
          .catch((error) => logger?.warn?.({ err: error, groupJid }, 'Falha na auditoria do grupo'));
        const ownerNumber = String(config.creator?.number || '').replace(/\D/g, '');
        if (ownerNumber && notice.affected.some((jid) => sameUser(jid, ownerNumber))) {
          await sock.sendMessage(`${ownerNumber}@s.whatsapp.net`, {
            text: `${notice.text}\nGrupo: ${metadata.subject || groupJid}`,
            mentions: notice.mentions
          }).catch((error) => logger?.debug?.({ err: error }, 'Não foi possível avisar o criador no privado'));
        }
      }
    }

    if (update.action === 'add') {
      const botRows = normalized.filter((row) => matchesBot(row.rawIds, sock));
      if (botRows.length) {
        // O grupo entra pausado e sem mensagem automática. O dono precisa
        // ativar o contrato no próprio grupo antes de qualquer recurso operar.
        await store.updateGroup(groupJid, { contractRequired: true });
      }

      const currentGroupState = store.getGroup(groupJid);
      if (!isContractActive(currentGroupState)) return;

      const humans = normalized.filter((row) => !matchesBot(row.rawIds, sock));
      let raidResult = { triggered: false, removed: new Set() };
      if (botIsAdmin && humans.length) {
        raidResult = await antiRaidGuard({
          sock,
          groupJid,
          groupState,
          metadata,
          participants: humans.map((row) => row.participant)
        });
      }
      if (raidResult.triggered) return;

      const welcomed = [];
      for (const row of humans) {
        const identities = [...row.rawIds, ...participantIds(row.entry)];
        const blacklisted = groupState.blacklist?.some((jid) =>
          identities.some((candidate) => sameUser(jid, candidate))
        );
        const phone = digitsFromJid(row.phoneJid);
        // LID não é número de telefone; anti-fake só age quando o PN real existe.
        const fake = Boolean(groupState.antifake && row.phoneJid && phone && !phone.startsWith('55'));

        if ((blacklisted || fake) && botIsAdmin) {
          await sock.groupParticipantsUpdate(groupJid, [row.rawIds[0]], 'remove').catch(() => {});
          await sock.sendMessage(groupJid, {
            text: sakuraText(
              blacklisted ? '🚫 Entrada bloqueada pela lista negra.' : '🚫 Número estrangeiro removido pelo anti-fake.',
              { name: config.name }
            )
          }).catch(() => {});
          continue;
        }
        welcomed.push(row.participant);
      }

      if (groupState.welcome && welcomed.length) {
        const text = appendMenuHelp(
          renderMany(groupState.welcomeText || config.welcome, welcomed, metadata.subject),
          config.prefix || '!'
        );
        await sock.sendMessage(groupJid, {
          text: sakuraText(text, { name: config.name }),
          mentions: [...new Set(welcomed)]
        }).catch((error) => logger.warn({ err: error }, 'Falha ao enviar boas-vindas em lote'));
      }
      return;
    }

    if (!isContractActive(store.getGroup(groupJid))) return;

    if (update.action === 'remove' && groupState.welcome) {
      const removed = normalized
        .filter((row) => !matchesBot(row.rawIds, sock))
        .map((row) => row.participant);
      if (removed.length) {
        const text = renderMany(groupState.goodbyeText || config.goodbye, removed, metadata.subject);
        await sock.sendMessage(groupJid, {
          text: sakuraText(text, { name: config.name }),
          mentions: [...new Set(removed)]
        }).catch((error) => logger.warn({ err: error }, 'Falha ao enviar despedida em lote'));
      }
    }
  }

  handleGroupParticipants.handleJoinRequest = async (sock, update) => {
    const jid = update?.id;
    if (!jid || !isContractActive(store.getGroup(jid))) return;
    const groupState = store.getGroup(jid);
    if (groupState.entryRequestsNotify === false) return;
    const action = String(update.action || '').toLocaleLowerCase('pt-BR');
    const person = findPhoneJid(update.participantPn, update.participant) || update.participant;
    if (!person) return;
    const author = findPhoneJid(update.authorPn, update.author) || update.author || null;
    let description;
    if (['reject', 'rejected', 'remove', 'denied', 'recusado', 'cancel'].includes(action)) {
      description = '❌ Solicitação de entrada recusada/cancelada';
    } else if (['approve', 'approved', 'accept', 'aceito'].includes(action)) {
      description = '✅ Solicitação de entrada aprovada';
    } else if (['request', 'requested', 'add', 'create', 'pending'].includes(action)) {
      description = '📩 Nova solicitação para entrar no grupo';
    } else {
      logger?.debug?.({ action, jid }, 'Evento de entrada desconhecido');
      return;
    }
    const mentions = [person, ...(author && !sameUser(author, person) ? [author] : [])];
    await sock.sendMessage(jid, {
      text: `${description}\nPessoa: ${displayTag(person)}\nResponsável: ${author ? displayTag(author) : 'não informado'}\nAdministradores: usem ${config.prefix}pedidosentrada para revisar.`,
      mentions
    }).catch((error) => logger?.warn?.({ err: error, jid }, 'Falha ao notificar solicitação de entrada'));
  };

  return handleGroupParticipants;
}
