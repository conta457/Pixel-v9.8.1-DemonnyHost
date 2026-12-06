import { createHash } from 'node:crypto';
import {
  applyStickerImageEffect,
  assertAnimatedStickerDuration,
  assertMediaLimit,
  downloadMessageMedia,
  mediaInfo,
  probeMediaDuration,
  toWebp,
  STICKER_FREE_FPS,
  STICKER_VIP_FPS,
  STICKER_TARGET_BYTES,
  STICKER_IMAGE_EFFECTS,
  transformAudio,
  videoStickerAudio,
  webpToPng,
  webpToMp4
} from '../lib/media.js';
import {
  normalizeStickerMetadata,
  processAnimatedGifToSticker,
  processStaticSticker
} from '../lib/sticker-service.js';
import { BufferCache } from '../lib/buffer-cache.js';
import { addStickerMetadata } from '../lib/sticker-metadata.js';
import { findMessageContent, digitsFromJid } from '../lib/message.js';
import { PINK_SIGILS } from '../lib/sakura-style.js';

// Cache pequeno e limitado por bytes. Ele acelera repetições sem deixar a RAM
// crescer sem controle na Raspberry.
const stickerCache = new BufferCache({ maxBytes: 32 * 1024 * 1024, ttlMs: 20 * 60_000 });
const effectCache = new BufferCache({ maxBytes: 40 * 1024 * 1024, ttlMs: 20 * 60_000 });
const mediaCreationCooldowns = new Map();

function cooldownSeconds(ctx, kind, fallback) {
  const configured = Number(ctx?.config?.media?.cooldowns?.[kind]);
  return Math.max(0, Number.isFinite(configured) ? configured : fallback);
}

function reserveMediaCooldown(ctx, kind, fallbackSeconds) {
  if (ctx?.isOwner) return () => {};
  const sender = String(ctx?.senderAliases?.[0] || ctx?.sender || 'unknown');
  const seconds = cooldownSeconds(ctx, kind, fallbackSeconds);
  if (!seconds) return () => {};
  const key = `${kind}:${sender}`;
  const now = Date.now();
  const until = Number(mediaCreationCooldowns.get(key) || 0);
  if (until > now) {
    throw new Error(`Aguarde ${Math.ceil((until - now) / 1000)} segundo(s) antes de criar outra mídia desse tipo.`);
  }
  const reservedUntil = now + seconds * 1_000;
  mediaCreationCooldowns.set(key, reservedUntil);
  if (mediaCreationCooldowns.size > 20_000) {
    for (const [entry, expiresAt] of mediaCreationCooldowns) {
      if (expiresAt <= now) mediaCreationCooldowns.delete(entry);
    }
  }
  // Em caso de falha, libera a reserva atual. Em sucesso o cooldown permanece.
  return (failed = false) => {
    if (failed && mediaCreationCooldowns.get(key) === reservedUntil) mediaCreationCooldowns.delete(key);
  };
}

export function resolveMediaSource(ctx, allowedTypes = []) {
  const candidates = [ctx?.message, ctx?.quoted].filter((item) => item?.message);
  if (!candidates.length) return null;

  const allowed = [...new Set((allowedTypes || []).filter(Boolean))];
  if (!allowed.length) return candidates[0];

  // A mensagem atual sempre é verificada antes da citada. O WhatsApp pode
  // acrescentar messageContextInfo/senderKeyDistributionMessage antes da
  // imageMessage ou encapsular a mídia em deviceSent/viewOnce. Nesses casos,
  // o detector antigo enxergava o metadado como tipo da mensagem e falhava.
  for (const item of candidates) {
    const found = findMessageContent(item.message, allowed);
    if (!found) continue;

    const current = mediaInfo(item.message);
    if (current.type === found.type && current.content === found.content) return item;

    // Normaliza wrappers desconhecidos para que downloadMediaMessage receba a
    // mídia no nível principal, mantendo key/participant necessários ao retry.
    return {
      ...item,
      message: { [found.type]: found.content },
      originalMessage: item.message
    };
  }

  return null;
}

function hashBuffer(buffer, suffix = '') {
  return createHash('sha256').update(buffer).update(String(suffix)).digest('hex');
}

export function stickerFpsFor({ animated = false, isVip = false } = {}) {
  return animated ? (isVip ? STICKER_VIP_FPS : STICKER_FREE_FPS) : 1;
}

