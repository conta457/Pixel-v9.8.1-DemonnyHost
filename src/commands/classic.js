import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { displayTag } from '../lib/message.js';
import { findParticipant, getTargetJids, participantIds, sameUser, uniqueIdentityJids } from '../lib/permissions.js';
import { createBratSticker, createClassicCard, createTextSticker } from '../lib/classic-card.js';
import { withTempDir } from '../lib/media.js';
import { runProcess } from '../lib/process.js';
import {
  listInteractionMedia,
  removeInteractionMedia,
  saveInteractionMedia,
  sendInteractionMedia
} from '../lib/interaction-media.js';
import { downloadMessageMedia, mediaInfo } from '../lib/media.js';
import { resolveMediaSource } from './media.js';
import { SAKURA_BRAND, sakuraText } from '../lib/sakura-style.js';
import { ownerDisplayJids } from '../lib/owner-identities.js';
import { onOff, percent, pick, requireText } from './helpers.js';

export const LOGO_COMMANDS = new Set([
  'glitch','glitch2','glitch3','grafity','space','marvel','gameplay','stone','steel','ffbanner','america',
  'mascoteavatar','txtquadrinhos','hackneon','equipemascote','ffavatar','gizquadro','angelglx','wingeffect',
  'angelwing','blackpink','girlmascote','mascotegame','fpsmascote','logogame','3dgold','placaloli','shadow',
  'efeitoneon','cemiterio','metalgold','narutologo','fire','romantic','smoke','papel','lovemsg','lovemsg2',
  'lovemsg3','coffecup','coffecup2','cup','florwooden','lobometal','harryp','txtborboleta','madeira',
  'pornhub','escudo','transformer','demongreen','wetglass','toxic','neondevil','neongreen','lava','halloween',
  'demonfire','thunderv2','thunder','colaq','luxury','berry','matrix','horror','nuvem','neon','neon1','neon2',
  'neon3d','neon3','neve','areia','vidro','style','pink','carbon','tetalblue','jeans','ossos','asfalto',
  'natal','joker','blood','break','fiction','3dstone','lapis','gelo','rainbow','metalfire'
]);

export const REMOVED_IMAGE_EFFECT_COMMANDS = new Set([
  ...LOGO_COMMANDS,
  'legenda','procurado','hitler','preso','lixo','deletef','morto','lgbt','merda','borrar','noturno','wasted','trigger'
]);

const TEXT_STICKER_COMMANDS = new Set([
  'attp','attp2','attp3','attp4','attp5','attp6','ttp','ttp1','ttp2','ttp3','ttp4','ttp5','ttp6',
  'emoji','emoji2','fsticker','sfundo'
]);

export const ACTIONS = {
  beijo: ['deu um beijinho em', '💋'],
  matar: ['derrotou dramaticamente', '⚔️'],
  tapa: ['deu um tapinha em', '🫳'],
  chute: ['deu um chute de brincadeira em', '🦶'],
  bully: ['está implicando com', '😼'],
  cuddle: ['está abraçando', '🧸'],
  hug: ['deu um abraço em', '🤗'],
  lick: ['lambeu', '😹'],
  pat: ['fez carinho em', '🥰'],
  smug: ['olhou com superioridade para', '😏'],
  bonk: ['deu um bonk em', '🔨'],
  yeet: ['arremessou', '💫'],
  blush: ['ficou com vergonha perto de', '☺️'],
  wave: ['acenou para', '👋'],
  highfive: ['bateu aqui com', '🙌'],
  handhold: ['segurou a mão de', '🤝'],
  nom: ['mordeu de leve', '😋'],
  bite: ['mordeu', '🫦'],
  glomp: ['pulou para abraçar', '💗'],
  slap: ['deu um tapa de brincadeira em', '🫣'],
  kill: ['venceu', '🎮'],
  happy: ['ficou feliz com', '🌸'],
  wink: ['piscou para', '😉'],
  dance: ['dançou com', '💃'],
  cringe: ['sentiu vergonha alheia de', '😬'],
  poke: ['cutucou', '👉'],
  kiss: ['beijou', '💋'],
  cry: ['chorou no ombro de', '🥺'],
  smile: ['sorriu para', '😊']
};


