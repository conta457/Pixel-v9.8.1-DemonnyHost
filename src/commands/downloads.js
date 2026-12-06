import {
  diagnoseYtDlp,
  downloadWithYtDlp,
  isInstagramUrl,
  isTikTokUrl,
  isYouTubeUrl,
  normalizeMediaQuery,
  searchWithYtDlp,
  updateYtDlp
} from '../lib/downloader.js';
import {
  downloadWithYutaPlay,
  searchWithYutaPlay,
  yutaPlayRuntimeInfo
} from '../lib/yuta-play.js';
import { formatBytes, requireText } from './helpers.js';


function cleanInline(value, fallback = 'Não informado') {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text || fallback;
}

function durationText(metadata = {}) {
  if (metadata.durationText) return cleanInline(metadata.durationText);
  const total = Math.max(0, Math.floor(Number(metadata.duration) || 0));
  if (!total) return 'Não informada';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function musicFoundCard(ctx, result) {
  const metadata = result.metadata || {};
  const now = new Date();
  const timezone = ctx.config.timezone || 'America/Recife';
  const date = now.toLocaleDateString('pt-BR', { timeZone: timezone });
  const time = now.toLocaleTimeString('pt-BR', {
    timeZone: timezone,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });

  return [
    '╭━━⪩ 🌸 𝐒𝐀𝐊𝐔𝐑𝐀𝐉𝐈𝐌𝐀 ⪨━━',
    '┃ 🌸⃞⵿፝֟͡░͡ 𝐌𝐔́𝐒𝐈𝐂𝐀 𝐄𝐍𝐂𝐎𝐍𝐓𝐑𝐀𝐃𝐀',
    '┃',
    `┃ 🎵⃞⵿፝֟͡░͡ Título: ${cleanInline(metadata.title || result.filename, 'Sem título')}`,
    `┃ ⏱️⃞⵿፝֟͡░͡ Duração: ${durationText(metadata)}`,
    `┃ 👤⃞⵿፝֟͡░͡ Canal: ${cleanInline(metadata.channel)}`,
    `┃ 🔗⃞⵿፝֟͡░͡ Link: ${cleanInline(metadata.url)}`,
    `┃ 📅⃞⵿፝֟͡░͡ Data: ${date}`,
    `┃ ⏰⃞⵿፝֟͡░͡ Hora: ${time}`,
    '╰━━⪩ 🎀 ⪨━━'
  ].join('\n');
}

async function thumbnailBuffer(url) {
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target)) return null;
  const response = await fetch(target, {
    redirect: 'follow',
    headers: { 'user-agent': 'Mozilla/5.0', accept: 'image/*' },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`thumbnail HTTP ${response.status}`);
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > 5 * 1024 * 1024) throw new Error('thumbnail muito grande');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > 5 * 1024 * 1024) throw new Error('thumbnail inválida');
  return buffer;
}

async function sendMusicFound(ctx, result) {
  const caption = musicFoundCard(ctx, result);
  try {
    const image = await thumbnailBuffer(result.metadata?.thumbnail);
    if (image) {
      await ctx.send({ image, caption, sakuraStyle: false, skipCommandImage: true });
      return;
    }
  } catch (error) {
    ctx.logger?.debug?.({ err: error }, 'Não consegui carregar a thumbnail do play');
  }
  await ctx.send({ text: caption, sakuraStyle: false, skipCommandImage: true });
}

function detailLine(result) {
  if (!result.media) return '';
  if (result.media.providerQuality) return `\nQualidade: ${result.media.providerQuality}`;
  const fps = result.media.fps ? ` • ${Math.round(result.media.fps)} FPS` : '';
  return result.media.width && result.media.height
    ? `\n${result.media.width}x${result.media.height}${fps}`
    : '';
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || '').trim());
}

function canUseYutaProvider(query, mode) {
  if (!['audio', 'video'].includes(mode)) return false;
  return !isHttpUrl(query) || isYouTubeUrl(query);
}

