import fs from 'node:fs/promises';
import path from 'node:path';
import { displayTag } from '../lib/message.js';
import { findParticipant, getTargetJids, participantIds, sameUser, uniqueIdentityJids } from '../lib/permissions.js';
import { percent, pick } from './helpers.js';
import { sakuraText } from '../lib/sakura-style.js';
import { appendRecentQuestion } from '../lib/eu-nunca.js';
import { runMediaTask, withTempDir } from '../lib/media.js';
import { runProcess } from '../lib/process.js';
import { sendInteractionMedia } from '../lib/interaction-media.js';
import { buildClassicAudioMessage } from '../lib/classic-audio.js';

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}


async function profilePictureBuffer(ctx, jid) {
  const participant = findParticipant(ctx.metadata, jid);
  const candidates = uniqueIdentityJids([jid, ...(participant ? participantIds(participant) : [])]).slice(0, 3);
  for (const candidate of candidates) {
    try {
      const url = await withTimeout(
        Promise.resolve(ctx.sock.profilePictureUrl(candidate, 'image')),
        6_000,
        'A foto de perfil demorou para responder.'
      );
      if (!url) continue;
      const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
      if (!response.ok) continue;
      const raw = Buffer.from(await response.arrayBuffer());
      if (raw.length >= 128) return raw;
    } catch {}
  }
  return fs.readFile(path.join(ctx.config.assetsPath, 'logos', 'logo2.jpg'));
}

async function createShipImage(first, second) {
  return runMediaTask(() => withTempDir(async (dir) => {
    const firstFile = path.join(dir, 'first');
    const secondFile = path.join(dir, 'second');
    const output = path.join(dir, 'ship.jpg');
    await Promise.all([fs.writeFile(firstFile, first), fs.writeFile(secondFile, second)]);

    const filter = [
      '[0:v]scale=430:430:force_original_aspect_ratio=increase,crop=430:430,format=yuv420p,drawbox=x=0:y=0:w=iw:h=ih:color=white:t=14[p1]',
      '[1:v]scale=430:430:force_original_aspect_ratio=increase,crop=430:430,format=yuv420p,drawbox=x=0:y=0:w=iw:h=ih:color=white:t=14[p2]',
      '[2:v]drawbox=x=0:y=0:w=1200:h=92:color=0xff4f91@0.88:t=fill,drawbox=x=0:y=583:w=1200:h=92:color=0xb71f5c@0.82:t=fill,drawbox=x=520:y=120:w=160:h=435:color=0xff6fa8@0.30:t=fill[bg]',
      '[bg][p1]overlay=70:122[tmp1]',
      '[tmp1][p2]overlay=700:122[out]'
    ].join(';');

    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', firstFile,
      '-i', secondFile,
      '-f', 'lavfi', '-i', 'color=c=0xffd8e8:s=1200x675:d=1',
      '-filter_complex', filter,
      '-map', '[out]', '-frames:v', '1', '-pix_fmt', 'yuvj420p', '-q:v', '3', output
    ], { timeoutMs: 90_000, maxOutputBytes: 2 * 1024 * 1024 });

    const result = await fs.readFile(output);
    if (result.length < 128) throw new Error('Não consegui montar a imagem do casal.');
    return result;
  }));
}


const TRAITS = {
  linda: 'linda', lindo: 'lindo', gostosa: 'gostosa', gostoso: 'gostoso', gay: 'gay', feio: 'feio',
  corno: 'corno', vesgo: 'vesgo', bebado: 'bêbado', golpista: 'golpista', otaku: 'otaku', gado: 'gado'
};