const ACTION_ALIASES = Object.freeze({
  beijo: ['beijar'],
  tapa: ['tapinha'],
  chute: ['chutar'],
  cuddle: ['aconchego', 'aconchegar'],
  hug: ['abraco', 'abraço', 'abracar', 'abraçar'],
  lick: ['lamber'],
  pat: ['cafune', 'cafuné', 'carinho', 'acariciar'],
  bonk: ['martelada'],
  wave: ['acenar'],
  highfive: ['bateaqui'],
  handhold: ['daroamao', 'daramão', 'segurarmao', 'segurarmão'],
  nom: ['mordidinha'],
  bite: ['mordida'],
  glomp: ['abracopulo', 'abraçopulo'],
  happy: ['feliz'],
  wink: ['piscar'],
  dance: ['dancar', 'dançar'],
  poke: ['cutucar'],
  kiss: ['beijinho'],
  cry: ['chorar'],
  smile: ['sorrir']
});

const NETFLIX_TITLES = [
  'Dark', 'Arcane', 'Alice in Borderland', 'One Piece', 'Round 6', 'Stranger Things',
  'The Good Place', 'Anne with an E', 'Brooklyn Nine-Nine', 'Cyberpunk: Edgerunners'
];

function safeRegister(registry, definition) {
  const names = [definition.name, ...(definition.aliases || [])]
    .map((name) => String(name).toLocaleLowerCase('pt-BR'));
  if (registry.resolve(names[0])) return false;
  const aliases = (definition.aliases || []).filter((name) => !registry.resolve(name));
  registry.register({ ...definition, aliases });
  return true;
}

function groupIds(ctx) {
  return ctx.metadata?.participants?.map((participant) => participant.id || participant.phoneNumber).filter(Boolean) || [];
}

function targetIdentityJids(ctx, target) {
  const participant = findParticipant(ctx.metadata, target);
  return uniqueIdentityJids([target, participantIds(participant)]);
}

function canonicalInteractionName(ctx, raw) {
  const requested = String(raw || '').trim().toLocaleLowerCase('pt-BR');
  const resolved = requested ? ctx.registry?.resolve?.(requested) : null;
  if (resolved?.name && (Object.hasOwn(ACTIONS, resolved.name) || resolved.name === 'comer')) return resolved.name;
  return requested;
}

async function tts(text) {
  return withTempDir(async (dir) => {
    const wav = path.join(dir, 'fala.wav');
    const mp3 = path.join(dir, 'fala.mp3');
    await runProcess('espeak', ['-v', 'pt-br', '-s', '155', '-w', wav, text], { timeoutMs: 60_000 });
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', wav,
      '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '96k', '-ar', '44100', '-ac', '1', mp3
    ], { timeoutMs: 60_000 });
    return fs.readFile(mp3);
  });
}

