import fs from 'node:fs/promises';
import path from 'node:path';
import { listFilesRecursive, pick } from './helpers.js';
import { buildClassicAudioMessage } from '../lib/classic-audio.js';
import { downloadMessageMedia, mediaInfo, normalizeImageForWhatsApp, toWebp } from '../lib/media.js';
import {
  buildAudioTriggerIndex,
  isCommandOnlyAudio,
  isLaughText,
  normalizeClassicText,
  logoAssetMap,
  resolveAutomaticAudioTrigger,
  listClassicStickerTriggers
} from '../lib/classic-reactions.js';
import { BufferCache } from '../lib/buffer-cache.js';

function normalizeAssetName(file) {
  return path.basename(file, path.extname(file))
    .replace(/#U([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').replace(/[^a-z0-9_-]/g, '');
}

function normalizeFunImageName(value) {
  return path.basename(String(value || ''), path.extname(String(value || '')))
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const FUN_IMAGE_ALIASES = Object.freeze({
  acao: 'acao', ação: 'acao', imunda: 'imunda',
  silencio: 'silencio', silêncio: 'silencio',
  sexy: 'secsu', secsu: 'secsu',
  fofo: 'fofa', fofinho: 'fofinha', fofinha: 'fofinha',
  rindo: 'risada', rir: 'risada', olá: 'oi', ola: 'oi'
});

function resolveFunAlias(value) {
  const normalized = normalizeFunImageName(value);
  return FUN_IMAGE_ALIASES[normalized] || normalized;
}


function decodedAssetBase(file) {
  return path.basename(file, path.extname(file))
    .replace(/#U([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

const NAMED_STICKER_ALIASES = Object.freeze({
  oi: ['oi', 'oie', 'ola', 'olá'],
  oie: ['oie', 'oi'],
  oie2: ['oie', 'oi'],
  hum: ['hum', 'hmm'],
  hum2: ['hum', 'hmm'],
  fofa: ['fofa', 'sakura fofa', 'bot fofa'],
  fofa1: ['fofa', 'fofinha'],
  fofa4: ['fofa', 'fofinha'],
  fds: ['fds', 'foda se', 'fodase'],
  efoda: ['foda', 'e foda', 'eh foda'],
  pato: ['pato', 'pega o pato'],
  quesaco: ['que saco', 'q saco'],
  xandao: ['xandao', 'xandão'],
  boanoite: ['boa noite'],
  bomdia: ['bom dia'],
  comovai: ['como vai', 'tudo bem'],
  'pai-papai': ['pai', 'papai'],
  'trabalhar-trampar': ['trabalhar', 'trampar'],
  preguiça: ['preguica', 'preguiça'],
  carai: ['carai', 'caralho'],
  secsu: ['secsu', 'sexy'],
  pfv: ['pfv', 'por favor'],
  quefoi: ['que foi', 'q foi'],
  erareal: ['era real', 'e real'],
  erafake: ['era fake', 'e fake'],
  soninho: ['soninho', 'sono'],
  alo: ['alo', 'alô'],
  dancar: ['dancar', 'dançar'],
  cortarocabelo: ['cortar o cabelo', 'cortei o cabelo']
});

function buildNamedStickerResolver(files) {
  const index = new Map();
  const phrases = [];
  for (const file of files) {
    const rawBase = decodedAssetBase(file);
    const canonical = normalizeClassicText(rawBase.replace(/[-_]+/g, ' '));
    const keys = new Set([canonical]);
    for (const part of rawBase.split(/[-_]+/)) keys.add(normalizeClassicText(part));
    const aliasKey = normalizeClassicText(rawBase).replace(/\s+/g, '');
    for (const alias of NAMED_STICKER_ALIASES[rawBase] || NAMED_STICKER_ALIASES[aliasKey] || []) {
      keys.add(normalizeClassicText(alias));
    }
    for (const key of keys) {
      if (!key) continue;
      const list = index.get(key) || [];
      list.push(file);
      index.set(key, list);
      phrases.push([key, file]);
    }
  }
  const uniquePhrases = [...new Set(phrases.map(([phrase]) => phrase))]
    .sort((a, b) => b.length - a.length)
    .map((phrase) => [phrase]);
  const phraseBuckets = new Map();
  uniquePhrases.forEach((pair, rank) => {
    const firstWord = pair[0].split(/\s+/)[0];
    if (!firstWord) return;
    const rows = phraseBuckets.get(firstWord) || [];
    rows.push({ pair, rank });
    phraseBuckets.set(firstWord, rows);
  });
  return { index, phrases: uniquePhrases, phraseBuckets };
}

function pickDeterministic(files, text) {
  if (!files?.length) return null;
  let hash = 0;
  for (const char of String(text || '')) hash = ((hash << 5) - hash + char.codePointAt(0)) | 0;
  return files[Math.abs(hash) % files.length];
}

function normalizeCategory(value) {
  const normalized = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').replace(/^figurinhas?-?/, '').replace(/[^a-z0-9]/g, '');
  const aliases = {
    emojis: 'emoji', memes: 'meme', coreano: 'coreana', coreanas: 'coreana',
    desenhos: 'desenho', engracada: 'engracadas', engracado: 'engracadas',
    engracados: 'engracadas', raivas: 'raiva', logo: 'logos', aleatorio: 'aleatoria', random: 'aleatoria'
  };
  return aliases[normalized] || normalized;
}

function numericAssetSort(a, b) {
  const aa = path.basename(a, path.extname(a));
  const bb = path.basename(b, path.extname(b));
  const na = Number(aa.replace(/\D/g, ''));
  const nb = Number(bb.replace(/\D/g, ''));
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return aa.localeCompare(bb, 'pt-BR', { numeric: true });
}

function buildStickerCatalog(stickerFiles, logoFiles, stickerDir) {
  const catalog = new Map();
  const add = (category, file) => {
    const key = normalizeCategory(category) || 'geral';
    const list = catalog.get(key) || [];
    list.push(file);
    catalog.set(key, list);
  };
  for (const file of stickerFiles) {
    const folder = path.relative(stickerDir, file).split(path.sep)[0] || 'geral';
    add(folder, file);
  }
  for (const file of logoFiles) add('logos', file);
  for (const list of catalog.values()) list.sort(numericAssetSort);
  return catalog;
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { return fallback; }
}

async function existingFile(file) {
  try { await fs.access(file); return file; }
  catch { return null; }
}

const stickerAssetCache = new BufferCache({
  maxBytes: process.env.SAKURA_CACHE_PROFILE === 'heavy'
    ? 128 * 1024 * 1024
    : 48 * 1024 * 1024,
  ttlMs: process.env.SAKURA_CACHE_PROFILE === 'heavy'
    ? 8 * 60 * 60_000
    : 60 * 60_000
});
const stickerAssetPending = new Map();

async function readStickerAsset(file) {
  const stat = await fs.stat(file);
  const key = `${path.resolve(file)}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  const cached = stickerAssetCache.get(key);
  if (cached) return cached;
  const existing = stickerAssetPending.get(key);
  if (existing) return existing;

  const task = (async () => {
    const buffer = await fs.readFile(file);
    const sticker = /\.webp$/i.test(file) ? buffer : await toWebp(buffer);
    stickerAssetCache.set(key, sticker);
    return sticker;
  })().finally(() => stickerAssetPending.delete(key));
  stickerAssetPending.set(key, task);
  return task;
}

async function readFunImageAsset(file) {
  const buffer = await fs.readFile(file);
  return normalizeImageForWhatsApp(buffer).catch(() => buffer);
}

export async function createAssetCommands(registry, config) {
  const audioDir = path.join(config.assetsPath, 'audios');
  const readyAudioDir = path.join(config.assetsPath, 'audios-ready');
  const stickerDir = path.join(config.assetsPath, 'FIGURINHAS');
  const logoDir = path.join(config.assetsPath, 'logos');
  const namedStickerDir = path.join(config.assetsPath, 'figu');
  const funImageDir = path.join(config.assetsPath, 'brincadeiras');

  const sourceAudioFiles = (await listFilesRecursive(audioDir)).filter((file) => /\.(m4a|mp3|ogg|opus|wav)$/i.test(file) && !file.includes(`${path.sep}.mp3-cache${path.sep}`) && !file.includes(`${path.sep}.ptt-cache${path.sep}`));
  const readyAudioFiles = (await listFilesRecursive(readyAudioDir)).filter((file) => /\.mp3$/i.test(file));
  const stickerFiles = (await listFilesRecursive(stickerDir)).filter((file) => /\.(webp|png|jpe?g)$/i.test(file));
  const baseLogoFiles = (await listFilesRecursive(logoDir)).filter((file) => /\.(webp|png|jpe?g)$/i.test(file));
  const namedStickerFiles = (await listFilesRecursive(namedStickerDir)).filter((file) => /\.(webp|png|jpe?g)$/i.test(file));
  const logoFiles = [...baseLogoFiles, ...namedStickerFiles];
  const funImageFiles = (await listFilesRecursive(funImageDir)).filter((file) => /\.(png|jpe?g|webp)$/i.test(file));

  const sourceMap = new Map(sourceAudioFiles.map((file) => [normalizeAssetName(file), file]));
  const readyMap = new Map(readyAudioFiles.map((file) => [normalizeAssetName(file), file]));
  const audioMap = new Map();
  for (const [name, source] of sourceMap) audioMap.set(name, readyMap.get(name) || source);
  for (const [name, ready] of readyMap) if (!audioMap.has(name)) audioMap.set(name, ready);

  const triggerManifest = await readJson(path.join(config.rootDir, 'data', 'audio-triggers.json'), {});
  const funImageManifest = await readJson(path.join(config.rootDir, 'data', 'fun-images.json'), {});
  const funFilesByName = new Map(funImageFiles.map((file) => [path.basename(file).toLocaleLowerCase('pt-BR'), file]));
  const funFilesByKey = new Map(funImageFiles.map((file) => [normalizeFunImageName(file), file]));
  const defaultFunImage = funFilesByName.get(String(funImageManifest.default || 'sakura.jpg').toLocaleLowerCase('pt-BR'))
    || funImageFiles[0] || null;
  const menuImage = await existingFile(path.join(config.assetsPath, 'menu.jpg'));
  const audioTriggerIndex = buildAudioTriggerIndex(triggerManifest, audioMap.keys());
  const stickerCatalog = buildStickerCatalog(stickerFiles, logoFiles, stickerDir);
  const allStickerFiles = [...stickerFiles, ...logoFiles];
  const namedStickerResolver = buildNamedStickerResolver(namedStickerFiles);
  const logoLookup = logoAssetMap(logoFiles);
  const stickerTriggerCatalog = new Map();
  const addStickerTrigger = (triggerValue, files = [], source = 'codigo') => {
    const trigger = normalizeClassicText(triggerValue);
    if (!trigger) return;
    const current = stickerTriggerCatalog.get(trigger) || { trigger, files: [], sources: [] };
    current.files = [...new Set([...current.files, ...(files || []).filter(Boolean)])];
    current.sources = [...new Set([...current.sources, source])];
    stickerTriggerCatalog.set(trigger, current);
  };
  for (const [trigger, files] of namedStickerResolver.index) addStickerTrigger(trigger, files, 'arquivo-nomeado');
  for (const entry of listClassicStickerTriggers()) {
    addStickerTrigger(
      entry.trigger,
      (entry.files || []).map((name) => logoLookup.get(String(name).toLocaleLowerCase('pt-BR'))).filter(Boolean),
      'regra-classica'
    );
  }
  for (const [trigger, file] of funFilesByKey) addStickerTrigger(trigger, [file], 'imagem-reacao');

  function resolveFunImageByName(value) {
    const key = resolveFunAlias(value);
    if (!key) return null;
    return funFilesByKey.get(key) || null;
  }

  function resolveAssignedImage(commandName) {
    const filename = funImageManifest[String(commandName || '').toLocaleLowerCase('pt-BR')];
    return filename
      ? funFilesByName.get(String(filename).toLocaleLowerCase('pt-BR')) || resolveFunImageByName(filename)
      : null;
  }

  function resolveNamedReactionSticker(value) {
    const text = normalizeClassicText(value);
    if (!text) return null;
    const exact = namedStickerResolver.index.get(text);
    if (exact?.length) return pickDeterministic(exact, text);

    const words = text.split(/\s+/).filter(Boolean);
    if (words.length > 5) return null;
    const surrounded = ` ${text} `;
    const candidates = new Map();
    for (const token of new Set(words)) {
      for (const entry of namedStickerResolver.phraseBuckets.get(token) || []) {
        const phrase = entry.pair[0];
        const previous = candidates.get(phrase);
        if (!previous || entry.rank < previous.rank) candidates.set(phrase, entry);
      }
    }
    for (const { pair: [phrase] } of [...candidates.values()].sort((a, b) => a.rank - b.rank)) {
      if (!phrase) continue;
      if (phrase.split(/\s+/).length === 1 && words.length > 3) continue;
      if (!surrounded.includes(` ${phrase} `)) continue;
      const files = namedStickerResolver.index.get(phrase);
      if (files?.length) return pickDeterministic(files, text);
    }
    return null;
  }

  function funImageCatalogText(prefix) {
    const names = [...funFilesByKey.keys()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    return [
      `🎭 *Imagens de brincadeiras (${names.length})*`,
      names.map((name) => `• ${name}`).join('\n'),
      '',
      `Use ${prefix}brincadeira <nome>.`,
      `Também funciona diretamente: ${prefix}acao, ${prefix}fome, ${prefix}silencio...`,
      'No chat, escrever somente o nome da reação também envia a imagem.'
    ].join('\n');
  }

  function stickerCatalogText(prefix) {
    const lines = [...stickerCatalog.entries()].sort(([a], [b]) => a.localeCompare(b, 'pt-BR'))
      .map(([category, files]) => `• *${category}* — ${files.length}`);
    return [
      `🎨 *Acervo de figurinhas (${allStickerFiles.length})*`, ...lines, '',
      `Use ${prefix}figurinha <categoria> <número>.`,
      `Exemplo: ${prefix}figurinha meme 10`,
      'Sem número, envia uma aleatória da categoria.'
    ].join('\n');
  }

  function resolveSticker(categoryValue, numberValue = '') {
    const category = normalizeCategory(categoryValue);
    if (!category || category === 'aleatoria' || category === 'todas') return pick(allStickerFiles);
    const files = stickerCatalog.get(category);
    if (!files?.length) return null;
    if (!numberValue) return pick(files);
    const requested = String(numberValue).replace(/\D/g, '');
    if (!requested) return pick(files);
    return files.find((file) => path.basename(file, path.extname(file)).replace(/\D/g, '') === requested)
      || files[Number(requested) - 1] || null;
  }

  registry.register({
    name: 'audiomenu', aliases: ['menuaudio'], category: 'áudios', description: 'Lista todos os áudios clássicos e seus gatilhos.',
    execute: async (ctx) => {
      const names = [...audioMap.keys()].sort();
      const lines = names.map((name) => {
        if (name === 'qsaco') return '• *qsaco* — somente ao marcar a Aiko';
        const examples = triggerManifest[name]?.slice(0, 3);
        return `• *${name}* — ${(examples?.length ? examples : [name]).join(' / ')}`;
      });
      await ctx.reply([`🎧 *Áudios clássicos (${names.length})*`, `Use ${ctx.config.prefix}audio nome ou escreva uma das frases abaixo.`, '', ...lines].join('\n'));
    }
  });

  registry.register({
    name: 'audio', category: 'áudios', usage: '<nome|buscar termo>', description: 'Envia um áudio clássico reproduzível.',
    execute: async (ctx) => {
      const normalized = ctx.argText.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
      const query = normalized.replace(/[^a-z0-9_-]/g, '');
      if (!query) throw new Error(`Use ${ctx.config.prefix}audio nome.`);
      if (isCommandOnlyAudio(query)) {
        const messages = {
          menu: `O áudio menu só funciona em ${ctx.config.prefix}menu.`,
          ban: `O áudio de ban só funciona em ${ctx.config.prefix}ban.`,
          banido: 'O áudio de banido só funciona após um banimento.',
          vip: `O áudio VIP só toca quando alguém sem VIP tenta abrir ${ctx.config.prefix}menuvip.`,
          qsaco: 'O áudio qsaco só toca quando alguém marca a Aiko de verdade.'
        };
        throw new Error(messages[query] || 'Esse áudio é reservado para uma ação específica.');
      }
      if (ctx.args[0]?.toLocaleLowerCase('pt-BR') === 'buscar') {
        const term = ctx.args.slice(1).join('').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
        const matches = [...audioMap.keys()].filter((name) => name.includes(term)).slice(0, 60);
        return ctx.reply(matches.length ? matches.join(', ') : 'Nenhum áudio encontrado.');
      }
      const file = audioMap.get(query);
      if (!file) throw new Error('Áudio não encontrado. Use !audiomenu ou !audio buscar termo.');
      await ctx.send({ ...(await buildClassicAudioMessage(file, ctx.logger)), sakuraStyle: false });
    }
  });

  registry.register({
    name: 'brincadeiras', aliases: ['brincadeirasacervo', 'imagensbrincadeira', 'reacoesimagem'],
    category: 'diversão', description: 'Lista todas as imagens de reação disponíveis.',
    execute: async (ctx) => ctx.reply(funImageCatalogText(ctx.config.prefix))
  });

  registry.register({
    name: 'brincadeira', aliases: ['imagembrincadeira', 'reacaoimagem'], category: 'diversão',
    usage: '<nome>', description: 'Envia uma imagem de reação do acervo brincadeiras.',
    execute: async (ctx) => {
      if (!ctx.argText) return ctx.reply(funImageCatalogText(ctx.config.prefix));
      const file = resolveFunImageByName(ctx.argText);
      if (!file) throw new Error(`Imagem não encontrada. Use ${ctx.config.prefix}brincadeiras.`);
      await ctx.send({
        sticker: await readStickerAsset(file),
        sakuraStyle: false
      });
    }
  });

  registry.register({name:'setbrincadeirafoto',aliases:['setrankfoto','setfunfoto'],category:'dono',ownerOnly:true,usage:'<comando>',description:'Define uma foto própria para brincadeira ou ranking.',execute:async(ctx)=>{
    const name=normalizeAssetName(ctx.args[0]||'');if(!name)throw new Error(`Use ${ctx.config.prefix}setbrincadeirafoto rankcorno respondendo a uma foto.`);
    const direct=mediaInfo(ctx.message?.message).type==='imageMessage',quoted=mediaInfo(ctx.quoted?.message).type==='imageMessage',msg=direct?ctx.message:(quoted?ctx.quoted:null);if(!msg)throw new Error('Envie uma foto ou responda a uma foto.');
    if(mediaInfo(msg.message).fileLength>12*1024*1024)throw new Error('A imagem precisa ter no máximo 12 MB.');const jpeg=await normalizeImageForWhatsApp(await downloadMessageMedia(ctx.sock,msg,ctx.logger,{timeoutMs:30_000}));
    const filename=`custom-${name}.jpg`,file=path.join(funImageDir,filename),tmp=`${file}.tmp-${process.pid}`;await fs.mkdir(funImageDir,{recursive:true});await fs.writeFile(tmp,jpeg);await fs.rename(tmp,file);
    funImageManifest[name]=filename;funFilesByName.set(filename.toLocaleLowerCase('pt-BR'),file);funFilesByKey.set(normalizeFunImageName(filename),file);if(!funImageFiles.includes(file))funImageFiles.push(file);
    const mf=path.join(config.rootDir,'data','fun-images.json'),mt=`${mf}.tmp-${process.pid}`;await fs.writeFile(mt,`${JSON.stringify(funImageManifest,null,2)}\n`,'utf8');await fs.rename(mt,mf);await ctx.reply(`🖼️ Foto de *${name}* atualizada e aplicada imediatamente.`);
  }});
  registry.register({name:'listarfotosbrincadeiras',aliases:['rankfotos','fotosbrincadeiras'],category:'dono',ownerOnly:true,description:'Lista fotos configuradas.',execute:async(ctx)=>{const rows=Object.entries(funImageManifest).filter(([k])=>k!=='default').sort(([a],[b])=>a.localeCompare(b,'pt-BR')).map(([k,f])=>`• ${k} → ${f}`);await ctx.reply(rows.length?`🖼️ *Fotos configuradas*\n\n${rows.join('\n')}`:'Nenhuma foto personalizada foi configurada.');}});

  registry.register({
    name: 'figurinhasacervo', aliases: ['acervofigu', 'catalogofigu', 'catálogofigu'],
    category: 'figurinhas', description: 'Lista todas as categorias do acervo de figurinhas.',
    execute: async (ctx) => ctx.reply(stickerCatalogText(ctx.config.prefix))
  });

  registry.register({
    name: 'figurinha', aliases: ['figuacervo', 'stickeracervo', 'figuget'], category: 'figurinhas',
    usage: '<categoria> [número]', description: 'Envia qualquer figurinha do acervo pelo nome da categoria e número.',
    execute: async (ctx) => {
      if (!ctx.args.length) return ctx.reply(stickerCatalogText(ctx.config.prefix));
      const file = resolveSticker(ctx.args[0], ctx.args[1]);
      if (!file) throw new Error(`Categoria ou número inválido. Use ${ctx.config.prefix}figurinhasacervo.`);
      await ctx.send({ sticker: await readStickerAsset(file), sakuraStyle: false });
    }
  });

  registry.register({
    name: 'pacotefigu', aliases: ['figurandom', 'figu-aleatoria'], category: 'figurinhas', description: 'Envia uma figurinha antiga aleatória.',
    execute: async (ctx) => {
      if (!allStickerFiles.length) throw new Error('O pacote de figurinhas está vazio.');
      await ctx.send({ sticker: await readStickerAsset(pick(allStickerFiles)), sakuraStyle: false });
    }
  });

  return {
    audioMap, audioTriggerIndex, triggerManifest, stickerFiles, allStickerFiles, stickerCatalog,
    logoFiles, namedStickerFiles, logoMap: logoLookup, funImageFiles, funImageManifest, funFilesByKey,
    menuImage, defaultFunImage, resolveAssignedImage,
    resolveFunImage(commandName) { return resolveAssignedImage(commandName) || defaultFunImage; },
    resolveFunImageByName,
    resolveAutomaticFunImage(value) {
      const normalized = normalizeFunImageName(value);
      if (!normalized || normalized.split(/\s+/).length > 2) return null;
      return resolveFunImageByName(normalized);
    },
    readFunImageAsset,
    funImageCatalogText,
    resolveAudio(value) { return audioMap.get(normalizeAssetName(String(value || ''))); },
    resolveAudioTrigger(value) {
      const name = resolveAutomaticAudioTrigger(value, audioMap, audioTriggerIndex);
      return isCommandOnlyAudio(name) ? null : name;
    },
    resolveReactionSticker(value) {
      if (isLaughText(value)) {
        // Risadas como KKKKK, hahaha e rsrs usam sempre a arte risada.png.
        return resolveFunImageByName('risada')
          || pick(stickerCatalog.get('engracadas') || stickerCatalog.get('meme') || stickerCatalog.get('emoji') || allStickerFiles);
      }
      return resolveNamedReactionSticker(value);
    },
    readStickerAsset,
    listAutomaticStickerTriggers() {
      return [...stickerTriggerCatalog.values()]
        .map((entry) => ({
          trigger: entry.trigger,
          files: [...entry.files],
          sources: [...entry.sources]
        }))
        .sort((a, b) => a.trigger.localeCompare(b.trigger, 'pt-BR'));
    },
    stickerAssetCacheStatus() { return stickerAssetCache.status(); },
    clearStickerAssetCache() { return stickerAssetCache.clear(); },
    trimStickerAssetCache(ratio = 0.5) { return stickerAssetCache.trim(ratio); },
    resolveSticker
  };
}
