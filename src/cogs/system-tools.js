import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { activeProcessCount, runProcess } from '../lib/process.js';
import { mediaRuntimeStatus } from '../lib/media.js';
import { ownerTerminalHelp } from '../lib/owner-terminal.js';

async function commandVersion(command, args = ['-version']) {
  try {
    const result = await runProcess(command, args, { timeoutMs: 12_000, maxOutputBytes: 128 * 1024 });
    return String(result.stdout || result.stderr || '').split(/\r?\n/)[0].trim();
  } catch { return null; }
}

async function clearTemporaryDirectories({ minAgeMs = 10 * 60_000 } = {}) {
  const tempRoot = os.tmpdir();
  let removed = 0;
  const now = Date.now();
  const entries = await fs.readdir(tempRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!/^(?:sakura-v7-|aiko-|sakura-media-)/i.test(entry.name)) continue;
    const target = path.join(tempRoot, entry.name);
    const stat = await fs.stat(target).catch(() => null);
    if (!stat || now - stat.mtimeMs < Math.max(0, Number(minAgeMs) || 0)) continue;
    await fs.rm(target, { recursive: true, force: true }).catch(() => {});
    removed += 1;
  }
  return removed;
}

export default async function setup({ registry, services }) {

  registry.register({
    name: 'terminal', aliases: ['term', 'console'], category: 'dono', ownerOnly: true, privateOnly: true,
    usage: '[on|off|ajuda]',
    description: 'Abre o terminal seguro de manutenção no privado.',
    fastGroup: true,
    execute: async (ctx) => {
      const action = String(ctx.args?.[0] || 'ajuda').toLocaleLowerCase('pt-BR');
      const terminal = services.ownerTerminal;
      if (!terminal) throw new Error('O terminal de manutenção não foi iniciado.');
      if (['off', 'desligar', 'sair'].includes(action)) {
        terminal.disable(ctx.senderAliases);
        await ctx.send({ text: 'terminal encerrado', rawText: true, sakuraStyle: false, skipCommandImage: true });
        return;
      }
      if (['on', 'ligar', 'entrar'].includes(action)) {
        const expiresAt = terminal.enable(ctx.senderAliases);
        await ctx.send({
          text: `terminal ativo até ${new Date(expiresAt).toLocaleTimeString('pt-BR')}\ndigite help para ver os comandos`,
          rawText: true,
          sakuraStyle: false,
          skipCommandImage: true
        });
        return;
      }
      await ctx.send({
        text: `${terminal.isActive(ctx.senderAliases) ? 'terminal ativo' : 'terminal inativo'}\n\n${ownerTerminalHelp()}`,
        rawText: true,
        sakuraStyle: false,
        skipCommandImage: true
      });
    }
  });

  registry.register({
    name: 'modocomandos', aliases: ['modoindex', 'indexfallback', 'modoyuta', 'runtimecomandos'],
    category: 'dono', ownerOnly: true, fastGroup: true,
    usage: '[status|normal|index|recarregar]',
    description: 'Alterna ao vivo entre o modo modular normal e o índice fallback com todos os comandos.',
    execute: async (ctx) => {
      const manager = services.commandMode;
      if (!manager) throw new Error('O gerenciador de modos ainda não foi iniciado.');
      const action = String(ctx.args?.[0] || 'status').trim().toLocaleLowerCase('pt-BR');
      let status;
      if (['normal', 'modular', 'padrao', 'padrão'].includes(action)) {
        status = await manager.switchMode('normal');
      } else if (['index', 'indice', 'índice', 'fallback', 'yuta'].includes(action)) {
        status = await manager.switchMode('index');
      } else if (['recarregar', 'reload', 'atualizar'].includes(action)) {
        status = await manager.refresh();
      } else if (!['status', 'ver', 'ajuda', 'help'].includes(action)) {
        throw new Error(`Use ${ctx.config.prefix}modocomandos normal ou ${ctx.config.prefix}modocomandos index.`);
      } else {
        status = manager.status();
      }
      await ctx.reply([
        '╭━━⪩ ⚙️ *MODO DE COMANDOS* ⪨━━',
        `┃ Modo ativo: *${status.mode === 'index' ? 'INDEX FALLBACK' : 'NORMAL MODULAR'}*`,
        `┃ Comandos: *${status.commands}*`,
        `┃ Arquivos carregados: *${status.files}*`,
        `┃ Erros isolados: *${status.errors}*`,
        `┃ Hot reload: *${status.hotReload ? 'ligado' : 'desligado'}*`,
        ...(status.lastError ? [`┃ Último fallback: ${status.lastError}`] : []),
        '┃',
        `┃ Normal: *${ctx.config.prefix}modocomandos normal*`,
        `┃ Índice: *${ctx.config.prefix}modocomandos index*`,
        `┃ Recarregar atual: *${ctx.config.prefix}modocomandos recarregar*`,
        '┃ A troca não apaga sessão, economia, grupos ou contratos.',
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'ffmpegstatus', aliases: ['statusffmpeg'], category: 'dono', ownerOnly: true,
    description: 'Mostra as versões de FFmpeg e FFprobe instaladas no sistema.',
    execute: async (ctx) => {
      const [ffmpeg, ffprobe] = await Promise.all([commandVersion('ffmpeg'), commandVersion('ffprobe')]);
      await ctx.reply([
        '🎞️ *FFmpeg do sistema*',
        `Arquitetura: ${process.platform}/${process.arch}`,
        `FFmpeg: ${ffmpeg || 'indisponível'}`,
        `FFprobe: ${ffprobe || 'indisponível'}`
      ].join('\n'));
    }
  });

  for (const name of ['instalarffmpeg', 'atualizarffmpeg']) {
    registry.register({
      name,
      aliases: name === 'atualizarffmpeg' ? ['updateffmpeg', 'ffmpegupdate', 'attffmpeg'] : [],
      category: 'dono', ownerOnly: true, privateOnly: true,
      description: 'Verifica o FFmpeg instalado pelo atualizador da Aiko.',
      execute: async (ctx) => {
        const version = await commandVersion('ffmpeg');
        if (!version) throw new Error('FFmpeg não encontrado. Execute novamente o atualizador completo.');
        await ctx.reply(`FFmpeg instalado no sistema.\n${version}`);
      }
    });
  }

  registry.register({
    name: 'sistemastatus', aliases: ['uptime', 'memoria', 'filas'], category: 'dono', ownerOnly: true,
    description: 'Mostra memória, cache, filas e saúde do processo.',
    execute: async (ctx) => {
      const memory = process.memoryUsage();
      const media = mediaRuntimeStatus();
      const health = services.healthMonitor?.status?.() || {};
      const queues = services.taskQueues?.status?.() || {};
      const templates = services.messageTemplates?.status?.() || {};
      const metadata = services.metadataCache?.status?.() || {};
      const messages = services.messageCache?.status?.() || {};
      const runtimeCaches = services.runtimeMessageCacheStatus?.() || {};
      const scheduler = services.messageScheduler?.status?.() || {};
      const profile = services.cacheProfile || {};
      const commandMode = services.commandMode?.status?.() || {};
      const database = services.store?.databaseStatus?.() || { enabled: false };
      const uptime = Math.floor(process.uptime());
      await ctx.reply([
        '🩺 *SAKURAJIMA — SISTEMA*',
        `Uptime: ${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}min`,
        `RAM RSS: ${(memory.rss / 1024 / 1024).toFixed(1)} MB`,
        `Heap: ${(memory.heapUsed / 1024 / 1024).toFixed(1)} / ${(memory.heapTotal / 1024 / 1024).toFixed(1)} MB`,
        `Carga: ${os.loadavg().map((value) => value.toFixed(2)).join(' / ')}`,
        `FFmpeg: ${media.active}/${media.concurrency}, espera global ${media.queued}`,
        `Tarefas pesadas: ${queues.active || 0} ativa(s), ${queues.pending || 0} aguardando`,
        `Comandos: ${scheduler.active || 0} em execução, ${scheduler.pending || 0} aguardando`,
        `Cache: ${profile.cacheProfile || 'balanced'} • orçamento da bot ${profile.maxBotMemoryMB || '?'} MB`,
        `Metadados: ${metadata.items || 0}/${metadata.maxItems || '?'} grupos • ${Math.round((metadata.hitRate || 0) * 100)}% acertos`,
        `Mensagens: ${messages.items || 0}/${messages.maxItems || '?'} • ${Math.round((messages.hitRate || 0) * 100)}% acertos`,
        `Templates: ${templates.items || 0}/${templates.maxItems || '?'} • ${Math.round((templates.hitRate || 0) * 100)}% acertos`,
        `Imagens em RAM: ${((runtimeCaches.outgoingImages?.bytes || 0) / 1024 / 1024).toFixed(1)} / ${((runtimeCaches.outgoingImages?.maxBytes || 0) / 1024 / 1024).toFixed(0)} MB`,
        `Processos auxiliares: ${activeProcessCount()}`,
        `Event loop: média ${Number(health.eventLoopDelayMs || 0).toFixed(1)} ms, p95 ${Number(health.eventLoopP95Ms || 0).toFixed(1)} ms`,
        `Modo de recursos: ${health.mode || 'normal'}`,
        `Modo de comandos: ${commandMode.mode || 'normal'} • ${commandMode.errors || 0} erro(s) isolado(s)`,
        `Banco: ${database.enabled ? 'SQLite WAL' : 'JSON'} • ${database.economyAccounts || 0} conta(s) • ${((database.sizeBytes || 0) / 1024 / 1024).toFixed(2)} MB`,
        `Cogs: ${registry.list().length} comandos em ${commandMode.files || services.cogLoader?.status?.().length || 0} arquivos`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'limparcache', aliases: ['gc', 'clearcache', 'cachelimpar'], category: 'dono', ownerOnly: true,
    description: 'Limpa caches e temporários sem apagar sessão, contratos, mídias ou economia.',
    execute: async (ctx) => {
      const [result, temporaryDirs] = await Promise.all([
        services.clearCaches?.() || { entries: 0 },
        clearTemporaryDirectories()
      ]);
      if (global.gc) global.gc();
      await ctx.reply([
        '🧹 *CACHE LIMPO*',
        `Entradas em memória: *${Number(result?.entries || 0)}*`,
        `Pastas temporárias: *${temporaryDirs}*`,
        'Sessão, contratos, VIPs, economia e mídias personalizadas foram preservados.'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'deslag', aliases: ['otimizar', 'destravar', 'turbo', 'lagoff'], category: 'dono', ownerOnly: true,
    description: 'Reduz caches e filas passivas antigas sem reiniciar nem apagar dados.',
    fastGroup: true,
    execute: async (ctx) => {
      const before = process.memoryUsage();
      const [result, temporaryDirs] = await Promise.all([
        services.relieveLag?.({ aggressive: true, source: 'command-deslag' })
          || services.clearCaches?.()
          || { removedCaches: 0, prunedPassive: 0, pendingBefore: 0 },
        clearTemporaryDirectories({ minAgeMs: 5 * 60_000 })
      ]);
      const after = process.memoryUsage();
      const removedCaches = Number(result?.removedCaches ?? result?.entries ?? 0);
      const prunedPassive = Number(result?.prunedPassive || 0);
      await ctx.reply([
        '⚡ *SAKURA OTIMIZADA*',
        `Caches reduzidos: *${removedCaches}*`,
        `Mensagens passivas antigas descartadas: *${prunedPassive}*`,
        `Temporários antigos removidos: *${temporaryDirs}*`,
        `RAM antes: *${(before.rss / 1024 / 1024).toFixed(1)} MB*`,
        `RAM agora: *${(after.rss / 1024 / 1024).toFixed(1)} MB*`,
        'Sessão, contratos, VIPs, economia, plugins e mídias foram preservados.',
        'A bot não foi reiniciada.'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'dbstatus', aliases: ['bancostatus', 'sqlstatus', 'sqlite'], category: 'dono', ownerOnly: true,
    description: 'Mostra integridade, tamanho e registros do banco crítico SQLite.',
    fastGroup: true,
    execute: async (ctx) => {
      const status = services.store?.databaseStatus?.() || { enabled: false };
      const integrity = services.store?.databaseIntegrityCheck?.() || { ok: false, message: 'indisponível' };
      const sizeMB = Number(status.sizeBytes || 0) / 1024 / 1024;
      await ctx.reply([
        '╭━━⪩ 🗄️ *BANCO CRÍTICO* ⪨━━',
        `┃ Modo: *${status.enabled ? 'SQLite WAL' : 'JSON legado'}*`,
        `┃ Integridade: *${integrity.ok ? 'OK' : 'ERRO'}*`,
        `┃ Tamanho: *${sizeMB.toFixed(2)} MB*`,
        `┃ Contratos: *${status.contracts || 0}*`,
        `┃ VIPs: *${status.vipContracts || 0}*`,
        `┃ Advertências: *${status.warnings || 0}*`,
        `┃ Grupos econômicos: *${status.economyGroups || 0}*`,
        `┃ Contas econômicas: *${status.economyAccounts || 0}*`,
        `┃ Transações: *${status.transactions || 0}*`,
        `┃ Última sincronização: *${status.lastSyncAt || 'não registrada'}*`,
        '┃',
        '┃ O state.json continua como snapshot de segurança.',
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'backupdb', aliases: ['dbbackup', 'backupbanco'], category: 'dono', ownerOnly: true, privateOnly: true,
    description: 'Cria uma cópia íntegra do banco SQLite sem parar a bot.',
    execute: async (ctx) => {
      const directory = path.join(ctx.config.rootDir, 'data', 'backups');
      await fs.mkdir(directory, { recursive: true });
      const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d{3}Z$/, 'Z');
      const destination = path.join(directory, `sakura-db-${stamp}.sqlite`);
      const saved = services.store?.backupDatabase?.(destination);
      if (!saved) throw new Error('O banco SQLite não está ativo.');
      const stat = await fs.stat(saved);
      await ctx.reply(`Banco salvo em *data/backups/${path.basename(saved)}* (${(stat.size / 1024 / 1024).toFixed(2)} MB).`);
    }
  });

  registry.register({
    name: 'migrardb', aliases: ['reconstruirdb', 'dbmigrar'], category: 'dono', ownerOnly: true, privateOnly: true,
    usage: 'CONFIRMAR',
    description: 'Reconstrói as tabelas críticas usando o estado atual em memória.',
    execute: async (ctx) => {
      if (String(ctx.args?.[0] || '').toLocaleUpperCase('pt-BR') !== 'CONFIRMAR') {
        throw new Error(`Use ${ctx.config.prefix}migrardb CONFIRMAR.`);
      }
      await services.store?.flush?.();
      const status = services.store?.rebuildCriticalDatabase?.();
      await ctx.reply([
        '*BANCO RECONSTRUÍDO*',
        `Contratos: ${status?.contracts || 0}`,
        `VIPs: ${status?.vipContracts || 0}`,
        `Contas econômicas: ${status?.economyAccounts || 0}`,
        'Economia, materiais, inventários, contratos e advertências foram preservados.'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'reiniciarrasp', aliases: ['rebootrasp', 'reiniciarraspberry', 'reboot'], category: 'dono', ownerOnly: true,
    usage: 'CONFIRMAR', description: 'Reinicia a Raspberry Pi com confirmação explícita.',
    execute: async (ctx) => {
      if (String(ctx.args?.[0] || '').toLocaleUpperCase('pt-BR') !== 'CONFIRMAR') {
        throw new Error(`Use ${ctx.config.prefix}reiniciarrasp CONFIRMAR para reiniciar a Raspberry Pi.`);
      }
      await ctx.reply('♻️ Reiniciando a Raspberry Pi em 3 segundos. A Aiko voltará pelo PM2 após o boot.');
      setTimeout(() => {
        const child = spawn('sudo', ['-n', '/usr/local/sbin/aiko-reboot'], {
          detached: true,
          stdio: 'ignore'
        });
        child.unref();
      }, 3_000).unref?.();
    }
  });
}
