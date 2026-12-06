import { createHash } from 'node:crypto';
import { displayTag } from '../lib/message.js';
import { canonicalJid, participantIds, sameUser, uniqueIdentityJids } from '../lib/permissions.js';

function primaryJid(participant) {
  const ids = uniqueIdentityJids(participantIds(participant));
  return ids.find((jid) => jid.endsWith('@s.whatsapp.net')) || ids[0] || '';
}

function groupMembers(ctx) {
  const botIds = uniqueIdentityJids([ctx.sock.user?.id, ctx.sock.user?.lid]);
  const rows = [];
  for (const participant of ctx.metadata?.participants || []) {
    const aliases = uniqueIdentityJids(participantIds(participant));
    const jid = primaryJid(participant);
    if (!jid || botIds.some((bot) => bot === jid || sameUser(bot, jid))) continue;
    if (rows.some((item) => item.aliases.some((saved) => aliases.some((id) => saved === id || sameUser(saved, id))))) continue;
    rows.push({ jid, aliases, participant });
  }
  return rows;
}

function stablePercent(chat, jid, trait) {
  const hash = createHash('sha256').update(`${chat}|${canonicalJid(jid)}|${trait}`).digest();
  return hash.readUInt32BE(0) % 101;
}

function statsFor(groupState, aliases) {
  let messages = 0;
  let commands = 0;
  let lastSeenAt = '';
  for (const [jid, stats] of Object.entries(groupState?.memberStats || {})) {
    if (!aliases.some((alias) => alias === jid || sameUser(alias, jid))) continue;
    messages += Number(stats?.messages || 0);
    commands += Number(stats?.commands || 0);
    if (Number(new Date(stats?.lastSeenAt || 0)) > Number(new Date(lastSeenAt || 0))) lastSeenAt = stats.lastSeenAt || lastSeenAt;
  }
  if (!messages) {
    for (const [jid, count] of Object.entries(groupState?.activity || {})) {
      if (aliases.some((alias) => alias === jid || sameUser(alias, jid))) messages += Number(count || 0);
    }
  }
  return { messages, commands, lastSeenAt };
}

function accountTotal(economy, aliases) {
  let value = 0;
  for (const [jid, account] of Object.entries(economy?.users || {})) {
    if (!aliases.some((alias) => alias === jid || sameUser(alias, jid))) continue;
    value += Math.max(0, Number(account?.wallet || 0)) + Math.max(0, Number(account?.bank || 0));
  }
  return Math.floor(value);
}

async function sendPercentRank(ctx, { title, trait, emoji }) {
  const rows = groupMembers(ctx)
    .map((member) => ({ ...member, value: stablePercent(ctx.chat, member.jid, trait) }))
    .sort((a, b) => b.value - a.value || a.jid.localeCompare(b.jid))
    .slice(0, 10);
  if (!rows.length) return ctx.reply('Ainda não há membros suficientes para montar esse ranking.');
  await ctx.send({
    text: [
      `╭━━⪩ 🌸 *${title}* ⪨━━`,
      '',
      ...rows.map((row, index) => `▢ • ${index + 1}. ${displayTag(row.jid)} — *${row.value}%* ${emoji}`),
      '',
      '╰━━─「🎀」─━━'
    ].join('\n'),
    mentions: rows.map((row) => row.jid)
  });
}

async function sendActivityRank(ctx, inactive = false) {
  const rows = groupMembers(ctx).map((member) => ({
    ...member,
    ...statsFor(ctx.groupState, member.aliases)
  })).sort((a, b) => {
    if (inactive) return a.messages - b.messages || Number(new Date(a.lastSeenAt || 0)) - Number(new Date(b.lastSeenAt || 0));
    return b.messages - a.messages || b.commands - a.commands;
  }).slice(0, 10);
  if (!rows.length) return ctx.reply('Ainda não há atividade registrada neste grupo.');
  await ctx.send({
    text: [
      `╭━━⪩ 🌸 *${inactive ? 'RANK DOS INATIVOS' : 'RANK DOS ATIVOS'}* ⪨━━`,
      '',
      ...rows.map((row, index) => `▢ • ${index + 1}. ${displayTag(row.jid)} — *${row.messages.toLocaleString('pt-BR')} mensagens*`),
      '',
      '╰━━─「🎀」─━━'
    ].join('\n'),
    mentions: rows.map((row) => row.jid)
  });
}

