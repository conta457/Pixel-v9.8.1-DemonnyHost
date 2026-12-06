import fs from 'node:fs/promises';
import { atomicWriteJson, CONFIG_FILES, saveConfig } from '../config.js';
import { onOff, requireText } from './helpers.js';
import { sakuraText } from '../lib/sakura-style.js';
import { downloadMessageMedia, mediaInfo, toWebp } from '../lib/media.js';
import { buildClassicAudioMessage } from '../lib/classic-audio.js';
import { displayTag } from '../lib/message.js';
import { findParticipant, getTargetJids, normalizeCommandName, participantIds, sameUser, uniqueIdentityJids } from '../lib/permissions.js';
import { executeMaintenanceCommand } from '../lib/maintenance-console.js';
import { isContractActive } from '../services/contracts.js';
import { normalizeCustomStickerTrigger } from '../lib/custom-sticker-triggers.js';



function stickerMediaSource(ctx) {
  if (ctx.quoted?.message) return ctx.quoted;
  if (ctx.message?.message) return ctx.message;
  return null;
}

async function stickerBufferFromContext(ctx) {
  const source = stickerMediaSource(ctx);
  if (!source) throw new Error('Responda a uma figurinha ou imagem.');
  const info = mediaInfo(source.message);
  if (!['stickerMessage', 'imageMessage'].includes(info.type)) {
    throw new Error('Responda a uma figurinha ou imagem para cadastrar.');
  }
  if (Number(info.fileLength || 0) > 12 * 1024 * 1024) {
    throw new Error('A mídia precisa ter no máximo 12 MB.');
  }
  const input = await downloadMessageMedia(ctx.sock, source, ctx.logger, { timeoutMs: 30_000 });
  return info.type === 'stickerMessage' ? input : toWebp(input);
}

function customStickerService(ctx) {
  const service = ctx.services?.customStickerTriggers;
  if (!service) throw new Error('O gerenciador de figurinhas por palavra ainda não foi carregado.');
  return service;
}

async function replyLongList(ctx, text, maxChars = 3400) {
  const lines = String(text || '').split('\n');
  const chunks = [];
  let current = '';
  for (const line of lines) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxChars && current) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  for (const chunk of chunks) await ctx.reply(chunk);
}

function builtInStickerEntries(ctx) {
  return Array.isArray(ctx.assets?.listAutomaticStickerTriggers?.())
    ? ctx.assets.listAutomaticStickerTriggers()
    : [];
}


function linkedTargetIdentities(ctx, target) {
  const participant = ctx.isGroup ? findParticipant(ctx.metadata, target) : null;
  return uniqueIdentityJids([target, participantIds(participant)]);
}

async function sendActionAudio(ctx, name) {
  const file = ctx.assets?.resolveAudio?.(name) || ctx.assets?.audioMap?.get?.(name);
  if (!file) return;
  await ctx.send({ ...(await buildClassicAudioMessage(file, ctx.logger)), sakuraStyle: false });
}

function inviteCode(value) {
  const match = String(value || '').match(/chat\.whatsapp\.com\/([A-Za-z0-9_-]+)/i);
  return match?.[1] || String(value || '').trim();
}

