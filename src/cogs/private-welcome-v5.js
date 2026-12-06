import { getTargetJids } from '../lib/permissions.js';
import { markPrivateWelcome, privateWelcomeStats, resetPrivateWelcome } from '../lib/private-welcome.js';

function normalize(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
}

export default async function setup({ registry }) {
  registry.register({
    name: 'recepcaopv', aliases: ['boasvindaspv', 'welcomeprivado', 'pvwelcome'],
    category: 'dono', ownerOnly: true, loadingHint: false,
    description: 'Consulta ou redefine o registro persistente da recepção do privado.',
    usage: 'status | reset @pessoa | resetar todos confirmar',
    execute: async (ctx) => {
      const action = normalize(ctx.args[0] || 'status');
      if (['status', 'ver', 'info'].includes(action)) {
        const stats = privateWelcomeStats(ctx.store);
        return ctx.reply([
          '🎀 *RECEPÇÃO PERSISTENTE DO PV*', '',
          `Pessoas registradas: *${stats.people}*`,
          `Chaves de identidade: *${stats.records}*`,
          `Migração da V4: *${stats.migratedAt ? 'concluída' : 'pendente'}*`, '',
          'A apresentação é enviada somente uma vez por pessoa, mesmo após reiniciar.'
        ].join('\n'));
      }
      if (['resetar', 'limpar'].includes(action) && normalize(ctx.args[1]) === 'todos') {
        if (normalize(ctx.args[2]) !== 'confirmar') throw new Error(`Use ${ctx.config.prefix}recepcaopv resetar todos confirmar.`);
        const removed = await resetPrivateWelcome(ctx.store, [], { all: true });
        return ctx.reply(`🗑️ Registro limpo: *${removed}* chaves removidas.`);
      }
      if (['reset', 'remover', 'apagar'].includes(action)) {
        const targets = getTargetJids(ctx);
        if (!targets.length) throw new Error('Responda à mensagem da pessoa, marque-a ou informe o número.');
        const removed = await resetPrivateWelcome(ctx.store, targets);
        return ctx.reply(removed ? '🌸 A recepção dessa pessoa poderá ser enviada novamente.' : 'ℹ️ Essa pessoa ainda não estava registrada.');
      }
      if (['marcar', 'registrar'].includes(action)) {
        const targets = getTargetJids(ctx);
        if (!targets.length) throw new Error('Responda à mensagem da pessoa, marque-a ou informe o número.');
        await markPrivateWelcome(ctx.store, targets, { source: 'owner-command' });
        return ctx.reply('Pessoa marcada como já recepcionada no privado.');
      }
      throw new Error(`Use ${ctx.config.prefix}recepcaopv status, reset @pessoa ou resetar todos confirmar.`);
    }
  });
}
