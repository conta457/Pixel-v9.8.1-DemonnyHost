import { getText } from '../lib/message.js';
import { downloadMessageMedia, mediaInfo } from '../lib/media.js';

function documentSource(ctx) {
  const direct = mediaInfo(ctx.message?.message);
  if (direct.type === 'documentMessage') return { message: ctx.message, info: direct };
  const quoted = mediaInfo(ctx.quoted?.message);
  if (quoted.type === 'documentMessage') return { message: ctx.quoted, info: quoted };
  return null;
}

function pluginListText(plugins, prefix) {
  if (!plugins.length) {
    return [
      '🧩 Este grupo ainda não possui plugins próprios.',
      '',
      `Administradores podem responder a um arquivo .mjs com *${prefix}pluginadd*.` ,
      `Use *${prefix}pluginmanual* para ver o modelo seguro.`
    ].join('\n');
  }
  return [
    `🧩 *PLUGINS DESTE GRUPO (${plugins.length})*`,
    '',
    ...plugins.map((plugin) => {
      const aliases = plugin.aliases?.length ? ` • atalhos: ${plugin.aliases.map((alias) => `${prefix}${alias}`).join(', ')}` : '';
      return `• *${prefix}${plugin.name}* — ${plugin.description}${aliases}`;
    }),
    '',
    '_Cada execução acontece em um container isolado, sem rede e com limite de tempo/memória._'
  ].join('\n');
}

export default async function setup({ registry, services }) {
  const manager = services.groupPlugins;
  if (!manager) throw new Error('O gerenciador de plugins de grupo não foi iniciado.');

  registry.register({
    name: 'pluginadd', aliases: ['padd', 'plugin+'], category: 'plugins', groupOnly: true,
    adminOnly: true, heavy: true, usage: '(responda a um .mjs)',
    description: 'Instala um plugin seguro somente neste grupo.',
    execute: async (ctx) => {
      const source = documentSource(ctx);
      if (!source) throw new Error(`Envie ou responda a um documento .mjs usando ${ctx.config.prefix}pluginadd.`);
      const fileName = String(source.info.content?.fileName || 'plugin.mjs').trim();
      if (!/\.m?js$/i.test(fileName)) throw new Error('O plugin precisa ser um arquivo .mjs ou .js conforme o manual.');
      const maxBytes = 64 * 1024;
      if (source.info.fileLength && source.info.fileLength > maxBytes) throw new Error('O plugin precisa ter no máximo 64 KB.');

      const progress = ctx.progress?.('Verificando plugin do grupo');
      await progress?.start('Baixando o arquivo em área temporária...');
      const buffer = await downloadMessageMedia(ctx.sock, source.message, ctx.logger, { timeoutMs: 25_000, attempts: 2 });
      if (buffer.length > maxBytes) throw new Error('O plugin precisa ter no máximo 64 KB.');
      await progress?.update(35, 'Analisando código e permissões...');

      const plugin = await manager.install({
        groupId: ctx.chat,
        groupName: ctx.metadata?.subject || '',
        source: buffer.toString('utf8'),
        fileName,
        installedBy: ctx.sender
      });
      await progress?.finish('Plugin aprovado pelo container.');
      await ctx.reply([
        `Plugin *${plugin.name}* instalado somente neste grupo.`,
        `Comando: *${ctx.config.prefix}${plugin.name}*`,
        plugin.aliases?.length ? `Atalhos: ${plugin.aliases.map((alias) => `${ctx.config.prefix}${alias}`).join(', ')}` : '',
        '',
        '🔒 Sem rede • sistema somente leitura • tempo e memória limitados'
      ].filter(Boolean).join('\n'));
    }
  });

  registry.register({
    name: 'plugindel', aliases: ['pdel', 'plugin-'], category: 'plugins', groupOnly: true,
    adminOnly: true, usage: '<nome>', description: 'Remove um plugin próprio deste grupo.',
    execute: async (ctx) => {
      const name = String(ctx.args[0] || '').trim();
      if (!name) throw new Error(`Use ${ctx.config.prefix}plugindel nome.`);
      const removed = await manager.remove(ctx.chat, name);
      await ctx.reply(removed ? `🗑️ Plugin *${name}* removido deste grupo.` : `Não encontrei o plugin *${name}* neste grupo.`);
    }
  });

  registry.register({
    name: 'pluginsgrupo', aliases: ['pg', 'pgrupo'], category: 'plugins', groupOnly: true,
    description: 'Lista os plugins exclusivos deste grupo.',
    execute: async (ctx) => ctx.reply(pluginListText(manager.list(ctx.chat), ctx.config.prefix))
  });

  registry.register({
    name: 'pluginmanual', aliases: ['pmanual', 'pmplugin'], category: 'plugins', groupOnly: true,
    description: 'Mostra como criar um plugin seguro para o grupo.',
    execute: async (ctx) => ctx.reply([
      '🧩 *MANUAL RÁPIDO DE PLUGINS*',
      '',
      'Crie um arquivo chamado, por exemplo, `saudacao.mjs`:',
      '',
      '```js',
      'export default {',
      "  name: 'saudacao',",
      "  aliases: ['oi2'],",
      "  description: 'Cumprimenta uma pessoa.',",
      '  async run(ctx) {',
      '    return { text: `Olá, ${ctx.senderName}! 🌸` };',
      '  }',
      '};',
      '```',
      '',
      `Depois, um administrador responde ao arquivo com *${ctx.config.prefix}pluginadd*.` ,
      '',
      'Disponível no `ctx`: command, args, argText, senderName, groupName, isAdmin e now.',
      'Não é permitido importar módulos, usar rede, arquivos, processo, eval ou tarefas infinitas.',
      '',
      '_O manual completo fica em docs/PLUGINS-DE-GRUPO.md na instalação da Aiko._'
    ].join('\n'))
  });

  registry.register({
    name: 'pluginstatus', aliases: ['pstatus'], category: 'plugins', groupOnly: true,
    adminOnly: true, description: 'Mostra o estado do isolamento de plugins.',
    execute: async (ctx) => {
      const status = manager.status;
      await ctx.reply([
        '🔐 *ISOLAMENTO DE PLUGINS*',
        `Container bubblewrap: *${status.available ? 'ativo' : 'indisponível'}*`,
        `Plugins totais: *${status.plugins}*`,
        `Grupos com plugins: *${status.groups}*`,
        `Tempo máximo: *${status.timeoutMs} ms*`,
        '',
        status.available
          ? 'Plugins são executados sem rede, com sistema somente leitura e recursos limitados.'
          : 'A instalação de plugins permanece bloqueada até o bubblewrap estar disponível.'
      ].join('\n'));
    }
  });
}
