import { findParticipant, getTargetJids, participantIds, uniqueIdentityJids } from '../lib/permissions.js';
import { displayTag } from '../lib/message.js';
import {
  addOwnerToState,
  expandOwnerIdentityAliases,
  isConfiguredOwner,
  normalizeOwnerState,
  ownerDisplayJids,
  ownerRecordFor,
  removeOwnerFromState
} from '../lib/owner-identities.js';

function targetIdentities(ctx) {
  const primary = getTargetJids(ctx)[0];
  if (!primary) return [];
  const participant = ctx.metadata ? findParticipant(ctx.metadata, primary) : null;
  const global = ctx.store.snapshot().global || {};
  return uniqueIdentityJids([
    primary,
    participant ? participantIds(participant) : [],
    expandOwnerIdentityAliases(global, primary)
  ]);
}

async function normalizePersistedOwners(ctx) {
  let result = { ownerJids: [], ownerAliases: {} };
  await ctx.store.update((state) => {
    state.global ||= {};
    result = normalizeOwnerState(state.global);
    if (state.global.ownerPrimaryJid) {
      const record = ownerRecordFor(state.global, state.global.ownerPrimaryJid);
      state.global.ownerPrimaryJid = record?.primary || result.ownerJids[0] || '';
    } else {
      state.global.ownerPrimaryJid = result.ownerJids[0] || '';
    }
  });
  return result;
}

export default async function setup({ registry }) {
  registry.register({
    name: 'adddono', aliases: ['adicionardono', 'novodono'], category: 'dono', ownerOnly: true,
    usage: '<@pessoa, resposta ou número>', description: 'Adiciona um dono permanente sem duplicar PN, LID ou variações do número.',
    execute: async (ctx) => {
      const identities = targetIdentities(ctx);
      if (!identities.length) throw new Error('Marque, responda ou informe o número da pessoa que será dona.');

      if (isConfiguredOwner(ctx.config, identities)) {
        await normalizePersistedOwners(ctx);
        const primary = identities.find((jid) => jid.endsWith('@s.whatsapp.net')) || identities[0];
        await ctx.send({
          text: `🎀 ${displayTag(primary)} já é dono fixo da Aiko. Nenhum registro duplicado foi criado.`,
          mentions: [primary]
        });
        return;
      }

      let result;
      await ctx.store.update((state) => {
        state.global ||= {};
        result = addOwnerToState(state.global, identities);
        state.global.ownerPrimaryJid ||= result.primary;
      });

      await ctx.send({
        text: result.added
          ? `🌸 ${displayTag(result.primary)} agora é dono da Aiko.`
          : `🎀 ${displayTag(result.primary)} já estava cadastrado como dono. As identidades duplicadas foram unificadas.`,
        mentions: [result.primary]
      });
    }
  });

  registry.register({
    name: 'removerdono', aliases: ['deldono', 'tirardono'], category: 'dono', ownerOnly: true,
    usage: '<@pessoa, resposta ou número>', description: 'Remove um dono dinâmico e todas as identidades vinculadas.',
    execute: async (ctx) => {
      const targets = targetIdentities(ctx);
      if (!targets.length) throw new Error('Marque, responda ou informe o número do dono que será removido.');
      if (isConfiguredOwner(ctx.config, targets)) {
        throw new Error('Esse dono está fixo em config/bot.json e não pode ser removido por comando.');
      }

      let removed = 0;
      await ctx.store.update((state) => {
        state.global ||= {};
        removed = removeOwnerFromState(state.global, targets);
        if (!removed) return;
        const remaining = ownerDisplayJids(ctx.config, state.global);
        if (!remaining.length) throw new Error('Não é permitido remover o último dono da Aiko.');
        const primaryRecord = ownerRecordFor(state.global, state.global.ownerPrimaryJid);
        state.global.ownerPrimaryJid = primaryRecord?.primary || state.global.ownerJids?.[0] || '';
      });

      if (!removed) throw new Error('Essa pessoa não estava na lista dinâmica de donos.');
      await ctx.reply('🎀 Dono removido. PN, LID e aliases ligados foram apagados sem deixar duplicatas.');
    }
  });

  registry.register({
    name: 'listadonos', aliases: ['donos', 'listardonos'], category: 'dono', ownerOnly: true,
    description: 'Lista uma única entrada por dono e corrige duplicatas antigas automaticamente.',
    execute: async (ctx) => {
      await normalizePersistedOwners(ctx);
      const snapshot = ctx.store.snapshot();
      const all = ownerDisplayJids(ctx.config, snapshot.global || {});
      const fixedSet = new Set((ctx.config.owners || []).map((value) => String(value).replace(/\D/g, '')));
      const lines = all.map((jid, index) => {
        const digits = String(jid).split('@')[0].replace(/\D/g, '');
        const type = [...fixedSet].some((value) => value === digits) ? 'fixo' : 'dinâmico';
        return `${index + 1}. ${displayTag(jid)} — ${type}`;
      });
      await ctx.send({
        text: `🌸 *DONOS DA SAKURAJIMA*\n\n${lines.join('\n') || 'Nenhum dono configurado.'}`,
        mentions: all
      });
    }
  });
}
