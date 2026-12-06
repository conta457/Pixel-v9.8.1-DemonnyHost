import { automaticStatusSettings, publishAutomaticStatus } from '../lib/whatsapp-status.js';

export default async function setup({ registry }) {
  registry.register({
    name: 'statusauto',
    aliases: ['autostatus', 'statuswhatsapp'],
    category: 'dono',
    ownerOnly: true,
    privateOnly: true,
    usage: '[status|on|off|agora|intervalo horas|texto mensagem]',
    description: 'Controla o Status automático do WhatsApp da Aiko.',
    execute: async (ctx) => {
      const action = String(ctx.args[0] || 'status').toLocaleLowerCase('pt-BR');
      if (['on', 'ligar', 'ativar'].includes(action) || ['off', 'desligar', 'desativar'].includes(action)) {
        const enabled = ['on', 'ligar', 'ativar'].includes(action);
        await ctx.store.update((state) => {
          state.global ||= {};
          state.global.whatsappStatusAuto ||= {};
          state.global.whatsappStatusAuto.enabled = enabled;
        });
        return ctx.reply(`Status automático: *${enabled ? 'ON' : 'OFF'}*.`);
      }
      if (['intervalo', 'horas'].includes(action)) {
        const hours = Number(ctx.args[1]);
        if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new Error('Informe um intervalo de 1 a 168 horas.');
        await ctx.store.update((state) => {
          state.global ||= {};
          state.global.whatsappStatusAuto ||= {};
          state.global.whatsappStatusAuto.intervalHours = hours;
        });
        return ctx.reply(`Intervalo do Status: *${hours} hora(s)*.`);
      }
      if (['texto', 'mensagem'].includes(action)) {
        const text = ctx.args.slice(1).join(' ').trim();
        if (!text) throw new Error(`Use ${ctx.config.prefix}statusauto texto sua mensagem.`);
        await ctx.store.update((state) => {
          state.global ||= {};
          state.global.whatsappStatusAuto ||= {};
          state.global.whatsappStatusAuto.text = text.slice(0, 700);
        });
        return ctx.reply('Texto automático do Status atualizado.');
      }
      if (['agora', 'postar', 'enviar'].includes(action)) {
        const result = await publishAutomaticStatus(ctx.sock, {
          config: ctx.config,
          store: ctx.store,
          registry: ctx.registry,
          force: true
        });
        return ctx.reply(result.sent ? `Status publicado para ${result.recipients} contato(s).` : 'Não consegui encontrar destinatários para o Status.');
      }
      const settings = automaticStatusSettings(ctx.store);
      await ctx.reply([
        '🌸 *STATUS AUTOMÁTICO*',
        `Estado: *${settings.enabled ? 'ON' : 'OFF'}*`,
        `Intervalo: *${settings.intervalHours} hora(s)*`,
        `Última publicação: *${settings.lastPublishedAt ? new Date(settings.lastPublishedAt).toLocaleString('pt-BR', { timeZone: ctx.config.timezone }) : 'ainda não publicada'}*`,
        `Texto personalizado: *${settings.text ? 'sim' : 'não'}*`,
        '',
        `${ctx.config.prefix}statusauto agora`,
        `${ctx.config.prefix}statusauto on`,
        `${ctx.config.prefix}statusauto intervalo 24`
      ].join('\n'));
    }
  });
}
