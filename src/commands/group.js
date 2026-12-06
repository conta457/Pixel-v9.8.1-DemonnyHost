import fs from 'node:fs/promises';
import { generateForwardMessageContent, generateWAMessageFromContent } from '@itsliaaa/baileys';
import { buildClassicAudioMessage } from '../lib/classic-audio.js';
import { displayTag, digitsFromJid } from '../lib/message.js';
import {
  canonicalJid, findParticipant, getTargetJids, isOwner, isStoredOwner, isVip, participantIds, sameUser, uniqueIdentityJids
} from '../lib/permissions.js';
import { buildAfkActiveText, buildAfkReturnText, findAfkRecord, formatAfkDuration, removeAfkRecord, setAfkRecord } from '../lib/afk.js';
import { normalizeProfilePreview } from '../lib/media.js';
import { antiFloodSettings, antiRaidSettings } from '../lib/group-protection.js';
import { requireTargets, requireText, onOff, mentionText, pick } from './helpers.js';


function blankStats() {
  return {
    messages: 0,
    commands: 0,
    stickers: 0,
    videos: 0,
    photos: 0,
    audios: 0,
    documents: 0,
    firstSeenAt: null,
    lastSeenAt: null,
    lastDevice: 'unknown'
  };
}

function mergeStats(total, stats = {}) {
  for (const key of ['messages', 'commands', 'stickers', 'videos', 'photos', 'audios', 'documents']) {
    total[key] += Number(stats?.[key] || 0);
  }
  const first = stats?.firstSeenAt ? Date.parse(stats.firstSeenAt) : Number.POSITIVE_INFINITY;
  const currentFirst = total.firstSeenAt ? Date.parse(total.firstSeenAt) : Number.POSITIVE_INFINITY;
  if (first < currentFirst) total.firstSeenAt = stats.firstSeenAt;
  const last = stats?.lastSeenAt ? Date.parse(stats.lastSeenAt) : 0;
  const currentLast = total.lastSeenAt ? Date.parse(total.lastSeenAt) : 0;
  if (last >= currentLast && stats?.lastSeenAt) {
    total.lastSeenAt = stats.lastSeenAt;
    total.lastDevice = stats.lastDevice || total.lastDevice;
  }
  return total;
}

function aggregateUserStats(store, identities) {
  const users = store.snapshot().users || {};
  const total = blankStats();
  for (const [jid, stats] of Object.entries(users)) {
    if (!identities.some((identity) => jid === identity || sameUser(jid, identity))) continue;
    mergeStats(total, stats);
  }
  return total;
}

function aggregateGroupStats(groupState, identities) {
  const total = blankStats();
  for (const [jid, stats] of Object.entries(groupState?.memberStats || {})) {
    if (!identities.some((identity) => jid === identity || sameUser(jid, identity))) continue;
    mergeStats(total, stats);
  }
  if (!total.messages) {
    for (const [jid, count] of Object.entries(groupState?.activity || {})) {
      if (identities.some((identity) => jid === identity || sameUser(jid, identity))) {
        total.messages += Number(count || 0);
      }
    }
  }
  return total;
}

function deviceLabel(value) {
  const labels = {
    android: 'Android',
    ios: 'iPhone (iOS)',
    desktop: 'Computador',
    web: 'WhatsApp Web',
    unknown: 'Não identificado'
  };
  return labels[String(value || 'unknown')] || 'Não identificado';
}

function formatProfileDate(value, timezone) {
  if (!value) return 'Ainda não registrada';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Ainda não registrada';
  return date.toLocaleString('pt-BR', { timeZone: timezone });
}

function activityRankingRows(ctx){const entries=Object.entries(ctx.groupState?.activity||{}),rows=[],used=new Set();for(const participant of ctx.metadata?.participants||[]){const ids=uniqueIdentityJids(participantIds(participant));if(!ids.length)continue;let count=0;for(const[jid,n]of entries)if(ids.some(id=>jid===id||sameUser(jid,id))){count+=Number(n||0);used.add(jid);}rows.push({jid:ids.find(id=>id.endsWith('@s.whatsapp.net'))||ids[0],count,ids});}for(const[jid,n]of entries){if(used.has(jid))continue;const row=rows.find(r=>r.ids.some(id=>id===jid||sameUser(id,jid)));if(row)row.count+=Number(n||0);else rows.push({jid,count:Number(n||0),ids:[jid]});}return rows;}
async function sendActivityRanking(ctx,inactive=false){const rows=activityRankingRows(ctx).sort((a,b)=>inactive?a.count-b.count:b.count-a.count).slice(0,10);if(!rows.length)return ctx.reply('Ainda não há participantes para mostrar.');await ctx.send({text:`🏆 *${inactive?'Menos ativos':'Mais ativos'}*\n${rows.map((r,i)=>`${i+1}. ${displayTag(r.jid)} — ${r.count}`).join('\n')}`,mentions:rows.map(r=>r.jid)});}