export function registerFunCommands(registry) {
  registry.register({
    name: 'chance', category: 'diversão', usage: '<texto>', description: 'Calcula uma porcentagem aleatória.',
    execute: async (ctx) => ctx.reply(`🎲 A chance é de *${percent()}%*.`)
  });
  registry.register({
    name: 'dado', category: 'diversão', description: 'Joga um dado.',
    execute: async (ctx) => ctx.reply(`🎲 Você tirou *${1 + Math.floor(Math.random() * 6)}*.`)
  });
  registry.register({
    name: 'moeda', category: 'diversão', description: 'Joga cara ou coroa.',
    execute: async (ctx) => ctx.reply(`🪙 *${Math.random() < 0.5 ? 'Cara' : 'Coroa'}*.`)
  });
  registry.register({
    name: 'escolher', aliases: ['escolha'], category: 'diversão', usage: '<opção 1> | <opção 2>', description: 'Escolhe uma opção.',
    execute: async (ctx) => {
      const options = ctx.argText.split('|').map((value) => value.trim()).filter(Boolean);
      if (options.length < 2) throw new Error('Separe pelo menos duas opções usando |.');
      await ctx.reply(`🌸 Eu escolho: *${pick(options)}*`);
    }
  });
  registry.register({
    name: 'ppt', category: 'diversão', usage: '<pedra|papel|tesoura>', description: 'Joga pedra, papel e tesoura.',
    execute: async (ctx) => {
      const user = ctx.args[0]?.toLocaleLowerCase('pt-BR');
      const choices = ['pedra', 'papel', 'tesoura'];
      if (!choices.includes(user)) throw new Error('Escolha pedra, papel ou tesoura.');
      const bot = pick(choices);
      const win = (user === 'pedra' && bot === 'tesoura') || (user === 'papel' && bot === 'pedra') || (user === 'tesoura' && bot === 'papel');
      await ctx.reply(`Você: *${user}*\nAiko: *${bot}*\n${user === bot ? 'Empate!' : win ? 'Você ganhou!' : 'A Aiko ganhou!'}`);
    }
  });
  registry.register({
    name: 'cassino', category: 'diversão', description: 'Gira três símbolos.',
    execute: async (ctx) => {
      const symbols = ['🍒', '🍋', '⭐', '💎', '7️⃣'];
      const result = [pick(symbols), pick(symbols), pick(symbols)];
      await ctx.reply(`${result.join(' | ')}\n${new Set(result).size === 1 ? '🎉 JACKPOT!' : 'Tente novamente.'}`);
    }
  });
  registry.register({
    name: 'casal', aliases: ['ship', 'shipo'], category: 'diversão', groupOnly: true, description: 'Sorteia um casal no grupo.',
    execute: async (ctx) => {
      const botAliases = uniqueIdentityJids([ctx.sock.user?.id, ctx.sock.user?.lid]);
      const participants = [];
      for (const participant of ctx.metadata.participants || []) {
        const aliases = participantIds(participant);
        const preferred = aliases.find((jid) => jid.endsWith('@s.whatsapp.net')) || aliases[0];
        if (!preferred) continue;
        if (botAliases.some((bot) => bot === preferred || sameUser(bot, preferred))) continue;
        if (!participants.some((saved) => saved === preferred || sameUser(saved, preferred))) participants.push(preferred);
      }
      if (participants.length < 2) throw new Error('Não há participantes suficientes.');

      const selected = getTargetJids(ctx);
      let first;
      let second;
      if (selected.length >= 2) {
        [first, second] = selected;
      } else if (selected.length === 1) {
        first = ctx.sender;
        second = selected[0];
      } else {
        first = pick(participants);
        second = pick(participants.filter((jid) => jid !== first && !sameUser(jid, first)));
      }
      if (!first || !second || first === second || sameUser(first, second)) throw new Error('Marque duas pessoas diferentes ou deixe a Aiko sortear.');

      const compatibility = 70 + Math.floor(Math.random() * 31);
      const [firstPhoto, secondPhoto] = await Promise.all([
        profilePictureBuffer(ctx, first),
        profilePictureBuffer(ctx, second)
      ]);
      const image = await createShipImage(firstPhoto, secondPhoto);
      const caption = sakuraText([
        `💗 ${displayTag(first)}`,
        '               +',
        `💗 ${displayTag(second)}`,
        '',
        `💞 Compatibilidade: *${compatibility}%*`,
        compatibility >= 90 ? '💍 Um casal lendário!' : compatibility >= 80 ? '💕 Combinação fortíssima!' : '🌷 Tem química por aqui!' 
      ].join('\n'), {
        name: ctx.config.name,
        icon: '💗',
        title: '💞 𝐂𝐀𝐒𝐀𝐋 𝐃𝐎 𝐆𝐑𝐔𝐏𝐎 💞'
      });
      await ctx.send({ image, caption, mentions: [first, second], sakuraStyle: false });

      const audio = ctx.assets?.resolveAudio?.('shipo') || ctx.assets?.audioMap?.get?.('shipo');
      if (audio) await ctx.send({ ...(await buildClassicAudioMessage(audio, ctx.logger)), sakuraStyle: false });
    }
  });
  registry.register({
    name: 'comer', aliases: ['morder', 'devorar'], category: 'diversão', usage: '[@pessoa]',
    description: 'Faz uma interação fofa de comida com a pessoa marcada ou respondida.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0] || ctx.sender;
      const phrases = [
        `${displayTag(ctx.sender)} roubou o morango de ${displayTag(target)} e comeu tudinho. 🍓`,
        `${displayTag(ctx.sender)} dividiu um docinho com ${displayTag(target)}. 🎀`,
        `${displayTag(ctx.sender)} deu uma mordidinha no lanche de ${displayTag(target)}. 🌸`,
        `${displayTag(ctx.sender)} preparou um bentô fofo para ${displayTag(target)}. 🩷`,
        `${displayTag(ctx.sender)} devorou o bolo e deixou uma fatia para ${displayTag(target)}. 🍰`
      ];
      await sendInteractionMedia(ctx, {
        action: 'comer',
        caption: pick(phrases),
        mentions: [ctx.sender, target],
        sender: ctx.sender,
        target
      });
    }
  });

  registry.register({
    name: 'eununca', aliases: ['eu-nunca'], category: 'diversão', usage: '[parar]',
    description: 'Inicia o Eu Nunca com perguntas inéditas geradas pela Groq.',
    execute: async (ctx) => {
      if (!ctx.ai?.generateEuNunca) throw new Error('A IA do Eu Nunca não foi inicializada.');
      const action = String(ctx.args[0] || '').toLocaleLowerCase('pt-BR');
      if (['parar', 'stop', 'fim', 'encerrar'].includes(action)) {
        await ctx.store.updateGroup(ctx.chat, {
          euNunca: { ...(ctx.groupState.euNunca || {}), active: false, stoppedAt: new Date().toISOString() }
        });
        return ctx.reply('🙈 Jogo Eu Nunca encerrado.');
      }
      const current = ctx.groupState.euNunca || {};
      const question = await ctx.ai.generateEuNunca({ chatId: ctx.chat, recentQuestions: current.recent || [] });
      const recent = appendRecentQuestion(current.recent, question, 50);
      const sent = await ctx.reply([
        '🙈 *EU NUNCA*',
        question,
        '',
        'Responda diretamente a esta mensagem com *nunca* ou *eu já* para receber outra.'
      ].join('\n'));
      await ctx.store.updateGroup(ctx.chat, {
        euNunca: {
          active: true,
          lastQuestion: question,
          lastMessageId: String(sent?.key?.id || ''),
          recent,
          startedBy: ctx.sender,
          updatedAt: new Date().toISOString()
        }
      });
      return sent;
    }
  });

  for (const [name, label] of Object.entries(TRAITS)) {
    registry.register({
      name, category: 'diversão', usage: '[@pessoa]', description: `Mede o quanto alguém é ${label}.`,
      execute: async (ctx) => {
        const target = getTargetJids(ctx)[0] || ctx.sender;
        await ctx.send({ text: `${displayTag(target)} é *${percent()}% ${label}* 🌸`, mentions: [target] });
      }
    });
  }

  for (const rankName of ['rankgay', 'rankgado', 'rankcorno', 'rankgostoso', 'rankgostosa', 'rankotakus']) {
    registry.register({
      name: rankName, category: 'diversão', groupOnly: true, description: 'Cria um ranking aleatório do grupo.',
      execute: async (ctx) => {
        const ids = ctx.metadata.participants.map((p) => p.id || p.phoneNumber).filter(Boolean)
          .sort(() => Math.random() - 0.5).slice(0, 5);
        await ctx.send({ text: `🏆 *${rankName.toUpperCase()}*\n${ids.map((jid, i) => `${i + 1}. ${displayTag(jid)} — ${100 - i * 9 - Math.floor(Math.random() * 8)}%`).join('\n')}`, mentions: ids });
      }
    });
  }
}
