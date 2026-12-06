import fs from 'node:fs/promises';
import path from 'node:path';
import { getText } from '../lib/message.js';
import { downloadMessageMedia, mediaInfo } from '../lib/media.js';

function safePluginName(value) {
  const base = path.basename(String(value || 'comando.js')).replace(/[^a-zA-Z0-9._-]/g, '-');
  return /\.(?:m?js)$/i.test(base) ? base : `${base}.js`;
}

function validatePluginSource(source) {
  const blocked = [
    /node:child_process|['"]child_process['"]/i,
    /node:fs|['"]fs(?:\/promises)?['"]/i,
    /\b(?:eval|Function)\s*\(/,
    /\bprocess\s*\.(?:exit|kill|abort|env)\b/,
    /\brequire\s*\(/,
    /\bimport\s*\(/,
    /\.\.\//,
    /\b(?:exec|spawn|fork|unlink|rmSync|rmdir)\s*\(/i
  ];
  const matched = blocked.find((rule) => rule.test(source));
  if (matched) throw new Error('O plugin contém acesso de sistema não permitido pelo instalador seguro.');
  if (!/(?:export\s+default|export\s+(?:async\s+)?function\s+setup)/.test(source)) {
    throw new Error('O arquivo precisa exportar default setup ou uma função setup.');
  }
}

function pluginMessage(ctx) {
  const direct = mediaInfo(ctx.message?.message);
  if (direct.type === 'documentMessage') return { message: ctx.message, info: direct };
  const quoted = mediaInfo(ctx.quoted?.message);
  if (quoted.type === 'documentMessage') return { message: ctx.quoted, info: quoted };
  return null;
}

export default async function setup({ registry, services }) {
  const ai = services.ai;

  registry.register({
    name: 'addtoken', aliases: ['addgroq', 'addgrok', 'novotoken'], category: 'dono',
    ownerOnly: true, privateOnly: true, usage: '<chave>',
    description: 'Adiciona uma chave Groq sem reiniciar a Aiko.',
    execute: async (ctx) => {
      const key = String(ctx.argText || getText(ctx.quoted?.message) || '').trim();
      if (!key) throw new Error(`Use ${ctx.config.prefix}addtoken CHAVE no privado ou responda à chave.`);
      const result = await ai.addApiKey(key);
      await ctx.sock.sendMessage(ctx.chat, { delete: ctx.message.key }).catch(() => {});
      await ctx.reply(result.added
        ? `Chave adicionada e carregada. Total: *${result.count}*.`
        : `ℹ️ Essa chave já estava cadastrada. Total: *${result.count}*.`);
    }
  });

  registry.register({
    name: 'listartokens', aliases: ['tokensgroq', 'tokensgrok'], category: 'dono',
    ownerOnly: true, privateOnly: true, description: 'Lista as chaves mascaradas e indica a chave ativa.',
    execute: async (ctx) => {
      const rows = ai.maskedKeys();
      await ctx.reply(rows.length
        ? `🔐 *Chaves Groq*\n\n${rows.map((row) => `${row.index}. ${row.masked}${row.active ? ' — ativa' : ''}`).join('\n')}`
        : 'Nenhuma chave Groq configurada.');
    }
  });

  registry.register({
    name: 'removertoken', aliases: ['deltoken'], category: 'dono', ownerOnly: true, privateOnly: true,
    usage: '<número>', description: 'Remove uma chave pelo número mostrado em !listartokens.',
    execute: async (ctx) => {
      const result = await ai.removeApiKey(ctx.args[0]);
      await ctx.reply(`🗑️ Chave removida. Restam *${result.count}* chave(s).`);
    }
  });

  registry.register({
    name: 'instalarcomando', aliases: ['addcomando', 'plugin'], category: 'dono',
    ownerOnly: true, privateOnly: true, heavy: true,
    description: 'Instala e carrega um cog .js enviado pelo dono, com rollback em caso de erro.',
    execute: async (ctx) => {
      if (ctx.config.commands?.ownerUpload === false) throw new Error('Instalação de plugins está desativada em config/commands.json.');
      const source = pluginMessage(ctx);
      if (!source) throw new Error('Envie ou responda a um documento .js/.mjs criado para a Aiko V8.');
      const originalName = String(source.info.content?.fileName || '').trim();
      if (!/\.(?:m?js)$/i.test(originalName)) throw new Error('Apenas arquivos .js ou .mjs são aceitos.');
      const fileName = safePluginName(originalName);
      const maxBytes = Math.max(16, Number(ctx.config.security?.pluginUpload?.maxFileKB) || 256) * 1024;
      if (source.info.fileLength && source.info.fileLength > maxBytes) throw new Error(`O plugin deve ter no máximo ${Math.round(maxBytes / 1024)} KB.`);

      const progress = ctx.progress?.('Instalando comando');
      await progress?.start('Recebendo o arquivo...');
      const buffer = await downloadMessageMedia(ctx.sock, source.message, ctx.logger, { timeoutMs: 30_000, attempts: 2 });
      if (buffer.length > maxBytes) throw new Error(`O plugin deve ter no máximo ${Math.round(maxBytes / 1024)} KB.`);
      const code = buffer.toString('utf8');
      validatePluginSource(code);
      await progress?.update(45, 'Validando e preparando rollback...');

      const pluginDir = ctx.config.pluginPath;
      const quarantineDir = path.join(pluginDir, 'quarantine');
      const target = path.join(pluginDir, fileName);
      const backup = `${target}.backup-${Date.now()}`;
      await fs.mkdir(pluginDir, { recursive: true });
      await fs.mkdir(quarantineDir, { recursive: true });
      const existed = await fs.stat(target).then(() => true).catch(() => false);
      if (existed) await fs.copyFile(target, backup);
      const temp = `${target}.tmp-${process.pid}`;
      await fs.writeFile(temp, code, { mode: 0o600 });
      await fs.rename(temp, target);

      try {
        await progress?.update(75, 'Carregando o cog sem reiniciar a sessão...');
        const relative = path.relative(ctx.config.rootDir, target).replaceAll(path.sep, '/');
        await services.cogLoader.loadFile(target, { reload: services.cogLoader.loaded.has(relative) });
        await fs.rm(backup, { force: true }).catch(() => {});
        await progress?.finish('Plugin carregado com sucesso.');
        await ctx.reply(`*${fileName}* instalado e alocado dinamicamente. O menu será atualizado pelo cache automaticamente.`);
      } catch (error) {
        const quarantine = path.join(quarantineDir, `${Date.now()}-${fileName}`);
        await fs.rename(target, quarantine).catch(() => {});
        if (existed) await fs.rename(backup, target).catch(() => {});
        await progress?.fail(error.message);
        throw new Error(`Plugin rejeitado e movido para quarentena: ${error.message}`);
      }
    }
  });

  registry.register({
    name: 'recarregarcomandos', aliases: ['reloadcogs', 'reloadplugins'], category: 'dono',
    ownerOnly: true, privateOnly: true, heavy: true,
    description: 'Recarrega comandos, cogs e plugins sem desconectar o WhatsApp.',
    execute: async (ctx) => {
      const progress = ctx.progress?.('Recarregando comandos');
      await progress?.start('Listando cogs carregados...');
      const sources = services.cogLoader.status().filter((item) => (
        item.source !== 'src/commands/assets.js'
        && !item.source.includes('/quarantine/')
      ));
      let done = 0;
      for (const item of sources) {
        await services.cogLoader.reloadSource(item.source);
        done += 1;
        await progress?.update(sources.length ? Math.round((done / sources.length) * 95) : 95, item.source);
      }
      await progress?.finish(`${done} arquivo(s) de comandos recarregado(s).`);
      await ctx.reply(`♻️ ${done} arquivo(s) recarregado(s) sem desconectar o WhatsApp. Total: *${registry.list().length}* comandos.`);
    }
  });

  registry.register({
    name: 'listarplugins', aliases: ['plugins'], category: 'dono', ownerOnly: true, privateOnly: true,
    description: 'Mostra os cogs e plugins carregados.',
    execute: async (ctx) => {
      const rows = services.cogLoader.status();
      await ctx.reply(`🧩 *Cogs carregados (${rows.length})*\n\n${rows.map((row) => `• ${row.source}`).join('\n')}`);
    }
  });
}