export async function downloadWithPlayFallback(ctx, query, mode, {
  localDownloader = downloadWithYtDlp,
  fallbackDownloader = downloadWithYutaPlay
} = {}) {
  let localError = null;
  const useYuta = ctx.config.downloader?.useYutaPlay !== false && canUseYutaProvider(query, mode);

  // Motor principal local. Nenhum provedor externo é necessário para .play,
  // .tiktok ou .instagram quando o yt-dlp consegue obter o conteúdo.
  try {
    return await localDownloader(ctx.config, query, mode, {
      onProgress: (progress) => ctx.logger?.debug?.({ progress, command: ctx.command }, 'Progresso do yt-dlp local')
    });
  } catch (error) {
    localError = error;
    ctx.logger?.warn?.({ err: error, mode }, 'yt-dlp local falhou');
  }

  if (!useYuta) throw localError;
  try {
    return await fallbackDownloader(ctx.config, query, mode, {
      onProgress: (progress) => ctx.logger?.debug?.({ progress, command: ctx.command }, 'Progresso Yuta Play')
    });
  } catch (error) {
    throw new Error(`O yt-dlp local e o provedor alternativo falharam. Local: ${localError?.message || 'erro'}; alternativo: ${error?.message || 'erro'}`);
  }
}

export function validatedDownloadQuery(raw, site = '') {
  const query = normalizeMediaQuery(raw);
  if (site === 'youtube' && /^https?:\/\//i.test(query) && !isYouTubeUrl(query)) {
    throw new Error('Esse comando aceita nomes de músicas ou links do YouTube.');
  }
  if (site === 'tiktok' && !isTikTokUrl(query)) {
    throw new Error('Envie um link válido do TikTok (tiktok.com, vt.tiktok.com ou vm.tiktok.com).');
  }
  if (site === 'instagram' && !isInstagramUrl(query)) {
    throw new Error('Envie um link válido do Instagram (post, Reel ou vídeo público).');
  }
  return query;
}

function formatSearchResult(item, index) {
  const duration = item.timestamp || item.duration?.timestamp || '';
  const views = Number(item.views || 0);
  const viewsText = views > 0 ? ` • ${views.toLocaleString('pt-BR')} visualizações` : '';
  const author = item.author?.name ? `\nCanal: ${item.author.name}` : '';
  return [
    `*${index + 1}. ${item.title || 'Sem título'}*`,
    duration ? `Duração: ${duration}${viewsText}` : (viewsText ? viewsText.slice(3) : ''),
    `${item.url}${author}`
  ].filter(Boolean).join('\n');
}