function profileName(ctx, participant, identities) {
  if (identities.some((jid) => ctx.senderAliases?.some((senderJid) => jid === senderJid || sameUser(jid, senderJid)))) {
    return ctx.aiSenderName || ctx.message.pushName || displayTag(identities[0]);
  }
  return String(
    participant?.notify || participant?.pushName || participant?.name || participant?.verifiedName
    || ctx.ai?.getMemberName?.(ctx.chat, identities) || displayTag(identities[0])
  ).trim();
}

async function loadProfilePicture(ctx, targetJid) {
  try {
    const url = await ctx.sock.profilePictureUrl(targetJid, 'image');
    if (!url) return null;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    return Buffer.from(await response.arrayBuffer());
  } catch { return null; }
}

function participantActionTargets(ctx) {
  const botAliases = uniqueIdentityJids([ctx.sock.user?.id, ctx.sock.user?.lid]);
  const targets = [];
  const seenParticipants = new Set();

  for (const rawTarget of requireTargets(ctx)) {
    if (botAliases.some((bot) => bot === rawTarget || sameUser(bot, rawTarget))) continue;

    // participant e participantAlt podem ser a mesma pessoa em dois formatos
    // (telefone e LID). Use apenas um ID real dos metadados por participante.
    const participant = findParticipant(ctx.metadata, rawTarget);
    const aliases = participant
      ? uniqueIdentityJids(participantIds(participant))
      : [canonicalJid(rawTarget)].filter(Boolean);
    const participantKey = aliases.slice().sort().join('|') || canonicalJid(rawTarget);
    if (!participantKey || seenParticipants.has(participantKey)) continue;
    seenParticipants.add(participantKey);

    const preferred = canonicalJid(
      participant?.id
      || participant?.phoneNumber
      || participant?.jid
      || participant?.lid
      || rawTarget
    );
    if (preferred) targets.push(preferred);
  }

  return uniqueIdentityJids(targets);
}

async function updateParticipants(ctx, action, success) {
  const targets = participantActionTargets(ctx);
  if (!targets.length) throw new Error('Não encontrei uma pessoa válida na mensagem respondida.');

  const result = await ctx.sock.groupParticipantsUpdate(ctx.chat, targets, action);
  const failures = (Array.isArray(result) ? result : []).filter((item) => Number(item?.status || 200) >= 400);
  if (failures.length >= targets.length) {
    throw new Error(`O WhatsApp recusou a ação (${failures[0]?.status || 'sem permissão'}).`);
  }

  if (action === 'remove') {
    const stickerFile = ctx.assets?.logoMap?.get('figu38.webp');

    if (stickerFile) {
      await ctx.send({
        sticker: await fs.readFile(stickerFile),
        sakuraStyle: false
      }).catch((error) => {
        ctx.logger?.warn?.(
          { err: error },
          'Não foi possível enviar a figurinha de ban'
        );
      });
    }

    const banAudio =
      ctx.assets?.resolveAudio?.('ban')
      || ctx.assets?.resolveAudio?.('banido');

    if (banAudio) {
      await ctx.send({
        ...(await buildClassicAudioMessage(banAudio, ctx.logger)),
        sakuraStyle: false
      }).catch((error) => {
        ctx.logger?.warn?.(
          { err: error },
          'Não foi possível enviar o áudio de ban'
        );
      });
    }
  }

  // Sempre confirma em texto. Assim, mesmo sem áudio/figurinha, o admin
  // sabe se o reply foi detectado e a ação realmente foi aceita pelo WhatsApp.
  await ctx.send({
    text: `${success}: ${mentionText(targets)}`,
    mentions: targets
  });

  if (action === 'promote') {
    const promotedAudio = ctx.assets?.resolveAudio?.('promovido') || ctx.assets?.audioMap?.get?.('promovido');
    if (promotedAudio) {
      await ctx.send({
        ...(await buildClassicAudioMessage(promotedAudio, ctx.logger)),
        sakuraStyle: false
      }).catch((error) => ctx.logger?.warn?.({ err: error }, 'Falha ao tocar o áudio de promoção'));
    }
  }

  ctx.metadataCache.delete(ctx.chat);
}