function formatBotNumber(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('55') && digits.length === 13) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  if (digits.startsWith('55') && digits.length === 12) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  return `+${digits}`;
}

export function stickerMetadataFor(ctx) {
  const botNumber = digitsFromJid(ctx?.sock?.user?.id || ctx?.sock?.user?.lid || '');
  const name = String(ctx?.config?.name || 'Pixel').trim() || 'Pixel';
  const number = formatBotNumber(botNumber);
  return {
    packName: `${PINK_SIGILS[1]} ${name}`,
    author: number ? `${PINK_SIGILS[0]} ${number}` : `${PINK_SIGILS[0]} Bot oficial`,
    emojis: ['🌸', '🎀', '🩷']
  };
}

// Handler novo, integrado ao serviço MRX adaptado. Substitui o conversor
// anterior sem remover os nomes/atalhos usados pelos grupos existentes.
async function handleSticker(ctx) {
  const source = resolveMediaSource(ctx, ['imageMessage', 'videoMessage']);
  if (!source) throw new Error('Envie uma imagem ou vídeo com o comando, ou responda à mídia.');
  assertMediaLimit(source, ctx.config.maxMediaMB);
  const info = mediaInfo(source.message);
  if (!['imageMessage', 'videoMessage'].includes(info.type)) {
    throw new Error('A mídia precisa ser uma imagem ou vídeo.');
  }

  const animated = info.type === 'videoMessage';
  if (animated) assertAnimatedStickerDuration(info.durationSeconds);
  const releaseCooldown = reserveMediaCooldown(
    ctx,
    animated ? 'videoStickerSeconds' : 'imageStickerSeconds',
    animated ? (ctx.isVip ? 15 : 30) : 5
  );

  try {
    const fps = stickerFpsFor({ animated, isVip: ctx.isVip });
    const input = await downloadMessageMedia(ctx.sock, source, ctx.logger, { attempts: 3 });

    if (animated && !info.durationSeconds) {
      const measuredDuration = await probeMediaDuration(input).catch(() => 0);
      assertAnimatedStickerDuration(measuredDuration);
    }

    const options = (ctx.args || []).map((arg) => String(arg).toLocaleLowerCase('pt-BR'));
    const fit = options.some((arg) => ['inteira', 'completa', 'contain', 'semcortar'].includes(arg)) ? 'contain' : 'cover';
    const includeVideoAudio = animated && !options.some((arg) => ['semaudio', 'mudo', 'silencioso'].includes(arg));
    const metadata = normalizeStickerMetadata({
      ...stickerMetadataFor(ctx),
      username: ctx.aiSenderName || ctx.message?.pushName || '',
      botName: `${PINK_SIGILS[1]} ${ctx.config.name || 'Pixel'}`
    });
    const cacheKey = hashBuffer(
      input,
      `${animated}:${fps}:${fit}:v8-mrx-512-exif:${metadata.packName}:${metadata.author}`
    );
    let sticker = stickerCache.get(cacheKey);
    if (!sticker) {
      const settings = {
        fps,
        fit,
        maxBytes: Number(ctx.config.media?.stickers?.maxBytes) || STICKER_TARGET_BYTES
      };
      sticker = animated
        ? await processAnimatedGifToSticker(input, metadata, settings)
        : await processStaticSticker(input, metadata, settings);
      stickerCache.set(cacheKey, sticker);
    }

    await ctx.send({ sticker, sakuraStyle: false });
    if (includeVideoAudio) {
      try {
        const audio = await videoStickerAudio(input);
        if (audio) {
          await ctx.send({
            audio,
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true,
            fileName: 'aiko-fig-audio.ogg',
            sakuraStyle: false
          });
        }
      } catch (error) {
        // A figurinha já foi enviada: um erro no som não deve invalidá-la.
        ctx.logger?.warn?.({ err: error }, 'Não foi possível enviar o áudio da figurinha em vídeo');
      }
    }
    releaseCooldown(false);
  } catch (error) {
    releaseCooldown(true);
    throw error;
  }
}