async function sendMoneyRank(ctx, poor = false) {
  const economy = ctx.groupState?.economyV5 || {};
  const currency = String(economy.currency || 'Pétalas');
  const rows = groupMembers(ctx).map((member) => ({
    ...member,
    value: accountTotal(economy, member.aliases)
  })).sort((a, b) => poor ? a.value - b.value : b.value - a.value).slice(0, 8);
  if (!rows.length) return ctx.reply('Ainda não há membros suficientes para montar esse ranking.');
  await ctx.send({
    text: [
      `╭━━⪩ 🌸 *${poor ? 'RANK DOS POBRES' : 'RANKING ₱'}* ⪨━━`,
      '',
      ...rows.map((row, index) => `▢ • ${index + 1}. ${displayTag(row.jid)} — *₱${row.value.toLocaleString('pt-BR')}*`),
      '',
      '╰━━─「🎀」─━━'
    ].join('\n'),
    mentions: rows.map((row) => row.jid),
    sakuraWidth: 60
  });
}

export default async function setup({ registry }) {
  const percentRanks = [
    { name: 'rankgay', aliases: ['topgay'], title: 'RANK GAY', trait: 'gay', emoji: '🏳️‍🌈' },
    { name: 'rankgado', aliases: ['topgado'], title: 'RANK GADO', trait: 'gado', emoji: '🐂' },
    { name: 'rankcorno', aliases: ['rankcornos', 'topcorno'], title: 'RANK DOS CORNOS', trait: 'corno', emoji: '🐂' },
    { name: 'rankmaislindos', aliases: ['ranklindos', 'ranklindo'], title: 'RANK DOS MAIS LINDOS', trait: 'lindo', emoji: '✨' },
    { name: 'rankfeios', aliases: ['rankfeio'], title: 'RANK DOS FEIOS', trait: 'feio', emoji: '👹' },
    { name: 'rankinteligente', aliases: ['rankinteligentes'], title: 'RANK DOS INTELIGENTES', trait: 'inteligente', emoji: '🧠' }
  ];

  for (const item of percentRanks) {
    registry.register({
      name: item.name,
      aliases: item.aliases,
      override: ['rankgay', 'rankgado', 'rankcorno'].includes(item.name),
      category: 'diversão',
      groupOnly: true,
      loadingHint: false,
      description: `Mostra ${item.title.toLocaleLowerCase('pt-BR')} com porcentagens estáveis por grupo.`,
      execute: (ctx) => sendPercentRank(ctx, item)
    });
  }

  registry.register({
    name: 'rankativo', aliases: ['rankativos', 'topativo'], override: true, category: 'diversão', groupOnly: true,
    loadingHint: false, description: 'Mostra quem mais conversa no grupo.', execute: (ctx) => sendActivityRank(ctx, false)
  });
  registry.register({
    name: 'rankinativo', aliases: ['rankinativos', 'topinativo'], override: true, category: 'diversão', groupOnly: true,
    loadingHint: false, description: 'Mostra quem menos conversa no grupo.', execute: (ctx) => sendActivityRank(ctx, true)
  });
  registry.register({
    name: 'rankdinheiro', aliases: ['rankpetalas', 'rankmoney'], category: 'economia', groupOnly: true,
    loadingHint: false, description: 'Mostra o ranking usando o nome atual da moeda do grupo.', execute: (ctx) => sendMoneyRank(ctx, false)
  });
  registry.register({
    name: 'rankpobres', aliases: ['rankpobre'], category: 'economia', groupOnly: true,
    loadingHint: false, description: 'Mostra os menores saldos da economia do grupo.', execute: (ctx) => sendMoneyRank(ctx, true)
  });
}
