import fs from 'node:fs/promises';
import path from 'node:path';
import { downloadMessageMedia, mediaInfo } from '../lib/media.js';

function normalizeKey(value) {
  const key = String(value || 'principal').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
  if (['menu', 'inicio', 'main'].includes(key)) return 'principal';
  if (['admin', 'admins', 'administracao'].includes(key)) return 'adm';
  if (['midia', 'stickers'].includes(key)) return 'figurinhas';
  if (key === 'audio') return 'audios';
  return key.replace(/[^a-z0-9_-]/g, '');
}

export default async function setup({ registry }) {
  registry.register({
    name: 'setmenugif', aliases: ['menugif', 'setgifmenu'], category: 'dono', ownerOnly: true,
    usage: '[categoria]', description: 'Define um GIF/vídeo curto para o menu principal ou qualquer categoria.', heavy: true,
    execute: async (ctx) => {
      const quotedType = mediaInfo(ctx.quoted?.message).type;
      const directType = mediaInfo(ctx.message?.message).type;
      const source = quotedType === 'videoMessage' ? ctx.quoted : (directType === 'videoMessage' ? ctx.message : null);
      if (!source) throw new Error(`Responda a um GIF ou vídeo curto usando ${ctx.config.prefix}setmenugif [categoria].`);
      const info = mediaInfo(source.message);
      if (Number(info.fileLength || 0) > 16 * 1024 * 1024) throw new Error('O GIF/vídeo do menu precisa ter no máximo 16 MB.');
      if (Number(info.durationSeconds || 0) > 15) throw new Error('O GIF/vídeo do menu precisa ter no máximo 15 segundos.');
      const key = normalizeKey(ctx.args?.[0] || 'principal');
      if (!key) throw new Error('Categoria inválida.');
      const progress = ctx.progress?.('Salvando GIF do menu');
      await progress?.start('Baixando o GIF/vídeo...');
      const buffer = await downloadMessageMedia(ctx.sock, source, ctx.logger, { timeoutMs: 45_000 });
      const dir = path.join(ctx.config.assetsPath, 'menus');
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, `${key}.mp4`);
      const temp = `${file}.tmp-${process.pid}`;
      await fs.writeFile(temp, buffer);
      await fs.rename(temp, file);
      await ctx.store.update((state) => {
        state.global.menuMedia ||= {};
        state.global.menuMedia[key] = { type: 'gif', file, updatedAt: new Date().toISOString() };
      });
      await progress?.finish('GIF salvo.');
      await ctx.reply(`🎀 GIF do menu *${key}* atualizado. Ele já será usado em ${ctx.config.prefix}m ${key === 'principal' ? '' : key}.`.trim());
    }
  });

  registry.register({
    name: 'delmenugif', aliases: ['removermenugif'], category: 'dono', ownerOnly: true, usage: '[categoria]',
    description: 'Remove o GIF do menu e volta para a imagem ou texto.',
    execute: async (ctx) => {
      const key = normalizeKey(ctx.args?.[0] || 'principal');
      const file = path.join(ctx.config.assetsPath, 'menus', `${key}.mp4`);
      await fs.rm(file, { force: true }).catch(() => {});
      await ctx.store.update((state) => {
        state.global.menuMedia ||= {};
        delete state.global.menuMedia[key];
      });
      await ctx.reply(`🫧 GIF do menu *${key}* removido.`);
    }
  });
}
