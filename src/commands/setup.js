import { saveConfig } from '../config.js';
import { uniqueIdentityJids } from '../lib/permissions.js';
import { digitsFromJid, displayTag } from '../lib/message.js';
import { addOwnerToState, normalizeOwnerState, ownerRecordFor } from '../lib/owner-identities.js';

export function registerSetupCommands(registry) {
  registry.register({
    name: 'configurar',
    aliases: ['primeiraconfig', 'configurarbot'],
    category: 'configuração', ownerOnly: true,
    description: 'Confirma os identificadores do dono já escolhido na configuração inicial.',
    execute: async (ctx) => {
      if (!ctx.isOwner) throw new Error('Apenas o dono configurado pode confirmar a identidade do bot.');
      const identityJids = uniqueIdentityJids([
        ctx.senderAliases, ctx.sender, ctx.senderAlt,
        ctx.message?.key?.participant, ctx.message?.key?.participantAlt,
        ctx.message?.key?.remoteJidAlt
      ]);
      if (!identityJids.length) throw new Error('Não consegui identificar seu JID do WhatsApp.');

      let claimed = false;
      let record = null;
      await ctx.store.update((state) => {
        state.global ||= {};
        normalizeOwnerState(state.global);
        if (state.global.ownerConfiguredAt || state.global.ownerJids.length) {
          record = ownerRecordFor(state.global, identityJids);
          return;
        }
        const result = addOwnerToState(state.global, identityJids);
        record = result;
        state.global.ownerPrimaryJid = result.primary;
        state.global.ownerConfiguredAt = new Date().toISOString();
        state.global.ownerConfiguredByCommand = true;
        claimed = true;
      });

      if (!claimed) {
        if (record || ctx.isOwner) {
          return ctx.reply(`🎀 O dono já está configurado permanentemente como ${displayTag(record?.primary || ctx.sender)}.`);
        }
        throw new Error('A primeira configuração já foi concluída por outra pessoa. Apenas o dono salvo pode administrar o Pixel.');
      }

      const number = record?.primary?.endsWith('@s.whatsapp.net') ? digitsFromJid(record.primary) : '';
      if (number) {
        ctx.config.owners = [...new Set([...(ctx.config.owners || []), number])];
        saveConfig(ctx.config);
      }

      await ctx.reply([
        '🌸 *Primeira configuração concluída*',
        `Dono: ${displayTag(record.primary)}`,
        'PN e LID foram vinculados em um único cadastro.',
        'O dono possui acesso aos comandos de dono, administrador e VIP, inclusive no privado.'
      ].join('\n'));
    }
  });
}