export function registerMediaCommands(registry, services = {}) {
  services.clearStickerCaches = () => {
    const count = stickerCache.status().items + effectCache.status().items;
    stickerCache.clear();
    effectCache.clear();
    return count;
  };
  services.mediaCacheStatus = () => ({ stickers: stickerCache.status(), effects: effectCache.status() });
  registry.register({
    name: 'sticker',
    aliases: ['s', 'f', 'fig', 'figu', 'figaudio'],
    category: 'figurinhas',
    usage: '[inteira] [semaudio]',
    description: 'Cria figurinha de imagem ou vídeo; vídeos com som também enviam o áudio separado. Use semaudio para enviar só a figurinha.',
    heavy: true, queueType: 'stickers',
    execute: async (ctx) => handleSticker(ctx)
  });

  registry.register({
    name: 'fig60',
    aliases: ['sticker60', 'figu60', 's60', 'f60'],
    category: 'figurinhas',
    description: 'Figurinha animada em 60 FPS (VIP) ou 24 FPS; em vídeo com som envia o áudio separado.',
    heavy: true, queueType: 'stickers',
    execute: async (ctx) => handleSticker(ctx)
  });

  registry.register({
    name: 'toimg',
    aliases: ['figtoimg', 'sticker2img', 'sticker2png'],
    category: 'figurinhas',
    description: 'Converte a figurinha respondida em imagem PNG. Em figurinhas animadas, extrai o primeiro quadro.',
    heavy: true,
    queueType: 'stickers',
    execute: async (ctx) => {
      const source = resolveMediaSource(ctx, ['stickerMessage']);
      if (!source) throw new Error('Responda a uma figurinha com !toimg.');
      const input = await downloadMessageMedia(ctx.sock, source, ctx.logger, { attempts: 3 });
      const image = await webpToPng(input);
      await ctx.send({
        image,
        mimetype: 'image/png',
        fileName: 'aiko-figurinha.png',
        caption: '🎀 Figurinha convertida para PNG.',
        sakuraStyle: false
      });
    }
  });

  registry.register({
    name: 'tomp4',
    aliases: ['figtomp4', 'sticker2mp4', 'figmp4'],
    category: 'figurinhas',
    description: 'Converte a figurinha respondida em vídeo MP4. Também funciona com figurinhas estáticas.',
    heavy: true,
    queueType: 'stickers',
    execute: async (ctx) => {
      const source = resolveMediaSource(ctx, ['stickerMessage']);
      if (!source) throw new Error('Responda a uma figurinha com !tomp4.');
      const releaseCooldown = reserveMediaCooldown(ctx, 'videoConversionSeconds', ctx.isVip ? 8 : 15);
      try {
        const input = await downloadMessageMedia(ctx.sock, source, ctx.logger, { attempts: 3 });
        const video = await webpToMp4(input);
        await ctx.send({
          video,
          mimetype: 'video/mp4',
          fileName: 'aiko-figurinha.mp4',
          caption: '🎀 Figurinha convertida para MP4.',
          sakuraStyle: false
        });
        releaseCooldown(false);
      } catch (error) {
        releaseCooldown(true);
        throw error;
      }
    }
  });


  registry.register({
    name: 'take',
    aliases: ['roubarfig', 'renomearfig', 'takefig'],
    category: 'figurinhas',
    usage: '[nome do pacote | autor]',
    description: 'Troca o nome e o autor de uma figurinha usando seu nick como padrão.',
    heavy: true,
    execute: async (ctx) => {
      const source = resolveMediaSource(ctx, ['stickerMessage']);
      if (!source) {
        throw new Error('Responda a uma figurinha com !take.');
      }
      const input = await downloadMessageMedia(ctx.sock, source, ctx.logger, { attempts: 3 });
      const raw = String(ctx.argText || '').trim();
      const parts = raw.split('|').map((part) => part.trim()).filter(Boolean);
      const defaultNick = String(ctx.aiSenderName || ctx.quotedSenderName || `Usuário do ${ctx.config.name || 'Pixel'}`).trim();
      const packName = parts.length >= 2 ? parts[0] : `${PINK_SIGILS[1]} ${ctx.config.name || 'Pixel'}`;
      const author = parts.length >= 2 ? parts[1] : (parts[0] || defaultNick);
      const sticker = addStickerMetadata(input, {
        packName,
        author,
        emojis: ['🌸', '🎀', '🩷']
      });
      await ctx.send({ sticker, sakuraStyle: false });
    }
  });

  registry.register({
    name: 'figefeito',
    aliases: ['efeitofig', 'figeffect', 'stickerfx'],
    category: 'figurinhas',
    usage: '<efeito> + responder imagem ou figurinha',
    description: 'Aplica um efeito visual real e transforma a mídia em figurinha.',
    heavy: true,
    queueType: 'stickers',
    execute: async (ctx) => {
      const effect = String(ctx.args?.[0] || '').trim().toLocaleLowerCase('pt-BR');
      if (!effect || !STICKER_IMAGE_EFFECTS[effect]) {
        throw new Error(`Use ${ctx.config.prefix}figefeito ${Object.keys(STICKER_IMAGE_EFFECTS).join('|')}.`);
      }
      const source = resolveMediaSource(ctx, ['imageMessage', 'stickerMessage']);
      if (!source) throw new Error('Envie ou responda a uma imagem/figurinha.');
      assertMediaLimit(source, ctx.config.maxMediaMB);
      const releaseCooldown = reserveMediaCooldown(ctx, 'imageEffectSeconds', ctx.isVip ? 5 : 10);
      try {
        const input = await downloadMessageMedia(ctx.sock, source, ctx.logger, { attempts: 3 });
        const key = hashBuffer(input, `figefeito:${effect}:v1`);
        let sticker = effectCache.get(key);
        if (!sticker) {
          const effected = await applyStickerImageEffect(input, effect);
          const converted = await toWebp(effected, { animated: false, fit: 'cover' });
          sticker = addStickerMetadata(converted, stickerMetadataFor(ctx));
          effectCache.set(key, sticker);
        }
        await ctx.send({ sticker, sakuraStyle: false });
        releaseCooldown(false);
      } catch (error) {
        releaseCooldown(true);
        throw error;
      }
    }
  });

  // Filtros FFmpeg reais. Cada nome produz uma alteração audível diferente.
  const effects = {
    viraraudio: null,
    audiolento: 'atempo=0.8',
    audiorapido: 'atempo=1.35',
    grave: 'asetrate=44100*0.8,aresample=44100',
    grave2: 'asetrate=44100*0.65,aresample=44100',
    robot: 'afftfilt=real=hypot(re,im)*cos(0):imag=hypot(re,im)*sin(0)',
    hacker: 'highpass=f=180,lowpass=f=3200,acrusher=bits=8:mix=0.55,chorus=0.5:0.8:35:0.4:0.25:2',
    esquilo: 'asetrate=44100*1.35,aresample=44100,atempo=0.9',
    reverse: 'areverse',
    earrape: 'volume=12dB,alimiter=limit=0.95',
    estourar: 'volume=8dB,alimiter=limit=0.95',
    bass: 'bass=g=12',
    bass2: 'bass=g=18',
    vozmenino: 'asetrate=44100*1.2,aresample=44100',
    eco: 'aecho=0.8:0.88:60:0.4',
    telefone: 'highpass=f=300,lowpass=f=3400,acompressor=threshold=-18dB:ratio=4',
    alien: 'asetrate=44100*0.82,aresample=44100,tremolo=f=12:d=0.75,aecho=0.7:0.8:40:0.25',
    vibrato: 'vibrato=f=7:d=0.7',
    tremolo: 'tremolo=f=10:d=0.8'
  };

  for (const [name, filter] of Object.entries(effects)) {
    registry.register({
      name,
      category: 'mídia',
      description: 'Aplica um efeito FFmpeg real ao áudio respondido.',
      heavy: true,
      execute: async (ctx) => {
        const source = resolveMediaSource(ctx, ['audioMessage', 'videoMessage']);
        const type = source && mediaInfo(source.message).type;
        if (!source) throw new Error('Responda a um áudio ou vídeo.');
        assertMediaLimit(source, ctx.config.maxMediaMB);
        const releaseCooldown = reserveMediaCooldown(
          ctx,
          type === 'videoMessage' ? 'videoEffectSeconds' : 'audioEffectSeconds',
          type === 'videoMessage' ? (ctx.isVip ? 15 : 30) : (ctx.isVip ? 10 : 20)
        );
        try {
          const input = await downloadMessageMedia(ctx.sock, source, ctx.logger);
          const key = hashBuffer(input, filter || 'convert');
          let audio = effectCache.get(key);
          if (!audio) {
            audio = await transformAudio(input, filter, 'ogg');
            effectCache.set(key, audio);
          }
          await ctx.send({
            audio,
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true,
            fileName: `${name}.ogg`,
            sakuraStyle: false
          });
          releaseCooldown(false);
        } catch (error) {
          releaseCooldown(true);
          throw error;
        }
      }
    });
  }
}
