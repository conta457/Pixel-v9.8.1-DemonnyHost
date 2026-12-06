import { onOff, requireText } from './helpers.js';
import { saveConfig } from '../config.js';
import { getText } from '../lib/message.js';
import { sendSakuraText, updateSakuraPresence } from '../lib/sakura-send.js';
import { formatResearchForChat } from '../lib/web-research.js';

export function registerAiCommands(registry) {

  registry.register({
    name: 'buscar',
    aliases: ['pesquisar', 'pesquisa', 'internet', 'web'],
    category: 'IA',
    usage: '<assunto>',
    description: 'Pesquisa informações atuais na internet sem usar API paga.',
    heavy: true,
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');
      const query = requireText(ctx, `Use ${ctx.config.prefix}buscar <assunto>.`);
      updateSakuraPresence(ctx.sock, 'composing', ctx.chat, ctx.logger);
      try {
        const result = await ctx.ai.research(query, { mode: 'web', limit: 5 });
        await ctx.reply(formatResearchForChat(result));
      } finally {
        updateSakuraPresence(ctx.sock, 'paused', ctx.chat, ctx.logger);
      }
    }
  });

  registry.register({
    name: 'noticias',
    aliases: ['notícia', 'noticia', 'manchetes'],
    category: 'IA',
    usage: '[assunto]',
    description: 'Busca notícias atuais em fontes públicas na internet.',
    heavy: true,
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');
      const topic = ctx.argText || 'Brasil';
      updateSakuraPresence(ctx.sock, 'composing', ctx.chat, ctx.logger);
      try {
        const result = await ctx.ai.research(topic, { mode: 'news', limit: 5 });
        await ctx.reply(formatResearchForChat(result));
      } finally {
        updateSakuraPresence(ctx.sock, 'paused', ctx.chat, ctx.logger);
      }
    }
  });

  registry.register({
    name: 'placar',
    aliases: ['placares', 'resultadojogo', 'jogoshoje'],
    category: 'IA',
    usage: '[time ou campeonato]',
    description: 'Consulta placares e jogos recentes sem chave de API.',
    heavy: true,
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');
      const query = ctx.argText || 'jogos de hoje no Brasil';
      updateSakuraPresence(ctx.sock, 'composing', ctx.chat, ctx.logger);
      try {
        const result = await ctx.ai.research(query, { mode: 'sports', limit: 6 });
        await ctx.reply(formatResearchForChat(result, { maxItems: 6 }));
      } finally {
        updateSakuraPresence(ctx.sock, 'paused', ctx.chat, ctx.logger);
      }
    }
  });

  registry.register({
    name: 'hora',
    aliases: ['horario', 'horário', 'quehoras'],
    category: 'IA',
    usage: '[cidade]',
    description: 'Mostra a data e a hora atual de uma cidade conhecida.',
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');
      const result = await ctx.ai.research(ctx.argText || ctx.config.timezone || 'Recife', { mode: 'time' });
      await ctx.reply(formatResearchForChat(result));
    }
  });

  registry.register({
    name: 'webcache',
    aliases: ['limparweb', 'limparpesquisa'],
    category: 'dono',
    ownerOnly: true,
    description: 'Limpa o cache de pesquisas atuais do Pixel.',
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');
      const count = ctx.ai.clearWebCache();
      await ctx.reply(`Cache de pesquisa limpo: ${count} resultado(s).`);
    }
  });

  registry.register({
    name: 'aiko',
    aliases: ['pixel', 'pixelia', 'sakura', 'mai', 'sakuraia', 'sakurajimaia'],
    category: 'IA',
    usage: '<mensagem>',
    description: 'Conversa naturalmente com o Pixel usando memória ampliada e pesquisa atual quando necessário.',
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');

      const input = requireText(ctx, `Use ${ctx.config.prefix}pixel sua mensagem.`);
      const quotedText = getText(ctx.quoted?.message || '');
      const senderName = ctx.aiSenderName
        || (ctx.message.key.fromMe ? (ctx.ai.ownerName || 'Drux') : '')
        || ctx.message.pushName
        || ctx.ai.getMemberName?.(ctx.chat, ctx.senderAliases)
        || 'Pessoa';

      updateSakuraPresence(ctx.sock, 'composing', ctx.chat, ctx.logger);

      try {
        const answer = await ctx.ai.respond({
          chatId: ctx.chat,
          text: input,
          quotedText,
          messageId: ctx.message.key.id,
          senderName,
          senderId: ctx.sender,
          senderAliases: ctx.senderAliases,
          quotedSenderName: ctx.quotedSenderName,
          quotedSenderId: ctx.quotedSenderId,
          quotedSenderAliases: ctx.quotedSenderAliases,
          isOwner: ctx.isOwner
        });

        await sendSakuraText({
          sock: ctx.sock,
          chat: ctx.chat,
          answer,
          ai: ctx.ai,
          cache: ctx.aiMessageCache,
          logger: ctx.logger,
          quotedMessage: ctx.message
        });
      } finally {
        updateSakuraPresence(ctx.sock, 'paused', ctx.chat, ctx.logger);
      }
    }
  });

  registry.register({
    name: 'iaauto',
    aliases: ['autoia', 'sakuraauto', 'autorespostaia'],
    category: 'IA',
    usage: '<on|off>',
    description: 'Liga ou desliga as respostas automáticas da IA.',
    execute: async (ctx) => {
      if (ctx.isGroup && !ctx.isAdmin && !ctx.isOwner) {
        throw new Error('Apenas administradores podem mudar a IA automática deste grupo.');
      }
      if (!ctx.isGroup && !ctx.isOwner) {
        throw new Error('Somente o dono pode mudar a IA automática global.');
      }

      const value = onOff(ctx.args[0]);
      const current = ctx.isGroup
        ? ctx.groupState.aiAutoResponse !== false
        : ctx.config.aiAutoResponse !== false;
      if (value === null) {
        const scope = ctx.isGroup ? 'deste grupo' : 'global';
        return ctx.reply(`🤖 Resposta automática da IA ${scope}: *${current ? 'ON' : 'OFF'}*
Use ${ctx.config.prefix}iaauto on/off.`);
      }

      if (ctx.isGroup) {
        await ctx.store.updateGroup(ctx.chat, { aiAutoResponse: value });
      } else {
        ctx.config.aiAutoResponse = value;
        saveConfig(ctx.config);
      }
      const scope = ctx.isGroup ? 'neste grupo' : 'global';
      await ctx.reply(`${value ? '✅' : '❌'} Resposta automática da IA ${scope}: *${value ? 'ON' : 'OFF'}*`);
    }
  });

  registry.register({
    name: 'sakuraconfig',
    aliases: ['sakura-config', 'personasakura'],
    category: 'dono',
    ownerOnly: true,
    usage: '<listar|adicionar texto|remover número|limpar>',
    description: 'Personaliza permanentemente o comportamento do Pixel.',
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');
      const action = (ctx.args[0] || 'listar').toLocaleLowerCase('pt-BR');

      if (action === 'listar') {
        const directives = ctx.ai.listDirectives();
        return ctx.reply(
          directives.length
            ? `🎀 *Diretivas do Pixel*\n${directives.map((item, index) => `${index + 1}. ${item}`).join('\n')}`
            : 'Ainda não há diretivas personalizadas.'
        );
      }

      if (['adicionar', 'add', 'nova'].includes(action)) {
        const value = ctx.args.slice(1).join(' ').trim();
        if (!value) throw new Error(`Use ${ctx.config.prefix}sakuraconfig adicionar <mudança>.`);
        await ctx.ai.addDirective(value);
        return ctx.reply('Diretiva salva. Vou manter essa mudança.');
      }

      if (['remover', 'del', 'apagar'].includes(action)) {
        const removed = await ctx.ai.removeDirective(ctx.args[1]);
        return ctx.reply(`Diretiva removida: ${removed}`);
      }

      if (['limpar', 'resetar', 'clear'].includes(action)) {
        await ctx.ai.clearDirectives();
        return ctx.reply('Todas as personalizações foram removidas.');
      }

      throw new Error(`Use ${ctx.config.prefix}sakuraconfig listar, adicionar, remover ou limpar.`);
    }
  });

  registry.register({
    name: 'sakuramembros',
    aliases: ['sakura-membros', 'iamembros'],
    category: 'dono',
    ownerOnly: true,
    description: 'Lista os membros que o Pixel mantém separados na memória.',
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');
      const members = ctx.ai.listMembers(ctx.chat);

      if (!members.length) {
        return ctx.reply('Ainda não há membros registrados na memória deste chat.');
      }

      const lines = members.slice(0, 40).map((member, index) => {
        const aliases = member.names
          .filter((name) => name !== member.name)
          .slice(-3);
        return `${index + 1}. ${member.name}${aliases.length ? ` — também visto como ${aliases.join(', ')}` : ''} — ${member.messages} mensagens, ${member.facts || 0} fatos lembrados`;
      });

      return ctx.reply(`🌸 *Memória por membro*\n${lines.join('\n')}`);
    }
  });

  registry.register({
    name: 'sakurareset',
    aliases: ['sakura-reset'],
    category: 'dono',
    ownerOnly: true,
    description: 'Apaga o contexto do Pixel no chat atual.',
    execute: async (ctx) => {
      if (!ctx.ai) throw new Error('A IA do Pixel não foi inicializada.');
      await ctx.ai.clearChat(ctx.chat);
      await ctx.reply('Contexto desta conversa apagado.');
    }
  });

  registry.register({
    name: 'sakurastatus',
    aliases: ['iastatus'],
    category: 'dono',
    ownerOnly: true,
    description: 'Mostra o estado do Pixel sem revelar as chaves.',
    execute: async (ctx) => {
      const status = ctx.ai?.status;
      if (!status) throw new Error('A IA do Pixel não foi inicializada.');
      await ctx.reply([
        '🌸 *Pixel IA*',
        `Ativa: ${status.enabled ? 'sim' : 'não'}`,
        `Modelo: ${status.model}`,
        `Chaves carregadas: ${status.keyCount}`,
        `Contexto por resposta: ${status.contextLimit} mensagens`,
        `Fatos pessoais lembrados: ${status.facts}`,
        `Pesquisa web automática: ${status.web?.enabled && status.web?.autoSearch ? 'ativa' : 'desativada'}`,
        `Resultados em cache: ${status.web?.cacheEntries || 0}`,
        `Conversas aguardando resposta: ${status.pendingChats || 0}`,
        `Diretivas do Drux: ${status.directives}`,
        `Chats lembrados: ${status.chats}`,
        `Membros separados na memória: ${status.members}`
      ].join('\n'));
    }
  });
}
