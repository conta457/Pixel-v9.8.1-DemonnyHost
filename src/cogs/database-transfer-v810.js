import fs from 'node:fs/promises';
import path from 'node:path';
import { downloadMessageMedia, mediaInfo } from '../lib/media.js';
import { findMessageContent } from '../lib/message.js';
import {
  createDatabasePackage,
  databaseBackupFileName,
  inspectDatabasePackage,
} from '../lib/database-package.js';

function documentSource(ctx) {
  for (const candidate of [ctx.message, ctx.quoted]) {
    if (!candidate?.message) continue;
    const found = findMessageContent(candidate.message, ['documentMessage']);
    if (!found) continue;
    const current = mediaInfo(candidate.message);
    if (current.type === 'documentMessage') return candidate;
    return { ...candidate, message: { documentMessage: found.content }, originalMessage: candidate.message };
  }
  return null;
}

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 ** 2).toFixed(1)} MB`;
}

export default async function setup({ registry }) {
  registry.register({
    name: 'baixarbancos',
    aliases: ['exportarbancos', 'backupbancos', 'baixardb'],
    category: 'dono',
    ownerOnly: true,
    privateOnly: true,
    heavy: true,
    description: 'Empacota e envia todos os bancos da pasta data sem incluir sessão ou configurações.',
    execute: async (ctx) => {
      await ctx.store.flush?.();
      const backup = await createDatabasePackage(ctx.config.rootDir, { botVersion: ctx.config.version });
      const inspected = await inspectDatabasePackage(backup);
      await ctx.send({
        document: backup,
        mimetype: 'application/gzip',
        fileName: databaseBackupFileName(),
        caption: [
          '🌸 Backup dos bancos concluído.',
          `Arquivos: ${inspected.files.length}`,
          `Dados: ${formatSize(inspected.totalBytes)}`,
          'Inclui Pétalas, economia, contratos e demais arquivos persistentes em data/.',
          'Não inclui sessão, chaves ou config/.'
        ].join('\n'),
        sakuraStyle: false,
        skipCommandImage: true
      });
    }
  });

  registry.register({
    name: 'importarbancos',
    aliases: ['restaurarbancos', 'importardb'],
    category: 'dono',
    ownerOnly: true,
    privateOnly: true,
    heavy: true,
    usage: 'confirmar + responder ao backup',
    description: 'Importa um pacote de bancos validado e reinicia a Aiko com cópia de segurança automática.',
    execute: async (ctx) => {
      if (!ctx.args.some((item) => ['confirmar', 'confirmo'].includes(String(item).toLocaleLowerCase('pt-BR')))) {
        throw new Error(`Responda ao arquivo com ${ctx.config.prefix}importarbancos confirmar.`);
      }
      const source = documentSource(ctx);
      if (!source) throw new Error('Responda a um arquivo .sakuradb.gz criado por !baixarbancos.');
      const incoming = await downloadMessageMedia(ctx.sock, source, ctx.logger, { timeoutMs: 90_000, attempts: 2 });
      const inspected = await inspectDatabasePackage(incoming);

      const importDir = path.join(ctx.config.rootDir, '.sakura-import');
      await fs.mkdir(importDir, { recursive: true });
      const pending = path.join(importDir, 'pending.sakuradb.gz');
      const temporary = `${pending}.${process.pid}.tmp`;
      await fs.writeFile(temporary, incoming, { mode: 0o600 });
      await fs.rename(temporary, pending);

      await ctx.send({
        text: [
          'Backup validado e preparado para importação.',
          `Arquivos: ${inspected.files.length}`,
          `Dados: ${formatSize(inspected.totalBytes)}`,
          'A Aiko será reiniciada; a restauração acontecerá antes de abrir o banco.',
          'Uma cópia automática do banco atual será preservada.'
        ].join('\n'),
        sakuraStyle: false,
        skipCommandImage: true
      });
      setTimeout(() => process.exit(76), 900).unref?.();
    }
  });
}