export function registerDownloadCommands(registry, downloaders = {}) {
  registry.register({
    name: 'ytdlpstatus', aliases: ['downloaderstatus', 'statusytdlp', 'playstatus'], category: 'downloads', ownerOnly: true,
    description: 'Verifica o motor yt-dlp local, o fallback Yuta Play e o FFmpeg.',
    execute: async (ctx) => {
      const yuta = yutaPlayRuntimeInfo();
      let yt = null;
      let ytError = null;
      try {
        yt = await diagnoseYtDlp(ctx.config, { install: false });
      } catch (error) {
        ytError = error;
      }
      await ctx.reply([
        '📥 *STATUS DOS DOWNLOADS*',
        'Play principal: *yt-dlp local*',
        `Fallback opcional: *${yuta.available ? `Yuta Play ${yuta.version || ''}`.trim() : 'AUSENTE'}*`,
        'Instalação no boot: *NÃO*',
        'Python: *NÃO UTILIZADO*',
        `yt-dlp local: *${yt?.installed ? yt.version || 'INSTALADO' : 'SOB DEMANDA'}*`,
        `Execução: \`${yt?.command || '.tools/yt-dlp/yt-dlp_linux'}\``,
        `Arquitetura: *${yt?.runtime?.platform || process.platform}/${yt?.runtime?.arch || process.arch}*`,
        `FFmpeg npm: *${yt?.ffmpeg ? 'OK' : 'OK NO START'}*`,
        `Verificação local: *${ytError ? 'INDISPONÍVEL' : 'OK'}*`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'atualizarytdlp', aliases: ['updateytdlp', 'instalarytdlp', 'instalaryt'], category: 'downloads', ownerOnly: true,
    description: 'Atualiza de forma atômica o yt-dlp local, sem Python.',
    privateOnly: true,
    heavy: true,
    execute: async (ctx) => {
      await updateYtDlp(ctx.config);
      const info = await diagnoseYtDlp(ctx.config, { install: false });
      await ctx.reply(`yt-dlp local atualizado: *${info.version}*.`);
    }
  });

  const register = ({ name, aliases = [], mode, site = '', description }) => registry.register({
    name,
    aliases,
    category: 'downloads',
    usage: '<nome ou link>',
    description,
    heavy: true,
    execute: async (ctx) => {
      const query = validatedDownloadQuery(requireText(ctx, `Use: ${ctx.config.prefix}${name} nome ou link`), site);
      let result;
      try {
        result = await downloadWithPlayFallback(ctx, query, mode, downloaders);
      } catch (error) {
        ctx.logger?.warn?.({ err: error, command: name }, 'Falha no downloader');
        await ctx.send({
          text: `🥺 ${error?.message || 'Não consegui baixar essa mídia agora.'}`,
          sakuraStyle: false
        });
        return;
      }

      if (mode === 'audio') {
        // O áudio vai primeiro: não atrasar a música por imagem ou legenda.
        // Quem preferir o cartão antigo pode ativá-lo explicitamente.
        await ctx.send({
          audio: result.buffer,
          mimetype: 'audio/mpeg',
          fileName: result.filename,
          ptt: false,
          sakuraStyle: false,
          skipCommandImage: true
        });
        if (ctx.config.downloader?.showMusicCard === true) {
          await sendMusicFound(ctx, result);
        }
      } else {
        await ctx.send({
          video: result.buffer,
          mimetype: 'video/mp4',
          fileName: result.filename,
          caption: `📥 ${result.filename}\n${formatBytes(result.size)}${detailLine(result)}\nMotor: *${result.strategy === 'yuta-savetube' ? 'Yuta Play' : 'yt-dlp local'}*`
        });
      }
    }
  });

  register({
    name: 'play',
    aliases: ['play2', 'play_audio', 'playaudio', 'playmp3', 'ytaudio', 'ytmp3', 'yt', 'musica', 'baixaraudio'],
    mode: 'audio',
    site: 'youtube',
    description: 'Pesquisa ou baixa áudio do YouTube pelo yt-dlp local; Yuta Play é fallback.'
  });

  register({
    name: 'playvideo',
    aliases: ['playvid', 'play_video', 'playmp4', 'video', 'ytvideo', 'ytmp4', 'youtubevideo', 'baixarvideo', 'facebook', 'twitter'],
    mode: 'video',
    description: 'Baixa vídeos do YouTube e de links compatíveis pelo yt-dlp local.'
  });

  registry.register({
    name: 'playdoc', aliases: ['musicadoc', 'audiodoc'], category: 'downloads', usage: '<nome ou link>',
    description: 'Envia a música como documento MP3, comando migrado do YutaBot.', heavy: true,
    execute: async (ctx) => {
      const query = validatedDownloadQuery(requireText(ctx, `Use: ${ctx.config.prefix}playdoc nome ou link`), 'youtube');
      try {
        const result = await downloadWithPlayFallback(ctx, query, 'audio', downloaders);
        await ctx.send({
          document: result.buffer,
          mimetype: 'audio/mpeg',
          fileName: result.filename,
          caption: `📃 ${result.filename}\n${formatBytes(result.size)}`
        });
      } catch (error) {
        await ctx.reply(`🥺 ${error?.message || 'Não consegui preparar o documento.'}`);
      }
    }
  });

  registry.register({
    name: 'ytsearch', aliases: ['pesquisa_yt', 'pesquisayoutube', 'buscarvideo'], category: 'downloads', usage: '<pesquisa>',
    description: 'Pesquisa vídeos do YouTube pelo yt-dlp local, com fallback Yuta Play.', heavy: true,
    execute: async (ctx) => {
      const query = requireText(ctx, `Use: ${ctx.config.prefix}ytsearch nome do vídeo`);
      try {
        const results = await searchWithYtDlp(ctx.config, query, 6)
          .catch(async (error) => {
            ctx.logger?.warn?.({ err: error }, 'Pesquisa local indisponível; tentando Yuta Play');
            if (ctx.config.downloader?.useYutaPlay === false) throw error;
            return searchWithYutaPlay(query, 6);
          });
        if (!results.length) return ctx.reply('🥺 Não encontrei vídeos para essa pesquisa.');
        await ctx.reply(`🔎 *RESULTADOS DO YOUTUBE*\n\n${results.map(formatSearchResult).join('\n\n')}`);
      } catch (error) {
        await ctx.reply(`🥺 ${error?.message || 'Não consegui pesquisar no YouTube.'}`);
      }
    }
  });

  register({
    name: 'tiktok',
    aliases: ['tt', 'tiktokvideo', 'baixartiktok'],
    mode: 'tiktok',
    site: 'tiktok',
    description: 'Baixa vídeo de links TikTok (inclusive vt.tiktok.com) pelo yt-dlp local.'
  });

  register({
    name: 'instagram',
    aliases: ['insta', 'ig', 'instareels', 'baixarinsta'],
    mode: 'video',
    site: 'instagram',
    description: 'Baixa vídeos e Reels públicos do Instagram por link usando yt-dlp local.'
  });
}
