import { digitsFromJid, displayTag } from '../lib/message.js';
import { canonicalJid, findParticipant, isAdmin, participantIds, uniqueIdentityJids } from '../lib/permissions.js';
import {
  activeVipContracts,
  findVipContract,
  formatVipExpiration,
  removeVipContract,
  setVipContract,
  vipContractActive
} from '../lib/vip-subscriptions.js';
import { contractStatus, formatContractDate } from '../services/contracts.js';

function targetFromCtx(ctx, { self = false } = {}) {
  if (ctx.mentionedJids?.length) return ctx.mentionedJids[0];
  if (ctx.quoted?.key?.participant) return ctx.quoted.key.participant;
  const raw = (ctx.args || []).find((part) => String(part).replace(/\D/g, '').length >= 8);
  if (raw) return `${String(raw).replace(/\D/g, '')}@s.whatsapp.net`;
  return self ? ctx.sender : '';
}

function targetAliases(ctx, target) {
  const participant = ctx.isGroup ? findParticipant(ctx.metadata, target) : null;
  return uniqueIdentityJids([target, participant ? participantIds(participant) : []]);
}

function vipPlan(args = []) {
  const normalized = args.map((value) => String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR'));
  if (normalized.some((value) => ['vitalicio', 'permanente', 'lifetime'].includes(value))) {
    return { lifetime: true, days: null, label: 'vitalício' };
  }
  const number = normalized.map((value) => Number.parseInt(value, 10)).find((value) => Number.isFinite(value) && value >= 1 && value <= 3650);
  const days = number || (normalized.includes('bimestral') ? 60 : 30);
  return { lifetime: false, days, label: `${days} dias` };
}

function uniqueRegisteredUsers(state = {}) {
  const seen = new Set();
  for (const jid of Object.keys(state.users || {})) {
    const phone = String(jid).endsWith('@s.whatsapp.net') ? digitsFromJid(jid) : '';
    seen.add(phone ? `phone:${phone}` : canonicalJid(jid));
  }
  return [...seen].filter(Boolean).length;
}

function uniqueGroupMembers(groups = {}) {
  const seen = new Set();
  for (const group of Object.values(groups)) {
    for (const participant of group?.participants || []) {
      const jid = participant.id || participant.phoneNumber || participant.jid || '';
      const phone = String(jid).endsWith('@s.whatsapp.net') ? digitsFromJid(jid) : '';
      const key = phone ? `phone:${phone}` : canonicalJid(jid);
      if (key) seen.add(key);
    }
  }
  return seen.size;
}

function splitText(header, rows, max = 3500) {
  const chunks = [];
  let current = header;
  for (const row of rows) {
    if (`${current}\n\n${row}`.length > max && current !== header) {
      chunks.push(current);
      current = header;
    }
    current += `${current === header ? '\n\n' : '\n\n'}${row}`;
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

async function groupLink(ctx, groupId, metadata) {
  const botJid = ctx.sock.user?.id || '';
  if (!isAdmin(metadata, botJid)) return 'indisponível — a Aiko não é administradora';
  try {
    const code = await ctx.sock.groupInviteCode(groupId);
    return code ? `https://chat.whatsapp.com/${code}` : 'indisponível';
  } catch {
    return 'indisponível — sem permissão para consultar';
  }
}

function rentedGroup(group = {}) {
  const status = contractStatus(group);
  const contract = status.contract;
  return Boolean(status.active && contract && !['vitalicio', 'vitalício'].includes(String(contract.tipo || '').toLocaleLowerCase('pt-BR')));
}

export default async function setup({ registry, services }) {
  registry.register({
    name: 'addvip', aliases: ['vipadd'], override: true,
    category: 'dono', ownerOnly: true, usage: '<@pessoa> [dias|mensal|vitalicio]',
    description: 'Ativa ou renova um VIP. O padrão é mensal, com 30 dias.',
    execute: async (ctx) => {
      const target = targetFromCtx(ctx);
      if (!target) throw new Error('Marque, responda ou informe o número da pessoa.');
      const aliases = targetAliases(ctx, target);
      const plan = vipPlan(ctx.args);
      let contract;
      await ctx.store.update((state) => {
        state.global ||= {};
        contract = setVipContract(state.global, aliases, {
          days: plan.days,
          lifetime: plan.lifetime,
          renew: true,
          addedBy: ctx.sender,
          displayName: ctx.message?.pushName || ''
        });
      });
      await ctx.send({
        text: [
          '╭━━⪩ 🌸 *VIP ATIVADO* ⪨━━',
          '',
          `▢ • 💎 Pessoa: ${displayTag(target)}`,
          `▢ • 🎀 Plano: *${plan.label}*`,
          `▢ • 🌸 Vencimento: *${formatVipExpiration(contract, ctx.config.timezone)}*`,
          '',
          '╰━━─「🎀」─━━'
        ].join('\n'),
        mentions: [target]
      });
    }
  });

  registry.register({
    name: 'renovarvip', aliases: ['viprenovar'], category: 'dono', ownerOnly: true,
    usage: '<@pessoa> [dias]', description: 'Renova o VIP somando dias ao vencimento atual.',
    execute: async (ctx) => {
      const target = targetFromCtx(ctx);
      if (!target) throw new Error('Marque, responda ou informe o número da pessoa.');
      const aliases = targetAliases(ctx, target);
      const plan = vipPlan(ctx.args);
      if (plan.lifetime) throw new Error(`Use ${ctx.config.prefix}vipvitalicio para um VIP permanente.`);
      let contract;
      await ctx.store.update((state) => {
        contract = setVipContract(state.global, aliases, {
          days: plan.days,
          lifetime: false,
          renew: true,
          addedBy: ctx.sender
        });
      });
      await ctx.send({
        text: `💎 VIP de ${displayTag(target)} renovado por *${plan.days} dias*.\nVencimento: *${formatVipExpiration(contract, ctx.config.timezone)}*`,
        mentions: [target]
      });
    }
  });

  registry.register({
    name: 'vipvitalicio', aliases: ['vipeterno'], category: 'dono', ownerOnly: true,
    usage: '<@pessoa>', description: 'Concede VIP sem vencimento.',
    execute: async (ctx) => {
      const target = targetFromCtx(ctx);
      if (!target) throw new Error('Marque, responda ou informe o número da pessoa.');
      const aliases = targetAliases(ctx, target);
      await ctx.store.update((state) => {
        setVipContract(state.global, aliases, { lifetime: true, renew: false, addedBy: ctx.sender });
      });
      await ctx.send({ text: `💎 ${displayTag(target)} agora possui VIP *vitalício*.`, mentions: [target] });
    }
  });

  registry.register({
    name: 'delvip', aliases: ['vipdel', 'removervip'], override: true,
    category: 'dono', ownerOnly: true, usage: '<@pessoa>', description: 'Remove o contrato VIP e todas as identidades vinculadas.',
    execute: async (ctx) => {
      const target = targetFromCtx(ctx);
      if (!target) throw new Error('Marque, responda ou informe o número da pessoa.');
      const aliases = targetAliases(ctx, target);
      let removed;
      await ctx.store.update((state) => { removed = removeVipContract(state.global, aliases); });
      await ctx.send({ text: removed ? `🫧 VIP removido de ${displayTag(target)}.` : 'Essa pessoa não possuía VIP cadastrado.', mentions: [target] });
    }
  });

  registry.register({
    name: 'checkvip', aliases: ['vipstatus', 'sou-vip', 'statusvip'], override: true,
    category: 'vip', description: 'Mostra o plano e o vencimento do VIP.',
    execute: async (ctx) => {
      const requested = targetFromCtx(ctx, { self: true });
      const target = ctx.isOwner ? requested : ctx.sender;
      const aliases = targetAliases(ctx, target);
      const contract = findVipContract(ctx.store.snapshot().global || {}, aliases);
      const active = vipContractActive(contract);
      await ctx.send({
        text: [
          '╭━━⪩ 🌸 *STATUS VIP* ⪨━━',
          '',
          `▢ • 💎 Pessoa: ${displayTag(target)}`,
          `▢ • 🎀 Status: *${ctx.isOwner && target === ctx.sender ? 'DONO — acesso total' : active ? 'ATIVO' : 'INATIVO'}*`,
          `▢ • 🌸 Vencimento: *${ctx.isOwner && target === ctx.sender ? 'não se aplica' : formatVipExpiration(contract, ctx.config.timezone)}*`,
          '',
          '╰━━─「🎀」─━━'
        ].join('\n'),
        mentions: [target]
      });
    }
  });

  registry.register({
    name: 'listvip', aliases: ['listavip'], override: true,
    category: 'dono', ownerOnly: true, description: 'Lista VIPs ativos, planos e vencimentos.',
    execute: async (ctx) => {
      const contracts = activeVipContracts(ctx.store.snapshot().global || {});
      if (!contracts.length) return ctx.reply('Nenhum VIP ativo.');
      const rows = contracts.map((contract, index) => {
        const jid = contract.jid || (contract.phone ? `${contract.phone}@s.whatsapp.net` : contract.aliases?.[0]);
        return `${index + 1}. ${displayTag(jid)} — *${contract.lifetime ? 'vitalício' : formatVipExpiration(contract, ctx.config.timezone)}*`;
      });
      await ctx.send({ text: `💎 *VIPs ativos: ${contracts.length}*\n\n${rows.join('\n')}`, mentions: contracts.map((item) => item.jid).filter(Boolean) });
    }
  });

  registry.register({
    name: 'listagrupos', aliases: ['gruposbot', 'painelgrupos'], category: 'dono', ownerOnly: true,
    description: 'Lista todos os grupos, contratos, membros, links, usuários registrados e VIPs.', heavy: true,
    execute: async (ctx) => {
      const progress = ctx.progress?.('Consultando grupos');
      await progress?.start('Buscando os grupos em que a Aiko está presente...');
      const groups = await ctx.sock.groupFetchAllParticipating();
      const entries = Object.entries(groups || {}).sort(([, a], [, b]) => String(a.subject || '').localeCompare(String(b.subject || ''), 'pt-BR'));
      const state = ctx.store.snapshot();
      const rows = [];
      let index = 0;
      for (const [groupId, metadata] of entries) {
        index += 1;
        await progress?.update(Math.min(90, Math.round((index / Math.max(1, entries.length)) * 90)), `Consultando ${metadata.subject || groupId}...`);
        const groupState = state.groups?.[groupId] || {};
        const status = contractStatus(groupState);
        const contract = status.contract;
        const link = await groupLink(ctx, groupId, metadata);
        rows.push([
          `*${index}. ${metadata.subject || 'Grupo sem nome'}*`,
          `• ID: ${groupId}`,
          `• Membros: ${metadata.participants?.length || 0}`,
          `• Contrato: ${contract ? `${status.active ? 'ativo' : 'vencido'} — ${contract.label || contract.tipo}` : 'não cadastrado'}`,
          `• Vencimento: ${contract?.venceEm ? formatContractDate(contract.venceEm, ctx.config.timezone) : contract ? 'nunca' : '—'}`,
          `• Link: ${link}`
        ].join('\n'));
      }
      const header = [
        '╭━━⪩ 🌸 *PAINEL DE GRUPOS* ⪨━━',
        '',
        `▢ • 🌸 Grupos: *${entries.length}*`,
        `▢ • 🎀 Usuários registrados: *${uniqueRegisteredUsers(state)}*`,
        `▢ • 🫧 Participantes únicos: *${uniqueGroupMembers(groups)}*`,
        `▢ • 💎 VIPs ativos: *${activeVipContracts(state.global || {}).length}*`,
        '',
        '╰━━─「🎀」─━━'
      ].join('\n');
      const chunks = splitText(header, rows);
      for (const chunk of chunks) await ctx.send({ text: chunk, sakuraStyle: false });
      await progress?.finish(`${entries.length} grupo(s) listados.`);
    }
  });

  registry.register({
    name: 'avisoreajuste', aliases: ['reajuste', 'reajustepreco'], category: 'dono', ownerOnly: true,
    usage: 'confirmar <mensagem>', description: 'Envia aviso de reajuste a grupos alugados, exceto vitalícios.', heavy: true,
    execute: async (ctx) => {
      if (String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR') !== 'confirmar') {
        throw new Error(`Use ${ctx.config.prefix}avisoreajuste confirmar <novo preço, data e detalhes>.`);
      }
      const message = ctx.args.slice(1).join(' ').trim();
      if (!message) throw new Error('Informe o texto do reajuste.');
      const groups = await ctx.sock.groupFetchAllParticipating().catch(() => ({}));
      const state = ctx.store.snapshot();
      const targets = Object.entries(state.groups || {})
        .filter(([groupId, group]) => groups[groupId] && rentedGroup(group))
        .map(([groupId]) => groupId);
      let sent = 0;
      let failed = 0;
      for (const groupId of targets) {
        try {
          await ctx.sock.sendMessage(groupId, {
            text: [
              '╭━━⪩ 🌸 *REAJUSTE DE PREÇOS* ⪨━━',
              '',
              `▢ • 🎀 ${message}`,
              '▢ • 🌸 O reajuste será aplicado na próxima renovação do contrato.',
              '▢ • 💎 Grupos vitalícios não recebem nem são afetados por este aviso.',
              '',
              '╰━━─「🎀」─━━'
            ].join('\n')
          });
          sent += 1;
        } catch {
          failed += 1;
        }
        await new Promise((resolve) => setTimeout(resolve, 180));
      }
      await ctx.store.update((draft) => {
        draft.global.priceAdjustmentHistory ||= [];
        draft.global.priceAdjustmentHistory.push({ at: new Date().toISOString(), by: ctx.sender, message, sent, failed });
        draft.global.priceAdjustmentHistory = draft.global.priceAdjustmentHistory.slice(-20);
      });
      await ctx.reply(`🌸 Aviso enviado para *${sent}* grupo(s) alugado(s). Falhas: *${failed}*. Vitalícios foram ignorados.`);
    }
  });

  registry.register({
    name: 'rodaravisos', aliases: ['testaravisos'], category: 'dono', ownerOnly: true,
    description: 'Executa agora a verificação de vencimentos que roda à meia-noite.',
    execute: async (ctx) => {
      const result = await services.subscriptionScheduler?.run?.();
      await ctx.reply(`🎀 Verificação concluída: grupos ${result?.groupWarnings || 0}, VIPs ${result?.vipWarnings || 0}, VIPs expirados ${result?.vipExpired || 0}.`);
    }
  });
}