function feedbackKey() {
  return `feedback-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

export function registerClassicCommands(registry, { config, legacyCommands, assets }) {
  safeRegister(registry, {
    name: 'nick', aliases: ['fixapessoal'], category: 'geral', description: 'Mostra seu nome e identificador.',
    execute: async (ctx) => ctx.send({
      text: `🎀 *Perfil pessoal*\nNome: ${ctx.message.pushName || 'não informado'}\nNúmero: ${displayTag(ctx.sender)}`,
      mentions: [ctx.sender]
    })
  });

  safeRegister(registry, {
    name: 'level', aliases: ['ranklevel'], category: 'geral', description: 'Mostra o nível calculado pela atividade.',
    execute: async (ctx) => {
      const user = ctx.store.getUser(ctx.sender);
      const xp = (user.messages || 0) * 2 + (user.commands || 0) * 5;
      const level = Math.floor(Math.sqrt(xp / 25));
      const next = (level + 1) ** 2 * 25;
      await ctx.send({ text: `✨ ${displayTag(ctx.sender)}\nNível: *${level}*\nXP: *${xp}/${next}*`, mentions: [ctx.sender] });
    }
  });

  safeRegister(registry, {
    name: 'rankanativos', category: 'grupo', groupOnly: true, description: 'Mostra quem falou menos no grupo.',
    execute: async (ctx) => {
      const activity = ctx.groupState.activity || {};
      const ranking = groupIds(ctx).map((jid) => [jid, activity[jid] || 0]).sort((a, b) => a[1] - b[1]).slice(0, 10);
      await ctx.send({
        text: `💤 *Mais quietinhos*\n${ranking.map(([jid, count], i) => `${i + 1}. ${displayTag(jid)} — ${count}`).join('\n')}`,
        mentions: ranking.map(([jid]) => jid)
      });
    }
  });

  safeRegister(registry, {
    name: 'netflix', category: 'diversão', description: 'Recomenda algo para assistir.',
    execute: async (ctx) => ctx.reply(`🍿 A Aiko recomenda: *${pick(NETFLIX_TITLES)}*.`)
  });

  safeRegister(registry, {
    name: 'check', category: 'grupo', usage: '[@pessoa]', description: 'Mostra um resumo de atividade da pessoa.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0] || ctx.sender;
      const user = ctx.store.getUser(target);
      await ctx.send({ text: `🔎 ${displayTag(target)}\nMensagens: *${user.messages || 0}*\nComandos: *${user.commands || 0}*`, mentions: [target] });
    }
  });

  safeRegister(registry, {
    name: 'sugestao', aliases: ['sugestão', 'bug', 'avalie'], category: 'geral', usage: '<mensagem>',
    description: 'Envia uma sugestão de correção ou comando novo ao privado do dono.', fastGroup: true,
    execute: async (ctx) => {
      const text = requireText(ctx, `Use: ${ctx.config.prefix}sugestao escreva sua ideia`);
      const id = feedbackKey();
      const senderJid = (ctx.senderAliases || []).find((jid) => String(jid).endsWith('@s.whatsapp.net')) || ctx.sender;
      const source = ctx.isGroup
        ? `Grupo: ${ctx.metadata?.subject || ctx.chat}`
        : 'Origem: conversa privada';
      const record = {
        type: ['bug', 'avalie'].includes(ctx.command) ? ctx.command : 'sugestao',
        text,
        sender: senderJid,
        senderAliases: ctx.senderAliases || [ctx.sender],
        chat: ctx.chat,
        group: ctx.isGroup,
        at: new Date().toISOString()
      };

      await ctx.store.update((state) => {
        state.global ||= {};
        state.global.feedback ||= {};
        state.global.feedback[id] = record;
      });

      const global = typeof ctx.store.getGlobal === 'function'
        ? ctx.store.getGlobal()
        : (ctx.store.snapshot?.().global || {});
      const owners = ownerDisplayJids(ctx.config, structuredClone(global))
        .filter((jid) => String(jid).endsWith('@s.whatsapp.net'));
      const ownerMessage = sakuraText([
        `*Tipo:* ${record.type}`,
        `*Enviado por:* ${displayTag(senderJid)}`,
        `*${source}*`,
        `*Data:* ${new Date(record.at).toLocaleString('pt-BR', { timeZone: ctx.config.timezone })}`,
        '',
        text
      ].join('\n'), { title: '𝐒𝐔𝐆𝐄𝐒𝐓𝐀̃𝐎 𝐑𝐄𝐂𝐄𝐁𝐈𝐃𝐀' });

      const deliveries = await Promise.allSettled(
        owners.map((owner) => ctx.sock.sendMessage(owner, { text: ownerMessage }))
      );
      const delivered = deliveries.some((result) => result.status === 'fulfilled');
      await ctx.reply(delivered
        ? '💌 Sugestão enviada diretamente ao privado do dono. Obrigada!'
        : '💌 Sugestão salva. O envio ao privado do dono será tentado novamente pelo painel.');
    }
  });

  safeRegister(registry, {
    name: 'convite', category: 'geral', description: 'Mostra o convite do grupo atual.',
    execute: async (ctx) => {
      if (!ctx.isGroup) return ctx.reply('Use este comando dentro de um grupo.');
      if (!ctx.isBotAdmin) throw new Error('Preciso ser administradora para consultar o link.');
      const code = await ctx.sock.groupInviteCode(ctx.chat);
      await ctx.reply(`💌 Convite do grupo:\nhttps://chat.whatsapp.com/${code}`);
    }
  });

  safeRegister(registry, {
    name: 'correio', category: 'diversão', usage: '<número ou @pessoa> | <mensagem>', description: 'Envia um correio elegante.',
    execute: async (ctx) => {
      const [targetPart, ...bodyParts] = requireText(ctx, 'Use: !correio número | mensagem').split('|');
      const body = bodyParts.join('|').trim();
      const mentioned = getTargetJids(ctx)[0];
      const digits = targetPart.replace(/\D/g, '');
      const target = mentioned || (digits ? `${digits}@s.whatsapp.net` : null);
      if (!target || !body) throw new Error('Use: !correio número | mensagem');
      await ctx.sock.sendMessage(target, { text: sakuraText(`💌 *Correio elegante anônimo*\n\n${body}`, { name: ctx.config.name }) });
      await ctx.reply('💌 Correio entregue com sucesso.');
    }
  });

  safeRegister(registry, {
    name: 'falar', aliases: ['tts'], category: 'mídia', usage: '[pt] <texto>', description: 'Transforma texto em voz.',
    execute: async (ctx) => {
      const raw = requireText(ctx);
      const text = raw.replace(/^(?:pt|pt-br)\s+/i, '').slice(0, 250);
      const audio = await tts(text);
      await ctx.send({ audio, mimetype: 'audio/mpeg', ptt: false, sakuraStyle: false });
    }
  });

  safeRegister(registry, {
    name: 'sakura', category: 'diversão', usage: '<mensagem>', description: 'Conversa de forma simples com a Aiko.',
    execute: async (ctx) => {
      const input = requireText(ctx).toLocaleLowerCase('pt-BR');
      const answer = input.includes('te amo') ? 'Eu também gosto de você, docinho! 💗'
        : input.includes('como vai') ? 'Estou ótima e pronta para animar o grupo! 🌸'
          : input.includes('triste') ? 'Vem cá... respira um pouco. Você não precisa resolver tudo agora. 🫂'
            : input.includes('oi') ? 'Oiiêê! Aiko V8 aqui ^-^ 🎀'
              : pick(['Hmm... interessante, docinho. 🌸', 'A Aiko está pensando nisso... 🫧', 'Conte mais, fiquei curiosa! 💗']);
      await ctx.reply(answer);
    }
  });

  safeRegister(registry, {
    name: 'tabela', category: 'geral', description: 'Mostra símbolos usados pela Aiko.',
    execute: async (ctx) => ctx.reply('🌸 🎀 💗 🫧 🍓 ✨ 🩷 💎 🥂 🎠 🎗️')
  });

  safeRegister(registry, {
    name: 'playstore', category: 'geral', usage: '<aplicativo>', description: 'Cria um link de busca na Play Store.',
    execute: async (ctx) => ctx.reply(`📱 Busca na Play Store:\nhttps://play.google.com/store/search?q=${encodeURIComponent(requireText(ctx))}&c=apps`)
  });

  safeRegister(registry, {
    name: 'celular', category: 'geral', usage: '<modelo>', description: 'Cria uma busca pelo celular informado.',
    execute: async (ctx) => ctx.reply(`📱 Pesquisa do aparelho:\nhttps://www.google.com/search?q=${encodeURIComponent(`${requireText(ctx)} ficha técnica`)}`)
  });

  safeRegister(registry, {
    name: 'pix', aliases: ['alugar'], category: 'geral', description: 'Mostra como falar com o dono sobre aluguel ou apoio.',
    execute: async (ctx) => {
      const owner = ctx.config.owners[0] ? `https://wa.me/${ctx.config.owners[0]}` : 'não configurado';
      await ctx.reply(`💎 Fale com o dono para combinar valores e PIX:\n${owner}`);
    }
  });

  safeRegister(registry, {
    name: 'listavip', category: 'geral', description: 'Lista os usuários VIP salvos por JID.',
    execute: async (ctx) => {
      const global = ctx.store.snapshot().global;
      const vips = uniqueIdentityJids([global.vipJids || [], global.vips || []]);
      if (!vips.length) return ctx.reply('Ainda não há usuários VIP.');
      await ctx.send({ text: `👑 *Lista VIP*\n${vips.map(displayTag).join('\n')}`, mentions: vips });
    }
  });

  safeRegister(registry, {
    name: 'vipstatus', aliases: ['sou-vip'], category: 'geral', description: 'Mostra se seu JID possui acesso VIP.',
    execute: async (ctx) => ctx.reply(ctx.isOwner
      ? '👑 Você é o dono e possui acesso VIP total.'
      : ctx.isVip ? '💎 Seu JID está cadastrado como VIP.' : 'Você ainda não possui acesso VIP.')
  });

  safeRegister(registry, {
    name: 'addvip', category: 'dono', ownerOnly: true, usage: '<número ou @pessoa>', description: 'Adiciona todos os JIDs conhecidos da pessoa à lista VIP.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      if (!target) throw new Error('Marque, responda ou informe o número.');
      const identities = targetIdentityJids(ctx, target);
      await ctx.store.update((state) => {
        state.global.vipJids = uniqueIdentityJids([state.global.vipJids || [], state.global.vips || [], identities]);
        state.global.vipPhones = [...new Set([...(state.global.vipPhones || []), ...identities.filter((jid) => jid.endsWith('@s.whatsapp.net')).map((jid) => jid.split('@')[0].split(':')[0].replace(/\D/g, '')).filter(Boolean)])];
        state.global.identityLinks ||= {};
        for (const jid of identities) state.global.identityLinks[jid] = uniqueIdentityJids([state.global.identityLinks[jid] || [], identities]);
        delete state.global.vips;
      });
      await ctx.reply(`👑 VIP adicionado com ${identities.length} identidade(s) JID vinculada(s).`);
    }
  });

  safeRegister(registry, {
    name: 'delvip', category: 'dono', ownerOnly: true, usage: '<número ou @pessoa>', description: 'Remove todos os JIDs conhecidos da pessoa da lista VIP.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      if (!target) throw new Error('Marque, responda ou informe o número.');
      const identities = targetIdentityJids(ctx, target);
      await ctx.store.update((state) => {
        state.global.vipJids = uniqueIdentityJids([state.global.vipJids || [], state.global.vips || []])
          .filter((saved) => !identities.some((jid) => saved === jid || sameUser(saved, jid)));
        const removedPhones = new Set(identities.filter((jid) => jid.endsWith('@s.whatsapp.net')).map((jid) => jid.split('@')[0].split(':')[0].replace(/\D/g, '')));
        state.global.vipPhones = (state.global.vipPhones || []).filter((phone) => !removedPhones.has(String(phone)));
        delete state.global.vips;
      });
      await ctx.reply('👑 VIP removido de todos os JIDs vinculados.');
    }
  });

  safeRegister(registry, {
    name: 'lideres', category: 'grupo', groupOnly: true, description: 'Mostra administradores e dono do grupo.',
    execute: async (ctx) => {
      const leaders = ctx.metadata.participants.filter((participant) => participant.admin).map((participant) => participant.id || participant.phoneNumber).filter(Boolean);
      await ctx.send({ text: `👑 *Líderes do grupo*\n${leaders.map(displayTag).join('\n')}`, mentions: leaders });
    }
  });

  const toggleDefinitions = [
    ['antipalavrao', 'antiBadWord', 'anti-palavrão'], ['antipalavrão', 'antiBadWord', 'anti-palavrão'],
    ['antiporno', 'antiPorn', 'anti-conteúdo adulto'], ['antinotas', 'antiNote', 'anti-notas'],
    ['antidocumento', 'antiDocument', 'anti-documento'], ['antifigurinha', 'antiSticker', 'anti-figurinha'],
    ['antiloc', 'antiLocation', 'anti-localização'], ['anticontato', 'antiContact', 'anti-contato'],
    ['antiimagem', 'antiImage', 'anti-imagem'], ['antiaudio', 'antiAudio', 'anti-áudio'],
    ['antivideo', 'antiVideo', 'anti-vídeo'], ['autoresposta', 'autoResponse', 'autorresposta'],
    ['modozoeira', 'jokeMode', 'modo zoeira'], ['modogamer', 'gamerMode', 'modo gamer']
  ];
  for (const [name, key, label] of toggleDefinitions) {
    safeRegister(registry, {
      name, category: 'admin', groupOnly: true, adminOnly: true, usage: '<on|off>', description: `Ativa ou desativa ${label}.`,
      execute: async (ctx) => {
        const value = onOff(ctx.args[0]);
        if (value === null) return ctx.reply(`${label}: *${ctx.groupState[key] ? 'ON' : 'OFF'}*`);
        await ctx.store.updateGroup(ctx.chat, { [key]: value });
        await ctx.reply(`${value ? '🌸' : '🥺'} ${label}: *${value ? 'ON' : 'OFF'}*`);
      }
    });
  }

  safeRegister(registry, {
    name: 'limitetexto', category: 'admin', groupOnly: true, adminOnly: true, usage: '<número|off>', description: 'Define o limite de caracteres por mensagem.',
    execute: async (ctx) => {
      const value = ['off', '0'].includes(ctx.args[0]?.toLocaleLowerCase('pt-BR')) ? 0 : Number(ctx.args[0]);
      if (!Number.isInteger(value) || value < 0 || value > 100000) throw new Error('Informe um número entre 1 e 100000, ou off.');
      await ctx.store.updateGroup(ctx.chat, { textLimit: value });
      await ctx.reply(value ? `Limite definido em *${value}* caracteres.` : 'Limite de texto desativado.');
    }
  });

  safeRegister(registry, {
    name: 'listapalavrao', category: 'grupo', groupOnly: true, description: 'Mostra as palavras bloqueadas.',
    execute: async (ctx) => ctx.reply((ctx.groupState.badWords || []).join(', ') || 'Nenhuma palavra foi adicionada.')
  });

  safeRegister(registry, {
    name: 'addpalavra', category: 'admin', groupOnly: true, adminOnly: true, usage: '<palavra>', description: 'Adiciona uma palavra à lista bloqueada.',
    execute: async (ctx) => {
      const word = requireText(ctx).trim().toLocaleLowerCase('pt-BR');
      await ctx.store.updateGroup(ctx.chat, { badWords: [...new Set([...(ctx.groupState.badWords || []), word])] });
      await ctx.reply('🎀 Palavra adicionada.');
    }
  });

  safeRegister(registry, {
    name: 'delpalavra', category: 'admin', groupOnly: true, adminOnly: true, usage: '<palavra>', description: 'Remove uma palavra da lista bloqueada.',
    execute: async (ctx) => {
      const word = requireText(ctx).trim().toLocaleLowerCase('pt-BR');
      await ctx.store.updateGroup(ctx.chat, { badWords: (ctx.groupState.badWords || []).filter((item) => item !== word) });
      await ctx.reply('🎀 Palavra removida.');
    }
  });

  safeRegister(registry, {
    name: 'addbrincadeira',
    aliases: ['addacao', 'addação', 'addgifacao', 'addmidiaacao'],
    category: 'dono',
    ownerOnly: true,
    usage: '<comando> + imagem/GIF/vídeo',
    description: 'Adiciona uma foto ou GIF personalizado a uma brincadeira.',
    heavy: true,
    execute: async (ctx) => {
      const action = canonicalInteractionName(ctx, ctx.args[0]);
      if (!action) throw new Error(`Use: ${ctx.config.prefix}addbrincadeira abraço e envie/responda uma foto ou GIF.`);
      const source = resolveMediaSource(ctx, ['imageMessage', 'videoMessage']);
      if (!source) throw new Error('Envie uma foto, GIF ou vídeo junto do comando, ou responda à mídia.');
      const info = mediaInfo(source.message);
      const buffer = await downloadMessageMedia(ctx.sock, source, ctx.logger, { attempts: 3 });
      const saved = await saveInteractionMedia(ctx.config, action, buffer, {
        mimetype: info.mimetype,
        animated: info.type === 'videoMessage'
      });
      const total = (await listInteractionMedia(ctx.config, action)).length;
      await ctx.reply(`🎀 Mídia adicionada em *${saved.action}*. Agora há *${total}* arquivo(s) nessa brincadeira.`);
    }
  });

  safeRegister(registry, {
    name: 'listabrincadeira',
    aliases: ['listacao', 'listação', 'midiasbrincadeira'],
    category: 'dono',
    ownerOnly: true,
    usage: '[comando]',
    description: 'Lista as fotos e GIFs personalizados das brincadeiras.',
    execute: async (ctx) => {
      const action = canonicalInteractionName(ctx, ctx.args[0]);
      if (!action) {
        const rows = [];
        for (const name of [...Object.keys(ACTIONS), 'comer']) {
          const count = (await listInteractionMedia(ctx.config, name)).length;
          if (count) rows.push(`▢ • 🌸 *${name}*: ${count}`);
        }
        return ctx.reply(rows.length ? rows.join('\n') : 'Ainda não existem mídias personalizadas. As brincadeiras usam animações automáticas com as fotos de perfil.');
      }
      const files = await listInteractionMedia(ctx.config, action);
      if (!files.length) return ctx.reply(`A brincadeira *${action}* usa a animação automática e não possui arquivos personalizados.`);
      await ctx.reply(files.map((item, index) => `▢ • ${index + 1}. ${item.name}`).join('\n'));
    }
  });

  safeRegister(registry, {
    name: 'delbrincadeira',
    aliases: ['delacao', 'delação', 'delgifacao', 'removermidiaacao'],
    category: 'dono',
    ownerOnly: true,
    usage: '<comando> [número|todas]',
    description: 'Remove fotos ou GIFs personalizados de uma brincadeira.',
    execute: async (ctx) => {
      const action = canonicalInteractionName(ctx, ctx.args[0]);
      if (!action) throw new Error(`Use: ${ctx.config.prefix}delbrincadeira abraço 1`);
      const requested = ctx.args.slice(1).join(' ').trim();
      const result = await removeInteractionMedia(ctx.config, action, requested);
      if (!result.removed.length) return ctx.reply(`A brincadeira *${action}* não possui mídias personalizadas.`);
      await ctx.reply(`🥺 Removi *${result.removed.length}* mídia(s) de *${action}*. Restam *${result.remaining}*.`);
    }
  });

  for (const [name, [verb, emoji]] of Object.entries(ACTIONS)) {
    safeRegister(registry, {
      name,
      aliases: ACTION_ALIASES[name] || [],
      category: 'diversão',
      usage: '[@pessoa]',
      description: 'Interação da Aiko com foto ou GIF personalizado.',
      heavy: true,
      cooldownMs: 1_500,
      execute: async (ctx) => {
        const target = getTargetJids(ctx)[0] || ctx.sender;
        const caption = `${emoji} ${displayTag(ctx.sender)} ${verb} ${displayTag(target)}!`;
        await sendInteractionMedia(ctx, {
          action: name,
          caption,
          mentions: [ctx.sender, target],
          sender: ctx.sender,
          target
        });
      }
    });
  }

  for (const [name, variant] of [['brat', 1], ['brat2', 2]]) {
    safeRegister(registry, {
      name,
      category: 'figurinhas',
      usage: '<texto>',
      description: variant === 1
        ? 'Cria figurinha BRAT verde com texto.'
        : 'Cria figurinha BRAT rosa no estilo Aiko.',
      heavy: true,
      execute: async (ctx) => {
        const text = requireText(ctx, `Use ${ctx.config.prefix}${name} seu texto`).slice(0, 180);
        const sticker = await createBratSticker(text, { variant });
        await ctx.send({ sticker, sakuraStyle: false });
      }
    });
  }

  for (const name of TEXT_STICKER_COMMANDS) {
    safeRegister(registry, {
      name, category: 'figurinhas', usage: '<texto ou emoji>', description: 'Cria uma figurinha de texto no estilo clássico.',
      execute: async (ctx) => {
        const sticker = await createTextSticker(requireText(ctx).slice(0, 80), { variant: [...TEXT_STICKER_COMMANDS].indexOf(name) });
        await ctx.send({ sticker, sakuraStyle: false });
      }
    });
  }

  // Os antigos efeitos de imagem/logos eram apenas reconstruções genéricas.
  // Eles foram removidos para que o menu mostre somente comandos reais.

  const classicMenus = JSON.parse(readFileSync(path.join(config.rootDir, 'data', 'classic-menus.json'), 'utf8'));
  // Não sobrescreve o arquivo personalizado do usuário. A limpeza dos antigos
  // placeholders acontece apenas na visão em memória usada pelos menus.
  classicMenus.efeitos = [];
  classicMenus.menulogos = [];
  classicMenus.figurinhas = [...new Set([
    ...(Array.isArray(classicMenus.figurinhas) ? classicMenus.figurinhas : []),
    'brat', 'brat2', 'figefeito'
  ])].filter((name) => !REMOVED_IMAGE_EFFECT_COMMANDS.has(String(name).toLocaleLowerCase('pt-BR')));
  const menuDefinitions = [
    ['menuadm', ['adms', 'menuadmin'], '⭐ 𝐌𝐄𝐍𝐔-𝐀𝐃𝐌 ⭐', 'adms', '🧧'],
    ['menudownloads', ['downloads'], '♨️ 𝐏𝐄𝐒𝐐𝐔𝐈𝐒𝐀𝐑/𝐁𝐀𝐈𝐗𝐀𝐑 ♨️', 'downloads', '📀'],
    ['menufigurinhas', ['figurinhas'], '🎨 𝐌𝐄𝐍𝐔-𝐅𝐈𝐆𝐔𝐑𝐈𝐍𝐇𝐀𝐒 🎨', 'figurinhas', '🎀'],
    ['menugames', ['games'], '🎮 𝐌𝐄𝐍𝐔-𝐆𝐀𝐌𝐄𝐒 🎮', 'games', '🕹️'],
    ['menulider', ['lider'], '👑 𝐌𝐄𝐍𝐔-𝐋𝐈́𝐃𝐄𝐑 👑', 'lider', '💠'],
    ['menuvip', [], '👸 𝐌𝐄𝐍𝐔-𝐕𝐈𝐏 🤴', 'menuvip', '💸'],
    ['menumodificadores', ['modificadores'], '🪀 𝐌𝐎𝐃𝐈𝐅𝐈𝐂𝐀𝐃𝐎𝐑𝐄𝐒 🪀', 'modificadores', '✨'],
    ['menuzoeira', ['zoeira'], '🍭 𝐌𝐄𝐍𝐔-𝐙𝐎𝐄𝐈𝐑𝐀 🍭', 'zoeira', '🎗️']
  ];

  for (const [name, aliases, title, key, icon] of menuDefinitions) {
    safeRegister(registry, {
      name, aliases, category: 'geral', vipOnly: name === 'menuvip', description: `Mostra o ${title.replace(/[⭐♨️☃️🎨🎮👑✨👸🤴🪀🍭]/g, '').trim()} clássico.`,
      execute: async (ctx) => {
        const commands = (classicMenus[key] || []).filter((command) => registry.resolve(command));
        const cleanTitle = title.replace(/[⭐♨️☃️🎨🎮👑✨👸🤴🪀🍭]/g, '').trim();
        const lines = [
          `╭━━⪩ ${icon} ${cleanTitle} ⪨━━`,
          '▢',
          `▢ • 🌸 ${SAKURA_BRAND}`,
          `▢ • 🎀 Prefixo: ${ctx.config.prefix}`,
          '▢',
          ...commands.map((command, index) => {
            const emojis = ['🌸', '🎀', '💎', '🫧', '🍓', '✨'];
            return `▢ • ${emojis[index % emojis.length]} ${ctx.config.prefix}${command}`;
          }),
          '▢',
          `╰━━─「${icon}」─━━`
        ];
        await ctx.send({ text: lines.join('\n'), sakuraStyle: false });
      }
    });
  }

  safeRegister(registry, {
    name: 'menuclassico', aliases: ['menus'], category: 'geral', description: 'Mostra os menus separados da Aiko antiga.',
    execute: async (ctx) => ctx.reply([
      '⭐ !menuadm', '📀 !menudownloads', '🎀 !menufigurinhas',
      '🎮 !menugames', '👑 !menulider', '💸 !menuvip',
      '✨ !menumodificadores', '🍭 !menuzoeira'
    ].join('\n'))
  });

  // Compatibilidade para todos os nomes catalogados da v6. Os comandos que
  // dependiam de APIs desaparecidas continuam respondendo e gerando uma arte
  // local, em vez de simplesmente não existirem.
  for (const legacyName of legacyCommands || []) {
    if (registry.resolve(legacyName) || REMOVED_IMAGE_EFFECT_COMMANDS.has(legacyName)) continue;
    safeRegister(registry, {
      name: legacyName,
      category: 'clássicos',
      hidden: true,
      description: 'Comando clássico reconstruído em modo compatível.',
      execute: async (ctx) => {
        const text = ctx.argText || `Comando clássico: ${ctx.config.prefix}${legacyName}`;
        const image = await createClassicCard(text.slice(0, 160), { title: legacyName.toUpperCase(), variant: legacyName.length });
        await ctx.send({ image, caption: `🌸 *${ctx.config.prefix}${legacyName}* voltou em modo local e sem API abandonada.` });
      }
    });
  }

  // Tudo que aparece no menu VIP exige VIP. O dono sempre ignora essa trava.
  for (const commandName of classicMenus.menuvip || []) {
    const command = registry.resolve(commandName);
    if (command && !command.ownerOnly) command.vipOnly = true;
  }

}
