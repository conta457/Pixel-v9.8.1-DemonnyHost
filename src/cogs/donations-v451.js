import { randomBytes } from 'node:crypto';
import { canonicalJid, uniqueIdentityJids } from '../lib/permissions.js';
import { digitsFromJid, displayTag } from '../lib/message.js';
import { setVipContract, formatVipExpiration } from '../lib/vip-subscriptions.js';

const DEFAULT_GOAL_CENTS = 500;
const MAX_DONATION_CENTS = 500_000;

function ensureDonations(global = {}) {
  global.donationsV451 ||= {};
  const data = global.donationsV451;
  data.version = 1;
  data.enabled = data.enabled === true;
  data.vipGoalCents = Math.max(100, Math.floor(Number(data.vipGoalCents) || DEFAULT_GOAL_CENTS));
  data.pending = data.pending && typeof data.pending === 'object' ? data.pending : {};
  data.balances = data.balances && typeof data.balances === 'object' ? data.balances : {};
  data.history = Array.isArray(data.history) ? data.history : [];
  return data;
}

function parseMoney(value) {
  const raw = String(value || '').trim().replace(/^r\$\s*/i, '').replace(/\s+/g, '');
  if (!raw) return 0;
  let normalized = raw;
  if (raw.includes(',') && raw.includes('.')) normalized = raw.replace(/\./g, '').replace(',', '.');
  else if (raw.includes(',')) normalized = raw.replace(',', '.');
  const number = Number(normalized);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(MAX_DONATION_CENTS, Math.round(number * 100));
}

function money(cents) {
  return (Math.max(0, Number(cents) || 0) / 100).toLocaleString('pt-BR', {
    style: 'currency', currency: 'BRL'
  });
}

function preferredJid(values = []) {
  const aliases = uniqueIdentityJids(values);
  return aliases.find((jid) => jid.endsWith('@s.whatsapp.net')) || aliases[0] || '';
}

function donorKey(values = []) {
  const jid = preferredJid(values);
  const phone = jid.endsWith('@s.whatsapp.net') ? digitsFromJid(jid) : '';
  return phone ? `phone:${phone}` : canonicalJid(jid);
}

function requestId() {
  return `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`.toUpperCase();
}

function ownerJids(config) {
  return [...new Set((config.owners || [])
    .map((value) => String(value).replace(/\D/g, ''))
    .filter(Boolean)
    .map((phone) => `${phone}@s.whatsapp.net`))];
}

async function sendOwnerRequest(ctx, request) {
  const owners = ownerJids(ctx.config);
  if (!owners.length) throw new Error('Nenhum número de dono está configurado.');
  const prefix = ctx.config.prefix;
  const text = [
    '╭━━⪩ 🌸 *NOVA DOAÇÃO* ⪨━━',
    '',
    `▢ • 👤 Pessoa: ${displayTag(request.jid)}`,
    `▢ • 💵 Valor informado: *${money(request.amountCents)}*`,
    `▢ • 🧾 Código: *${request.id}*`,
    `▢ • 💬 Origem: *${request.sourceChat.endsWith('@g.us') ? 'grupo' : 'privado'}*`,
    '',
    '▢ • Aceite somente depois de confirmar que o pagamento foi realmente recebido.',
    `▢ • Fallback: *${prefix}aceitardoacao ${request.id}* ou *${prefix}recusardoacao ${request.id}*`,
    '',
    '╰━━─「🎀」─━━'
  ].join('\n');

  const content = {
    text,
    footer: 'Aiko V8 • validação de doação',
    buttons: [
      { buttonId: `${prefix}aceitardoacao ${request.id}`, buttonText: { displayText: 'Aceitar' }, type: 1 },
      { buttonId: `${prefix}recusardoacao ${request.id}`, buttonText: { displayText: '[ERRO] Recusar' }, type: 1 }
    ],
    headerType: 1
  };

  let delivered = 0;
  for (const owner of owners) {
    try {
      await ctx.sock.sendMessage(owner, content);
      delivered += 1;
    } catch {
      await ctx.sock.sendMessage(owner, { text }).then(() => { delivered += 1; }).catch(() => {});
    }
  }
  if (!delivered) throw new Error('Não consegui enviar a solicitação ao privado do dono.');
}

function statusCard(data, entry, jid) {
  const approved = Math.max(0, Number(entry?.approvedCents) || 0);
  const remaining = Math.max(0, data.vipGoalCents - approved);
  return [
    '╭━━⪩ 🌸 *DOAÇÕES* ⪨━━',
    '',
    `▢ • 👤 Pessoa: ${displayTag(jid)}`,
    `▢ • 💵 Total aprovado acumulado: *${money(approved)}*`,
    `▢ • 💎 Meta para 30 dias de VIP: *${money(data.vipGoalCents)}*`,
    `▢ • 🌷 Falta para o próximo VIP: *${money(remaining)}*`,
    '',
    '╰━━─「🎀」─━━'
  ].join('\n');
}