export function registerGroupCommands(registry) {
  registry.register({
    name: 'admins', category: 'grupo', groupOnly: true, description: 'Lista os administradores do grupo.',
    execute: async (ctx) => {
      const admins = ctx.metadata.participants.filter((p) => p.admin).map((p) => p.id || p.phoneNumber).filter(Boolean);
      await ctx.send({ text: `🛡️ *Administradores*\n${admins.map(displayTag).join('\n') || 'Nenhum encontrado.'}`, mentions: admins });
    }
  });

  registry.register({
    name: 'grupoinfo', aliases: ['infogp'], category: 'grupo', groupOnly: true, description: 'Mostra informações do grupo.',
    execute: async (ctx) => {
      const metadata = ctx.metadata;
      await ctx.reply([
        `👥 *${metadata.subject}*`,
        `Participantes: ${metadata.participants.length}`,
        `Dono: ${metadata.owner ? displayTag(metadata.owner) : 'não informado'}`,
        `Criação: ${metadata.creation ? new Date(Number(metadata.creation) * 1000).toLocaleString('pt-BR', { timeZone: ctx.config.timezone }) : 'não informada'}`,
        metadata.desc ? `\n${metadata.desc}` : ''
      ].filter(Boolean).join('\n'));
    }
  });

  registry.register({
    name: 'regras', category: 'grupo', groupOnly: true, usage: '[novo texto]', description: 'Mostra ou altera as regras.',
    execute: async (ctx) => {
      if (ctx.argText) {
        if (!ctx.isAdmin && !ctx.isOwner) throw new Error('Apenas administradores podem alterar as regras.');
        await ctx.store.updateGroup(ctx.chat, { rules: ctx.argText });
        return ctx.reply('Regras atualizadas.');
      }
      return ctx.reply(ctx.groupState.rules || 'Este grupo ainda não configurou regras.');
    }
  });

  registry.register({
    name: 'anotar', category: 'grupo', groupOnly: true, usage: '<título> | <texto>', description: 'Salva uma anotação no grupo.',
    execute: async (ctx) => {
      const raw = requireText(ctx, 'Use: !anotar título | texto');
      const [titleRaw, ...bodyParts] = raw.split('|');
      const title = titleRaw.trim().toLocaleLowerCase('pt-BR');
      const body = bodyParts.join('|').trim();
      if (!title || !body) throw new Error('Use: !anotar título | texto');
      const notes = { ...(ctx.groupState.notes || {}), [title]: body };
      await ctx.store.updateGroup(ctx.chat, { notes });
      await ctx.reply(`📝 Anotação *${title}* salva.`);
    }
  });

  registry.register({
    name: 'anotacoes', aliases: ['notas'], category: 'grupo', groupOnly: true, description: 'Lista as anotações do grupo.',
    execute: async (ctx) => {
      const notes = ctx.groupState.notes || {};
      const entries = Object.entries(notes);
      if (!entries.length) return ctx.reply('Nenhuma anotação salva.');
      await ctx.reply(entries.map(([title, body]) => `*${title}*\n${body}`).join('\n\n'));
    }
  });

  registry.register({
    name: 'tirarnota', aliases: ['apagarnota'], category: 'grupo', groupOnly: true, adminOnly: true, usage: '<título>', description: 'Apaga uma anotação.',
    execute: async (ctx) => {
      const title = requireText(ctx).trim().toLocaleLowerCase('pt-BR');
      const notes = { ...(ctx.groupState.notes || {}) };
      if (!(title in notes)) throw new Error('Essa anotação não existe.');
      delete notes[title];
      await ctx.store.updateGroup(ctx.chat, { notes });
      await ctx.reply('🗑️ Anotação removida.');
    }
  });

  registry.register({
    name: 'enquete', aliases: ['votação', 'votacao'], category: 'grupo', groupOnly: true, usage: '<pergunta> | opção 1 | opção 2', description: 'Cria uma enquete nativa.',
    execute: async (ctx) => {
      const parts = requireText(ctx, 'Use: !enquete Pergunta | Opção 1 | Opção 2').split('|').map((v) => v.trim()).filter(Boolean);
      if (parts.length < 3) throw new Error('Informe uma pergunta e pelo menos duas opções separadas por |.');
      await ctx.send({ poll: { name: parts[0], values: parts.slice(1, 13), selectableCount: 1 } });
    }
  });

  registry.register({
    name: 'sorteio', category: 'grupo', groupOnly: true, description: 'Sorteia um participante do grupo.',
    execute: async (ctx) => {
      const candidates = ctx.metadata.participants.map((p) => p.id || p.phoneNumber).filter(Boolean);
      const chosen = pick(candidates);
      await ctx.send({ text: `🎉 Sorteado(a): ${displayTag(chosen)}`, mentions: [chosen] });
    }
  });

  registry.register({name:'rankativos',aliases:['rankativo','rankatividade'],category:'grupo',groupOnly:true,description:'Mostra os participantes mais ativos sem duplicatas.',execute:async(ctx)=>sendActivityRanking(ctx,false)});
  registry.register({name:'rankinativos',aliases:['rankinativo'],category:'grupo',groupOnly:true,description:'Mostra os participantes menos ativos, incluindo zero mensagens.',execute:async(ctx)=>sendActivityRanking(ctx,true)});

  registry.register({
    name: 'afk', aliases: ['ausente'], category: 'grupo', groupOnly: true,
    usage: '[motivo|off]', description: 'Marca você como AFK e avisa quem mencionar ou responder você.',
    execute: async (ctx) => {
      const identities = uniqueIdentityJids([
        ctx.senderAliases, ctx.sender, ctx.senderAlt,
        ctx.message?.key?.participant, ctx.message?.key?.participantAlt
      ]);
      const action = String(ctx.args[0] || '').toLocaleLowerCase('pt-BR');
      const current = ctx.store.getGroup(ctx.chat).afk || {};

      if (['off', 'sair', 'voltei', 'desativar'].includes(action)) {
        const { records, removed } = removeAfkRecord(current, identities);
        if (!removed) return ctx.reply('Você não está marcado como AFK.');
        await ctx.store.updateGroup(ctx.chat, { afk: records });
        return ctx.send({
          text: buildAfkReturnText(ctx.sender, removed.since, { device: ctx.device }),
          mentions: [ctx.sender],
          sakuraStyle: false
        });
      }

      if (ctx.mentionedJids?.length || /@\d{5,}/.test(String(ctx.argText || ''))) {
        throw new Error(`O AFK é individual. A própria pessoa deve usar ${ctx.config.prefix}afk [motivo].`);
      }

      const reason = String(ctx.argText || '').trim() || 'Sem motivo informado.';
      const { records, record } = setAfkRecord(current, {
        identities,
        name: ctx.aiSenderName || ctx.message.pushName || displayTag(ctx.sender),
        reason,
        since: Date.now()
      });
      await ctx.store.updateGroup(ctx.chat, { afk: records });
      await ctx.send({
        text: buildAfkActiveText(ctx.sender, record.reason, { device: ctx.device }),
        mentions: [ctx.sender],
        sakuraStyle: false
      });
    }
  });

  registry.register({
    name: 'perfil', aliases: ['atividade', 'perfilcompleto', 'profile'], category: 'grupo',
    usage: '[@pessoa]', description: 'Mostra perfil completo, foto, JID, cargos e atividade da pessoa.',
    execute: async (ctx) => {
      const requested = getTargetJids(ctx).at(0) || ctx.sender;
      const participant = ctx.isGroup ? findParticipant(ctx.metadata, requested) : null;
      const identities = uniqueIdentityJids([requested, participantIds(participant), requested === ctx.sender ? ctx.senderAliases : []]);
      const primary = canonicalJid(identities.find((jid) => jid.endsWith('@s.whatsapp.net')) || participant?.id || identities[0] || requested);
      const stats = aggregateUserStats(ctx.store, identities);
      const groupStats = ctx.isGroup ? aggregateGroupStats(ctx.groupState, identities) : blankStats();
      const targetOwner = isOwner(ctx.config, identities) || isStoredOwner(ctx.store, identities);
      const targetVip = targetOwner || isVip(ctx.store, identities);
      const targetAdmin = Boolean(participant?.admin);
      const afk = ctx.isGroup ? findAfkRecord(ctx.groupState.afk, identities)?.record : null;
      const roles = [
        targetOwner ? 'Dono' : '', targetVip && !targetOwner ? 'VIP' : '',
        targetAdmin ? (participant.admin === 'superadmin' ? 'Dono do grupo' : 'Administrador') : '',
        !targetOwner && !targetVip && !targetAdmin ? 'Membro' : ''
      ].filter(Boolean).join(', ');
      const name = profileName(ctx, participant, identities);
      const pictureTarget = participant?.id || participant?.phoneNumber || primary;
      const fallbackFile = ctx.assets?.resolveFunImageByName?.('sakura');
      const fallbackImage = fallbackFile && ctx.assets?.readFunImageAsset
        ? await ctx.assets.readFunImageAsset(fallbackFile).catch(() => null)
        : await fs.readFile(ctx.assets?.menuImage || '').catch(() => null);
      const originalImage = await loadProfilePicture(ctx, pictureTarget) || fallbackImage;
      const image = originalImage
        ? await normalizeProfilePreview(originalImage).catch(() => originalImage)
        : null;
      const shownStats = ctx.isGroup ? groupStats : stats;
      const consultationDate = new Date().toLocaleString('pt-BR', { timeZone: ctx.config.timezone });
      const caption = [
        '🌸 *Perfil — Aiko*',
        '',
        '👤 *Identidade*',
        `• Nome: *${name}*`,
        `• Número: ${displayTag(primary)}`,
        `• ID: \`${primary || 'não identificado'}\``,
        `• Dispositivo: *${deviceLabel(stats.lastDevice)}*`,
        `• Cargo: *${roles}*`,
        '',
        '📊 *Atividade geral*',
        `• Primeira atividade: *${formatProfileDate(stats.firstSeenAt, ctx.config.timezone)}*`,
        `• Última atividade: *${formatProfileDate(stats.lastSeenAt, ctx.config.timezone)}*`,
        `• Mensagens: *${stats.messages}*`,
        `• Comandos: *${stats.commands}*`,
        '',
        ...(ctx.isGroup ? [
          '💬 *Neste grupo*',
          `• Mensagens: *${shownStats.messages}*`,
          `• Figurinhas: *${shownStats.stickers}*`,
          `• Fotos: *${shownStats.photos}*`,
          `• Vídeos: *${shownStats.videos}*`,
          `• Áudios: *${shownStats.audios}*`,
          `• Comandos: *${shownStats.commands}*`,
          ''
        ] : [
          '🎀 *Mídias*',
          `• Figurinhas: *${shownStats.stickers}*`,
          `• Fotos: *${shownStats.photos}*`,
          `• Vídeos: *${shownStats.videos}*`,
          `• Áudios: *${shownStats.audios}*`,
          ''
        ]),
        afk ? `💤 *AFK:* ${formatAfkDuration(afk.since)} — ${afk.reason}` : '💤 *AFK:* não',
        `🕒 _Consulta: ${consultationDate}_`
      ].join('\n');
      if (image) await ctx.send({ image, caption, mentions: [primary].filter(Boolean), sakuraStyle: false });
      else await ctx.send({ text: caption, mentions: [primary].filter(Boolean) });
    }
  });

  registry.register({
    name: 'ban', aliases: ['kick', 'ban2'], category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, description: 'Remove uma pessoa do grupo.',
    execute: (ctx) => updateParticipants(ctx, 'remove', '🚪 Removido(a)')
  });
  registry.register({
    name: 'promover', aliases: ['promote'], category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, description: 'Promove uma pessoa a administrador.',
    execute: (ctx) => updateParticipants(ctx, 'promote', '⬆️ Promovido(a)')
  });
  registry.register({
    name: 'rebaixar', aliases: ['demote'], category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, description: 'Remove a administração de uma pessoa.',
    execute: (ctx) => updateParticipants(ctx, 'demote', '⬇️ Rebaixado(a)')
  });

  registry.register({
    name: 'grupo', aliases: ['fechargp', 'abrirgp'], category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, usage: '<abrir|fechar>', description: 'Abre ou fecha o grupo.',
    execute: async (ctx) => {
      const action = ctx.command === 'fechargp' ? 'fechar' : ctx.command === 'abrirgp' ? 'abrir' : ctx.args[0]?.toLocaleLowerCase('pt-BR');
      if (!['abrir', 'a', 'fechar', 'f'].includes(action)) throw new Error('Use: !grupo abrir ou !grupo fechar');
      const closed = ['fechar', 'f'].includes(action);
      await ctx.sock.groupSettingUpdate(ctx.chat, closed ? 'announcement' : 'not_announcement');
      await ctx.reply(closed ? '🔒 Grupo fechado.' : '🔓 Grupo aberto.');
    }
  });

  registry.register({
    name: 'linkgp', aliases: ['linkgrupo'], category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, description: 'Mostra o link do grupo.',
    execute: async (ctx) => {
      const code = await ctx.sock.groupInviteCode(ctx.chat);
      await ctx.reply(`https://chat.whatsapp.com/${code}`);
    }
  });

  registry.register({
    name: 'novolink', aliases: ['revogarlink', 'novolik'], category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, description: 'Revoga o link atual e gera outro.',
    execute: async (ctx) => {
      const code = await ctx.sock.groupRevokeInvite(ctx.chat);
      await ctx.reply(`🔁 Novo link:\nhttps://chat.whatsapp.com/${code}`);
    }
  });

  registry.register({
    name: 'hidetag', aliases: ['totag', 'tagall', 'marcar2', 'marcarwa'], category: 'admin', groupOnly: true, adminOnly: true, description: 'Marca todos, visível ou ocultamente.',
    execute: async (ctx) => {
      const ids = ctx.metadata.participants.map((p) => p.id || p.phoneNumber).filter(Boolean);
      const text = ctx.argText || '📢 Atenção, pessoal!';
      await ctx.send({ text: `${text}\n\n${ids.map(displayTag).join(' ')}`, mentions: ids });
      const audio = ctx.assets?.resolveAudio?.('marcar') || ctx.assets?.audioMap?.get?.('marcar');
      if (audio) await ctx.send({ ...(await buildClassicAudioMessage(audio, ctx.logger)), sakuraStyle: false });
    }
  });

  registry.register({
    name: 'cita', aliases: ['citartodos', 'reencaminhartodos'], category: 'admin', groupOnly: true, adminOnly: true,
    loadingHint: false,
    description: 'Reencaminha a mensagem respondida e marca todos de forma oculta.',
    execute: async (ctx) => {
      if (!ctx.quoted?.message) throw new Error('Responda à mensagem que deseja citar.');
      const ids = ctx.metadata.participants
        .map((participant) => participant.id || participant.phoneNumber)
        .filter(Boolean);

      const content = generateForwardMessageContent(ctx.quoted, true);
      const type = Object.keys(content)[0];
      if (!type || !content[type] || typeof content[type] !== 'object') {
        throw new Error('Não consegui reencaminhar esse tipo de mensagem.');
      }

      content[type].contextInfo = {
        ...(content[type].contextInfo || {}),
        mentionedJid: ids
      };

      const generated = generateWAMessageFromContent(ctx.chat, content, {
        userJid: ctx.sock.user?.id
      });
      await ctx.sock.relayMessage(ctx.chat, generated.message, {
        messageId: generated.key.id
      });
      // O !cita apenas reencaminha e menciona os membros. Não toca áudio,
      // evitando que o antigo marcar.m4a (som de despertador/acorda) seja enviado.
      await ctx.react('🌸');
    }
  });

  registry.register({
    name: 'limpar', aliases: ['apagar'], category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, description: 'Apaga a mensagem respondida.',
    execute: async (ctx) => {
      if (!ctx.quoted) throw new Error('Responda à mensagem que deve ser apagada.');
      await ctx.send({ delete: ctx.quoted.key });
    }
  });

  registry.register({
    name: 'nomegp', category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, usage: '<novo nome>', description: 'Altera o nome do grupo.',
    execute: async (ctx) => { await ctx.sock.groupUpdateSubject(ctx.chat, requireText(ctx)); await ctx.reply('Nome alterado.'); }
  });

  registry.register({
    name: 'descgp', category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, usage: '<nova descrição>', description: 'Altera a descrição do grupo.',
    execute: async (ctx) => { await ctx.sock.groupUpdateDescription(ctx.chat, requireText(ctx)); await ctx.reply('Descrição alterada.'); }
  });

  registry.register({
    name: 'antiflood', aliases: ['anti-flood', 'antirajada', 'anti-rajada'], category: 'admin', groupOnly: true, adminOnly: true,
    usage: '<on|off|limite|tempo|acao>', description: 'Protege o grupo contra muitas mensagens em poucos segundos.',
    execute: async (ctx) => {
      const action = String(ctx.args[0] || '').toLocaleLowerCase('pt-BR');
      const current = antiFloodSettings(ctx.store.getGroup(ctx.chat));
      if (!action || action === 'status') {
        return ctx.reply([
          '🌺 *ANTIFLOOD*', `Estado: *${current.enabled ? 'ON' : 'OFF'}*`,
          `Limite: *${current.limit} mensagens*`, `Janela: *${current.windowSeconds} segundos*`,
          `Ação: *${current.action}*`, '',
          `Use ${ctx.config.prefix}antiflood on/off`,
          `Use ${ctx.config.prefix}antiflood limite 6`,
          `Use ${ctx.config.prefix}antiflood tempo 8`,
          `Use ${ctx.config.prefix}antiflood acao apagar|banir`
        ].join('\n'));
      }
      const toggle = onOff(action);
      if (toggle !== null) {
        if (toggle && !ctx.isBotAdmin) throw new Error('Eu preciso ser administradora para ativar o antiflood.');
        await ctx.store.updateGroup(ctx.chat, { antiflood: toggle });
        return ctx.reply(`${toggle ? '✅' : '❌'} Antiflood: *${toggle ? 'ON' : 'OFF'}*`);
      }
      if (action === 'limite') {
        const value = Number(ctx.args[1]);
        if (!Number.isInteger(value) || value < 3 || value > 20) throw new Error('O limite deve ficar entre 3 e 20 mensagens.');
        await ctx.store.updateGroup(ctx.chat, { antifloodLimit: value });
        return ctx.reply(`Limite do antiflood: *${value} mensagens*.`);
      }
      if (action === 'tempo') {
        const value = Number(ctx.args[1]);
        if (!Number.isInteger(value) || value < 3 || value > 60) throw new Error('O tempo deve ficar entre 3 e 60 segundos.');
        await ctx.store.updateGroup(ctx.chat, { antifloodWindowSeconds: value });
        return ctx.reply(`Janela do antiflood: *${value} segundos*.`);
      }
      if (action === 'acao' || action === 'ação') {
        const raw = String(ctx.args[1] || '').toLocaleLowerCase('pt-BR');
        const value = raw === 'ban' ? 'banir' : raw === 'delete' ? 'apagar' : raw;
        if (!['apagar', 'banir'].includes(value)) throw new Error('Use antiflood acao apagar ou antiflood acao banir.');
        await ctx.store.updateGroup(ctx.chat, { antifloodAction: value });
        return ctx.reply(`Ação do antiflood: *${value}*.`);
      }
      throw new Error('Use antiflood on/off, limite, tempo ou acao.');
    }
  });

  registry.register({
    name: 'antiraid', aliases: ['anti-raid'], category: 'admin', groupOnly: true, adminOnly: true,
    usage: '<on|off|limite|tempo|acao|reabrir>', description: 'Fecha o grupo quando muitas pessoas entram rapidamente.',
    execute: async (ctx) => {
      const action = String(ctx.args[0] || '').toLocaleLowerCase('pt-BR');
      const current = antiRaidSettings(ctx.store.getGroup(ctx.chat));
      if (!action || action === 'status') {
        return ctx.reply([
          '🚨 *ANTI-RAID*', `Estado: *${current.enabled ? 'ON' : 'OFF'}*`,
          `Limite: *${current.limit} entradas*`, `Janela: *${current.windowSeconds} segundos*`,
          `Ação: *${current.action}*`, '',
          `Use ${ctx.config.prefix}antiraid on/off`,
          `Use ${ctx.config.prefix}antiraid limite 5`,
          `Use ${ctx.config.prefix}antiraid tempo 15`,
          `Use ${ctx.config.prefix}antiraid acao fechar|remover (só entradas confirmadas)`,
          `Use ${ctx.config.prefix}antiraid reabrir`
        ].join('\n'));
      }
      const toggle = onOff(action);
      if (toggle !== null) {
        if (toggle && !ctx.isBotAdmin) throw new Error('Eu preciso ser administradora para ativar o anti-raid.');
        await ctx.store.updateGroup(ctx.chat, { antiraid: toggle });
        return ctx.reply(`${toggle ? '✅' : '❌'} Anti-raid: *${toggle ? 'ON' : 'OFF'}*`);
      }
      if (action === 'reabrir' || action === 'abrir') {
        if (!ctx.isBotAdmin) throw new Error('Eu preciso ser administradora para reabrir o grupo.');
        await ctx.sock.groupSettingUpdate(ctx.chat, 'not_announcement');
        return ctx.reply('Grupo reaberto para todos os participantes.');
      }
      if (action === 'limite') {
        const value = Number(ctx.args[1]);
        if (!Number.isInteger(value) || value < 3 || value > 30) throw new Error('O limite deve ficar entre 3 e 30 entradas.');
        await ctx.store.updateGroup(ctx.chat, { antiraidLimit: value });
        return ctx.reply(`Limite do anti-raid: *${value} entradas*.`);
      }
      if (action === 'tempo') {
        const value = Number(ctx.args[1]);
        if (!Number.isInteger(value) || value < 5 || value > 120) throw new Error('O tempo deve ficar entre 5 e 120 segundos.');
        await ctx.store.updateGroup(ctx.chat, { antiraidWindowSeconds: value });
        return ctx.reply(`Janela do anti-raid: *${value} segundos*.`);
      }
      if (action === 'acao' || action === 'ação') {
        const raw = String(ctx.args[1] || '').toLocaleLowerCase('pt-BR');
        const value = raw === 'banir' ? 'remover' : raw;
        if (!['fechar', 'remover'].includes(value)) throw new Error('Use antiraid acao fechar ou antiraid acao remover.');
        await ctx.store.updateGroup(ctx.chat, { antiraidAction: value });
        return ctx.reply(`Ação do anti-raid: *${value}*.`);
      }
      throw new Error('Use antiraid on/off, limite, tempo, acao ou reabrir.');
    }
  });

  for (const feature of [
    ['bemvindo', 'welcome', 'boas-vindas'], ['antilink', 'antilink', 'anti-link'],
    ['antifake', 'antifake', 'anti-fake'], ['autofigurinha', 'autoSticker', 'figurinhas automáticas']
  ]) {
    const [name, key, label] = feature;
    registry.register({
      name, category: 'admin', groupOnly: true, adminOnly: true, usage: '<on|off>', description: `Ativa ou desativa ${label}.`,
      execute: async (ctx) => {
        const value = onOff(ctx.args[0]);
        if (value === null) return ctx.reply(`${label}: *${ctx.groupState[key] ? 'ON' : 'OFF'}*\nUse ${ctx.config.prefix}${name} on/off.`);
        await ctx.store.updateGroup(ctx.chat, { [key]: value });
        await ctx.reply(`${value ? '✅' : '❌'} ${label}: *${value ? 'ON' : 'OFF'}*`);
      }
    });
  }

  registry.register({
    name: 'legendabv', aliases: ['setwelcome'], category: 'admin', groupOnly: true, adminOnly: true, usage: '<texto>', description: 'Define a mensagem de boas-vindas. Use @user e {group}.',
    execute: async (ctx) => {
      await ctx.store.updateGroup(ctx.chat, { welcomeText: requireText(ctx) });
      await ctx.reply('Mensagem de boas-vindas atualizada.');
    }
  });

  registry.register({
    name: 'legendasaiu', aliases: ['setbye'], category: 'admin', groupOnly: true, adminOnly: true, usage: '<texto>', description: 'Define a mensagem de saída.',
    execute: async (ctx) => {
      await ctx.store.updateGroup(ctx.chat, { goodbyeText: requireText(ctx) });
      await ctx.reply('Mensagem de saída atualizada.');
    }
  });

  registry.register({
    name: 'listanegra', aliases: ['blacklist'], category: 'admin', groupOnly: true, adminOnly: true, usage: '<add|del|list> [@pessoa]', description: 'Gerencia a lista negra do grupo.',
    execute: async (ctx) => {
      const action = ctx.args[0]?.toLocaleLowerCase('pt-BR') || 'list';
      const blacklist = [...(ctx.groupState.blacklist || [])];
      if (action === 'list') {
        if (!blacklist.length) return ctx.reply('A lista negra está vazia.');
        return ctx.send({ text: blacklist.map(displayTag).join('\n'), mentions: blacklist });
      }
      const targets = requireTargets({ ...ctx, args: ctx.args.slice(1) });
      const target = targets[0];
      if (action === 'add') {
        if (!blacklist.includes(target)) blacklist.push(target);
      } else if (['del', 'remove', 'tirar'].includes(action)) {
        const index = blacklist.findIndex((jid) => digitsFromJid(jid) === digitsFromJid(target));
        if (index >= 0) blacklist.splice(index, 1);
      } else throw new Error('Use: !listanegra add/del/list');
      await ctx.store.updateGroup(ctx.chat, { blacklist });
      await ctx.reply('Lista negra atualizada.');
    }
  });
}
