import { displayTag, digitsFromJid } from '../lib/message.js';
import { participantIds, sameUser, uniqueIdentityJids } from '../lib/permissions.js';

function parseNumbers(ctx) {
  const fromMentions = ctx.mentionedJids || [];
  const fromText = String(ctx.argText || '')
    .split(/[\s,;]+/)
    .map((value) => value.replace(/\D/g, ''))
    .filter((value) => value.length >= 10 && value.length <= 15)
    .map((number) => `${number}@s.whatsapp.net`);
  return uniqueIdentityJids([...fromMentions, ...fromText]);
}

function participantJids(metadata) {
  return (metadata?.participants || []).map((participant) => {
    const ids = participantIds(participant);
    return ids.find((jid) => jid.endsWith('@s.whatsapp.net')) || ids[0];
  }).filter(Boolean);
}

export default async function setup({ registry, services }) {
  registry.register({
    name: 'add', aliases: ['adicionar'], category: 'admin', groupOnly: true,
    adminOnly: true, botAdminOnly: true, usage: '<número(s)>',
    description: 'Adiciona poucas pessoas por vez, com validação, intervalo e limite diário.',
    execute: async (ctx) => {
      const requested = parseNumbers(ctx);
      if (!requested.length) throw new Error(`Use ${ctx.config.prefix}add 5581... (máximo seguro por comando).`);
      const existing = participantJids(ctx.metadata);
      const candidates = requested.filter((jid) => !existing.some((saved) => sameUser(saved, jid)));
      if (!candidates.length) throw new Error('Todas as pessoas informadas já estão no grupo.');
      services.safetyLimits.assertAddAllowed(ctx.chat, candidates.length);

      const progress = ctx.progress?.('Adicionando participantes');
      await progress?.start('Validando números no WhatsApp...');
      const added = [];
      const failed = [];
      for (let index = 0; index < candidates.length; index += 1) {
        const jid = candidates[index];
        const number = digitsFromJid(jid);
        try {
          const exists = await ctx.sock.onWhatsApp?.(number).catch(() => null);
          if (Array.isArray(exists) && exists.length === 0) throw new Error('número sem WhatsApp');
          await progress?.update(Math.round(((index + 0.3) / candidates.length) * 90), `Adicionando ${displayTag(jid)}...`, { force: true });
          const result = await ctx.sock.groupParticipantsUpdate(ctx.chat, [jid], 'add');
          const status = Number(result?.[0]?.status || 0);
          if (status && ![200, 201, 408].includes(status)) throw new Error(`status ${status}`);
          added.push(jid);
        } catch (error) {
          failed.push({ jid, reason: error.message });
        }
        if (index + 1 < candidates.length) await services.safetyLimits.waitBulkStep();
      }
      ctx.metadataCache.delete(ctx.chat);
      await progress?.finish(`${added.length} adicionado(s), ${failed.length} falha(s).`);
      await ctx.send({
        text: [
          `Adicionados: ${added.length ? added.map(displayTag).join(', ') : 'nenhum'}`,
          failed.length ? `[AVISO] Falhas: ${failed.map((row) => `${displayTag(row.jid)} (${row.reason})`).join(', ')}` : ''
        ].filter(Boolean).join('\n'),
        mentions: [...added, ...failed.map((row) => row.jid)]
      });
    }
  });

  registry.register({
    name: 'reviver', aliases: ['revivergrupo', 'chamarinativos'], category: 'admin', groupOnly: true,
    adminOnly: true, usage: '[mensagem]',
    description: 'Marca até 20 participantes inativos em uma única mensagem, com intervalo de segurança.',
    execute: async (ctx) => {
      const limit = Math.max(1, Math.min(30, Number(ctx.config.security?.reviver?.maxMentions) || 20));
      const stats = ctx.groupState?.memberStats || {};
      const now = Date.now();
      const botIds = [ctx.sock.user?.id, ctx.sock.user?.lid].filter(Boolean);
      const rows = (ctx.metadata?.participants || []).map((participant) => {
        const ids = participantIds(participant);
        const jid = ids.find((id) => id.endsWith('@s.whatsapp.net')) || ids[0];
        const matching = Object.entries(stats).filter(([saved]) => ids.some((id) => sameUser(saved, id)));
        const lastSeen = Math.max(0, ...matching.map(([, value]) => Date.parse(value?.lastSeenAt || '') || 0));
        const messages = matching.reduce((sum, [, value]) => sum + Number(value?.messages || 0), 0);
        return { jid, lastSeen, messages, admin: Boolean(participant.admin) };
      }).filter((row) => row.jid && !row.admin
        && !botIds.some((id) => sameUser(id, row.jid))
        && !ctx.senderAliases.some((id) => sameUser(id, row.jid)));

      rows.sort((a, b) => a.lastSeen - b.lastSeen || a.messages - b.messages);
      const selected = rows.slice(0, limit).map((row) => row.jid);
      if (!selected.length) throw new Error('Não encontrei participantes inativos para marcar.');
      services.safetyLimits.assertReviverAllowed(ctx.chat);
      const custom = String(ctx.argText || '').trim();
      await ctx.send({
        text: [
          '🌸 *HORA DE REVIVER O GRUPO!*',
          custom || 'Apareçam por aqui, docinhos. O grupo está com saudade de vocês.',
          '',
          selected.map(displayTag).join(' '),
          '',
          `_Seleção baseada na atividade registrada até ${new Date(now).toLocaleString('pt-BR', { timeZone: ctx.config.timezone })}._`
        ].join('\n'),
        mentions: selected
      });
    }
  });
}