async function decideDonation(ctx, accepted) {
  const id = String(ctx.args?.[0] || '').trim().toUpperCase();
  if (!id) throw new Error(`Informe o código. Exemplo: ${ctx.config.prefix}${accepted ? 'aceitardoacao' : 'recusardoacao'} ABC123.`);
  let outcome = null;
  await ctx.store.update((state) => {
    state.global ||= {};
    const data = ensureDonations(state.global);
    const request = data.pending[id];
    if (!request) return;
    if (request.status && request.status !== 'pending') return;
    const now = new Date().toISOString();
    delete data.pending[id];

    if (!accepted) {
      const reason = ctx.args.slice(1).join(' ').trim() || 'valor não confirmado';
      data.history.push({ ...request, status: 'rejected', decidedAt: now, decidedBy: ctx.sender, reason });
      data.history = data.history.slice(-500);
      outcome = { request, accepted: false, reason };
      return;
    }

    const balance = data.balances[request.donorKey] || {
      jid: request.jid,
      aliases: request.aliases,
      approvedCents: 0,
      totalAcceptedCents: 0,
      vipMonthsGranted: 0
    };
    balance.jid = request.jid;
    balance.aliases = uniqueIdentityJids([balance.aliases || [], request.aliases || [], request.jid]);
    balance.approvedCents = Math.max(0, Number(balance.approvedCents) || 0) + request.amountCents;
    balance.totalAcceptedCents = Math.max(0, Number(balance.totalAcceptedCents) || 0) + request.amountCents;
    const months = Math.floor(balance.approvedCents / data.vipGoalCents);
    balance.approvedCents %= data.vipGoalCents;
    balance.vipMonthsGranted = Math.max(0, Number(balance.vipMonthsGranted) || 0) + months;
    balance.updatedAt = now;
    data.balances[request.donorKey] = balance;

    let contract = null;
    if (months > 0) {
      contract = setVipContract(state.global, balance.aliases, {
        days: months * 30,
        lifetime: false,
        renew: true,
        addedBy: `doacao:${ctx.sender}`,
        displayName: request.displayName || ''
      });
    }
    data.history.push({ ...request, status: 'accepted', decidedAt: now, decidedBy: ctx.sender, vipMonths: months });
    data.history = data.history.slice(-500);
    outcome = { request, accepted: true, months, balance, contract, goalCents: data.vipGoalCents };
  });

  if (!outcome) throw new Error('Doação não encontrada, já avaliada ou expirada.');
  if (!outcome.accepted) {
    await ctx.sock.sendMessage(outcome.request.jid, {
      text: `🫧 Sua doação de *${money(outcome.request.amountCents)}* foi recusada pelo dono. Motivo: *${outcome.reason}*.`
    }).catch(() => {});
    return ctx.reply(`[ERRO] Doação *${id}* recusada.`);
  }

  const lines = [
    `Doação de *${money(outcome.request.amountCents)}* confirmada pelo dono.`,
    `🌷 Saldo acumulado para o próximo VIP: *${money(outcome.balance.approvedCents)}*.`
  ];
  if (outcome.months > 0) {
    lines.push(`💎 Você recebeu *${outcome.months * 30} dias de VIP*.`);
    lines.push(`🎀 Vencimento atual: *${formatVipExpiration(outcome.contract, ctx.config.timezone)}*.`);
  } else {
    lines.push(`💎 Meta do VIP: *${money(outcome.goalCents)}*.`);
  }
  await ctx.sock.sendMessage(outcome.request.jid, { text: lines.join('\n') }).catch(() => {});
  await ctx.reply(`Doação *${id}* aceita.${outcome.months ? ` Foram liberados ${outcome.months * 30} dias de VIP.` : ''}`);
}

