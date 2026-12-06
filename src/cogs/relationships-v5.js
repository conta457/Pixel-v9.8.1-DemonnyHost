import { canonicalJid, getTargetJids, sameUser } from '../lib/permissions.js';
import { displayTag } from '../lib/message.js';

function key(value) {
  return canonicalJid(value) || String(value || '');
}

function ensureRelations(group = {}) {
  const source = group.relationshipsV5 && typeof group.relationshipsV5 === 'object' ? group.relationshipsV5 : {};
  const data = structuredClone(source);
  data.users = data.users && typeof data.users === 'object' ? data.users : {};
  data.proposals = data.proposals && typeof data.proposals === 'object' ? data.proposals : {};
  return data;
}

function person(data, jid) {
  const id = key(jid);
  data.users[id] ||= { partner: '', status: '', parent: '', children: [] };
  data.users[id].children = Array.isArray(data.users[id].children) ? data.users[id].children : [];
  return data.users[id];
}

function proposalLabel(type) {
  return ({ namoro: 'pedido de namoro', noivado: 'pedido de noivado', casamento: 'pedido de casamento', adocao: 'pedido de adoção' })[type] || type;
}

function latestProposal(data, target, requested = '') {
  const proposals = Array.isArray(data.proposals[key(target)]) ? data.proposals[key(target)] : [];
  const filtered = requested ? proposals.filter((item) => item.type === requested) : proposals;
  return filtered.sort((a, b) => Number(new Date(b.at)) - Number(new Date(a.at)))[0] || null;
}

async function propose(ctx, type) {
  const target = getTargetJids(ctx)[0];
  if (!target) throw new Error('Marque ou responda à pessoa.');
  if (sameUser(target, ctx.sender)) throw new Error('Você não pode escolher a si mesmo.');
  let error = '';
  await ctx.store.update((state) => {
    state.groups[ctx.chat] ||= {};
    const data = ensureRelations(state.groups[ctx.chat]);
    const from = person(data, ctx.sender);
    const to = person(data, target);
    if (type === 'namoro' && (from.partner || to.partner)) error = 'Uma das pessoas já possui relacionamento.';
    if (type === 'noivado' && (!sameUser(from.partner, target) || from.status !== 'namoro')) error = 'Vocês precisam estar namorando antes do noivado.';
    if (type === 'casamento' && (!sameUser(from.partner, target) || from.status !== 'noivado')) error = 'Vocês precisam estar noivos antes do casamento.';
    if (type === 'adocao' && to.parent) error = 'Essa pessoa já foi adotada.';
    if (error) return;
    data.proposals[key(target)] ||= [];
    data.proposals[key(target)] = data.proposals[key(target)].filter((item) => item.type !== type && !sameUser(item.from, ctx.sender));
    data.proposals[key(target)].push({ from: key(ctx.sender), type, at: new Date().toISOString() });
    state.groups[ctx.chat].relationshipsV5 = data;
  });
  if (error) throw new Error(error);
  const text = [
    '╭━━⪩ 🌸 *RELACIONAMENTO* ⪨━━',
    '',
    `▢ • 💌 ${displayTag(ctx.sender)} enviou um *${proposalLabel(type)}* para ${displayTag(target)}.`,
    `▢ • 🎀 Para aceitar: *${ctx.config.prefix}aceitar ${type}*`,
    `▢ • 🫧 Para recusar: *${ctx.config.prefix}recusar ${type}*`,
    '',
    '╰━━─「🎀」─━━'
  ].join('\n');
  try {
    await ctx.sock.sendMessage(ctx.chat, {
      text,
      footer: 'Aiko V8 • relacionamento',
      buttons: [
        { buttonId: `${ctx.config.prefix}aceitar ${type}`, buttonText: { displayText: '💞 Aceitar' }, type: 1 },
        { buttonId: `${ctx.config.prefix}recusar ${type}`, buttonText: { displayText: '🫧 Recusar' }, type: 1 }
      ],
      headerType: 1,
      mentions: [ctx.sender, target]
    }, { quoted: ctx.message });
  } catch (error) {
    ctx.logger?.debug?.({ err: error, type }, 'Botões de relacionamento indisponíveis; usando fallback em texto');
    await ctx.send({ text, mentions: [ctx.sender, target] });
  }
}

