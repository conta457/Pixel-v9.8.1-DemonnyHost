import { onOff } from '../commands/helpers.js';

function assertManager(ctx) {
  if (ctx.isOwner) return;
  if (ctx.isGroup && ctx.isAdmin) return;
  throw new Error(ctx.isGroup ? 'Apenas administradores podem alterar esta configuração.' : 'Este comando é exclusivo do dono no privado.');
}

async function updateReaction(ctx, key, value, globalScope) {
  assertManager(ctx);
  if (globalScope) {
    if (!ctx.isOwner) throw new Error('Somente o dono pode alterar as respostas automáticas globais.');
    await ctx.store.update((state) => {
      state.global ||= {};
      state.global.automaticReactions ||= {};
      state.global.automaticReactions[key] = value;
    });
    return 'global';
  }
  if (!ctx.isGroup) throw new Error(`No privado, use ${ctx.config.prefix}${key === 'stickers' ? 'autofig' : 'autoaudio'} global on/off.`);
  await ctx.store.updateGroup(ctx.chat, { [key === 'stickers' ? 'autoReactionStickers' : 'autoReactionAudios']: value });
  return 'deste grupo';
}

function reactionStatus(ctx, key) {
  const global = ctx.store.snapshot().global?.automaticReactions || {};
  const globalValue = global[key] !== false;
  const groupValue = !ctx.isGroup || ctx.groupState?.[key === 'stickers' ? 'autoReactionStickers' : 'autoReactionAudios'] !== false;
  return { globalValue, groupValue, active: globalValue && groupValue };
}

async function reactionCommand(ctx, key) {
  assertManager(ctx);
  const args = [...ctx.args];
  const globalScope = String(args[0] || '').toLocaleLowerCase('pt-BR') === 'global';
  if (globalScope) args.shift();
  const value = onOff(args[0]);
  const label = key === 'stickers' ? 'figurinhas automáticas' : 'áudios automáticos';
  if (value == null) {
    const status = reactionStatus(ctx, key);
    return ctx.reply([
      `🎀 *${label.toLocaleUpperCase('pt-BR')}*`,
      `Global: *${status.globalValue ? 'ON' : 'OFF'}*`,
      ...(ctx.isGroup ? [`Neste grupo: *${status.groupValue ? 'ON' : 'OFF'}*`] : []),
      `Resultado: *${status.active ? 'ATIVO' : 'DESATIVADO'}*`,
      '',
      `${ctx.config.prefix}${key === 'stickers' ? 'autofig' : 'autoaudio'} on/off`,
      `${ctx.config.prefix}${key === 'stickers' ? 'autofig' : 'autoaudio'} global on/off — somente dono`
    ].join('\n'));
  }
  const scope = await updateReaction(ctx, key, value, globalScope);
  await ctx.reply(`${value ? '✅' : '❌'} ${label} ${value ? 'ativados' : 'desativados'} no escopo ${scope}.`);
}

export default async function setup({ registry }) {
  registry.register({
    name: 'listarfigurinhasauto', aliases: ['listarfigrespostas', 'listfigauto', 'figpalavras'],
    category: 'dono', ownerOnly: true, loadingHint: false,
    description: 'Lista as figurinhas cadastradas para respostas automáticas por palavra.',
    execute: async (ctx) => {
      const service = ctx.services?.customStickerTriggers;
      if (!service) throw new Error('O gerenciador de figurinhas automáticas não foi carregado.');
      const items = await service.list();
      const rows = items.map((item, index) => `▢ • ${index + 1}. *${item.trigger}*`);
      await ctx.reply([
        `╭━━⪩ 🌸 *FIGURINHAS DE AUTORRESPOSTA (${items.length})* ⪨━━`,
        '',
        ...(rows.length ? rows : ['▢ • Nenhuma figurinha personalizada cadastrada.']),
        '',
        `▢ • Edite respondendo a uma figurinha com *${ctx.config.prefix}figpalavra palavra*.`,
        '',
        '╰━━─「🎀」─━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'autofig', aliases: ['respostafig', 'autorespostafig'], category: 'configuração', loadingHint: false,
    description: 'Ativa ou desativa respostas automáticas de figurinha no grupo ou globalmente.',
    execute: (ctx) => reactionCommand(ctx, 'stickers')
  });

  registry.register({
    name: 'autoaudio', aliases: ['respostaaudio'], category: 'configuração', loadingHint: false,
    description: 'Ativa ou desativa respostas automáticas de áudio no grupo ou globalmente.',
    execute: (ctx) => reactionCommand(ctx, 'audios')
  });

  registry.register({
    name: 'autoreacoes', aliases: ['autorespostas'], category: 'configuração', loadingHint: false,
    description: 'Ativa ou desativa figurinhas e áudios automáticos juntos.',
    execute: async (ctx) => {
      assertManager(ctx);
      const args = [...ctx.args];
      const globalScope = String(args[0] || '').toLocaleLowerCase('pt-BR') === 'global';
      if (globalScope) args.shift();
      const value = onOff(args[0]);
      if (value == null) {
        const figures = reactionStatus(ctx, 'stickers');
        const audios = reactionStatus(ctx, 'audios');
        return ctx.reply(`🎀 Figurinhas: *${figures.active ? 'ON' : 'OFF'}*\n🎧 Áudios: *${audios.active ? 'ON' : 'OFF'}*`);
      }
      await updateReaction(ctx, 'stickers', value, globalScope);
      await updateReaction(ctx, 'audios', value, globalScope);
      await ctx.reply(`${value ? '✅' : '❌'} Respostas automáticas ${value ? 'ativadas' : 'desativadas'}.`);
    }
  });

  registry.register({
    name: 'corretor', aliases: ['autocorretor', 'corrigircomandos'], category: 'configuração', loadingHint: false,
    description: 'Controla a correção automática de erros simples em comandos.',
    execute: async (ctx) => {
      assertManager(ctx);
      const args = [...ctx.args];
      const globalScope = String(args[0] || '').toLocaleLowerCase('pt-BR') === 'global';
      if (globalScope) args.shift();
      const value = onOff(args[0]);
      if (value == null) {
        const globalEnabled = ctx.store.snapshot().global?.commandAutoCorrect !== false;
        const groupEnabled = !ctx.isGroup || ctx.groupState?.commandAutoCorrect !== false;
        return ctx.reply(`✏️ Corretor global: *${globalEnabled ? 'ON' : 'OFF'}*${ctx.isGroup ? `\nNeste grupo: *${groupEnabled ? 'ON' : 'OFF'}*` : ''}`);
      }
      if (globalScope) {
        if (!ctx.isOwner) throw new Error('Somente o dono pode alterar o corretor global.');
        await ctx.store.update((state) => { state.global.commandAutoCorrect = value; });
      } else {
        if (!ctx.isGroup) throw new Error(`Use ${ctx.config.prefix}corretor global on/off no privado.`);
        await ctx.store.updateGroup(ctx.chat, { commandAutoCorrect: value });
      }
      await ctx.reply(`✏️ Corretor automático *${value ? 'ativado' : 'desativado'}*.`);
    }
  });
}