export default async function setup({ registry }) {
  registry.register({
    name: 'doacao', aliases: ['mododoacao'], category: 'dono', ownerOnly: true, loadingHint: false,
    usage: '<on|off|status>', description: 'Ativa ou desativa o sistema de doações validadas pelo dono.',
    execute: async (ctx) => {
      const action = String(ctx.args?.[0] || 'status').toLocaleLowerCase('pt-BR');
      let snapshot;
      await ctx.store.update((state) => {
        state.global ||= {};
        const data = ensureDonations(state.global);
        if (['on', 'ativar', 'ligar'].includes(action)) data.enabled = true;
        if (['off', 'desativar', 'desligar'].includes(action)) data.enabled = false;
        snapshot = { enabled: data.enabled, goal: data.vipGoalCents, pending: Object.keys(data.pending).length };
      });
      await ctx.reply(`💝 Doações: *${snapshot.enabled ? 'ON' : 'OFF'}*\nMeta VIP: *${money(snapshot.goal)}*\nPendentes: *${snapshot.pending}*`);
    }
  });

  registry.register({
    name: 'metadoacao', aliases: ['valordovip'], category: 'dono', ownerOnly: true, loadingHint: false,
    usage: '<valor>', description: 'Define quanto em doações aprovadas libera 30 dias de VIP.',
    execute: async (ctx) => {
      const cents = parseMoney(ctx.argText);
      if (cents < 100) throw new Error('A meta mínima é R$ 1,00.');
      await ctx.store.update((state) => {
        state.global ||= {};
        ensureDonations(state.global).vipGoalCents = cents;
      });
      await ctx.reply(`💎 A meta para 30 dias de VIP agora é *${money(cents)}*.`);
    }
  });

  registry.register({
    name: 'doar', aliases: ['donate'], category: 'vip', loadingHint: false,
    usage: '<valor>', description: 'Envia uma doação para validação no privado do dono.',
    execute: async (ctx) => {
      const cents = parseMoney(ctx.argText);
      if (!cents) throw new Error(`Use ${ctx.config.prefix}doar 2,50.`);
      const aliases = uniqueIdentityJids([ctx.senderAliases || [], ctx.sender]);
      const jid = preferredJid(aliases);
      if (!jid) throw new Error('Não consegui identificar seu número para registrar a doação.');
      const key = donorKey(aliases);
      let request;
      await ctx.store.update((state) => {
        state.global ||= {};
        const data = ensureDonations(state.global);
        if (!data.enabled) return;
        const existing = Object.values(data.pending).find((item) => item.donorKey === key && item.status === 'pending');
        if (existing) { request = { duplicate: existing }; return; }
        const id = requestId();
        request = {
          id,
          status: 'pending',
          donorKey: key,
          jid,
          aliases,
          displayName: ctx.aiSenderName || ctx.message?.pushName || '',
          amountCents: cents,
          sourceChat: ctx.chat,
          sourceMessageId: ctx.message?.key?.id || '',
          createdAt: new Date().toISOString()
        };
        data.pending[id] = request;
      });
      const data = ensureDonations(ctx.store.snapshot().global || {});
      if (!data.enabled) throw new Error('O modo de doação está desativado no momento.');
      if (request?.duplicate) throw new Error(`Você já possui a doação *${request.duplicate.id}* aguardando análise.`);
      await sendOwnerRequest(ctx, request);
      await ctx.reply(`💝 Doação de *${money(cents)}* enviada ao dono para validação. Código: *${request.id}*.`);
    }
  });

  registry.register({
    name: 'doacaostatus', aliases: ['minhasdoacoes'], category: 'vip', loadingHint: false,
    description: 'Mostra o valor aprovado acumulado para o próximo VIP.',
    execute: async (ctx) => {
      const aliases = uniqueIdentityJids([ctx.senderAliases || [], ctx.sender]);
      const key = donorKey(aliases);
      const data = ensureDonations(ctx.store.snapshot().global || {});
      const entry = data.balances[key] || null;
      await ctx.send({ text: statusCard(data, entry, preferredJid(aliases)), mentions: [preferredJid(aliases)] });
    }
  });

  registry.register({
    name: 'aceitardoacao', aliases: ['aprovar-doacao', 'aprovar_doacao'], category: 'dono', ownerOnly: true,
    privateOnly: true, loadingHint: false, description: 'Confirma que a doação foi realmente recebida.',
    execute: (ctx) => decideDonation(ctx, true)
  });

  registry.register({
    name: 'recusardoacao', aliases: ['negar-doacao'], category: 'dono', ownerOnly: true,
    privateOnly: true, loadingHint: false, description: 'Recusa uma doação não confirmada ou falsa.',
    execute: (ctx) => decideDonation(ctx, false)
  });

  registry.register({
    name: 'listardoacoes', aliases: ['doacoespendentes'], category: 'dono', ownerOnly: true, loadingHint: false,
    description: 'Lista doações pendentes de validação.',
    execute: async (ctx) => {
      const data = ensureDonations(ctx.store.snapshot().global || {});
      const rows = Object.values(data.pending).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      await ctx.send({
        text: [
          `╭━━⪩ 🌸 *DOAÇÕES PENDENTES (${rows.length})* ⪨━━`,
          '',
          ...(rows.length ? rows.map((item) => `▢ • *${item.id}* — ${displayTag(item.jid)} — *${money(item.amountCents)}*`) : ['▢ • Nenhuma doação pendente.']),
          '',
          '╰━━─「🎀」─━━'
        ].join('\n'),
        mentions: rows.map((item) => item.jid)
      });
    }
  });
}

export { parseMoney, money, ensureDonations };