export default async function setup({ registry }) {
  registry.register({ name: 'namorar', aliases: ['pedirnamoro'], category: 'relacionamentos', groupOnly: true, loadingHint: false, usage: '<@pessoa>', description: 'Envia um pedido de namoro.', execute: (ctx) => propose(ctx, 'namoro') });
  registry.register({ name: 'noivar', aliases: ['pedirnoivado'], category: 'relacionamentos', groupOnly: true, loadingHint: false, usage: '<@pessoa>', description: 'Pede em noivado a pessoa com quem você namora.', execute: (ctx) => propose(ctx, 'noivado') });
  registry.register({ name: 'casar', aliases: ['pedircasamento'], category: 'relacionamentos', groupOnly: true, loadingHint: false, usage: '<@pessoa>', description: 'Pede em casamento a pessoa com quem você está noivo(a).', execute: (ctx) => propose(ctx, 'casamento') });
  registry.register({ name: 'adotar', aliases: ['pediradocao'], category: 'relacionamentos', groupOnly: true, loadingHint: false, usage: '<@pessoa>', description: 'Envia um pedido de adoção.', execute: (ctx) => propose(ctx, 'adocao') });

  registry.register({
    name: 'aceitar', aliases: ['aceitarpedido'], category: 'relacionamentos', groupOnly: true, loadingHint: false, usage: '[namoro|noivado|casamento|adocao]',
    description: 'Aceita o pedido de relacionamento mais recente.',
    execute: async (ctx) => {
      const requested = String(ctx.args?.[0] || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR')
        .replace('adoção', 'adocao');
      let accepted = null;
      let error = '';
      await ctx.store.update((state) => {
        state.groups[ctx.chat] ||= {};
        const data = ensureRelations(state.groups[ctx.chat]);
        const proposal = latestProposal(data, ctx.sender, requested);
        if (!proposal) { error = 'Você não possui um pedido desse tipo.'; return; }
        const from = person(data, proposal.from);
        const to = person(data, ctx.sender);
        if (proposal.type === 'namoro') {
          if (from.partner || to.partner) { error = 'Uma das pessoas já possui relacionamento.'; return; }
          from.partner = key(ctx.sender); to.partner = key(proposal.from);
          from.status = 'namoro'; to.status = 'namoro';
        } else if (proposal.type === 'noivado') {
          if (!sameUser(from.partner, ctx.sender) || from.status !== 'namoro') { error = 'O namoro não está mais ativo.'; return; }
          from.status = 'noivado'; to.status = 'noivado';
        } else if (proposal.type === 'casamento') {
          if (!sameUser(from.partner, ctx.sender) || from.status !== 'noivado') { error = 'O noivado não está mais ativo.'; return; }
          from.status = 'casamento'; to.status = 'casamento';
        } else if (proposal.type === 'adocao') {
          if (to.parent) { error = 'Você já possui uma pessoa responsável.'; return; }
          to.parent = key(proposal.from);
          from.children = [...new Set([...(from.children || []), key(ctx.sender)])];
        }
        data.proposals[key(ctx.sender)] = (data.proposals[key(ctx.sender)] || []).filter((item) => item !== proposal);
        state.groups[ctx.chat].relationshipsV5 = data;
        accepted = proposal;
      });
      if (error) throw new Error(error);
      await ctx.send({
        text: `💞 ${displayTag(ctx.sender)} aceitou o *${proposalLabel(accepted.type)}* de ${displayTag(accepted.from)}!`,
        mentions: [ctx.sender, accepted.from]
      });
    }
  });

  registry.register({
    name: 'recusar', aliases: ['recusarpedido'], category: 'relacionamentos', groupOnly: true, loadingHint: false, usage: '[tipo]',
    description: 'Recusa o pedido de relacionamento mais recente.',
    execute: async (ctx) => {
      const requested = String(ctx.args?.[0] || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
      let removed = null;
      await ctx.store.update((state) => {
        const data = ensureRelations(state.groups[ctx.chat] || {});
        removed = latestProposal(data, ctx.sender, requested);
        if (!removed) return;
        data.proposals[key(ctx.sender)] = (data.proposals[key(ctx.sender)] || []).filter((item) => item !== removed);
        state.groups[ctx.chat] ||= {};
        state.groups[ctx.chat].relationshipsV5 = data;
      });
      if (!removed) throw new Error('Você não possui um pedido para recusar.');
      await ctx.send({ text: `🫧 ${displayTag(ctx.sender)} recusou o pedido de ${displayTag(removed.from)}.`, mentions: [ctx.sender, removed.from] });
    }
  });

  registry.register({
    name: 'terminar', aliases: ['separar', 'divorciar'], category: 'relacionamentos', groupOnly: true, loadingHint: false,
    description: 'Encerra namoro, noivado ou casamento.',
    execute: async (ctx) => {
      let partner = '';
      await ctx.store.update((state) => {
        state.groups[ctx.chat] ||= {};
        const data = ensureRelations(state.groups[ctx.chat]);
        const me = person(data, ctx.sender);
        partner = me.partner;
        if (!partner) return;
        const other = person(data, partner);
        me.partner = ''; me.status = '';
        if (sameUser(other.partner, ctx.sender)) { other.partner = ''; other.status = ''; }
        state.groups[ctx.chat].relationshipsV5 = data;
      });
      if (!partner) throw new Error('Você não possui relacionamento para terminar.');
      await ctx.send({ text: `💔 O relacionamento de ${displayTag(ctx.sender)} e ${displayTag(partner)} terminou.`, mentions: [ctx.sender, partner] });
    }
  });

  registry.register({
    name: 'desadotar', aliases: ['removerfilho'], category: 'relacionamentos', groupOnly: true, loadingHint: false, usage: '<@pessoa>',
    description: 'Encerra uma adoção.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      if (!target) throw new Error('Marque ou responda à pessoa adotada.');
      let ok = false;
      await ctx.store.update((state) => {
        state.groups[ctx.chat] ||= {};
        const data = ensureRelations(state.groups[ctx.chat]);
        const parent = person(data, ctx.sender);
        const child = person(data, target);
        if (!sameUser(child.parent, ctx.sender)) return;
        child.parent = '';
        parent.children = (parent.children || []).filter((jid) => !sameUser(jid, target));
        state.groups[ctx.chat].relationshipsV5 = data;
        ok = true;
      });
      if (!ok) throw new Error('Essa pessoa não está registrada como sua filha/seu filho.');
      await ctx.send({ text: `🫧 A adoção entre ${displayTag(ctx.sender)} e ${displayTag(target)} foi encerrada.`, mentions: [ctx.sender, target] });
    }
  });

  registry.register({
    name: 'relacionamento', aliases: ['familia', 'relstatus'], category: 'relacionamentos', groupOnly: true, loadingHint: false, usage: '[@pessoa]',
    description: 'Mostra namoro, casamento, responsável e pessoas adotadas.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0] || ctx.sender;
      const data = ensureRelations(ctx.store.getGroup(ctx.chat));
      const item = person(data, target);
      const children = item.children || [];
      await ctx.send({
        text: [
          '╭━━⪩ 🌸 *RELACIONAMENTOS* ⪨━━',
          '',
          `▢ • 👤 Pessoa: ${displayTag(target)}`,
          `▢ • 💞 Parceiro(a): ${item.partner ? displayTag(item.partner) : 'ninguém'}`,
          `▢ • 💍 Situação: *${item.status || 'solteiro(a)'}*`,
          `▢ • 🏡 Responsável: ${item.parent ? displayTag(item.parent) : 'ninguém'}`,
          `▢ • 🌷 Adotados: ${children.length ? children.map(displayTag).join(', ') : 'ninguém'}`,
          '',
          '╰━━─「🎀」─━━'
        ].join('\n'),
        mentions: [target, item.partner, item.parent, ...children].filter(Boolean)
      });
    }
  });
}