export function registerOwnerCommands(registry) {
  registry.register({
    name: 'setprefix', aliases: ['novoprefixo'], category: 'dono', ownerOnly: true, usage: '<prefixo>', description: 'Altera o prefixo do bot.',
    execute: async (ctx) => {
      const prefix = requireText(ctx).trim();
      if (prefix.length < 1 || prefix.length > 4 || /\s/.test(prefix)) throw new Error('O prefixo precisa ter de 1 a 4 caracteres sem espaço.');
      ctx.config.prefix = prefix;
      saveConfig(ctx.config);
      await ctx.reply(`Prefixo alterado para *${prefix}*.`);
    }
  });

  registry.register({
    name: 'setnome', aliases: ['nome-bot'], category: 'dono', ownerOnly: true, usage: '<nome>', description: 'Altera o nome do bot.',
    execute: async (ctx) => {
      ctx.config.name = requireText(ctx).trim().slice(0, 80);
      saveConfig(ctx.config);
      await ctx.reply(`Nome alterado para *${ctx.config.name}*.`);
    }
  });


  registry.register({
    name: 'figpalavra',
    aliases: ['figresposta', 'gatilhofig', 'figauto', 'fp'],
    category: 'dono',
    ownerOnly: true,
    usage: '<palavra|listar|testar|remover|renomear>',
    description: 'Cadastra e edita figurinhas automáticas acionadas por palavras ou frases.',
    execute: async (ctx) => {
      const service = customStickerService(ctx);
      const action = String(ctx.args[0] || '').toLocaleLowerCase('pt-BR');
      const prefix = ctx.config.prefix;

      if (!action || ['ajuda', 'help', 'menu'].includes(action)) {
        return ctx.reply([
          '🎀 *FIGURINHAS POR PALAVRA*',
          '',
          `Responda a uma figurinha com *${prefix}figpalavra sim* para cadastrar ou substituir.`,
          '',
          `• ${prefix}figpalavra listar`,
          `• ${prefix}figpalavra testar sim`,
          `• ${prefix}figpalavra remover sim`,
          `• ${prefix}figpalavra renomear sim claro`,
          '',
          'A reação é aplicada imediatamente, sem reiniciar a Aiko.'
        ].join('\n'));
      }

      if (['listar', 'lista', 'list'].includes(action)) {
        const customItems = await service.list();
        const customByTrigger = new Map(customItems.map((item) => [normalizeCustomStickerTrigger(item.trigger), item]));
        const builtIns = builtInStickerEntries(ctx);
        const builtInByTrigger = new Map(builtIns.map((item) => [normalizeCustomStickerTrigger(item.trigger), item]));
        const triggers = [...new Set([...builtInByTrigger.keys(), ...customByTrigger.keys()])]
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b, 'pt-BR'));
        const rows = triggers.map((trigger, index) => {
          const custom = customByTrigger.get(trigger);
          const builtIn = builtInByTrigger.get(trigger);
          const status = custom && builtIn
            ? 'personalizada — substitui a padrão'
            : custom
              ? 'personalizada'
              : 'padrão do código';
          return `${index + 1}. *${trigger}* — ${status}`;
        });
        const text = triggers.length
          ? [
              `🎀 *FIGURINHAS DE AUTORRESPOSTA (${triggers.length})*`,
              `Personalizadas: *${customItems.length}* • Padrões: *${builtIns.length}*`,
              '',
              ...rows
            ].join('\n')
          : 'Nenhuma figurinha de autorresposta foi encontrada.';
        return replyLongList(ctx, text);
      }

      if (['testar', 'teste', 'test'].includes(action)) {
        const trigger = ctx.args.slice(1).join(' ').trim();
        if (!trigger) throw new Error(`Use ${prefix}figpalavra testar palavra.`);
        const custom = await service.resolve(trigger, { allowPhrase: false });
        if (custom) {
          const sticker = await fs.readFile(custom.absolutePath);
          return ctx.send({ sticker, sakuraStyle: false });
        }
        const normalized = normalizeCustomStickerTrigger(trigger);
        const builtIn = builtInStickerEntries(ctx).find((item) => normalizeCustomStickerTrigger(item.trigger) === normalized);
        const file = builtIn?.files?.[0];
        if (!file) throw new Error(`Não existe figurinha para “${trigger}”.`);
        const sticker = await ctx.assets.readStickerAsset(file);
        return ctx.send({ sticker, sakuraStyle: false });
      }

      if (['remover', 'apagar', 'deletar', 'del', 'delete'].includes(action)) {
        const trigger = ctx.args.slice(1).join(' ').trim();
        if (!trigger) throw new Error(`Use ${prefix}figpalavra remover palavra.`);
        const removed = await service.remove(trigger);
        if (!removed) throw new Error(`Não existe figurinha personalizada para “${trigger}”.`);
        const normalized = normalizeCustomStickerTrigger(trigger);
        const hasBuiltIn = builtInStickerEntries(ctx)
          .some((item) => normalizeCustomStickerTrigger(item.trigger) === normalized);
        return ctx.reply(hasBuiltIn
          ? `A substituição de *${trigger}* foi removida. A figurinha padrão voltou a valer.`
          : `A figurinha automática de *${trigger}* foi removida.`);
      }

      if (['renomear', 'mover', 'rename'].includes(action)) {
        const separator = ctx.argText.match(/^\S+\s+(.+?)\s+(?:=>|->)\s+(.+)$/);
        let from = '';
        let to = '';
        if (separator) {
          from = separator[1].trim();
          to = separator[2].trim();
        } else {
          from = String(ctx.args[1] || '').trim();
          to = ctx.args.slice(2).join(' ').trim();
        }
        if (!from || !to) throw new Error(`Use ${prefix}figpalavra renomear palavra-antiga palavra-nova.`);
        await service.rename(from, to);
        return ctx.reply(`Gatilho alterado de *${from}* para *${to}*.`);
      }

      const explicitAction = ['adicionar', 'add', 'trocar', 'editar', 'set', 'substituir'].includes(action);
      const trigger = explicitAction ? ctx.args.slice(1).join(' ').trim() : ctx.argText.trim();
      if (!trigger) throw new Error(`Responda a uma figurinha com ${prefix}figpalavra palavra.`);
      const sticker = await stickerBufferFromContext(ctx);
      const result = await service.set(trigger, sticker);
      await ctx.send({ sticker, sakuraStyle: false });
      return ctx.reply(result.replaced
        ? `A figurinha de *${trigger}* foi substituída e já está valendo.`
        : `A palavra *${trigger}* agora responde com essa figurinha.`);
    }
  });



  registry.register({
    name: 'antipv', aliases: ['anti-pv'], category: 'dono', ownerOnly: true,
    usage: '<on|off|warn|vip|block>', description: 'Bloqueia ou ignora somente quem enviar mensagem no privado.',
    execute: async (ctx) => {
      ctx.config.security ||= {};
      const current = ctx.config.security.private || { enabled: false, mode: 'warn' };
      const action = String(ctx.args[0] || 'status').toLocaleLowerCase('pt-BR');
      if (action === 'status') {
        return ctx.reply([
          '🛡️ *ANTI-PV*',
          `Estado: *${current.enabled === true ? 'ON' : 'OFF'}*`,
          `Modo: *${current.mode || 'warn'}*`,
          '',
          'O bloqueio ocorre apenas quando a pessoa envia mensagem no PV.',
          'Ligações privadas ou em grupo são somente recusadas.',
          '',
          `${ctx.config.prefix}antipv on/off`,
          `${ctx.config.prefix}antipv warn — avisa e ignora`,
          `${ctx.config.prefix}antipv vip — somente VIP e dono`,
          `${ctx.config.prefix}antipv block — avisa e bloqueia quem mandar PV`
        ].join('\n'));
      }
      const toggle = onOff(action);
      const next = { ...current };
      if (toggle !== null) next.enabled = toggle;
      else if (['warn', 'vip', 'block'].includes(action)) {
        next.enabled = true;
        next.mode = action;
      } else throw new Error('Use antipv on/off, warn, vip ou block.');
      ctx.config.security.private = next;
      atomicWriteJson(CONFIG_FILES.security, ctx.config.security);
      return ctx.reply(`Anti-PV: *${next.enabled ? 'ON' : 'OFF'}* — modo *${next.mode || 'warn'}*.`);
    }
  });

  registry.register({
    name: 'segurancapv', aliases: ['pvseguro', 'protecaopv'], category: 'dono', ownerOnly: true,
    usage: '<status|on|off|antiporno|antispam|antiflood|acao>',
    description: 'Configura anti-pornô, anti-spam e antiflood no privado da Aiko.',
    execute: async (ctx) => {
      ctx.config.security ||= {};
      const current = {
        enabled: true,
        antiPorn: true,
        antiSpam: true,
        antiFlood: true,
        action: 'block',
        floodLimit: 7,
        floodWindowSeconds: 8,
        spamRepeatLimit: 3,
        spamWindowSeconds: 45,
        ...(ctx.config.security.privateSafety || {})
      };
      const action = String(ctx.args[0] || 'status').toLocaleLowerCase('pt-BR');
      const value = String(ctx.args[1] || '').toLocaleLowerCase('pt-BR');

      if (action === 'status') {
        return ctx.reply([
          '🔐 *SEGURANÇA DO PV*',
          `Sistema: *${current.enabled !== false ? 'ON' : 'OFF'}*`,
          `Anti-pornô: *${current.antiPorn !== false ? 'ON' : 'OFF'}*`,
          `Anti-spam: *${current.antiSpam !== false ? 'ON' : 'OFF'}*`,
          `Antiflood: *${current.antiFlood !== false ? 'ON' : 'OFF'}*`,
          `Ação: *${current.action === 'warn' ? 'avisar' : 'bloquear'}*`,
          `Flood: *${current.floodLimit || 7} mensagens em ${current.floodWindowSeconds || 8}s*`,
          `Spam: *${current.spamRepeatLimit || 3} repetições em ${current.spamWindowSeconds || 45}s*`,
          '',
          `${ctx.config.prefix}segurancapv on/off`,
          `${ctx.config.prefix}segurancapv antiporno on/off`,
          `${ctx.config.prefix}segurancapv antispam on/off`,
          `${ctx.config.prefix}segurancapv antiflood on/off`,
          `${ctx.config.prefix}segurancapv acao block|warn`
        ].join('\n'));
      }

      const next = { ...current };
      if (['on', 'off'].includes(action)) {
        next.enabled = action === 'on';
      } else if (['antiporno', 'antispam', 'antiflood'].includes(action)) {
        const toggle = onOff(value);
        if (toggle === null) throw new Error(`Use ${ctx.config.prefix}segurancapv ${action} on/off.`);
        const key = action === 'antiporno' ? 'antiPorn' : action === 'antispam' ? 'antiSpam' : 'antiFlood';
        next[key] = toggle;
      } else if (action === 'acao') {
        if (!['block', 'warn'].includes(value)) throw new Error('Use segurancapv acao block ou warn.');
        next.action = value;
      } else if (action === 'flood') {
        const limit = Number(ctx.args[1]);
        const seconds = Number(ctx.args[2]);
        if (!Number.isFinite(limit) || limit < 3 || limit > 30 || !Number.isFinite(seconds) || seconds < 3 || seconds > 60) {
          throw new Error('Use segurancapv flood LIMITE SEGUNDOS. Exemplo: segurancapv flood 7 8.');
        }
        next.floodLimit = Math.floor(limit);
        next.floodWindowSeconds = Math.floor(seconds);
      } else if (action === 'spam') {
        const repeats = Number(ctx.args[1]);
        const seconds = Number(ctx.args[2]);
        if (!Number.isFinite(repeats) || repeats < 2 || repeats > 10 || !Number.isFinite(seconds) || seconds < 10 || seconds > 300) {
          throw new Error('Use segurancapv spam REPETIÇÕES SEGUNDOS. Exemplo: segurancapv spam 3 45.');
        }
        next.spamRepeatLimit = Math.floor(repeats);
        next.spamWindowSeconds = Math.floor(seconds);
      } else {
        throw new Error('Use segurancapv status, on/off, antiporno, antispam, antiflood, acao, flood ou spam.');
      }

      ctx.config.security.privateSafety = next;
      atomicWriteJson(CONFIG_FILES.security, ctx.config.security);
      return ctx.reply('Segurança do privado atualizada.');
    }
  });

  registry.register({
    name: 'entrar', category: 'dono', ownerOnly: true, usage: '<link do grupo>', description: 'Entra em um grupo pelo convite.',
    execute: async (ctx) => {
      const jid = await ctx.sock.groupAcceptInvite(inviteCode(requireText(ctx)));
      await ctx.reply(`Entrei no grupo ${jid}.`);
    }
  });

  registry.register({
    name: 'sair', category: 'dono', ownerOnly: true, groupOnly: true, description: 'Faz o bot sair do grupo atual.',
    execute: async (ctx) => { await ctx.reply('Até mais. 🌸'); await ctx.sock.groupLeave(ctx.chat); }
  });

  registry.register({
    name: 'block', category: 'dono', ownerOnly: true, description: 'Bloqueia a pessoa marcada ou respondida.',
    execute: async (ctx) => {
      const target = ctx.mentionedJids[0] || ctx.quoted?.key?.participant;
      if (!target) throw new Error('Marque ou responda à pessoa.');
      await ctx.sock.updateBlockStatus(target, 'block');
      await ctx.reply('Contato bloqueado.');
    }
  });

  registry.register({
    name: 'unblock', category: 'dono', ownerOnly: true, description: 'Desbloqueia a pessoa marcada ou respondida.',
    execute: async (ctx) => {
      const target = ctx.mentionedJids[0] || ctx.quoted?.key?.participant;
      if (!target) throw new Error('Marque ou responda à pessoa.');
      await ctx.sock.updateBlockStatus(target, 'unblock');
      await ctx.reply('Contato desbloqueado.');
    }
  });

  registry.register({
    name: 'blockcmd', aliases: ['bloquearcmd', 'bloquearcomandos'], category: 'dono', ownerOnly: true,
    usage: '<@pessoa>', description: 'Bloqueia uma pessoa de usar comandos sem bloquear o contato.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      if (!target) throw new Error('Marque, responda ou informe o número da pessoa.');
      const identities = linkedTargetIdentities(ctx, target);
      await ctx.store.update((state) => {
        state.global.commandBlockedJids = uniqueIdentityJids([
          state.global.commandBlockedJids || [], identities
        ]);
      });
      await ctx.send({
        text: `🚫 Bloqueei ${displayTag(target)} de utilizar comandos.`,
        mentions: [target]
      });
      await sendActionAudio(ctx, 'block');
    }
  });

  registry.register({
    name: 'unblockcmd', aliases: ['desbloquearcmd', 'liberarcomandos'], category: 'dono', ownerOnly: true,
    usage: '<@pessoa>', description: 'Libera novamente os comandos para uma pessoa.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      if (!target) throw new Error('Marque, responda ou informe o número da pessoa.');
      const identities = linkedTargetIdentities(ctx, target);
      await ctx.store.update((state) => {
        state.global.commandBlockedJids = uniqueIdentityJids(state.global.commandBlockedJids || [])
          .filter((saved) => !identities.some((jid) => saved === jid || sameUser(saved, jid)));
      });
      await ctx.send({
        text: `Liberei ${displayTag(target)} para utilizar comandos novamente.`,
        mentions: [target]
      });
    }
  });

  registry.register({
    name: 'blockcmdlist', aliases: ['listablockcmd'], category: 'dono', ownerOnly: true,
    description: 'Lista as pessoas bloqueadas de usar comandos.',
    execute: async (ctx) => {
      const blocked = uniqueIdentityJids(ctx.store.snapshot().global.commandBlockedJids || []);
      await ctx.send({
        text: blocked.length
          ? `🚫 *Bloqueados de comandos*\n${blocked.map(displayTag).join('\n')}`
          : 'Ninguém está bloqueado de usar comandos.',
        mentions: blocked
      });
    }
  });

  for (const name of ['rasp', 'raspajuda', 'raspstatus', 'raspdisco', 'rasplog', 'raspprocessos', 'raspreiniciarbot']) {
    registry.register({
      name,
      aliases: name === 'rasp' ? ['raspterminal', 'raspterminalajuda'] : [],
      category: 'dono',
      ownerOnly: true,
      usage: name === 'rasplog' ? '[10-200]' : '',
      description: 'Manutenção segura da Raspberry, sem shell arbitrário.',
      execute: async (ctx) => {
        const result = await executeMaintenanceCommand({
          command: ctx.command,
          args: ctx.args,
          config: ctx.config
        });
        if (!result) throw new Error('Comando de manutenção desconhecido.');
        await ctx.send({ text: result.text, sakuraStyle: false });
        result.afterSend?.();
      }
    });
  }

  registry.register({
    name: 'listagp', category: 'dono', ownerOnly: true, description: 'Lista os grupos em que o bot está.',
    execute: async (ctx) => {
      const groups = Object.values(await ctx.sock.groupFetchAllParticipating());
      await ctx.reply(groups.map((group, index) => `${index + 1}. ${group.subject}\n${group.id}`).join('\n\n') || 'Nenhum grupo.');
    }
  });

  registry.register({
    name: 'bcgp', aliases: ['transmitir'], category: 'dono', ownerOnly: true, usage: '<mensagem>', description: 'Envia uma mensagem a todos os grupos com intervalo.',
    execute: async (ctx) => {
      const text = requireText(ctx);
      const allGroups = Object.values(await ctx.sock.groupFetchAllParticipating());
      const groups = allGroups.filter((group) => isContractActive(ctx.store.getGroup(group.id)));
      let sent = 0;
      for (const group of groups) {
        try { await ctx.sock.sendMessage(group.id, { text: sakuraText(`📢 *Comunicado*\n\n${text}`, { name: ctx.config.name, icon: '💎' }) }); sent += 1; }
        catch (error) { ctx.logger.warn({ err: error, group: group.id }, 'Falha no broadcast'); }
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      await ctx.reply(`Enviado para ${sent}/${groups.length} grupos com contrato ativo. Grupos sem contrato foram ignorados.`);
    }
  });

  registry.register({
    name: 'bloquearcomando', aliases: ['cmdmanutencao', 'manutencaocmd', 'manutencao'],
    category: 'dono', ownerOnly: true, usage: '<comando> [motivo]',
    description: 'Coloca um comando em manutenção para todos, mantendo acesso do dono.',
    execute: async (ctx) => {
      const requested = normalizeCommandName(ctx.args[0]);
      if (!requested) throw new Error(`Use ${ctx.config.prefix}bloquearcomando comando [motivo].`);
      const target = ctx.registry.resolve(requested);
      if (!target) throw new Error('Esse comando não existe.');
      const protectedCommands = new Set(['bloquearcomando', 'desbloquearcomando', 'comandosmanutencao', 'configurar']);
      if (protectedCommands.has(target.name)) throw new Error('Esse comando de segurança não pode ser colocado em manutenção.');
      const reason = ctx.args.slice(1).join(' ').trim() || 'Ajustes e correções em andamento.';
      await ctx.store.update((state) => {
        state.global.commandMaintenance ||= {};
        state.global.commandMaintenance[target.name] = {
          reason,
          by: ctx.sender,
          at: new Date().toISOString()
        };
      });
      await ctx.reply(`🛠️ O comando *${ctx.config.prefix}${target.name}* entrou em manutenção.\nMotivo: ${reason}`);
    }
  });

  registry.register({
    name: 'desbloquearcomando', aliases: ['liberarcomando', 'tirarmanutencao'],
    category: 'dono', ownerOnly: true, usage: '<comando>',
    description: 'Retira um comando da manutenção.',
    execute: async (ctx) => {
      const requested = normalizeCommandName(ctx.args[0]);
      if (!requested) throw new Error(`Use ${ctx.config.prefix}desbloquearcomando comando.`);
      const target = ctx.registry.resolve(requested);
      const canonical = target?.name || requested;
      let existed = false;
      await ctx.store.update((state) => {
        state.global.commandMaintenance ||= {};
        existed = Boolean(state.global.commandMaintenance[canonical]);
        delete state.global.commandMaintenance[canonical];
      });
      await ctx.reply(existed
        ? `O comando *${ctx.config.prefix}${canonical}* voltou a funcionar.`
        : 'Esse comando não estava em manutenção.');
    }
  });

  registry.register({
    name: 'comandosmanutencao', aliases: ['listamanutencao', 'cmdsbloqueados'],
    category: 'dono', ownerOnly: true, description: 'Lista comandos atualmente em manutenção.',
    execute: async (ctx) => {
      const entries = Object.entries(ctx.store.snapshot().global.commandMaintenance || {});
      if (!entries.length) return ctx.reply('Nenhum comando está em manutenção.');
      await ctx.reply([
        '🛠️ *COMANDOS EM MANUTENÇÃO*',
        '',
        ...entries.map(([name, item]) => `• ${ctx.config.prefix}${name} — ${item?.reason || 'sem motivo'}`)
      ].join('\n'));
    }
  });

  registry.register({
    name: 'poststatus', aliases: ['postarstatus', 'statuspost'], category: 'dono', ownerOnly: true,
    usage: '[grupo|perfil|ambos] <texto>',
    description: 'Publica uma mensagem no grupo atual e/ou no Status do perfil da Aiko.',
    execute: async (ctx) => {
      const scopes = new Set(['grupo', 'perfil', 'ambos']);
      const first = String(ctx.args[0] || '').toLocaleLowerCase('pt-BR');
      const scope = scopes.has(first) ? first : (ctx.isGroup ? 'ambos' : 'perfil');
      const text = (scopes.has(first) ? ctx.args.slice(1) : ctx.args).join(' ').trim();
      if ((scope === 'grupo' || scope === 'ambos') && !ctx.isGroup) {
        throw new Error('A publicação no grupo precisa ser feita dentro do grupo desejado.');
      }

      const directType = mediaInfo(ctx.message?.message).type;
      const quotedType = mediaInfo(ctx.quoted?.message).type;
      const source = ['imageMessage', 'videoMessage'].includes(directType)
        ? ctx.message
        : (['imageMessage', 'videoMessage'].includes(quotedType) ? ctx.quoted : null);
      let media = null;
      let mediaType = null;
      if (source) {
        mediaType = mediaInfo(source.message).type;
        media = await downloadMessageMedia(ctx.sock, source, ctx.logger, { timeoutMs: 45_000 });
      }
      if (!text && !media) throw new Error('Escreva um texto ou responda a uma foto/vídeo.');

      const makeContent = () => {
        if (mediaType === 'imageMessage') return { image: media, caption: text || undefined };
        if (mediaType === 'videoMessage') return { video: media, caption: text || undefined, gifPlayback: false };
        return { text };
      };

      let sentGroup = false;
      let sentProfile = false;
      if (scope === 'grupo' || scope === 'ambos') {
        await ctx.sock.sendMessage(ctx.chat, makeContent());
        sentGroup = true;
      }

      if (scope === 'perfil' || scope === 'ambos') {
        const groups = Object.values(await ctx.sock.groupFetchAllParticipating());
        const recipients = uniqueIdentityJids([
          ...(ctx.config.owners || []).map((number) => `${number}@s.whatsapp.net`),
          ...groups.flatMap((group) => (group.participants || []).flatMap((participant) => [
            participant.phoneNumber,
            participant.pn,
            String(participant.id || '').endsWith('@s.whatsapp.net') ? participant.id : null
          ]))
        ]).filter((jid) => jid.endsWith('@s.whatsapp.net'));
        if (!recipients.length) throw new Error('Não encontrei contatos válidos para publicar o Status.');
        await ctx.sock.sendMessage('status@broadcast', makeContent(), {
          broadcast: true,
          statusJidList: recipients,
          backgroundColor: '#ff5c8a',
          font: 2
        });
        sentProfile = true;
      }

      await ctx.reply(`Publicação enviada${sentGroup && sentProfile ? ' no grupo e no Status do perfil' : sentGroup ? ' no grupo' : ' no Status do perfil'}.`);
    }
  });

  registry.register({
    name: 'reiniciar', category: 'dono', ownerOnly: true, description: 'Encerra o processo para ser reiniciado pelo gerenciador.',
    execute: async (ctx) => { await ctx.reply('♻️ Reiniciando...'); setTimeout(() => process.exit(75), 500).unref?.(); }
  });
}
