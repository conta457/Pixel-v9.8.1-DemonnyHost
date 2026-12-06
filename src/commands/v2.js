import fs from 'node:fs/promises';
import path from 'node:path';
import { displayTag, digitsFromJid, getText } from '../lib/message.js';
import { requireTargets, requireText } from './helpers.js';
import { findParticipant, getTargetJids, participantIds, sameUser, uniqueIdentityJids } from '../lib/permissions.js';
import { downloadMessageMedia, mediaInfo, normalizeImageForWhatsApp } from '../lib/media.js';
import {
  canRunCommandWithContract as canRunContract,
  contractStatus as getContractStatus,
  createContract,
  createCustomContract,
  formatContractDate,
  isContractActive as contractIsActive,
  normalizePlanName,
  resolveContractRequest
} from '../services/contracts.js';

const DAY = 86_400_000;
const FALLBACK_CONTRACT_PLANS = Object.freeze({
  teste: { label: 'Teste grátis', days: 1, free: true },
  '7dias': { label: '7 dias', days: 7 },
  mensal: { label: '30 dias', days: 30 },
  bimestral: { label: '2 meses', days: 60 },
  vitalicio: { label: 'Vitalício', days: null }
});

const ECONOMY_COOLDOWN = 60 * 60_000;
const MENU_KEYS = new Set(['principal','grupos','adm','jogos','relacionamentos','figurinhas','audios','downloads','ia','vip','dono','economia','info','plugins']);
const CONTRACT_COMMANDS = new Set([
  'grupoalugado', 'grupovitalicio', 'statuscontrato', 'removercontrato',
  'nuke', 'nukear', 'bloqueartodos', 'removercontratostodos',
  'unnuke', 'desnuke', 'restaurarcontratos', 'nukestatus', 'statusnuke'
]);
function normalizeMenuKey(value){const key=String(value||'principal').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR');if(['menu','inicio','main'].includes(key))return'principal';if(['admin','admins','administracao'].includes(key))return'adm';if(['midia','stickers'].includes(key))return'figurinhas';if(['audio'].includes(key))return'audios';return key;}

function inferMenuKeyFromMessage(message) {
  const text = String(getText(message || '') || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR');
  const rules = [
    ['figurinhas', /figurinhas|stickers|midia/],
    ['downloads', /downloads|baixar/],
    ['economia', /economia|carteira|saldo/],
    ['jogos', /brincadeiras|jogos/],
    ['grupos', /\bgrupos?\b/],
    ['adm', /admins?|administracao/],
    ['audios', /audios?/],
    ['vip', /\bvip\b/],
    ['dono', /\bdono\b/],
    ['ia', /inteligencia artificial|\bia\b/],
    ['principal', /principal|categorias|sakura v[34]/]
  ];
  return rules.find(([, pattern]) => pattern.test(text))?.[0] || 'principal';
}

function money(value) { return Math.max(0, Math.floor(Number(value) || 0)); }
function economyOf(user = {}) {
  const oldGold = money(user.ouro);
  return {
    ouro: oldGold,
    carteira: money(user.carteira ?? oldGold),
    saldo: money(user.saldo),
    cooldowns: user.cooldowns && typeof user.cooldowns === 'object' ? user.cooldowns : {}
  };
}
function contractStatus(group = {}) { return getContractStatus(group); }
function formatDate(value, timezone) {
  if (!value) return 'não informado';
  return new Date(value).toLocaleString('pt-BR', { timeZone: timezone });
}
function canonicalUsers(entries) {
  const rows = [];
  for (const [jid, value] of entries) {
    const existing = rows.find((row) => sameUser(row.jid, jid) || row.jid === jid);
    if (existing) existing.value += Number(value) || 0;
    else rows.push({ jid, value: Number(value) || 0 });
  }
  return rows.sort((a, b) => b.value - a.value);
}
async function saveEconomy(ctx, jid, mutate) {
  return ctx.store.updateUser(jid, (user) => {
    const economy = economyOf(user);
    mutate(economy);
    return { ...user, ...economy };
  });
}
function targetName(jid) { return displayTag(jid); }

function confirmationGiven(value) {
  return ['confirmar', 'confirmo', 'sim'].includes(
    String(value || '').trim().toLocaleLowerCase('pt-BR')
  );
}

function restoreProperty(target, key, saved) {
  if (Object.prototype.hasOwnProperty.call(saved, key)) target[key] = saved[key];
  else delete target[key];
}

async function participatingGroups(ctx) {
  let timer;
  try {
    const request = Promise.resolve(ctx.sock?.groupFetchAllParticipating?.() || {});
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({}), 8_000);
      timer.unref?.();
    });
    return await Promise.race([request, timeout]);
  } catch (error) {
    ctx.logger?.warn?.({ err: error }, 'Não foi possível consultar todos os grupos durante o nuke');
    return {};
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function isContractActive(group) { return contractIsActive(group); }

export function canRunCommandWithContract(group = {}, commandName, senderIsOwner = false, config = {}) {
  return canRunContract(group, commandName, senderIsOwner, config);
}

function targetIdentityAliases(ctx, targets) {
  return uniqueIdentityJids(targets.flatMap((target) => {
    const participant = findParticipant(ctx.metadata, target);
    return participant ? [target, ...participantIds(participant)] : [target];
  }));
}

function linkAliases(global, aliases) {
  global.identityLinks ||= {};
  for (const alias of aliases) {
    global.identityLinks[alias] = uniqueIdentityJids([
      ...(global.identityLinks[alias] || []),
      ...aliases.filter((candidate) => candidate !== alias)
    ]);
  }
}


export function registerV2Commands(registry) {
  const activatePlan = async (ctx, requestInput) => {
    const plans = Object.keys(ctx.config.contracts?.plans || {}).length
      ? ctx.config.contracts.plans
      : FALLBACK_CONTRACT_PLANS;
    const requestArgs = Array.isArray(requestInput)
      ? requestInput
      : String(requestInput || '').split(/\s+/).filter(Boolean);
    const resolved = resolveContractRequest(requestArgs, plans, ctx.config.contracts?.defaultPlan || 'mensal');
    if (!resolved) {
      const available = Object.entries(plans)
        .map(([key, plan]) => `▢ • 🌸 *${key}* — ${plan.label || key}`)
        .join('\n');
      throw new Error([
        'Plano inválido.',
        available,
        '',
        `Também é possível usar dias personalizados: *${ctx.config.prefix}contrato 45*.`
      ].join('\n'));
    }

    const currentGroup = ctx.store.getGroup(ctx.chat);
    const common = {
      groupId: ctx.chat,
      groupName: ctx.metadata?.subject || currentGroup.contract?.nome || currentGroup.subject || ctx.chat,
      currentGroup
    };
    const contract = resolved.kind === 'custom'
      ? createCustomContract({ ...common, days: resolved.days })
      : createContract({ ...common, planName: resolved.planName, plans });

    // updateGroup mescla apenas os campos informados: configurações, lista de
    // membros e outros dados já existentes do grupo permanecem no lugar.
    await ctx.store.updateGroup(ctx.chat, {
      contractRequired: true,
      contract,
      contractExpiredNoticeAt: null
    });
    const expiration = contract.venceEm
      ? formatContractDate(contract.venceEm, ctx.config.timezone)
      : 'nunca';
    await ctx.send({
      text: [
        '╭━━⪩ 🌸 *CONTRATO ATIVADO* ⪨━━',
        '',
        `▢ • 🎀 *Plano:* ${contract.label}`,
        `▢ • 🩷 *Duração:* ${contract.dias == null ? 'vitalício' : `${contract.dias} dia${contract.dias === 1 ? '' : 's'}`}`,
        `▢ • 🌷 *Vencimento:* ${expiration}`,
        `▢ • 🌸 *Grupo:* ${contract.nome}`,
        '▢ • 🫧 As configurações e os membros salvos deste grupo foram preservados.',
        '',
        '╰━━─「🎀」─━━'
      ].join('\n'),
      sakuraStyle: false
    });
  };

  registry.register({
    name: 'contrato',
    aliases: ['ativarcontrato', 'renovarcontrato'],
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    usage: '<plano|quantidade de dias>',
    description: 'Ativa ou renova o grupo com um plano ou duração personalizada, como !contrato 45.',
    execute: async (ctx) => activatePlan(ctx, ctx.args || [])
  });

  registry.register({
    name: 'grupoalugado',
    aliases: ['contratomensal'],
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    description: 'Ativa ou renova o grupo por 30 dias.',
    execute: async (ctx) => activatePlan(ctx, 'mensal')
  });

  registry.register({
    name: 'contrato7dias',
    aliases: ['grupo7dias', 'semanal'],
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    description: 'Ativa o grupo por 7 dias.',
    execute: async (ctx) => activatePlan(ctx, '7dias')
  });

  registry.register({
    name: 'contrato2meses',
    aliases: ['grupobimestral', 'bimestral'],
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    description: 'Ativa o grupo por 2 meses.',
    execute: async (ctx) => activatePlan(ctx, 'bimestral')
  });


  registry.register({
    name: 'contratodias',
    aliases: ['contratopersonalizado', 'alugardias'],
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    usage: '<dias>',
    description: 'Ativa ou renova o contrato por uma quantidade personalizada de dias.',
    execute: async (ctx) => {
      const days = ctx.args?.find((value) => /\d/.test(String(value || '')));
      if (!days) throw new Error(`Use ${ctx.config.prefix}contratodias 45.`);
      return activatePlan(ctx, [days]);
    }
  });

  registry.register({
    name: 'testeggratis',
    aliases: ['contratoteste', 'testegroup'],
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    description: 'Ativa o período de teste grátis configurado.',
    execute: async (ctx) => activatePlan(ctx, 'teste')
  });

  registry.register({
    name: 'grupovitalicio',
    aliases: ['contratovitalicio'],
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    description: 'Ativa permanentemente o grupo.',
    execute: async (ctx) => activatePlan(ctx, 'vitalicio')
  });

  registry.register({
    name: 'statuscontrato',
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    description: 'Mostra o estado e as datas do contrato do grupo.',
    execute: async (ctx) => {
      const status = contractStatus(ctx.store.getGroup(ctx.chat));
      const contract = status.contract;
      if (!contract) return ctx.reply('🫧 Este grupo não possui contrato.');
      await ctx.reply([
        `🎀 Contrato: *${status.active ? 'ATIVO' : 'VENCIDO'}*`,
        `Plano: *${contract.label || contract.tipo}*`,
        `Duração: *${contract.dias == null ? 'vitalício' : `${contract.dias} dias`}*`,
        `Grupo: *${contract.nome || ctx.metadata?.subject || ctx.chat}*`,
        `Renovado: *${formatContractDate(contract.renovadoEm, ctx.config.timezone)}*`,
        `Vencimento: *${formatContractDate(contract.venceEm, ctx.config.timezone)}*`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'removercontrato',
    category: 'dono',
    ownerOnly: true,
    groupOnly: true,
    description: 'Remove o contrato do grupo sem apagar as demais configurações.',
    execute: async (ctx) => {
      await ctx.store.updateGroup(ctx.chat, { contractRequired: true, contract: null });
      await ctx.reply('🩷 Contrato removido. A Aiko ficará bloqueada neste grupo.');
    }
  });

  registry.register({
    name: 'nuke',
    aliases: ['nukear', 'bloqueartodos', 'removercontratostodos'],
    category: 'dono',
    ownerOnly: true,
    usage: 'confirmar',
    description: 'Remove todos os contratos e bloqueia a Aiko em todos os grupos, criando backup para desfazer.',
    execute: async (ctx) => {
      if (!confirmationGiven(ctx.args?.[0])) {
        await ctx.reply([
          '[AVISO] *NUKE DE CONTRATOS*',
          '',
          'Isso bloqueará a Aiko em todos os grupos ao remover os contratos mensais e vitalícios.',
          'Sessões, VIPs, configurações, membros e demais dados não serão apagados.',
          '',
          `Para confirmar, use: *${ctx.config.prefix}nuke confirmar*`,
          `Para desfazer depois, use: *${ctx.config.prefix}unnuke confirmar*`
        ].join('\n'));
        return;
      }

      const remoteGroups = await participatingGroups(ctx);
      const at = new Date().toISOString();
      let total = 0;
      let activeContracts = 0;
      let alreadyActive = false;

      await ctx.store.update((state) => {
        state.groups ||= {};
        state.global ||= {};

        if (state.global.contractNukeActive && state.global.contractNukeBackup?.groups) {
          alreadyActive = true;
          return;
        }

        const groupIds = new Set([
          ...Object.keys(state.groups),
          ...Object.keys(remoteGroups || {})
        ]);
        const backup = {};

        for (const groupId of groupIds) {
          const current = state.groups[groupId] || {};
          backup[groupId] = {};
          if (Object.prototype.hasOwnProperty.call(current, 'contractRequired')) {
            backup[groupId].contractRequired = current.contractRequired;
          }
          if (Object.prototype.hasOwnProperty.call(current, 'contract')) {
            backup[groupId].contract = current.contract;
          }
          if (isContractActive(current)) activeContracts += 1;

          state.groups[groupId] = {
            ...current,
            contractRequired: true,
            contract: null,
            contractNukedAt: at
          };
        }

        total = groupIds.size;
        state.global.contractNukeBackup = {
          version: 1,
          at,
          by: ctx.sender || null,
          groups: backup
        };
        state.global.contractNukeActive = true;
      });

      if (alreadyActive) {
        await ctx.reply(`[AVISO] O nuke já está ativo. Use *${ctx.config.prefix}unnuke confirmar* para restaurar os contratos anteriores.`);
        return;
      }

      await ctx.reply([
        '💥 *NUKE CONCLUÍDO*',
        '',
        `Grupos bloqueados: *${total}*`,
        `Contratos ativos removidos: *${activeContracts}*`,
        'Backup dos contratos: *salvo*',
        '',
        `Para restaurar exatamente os contratos anteriores: *${ctx.config.prefix}unnuke confirmar*`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'unnuke',
    aliases: ['desnuke', 'restaurarcontratos'],
    category: 'dono',
    ownerOnly: true,
    usage: 'confirmar',
    description: 'Restaura os contratos salvos pelo último nuke.',
    execute: async (ctx) => {
      if (!confirmationGiven(ctx.args?.[0])) {
        await ctx.reply(`Para restaurar os contratos do último nuke, use *${ctx.config.prefix}unnuke confirmar*.`);
        return;
      }

      let restored = 0;
      let missingBackup = false;
      let backupDate = null;

      await ctx.store.update((state) => {
        state.groups ||= {};
        state.global ||= {};
        const backup = state.global.contractNukeBackup;
        if (!backup?.groups || typeof backup.groups !== 'object') {
          missingBackup = true;
          return;
        }

        backupDate = backup.at || null;
        for (const [groupId, saved] of Object.entries(backup.groups)) {
          const current = { ...(state.groups[groupId] || {}) };
          restoreProperty(current, 'contractRequired', saved || {});
          restoreProperty(current, 'contract', saved || {});
          delete current.contractNukedAt;
          state.groups[groupId] = current;
          restored += 1;
        }

        state.global.contractNukeActive = false;
        state.global.contractNukeLastRestore = {
          restoredAt: new Date().toISOString(),
          restoredBy: ctx.sender || null,
          sourceBackupAt: backup.at || null,
          groups: restored
        };
        delete state.global.contractNukeBackup;
      });

      if (missingBackup) {
        await ctx.reply('🫧 Não existe backup de nuke para restaurar.');
        return;
      }

      await ctx.reply([
        '🌸 *CONTRATOS RESTAURADOS*',
        '',
        `Grupos restaurados: *${restored}*`,
        backupDate ? `Backup original: *${formatDate(backupDate, ctx.config.timezone)}*` : '',
        'Os contratos mensais e vitalícios voltaram ao estado anterior.'
      ].filter(Boolean).join('\n'));
    }
  });

  registry.register({
    name: 'nukestatus',
    aliases: ['statusnuke'],
    category: 'dono',
    ownerOnly: true,
    description: 'Mostra se o nuke de contratos está ativo e quantos grupos estão bloqueados.',
    execute: async (ctx) => {
      const state = ctx.store.snapshot();
      const groups = Object.values(state.groups || {});
      const blocked = groups.filter((group) => group?.contractRequired === true && !isContractActive(group)).length;
      const backup = state.global?.contractNukeBackup;
      await ctx.reply([
        '💥 *STATUS DO NUKE*',
        '',
        `Ativo: *${state.global?.contractNukeActive ? 'SIM' : 'NÃO'}*`,
        `Grupos bloqueados: *${blocked}*`,
        `Backup disponível: *${backup?.groups ? 'SIM' : 'NÃO'}*`,
        backup?.at ? `Criado em: *${formatDate(backup.at, ctx.config.timezone)}*` : ''
      ].filter(Boolean).join('\n'));
    }
  });

  for (const name of ['saldo', 'carteira']) registry.register({
    name, category: 'economia', description: `Mostra ${name === 'saldo' ? 'o saldo bancário' : 'a carteira'} do usuário.`,
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0] || ctx.sender;
      const economy = economyOf(ctx.store.getUser(target));
      await ctx.send({ text: `💰 ${targetName(target)}\n🪙 Carteira: *${economy.carteira} ouro*\n🏦 Banco: *${economy.saldo} ouro*\n💎 Total: *${economy.carteira + economy.saldo} ouro*`, mentions: [target] });
    }
  });
  registry.register({
    name: 'minerar', category: 'economia', description: 'Minera ouro com intervalo de uma hora.',
    execute: async (ctx) => {
      const user = economyOf(ctx.store.getUser(ctx.sender));
      const next = Number(user.cooldowns.minerar || 0);
      if (next > Date.now()) throw new Error(`Você poderá minerar novamente em ${Math.ceil((next - Date.now()) / 60000)} minuto(s).`);
      const earned = 25 + Math.floor(Math.random() * 76);
      await saveEconomy(ctx, ctx.sender, (economy) => { economy.carteira += earned; economy.ouro = economy.carteira + economy.saldo; economy.cooldowns.minerar = Date.now() + ECONOMY_COOLDOWN; });
      await ctx.reply(`⛏️ Você minerou *${earned} ouro*.`);
    }
  });
  registry.register({
    name: 'pagar', category: 'economia', usage: '<@pessoa> <valor>', description: 'Transfere ouro da carteira.',
    execute: async (ctx) => {
      const target = requireTargets(ctx)[0];
      if (sameUser(target, ctx.sender)) throw new Error('Você não pode pagar a si mesmo.');
      const amount = money(ctx.args.find((item) => /^\d+$/.test(item)));
      if (!amount) throw new Error('Informe um valor válido.');
      const mine = economyOf(ctx.store.getUser(ctx.sender));
      if (mine.carteira < amount) throw new Error('Saldo insuficiente na carteira.');
      await ctx.store.update((state) => {
        const from = economyOf(state.users[ctx.sender]);
        const to = economyOf(state.users[target]);
        from.carteira -= amount; to.carteira += amount;
        from.ouro = from.carteira + from.saldo; to.ouro = to.carteira + to.saldo;
        state.users[ctx.sender] = { ...(state.users[ctx.sender] || {}), ...from };
        state.users[target] = { ...(state.users[target] || {}), ...to };
      });
      await ctx.send({ text: `💞 ${displayTag(ctx.sender)} pagou *${amount} ouro* para ${displayTag(target)}.`, mentions: [ctx.sender, target] });
    }
  });
  registry.register({
    name: 'roubar', category: 'economia', usage: '<@pessoa>', description: 'Tenta roubar ouro de outra carteira.',
    execute: async (ctx) => {
      const target = requireTargets(ctx)[0];
      if (sameUser(target, ctx.sender)) throw new Error('Você não pode roubar a si mesmo.');
      const mine = economyOf(ctx.store.getUser(ctx.sender));
      if (Number(mine.cooldowns.roubar || 0) > Date.now()) throw new Error('Espere o cooldown para roubar novamente.');
      const victim = economyOf(ctx.store.getUser(target));
      const success = Math.random() < 0.45 && victim.carteira > 0;
      const amount = success ? Math.min(victim.carteira, 10 + Math.floor(Math.random() * 91)) : Math.min(mine.carteira, 5 + Math.floor(Math.random() * 31));
      await ctx.store.update((state) => {
        const from = economyOf(state.users[ctx.sender]); const to = economyOf(state.users[target]);
        from.cooldowns.roubar = Date.now() + 2 * ECONOMY_COOLDOWN;
        if (success) { to.carteira -= amount; from.carteira += amount; } else { from.carteira -= amount; to.carteira += amount; }
        from.ouro = from.carteira + from.saldo; to.ouro = to.carteira + to.saldo;
        state.users[ctx.sender] = { ...(state.users[ctx.sender] || {}), ...from }; state.users[target] = { ...(state.users[target] || {}), ...to };
      });
      await ctx.send({ text: success ? `🍓 Roubo bem-sucedido: *${amount} ouro*.` : `🎐 Você falhou e pagou *${amount} ouro* à vítima.`, mentions: [target] });
    }
  });
  registry.register({
    name: 'ranking', aliases: ['topouro'], category: 'economia', description: 'Mostra o ranking econômico sem duplicatas.',
    execute: async (ctx) => {
      const rows = canonicalUsers(Object.entries(ctx.store.snapshot().users || {}).map(([jid, user]) => [jid, economyOf(user).carteira + economyOf(user).saldo])).slice(0, 10);
      await ctx.send({ text: `🏆 *RANKING DE OURO*\n\n${rows.map((row, i) => `${i + 1}. ${displayTag(row.jid)} — *${row.value}*`).join('\n') || 'Sem dados.'}`, mentions: rows.map((r) => r.jid) });
    }
  });

  registry.register({
    name: 'addvip', category: 'dono', ownerOnly: true, usage: '<@pessoa>', description: 'Adiciona um usuário VIP no grupo e no privado.',
    execute: async (ctx) => {
      const targets = requireTargets(ctx);
      const aliases = targetIdentityAliases(ctx, targets);
      const phoneAliases = aliases.filter((jid) => jid.endsWith('@s.whatsapp.net'));
      const vipEntries = phoneAliases.length ? phoneAliases : aliases;
      await ctx.store.update((state) => {
        linkAliases(state.global, aliases);
        state.global.vipJids = uniqueIdentityJids([...(state.global.vipJids || []), ...vipEntries]);
        state.global.vipPhones = [...new Set([
          ...(state.global.vipPhones || []).map(String),
          ...phoneAliases.map(digitsFromJid).filter(Boolean)
        ])];
      });
      await ctx.send({ text: `💗 VIP adicionado no grupo e no privado: ${targets.map(displayTag).join(' ')}`, mentions: targets });
    }
  });
  registry.register({
    name: 'delvip', category: 'dono', ownerOnly: true, usage: '<@pessoa>', description: 'Remove um usuário VIP de todas as identidades.',
    execute: async (ctx) => {
      const targets = requireTargets(ctx);
      const aliases = targetIdentityAliases(ctx, targets);
      await ctx.store.update((state) => {
        const linked = uniqueIdentityJids([aliases, aliases.flatMap((jid) => state.global.identityLinks?.[jid] || [])]);
        state.global.vipJids = (state.global.vipJids || []).filter((vip) => !linked.some((jid) => vip === jid || sameUser(vip, jid)));
        const removedPhones = new Set(linked.filter((jid) => jid.endsWith('@s.whatsapp.net')).map(digitsFromJid));
        state.global.vipPhones = (state.global.vipPhones || []).filter((phone) => !removedPhones.has(String(phone).replace(/\D/g, '')));
      });
      await ctx.reply('🩷 VIP removido do grupo e do privado.');
    }
  });
  registry.register({ name: 'checkvip', category: 'vip', description: 'Verifica se o usuário é VIP.', execute: async (ctx) => ctx.reply(ctx.isVip ? '💎 Você possui acesso VIP.' : '🫧 Você não é VIP.') });
  registry.register({
    name: 'listvip', category: 'dono', ownerOnly: true, description: 'Lista usuários VIP.',
    execute: async (ctx) => { const vips = ctx.store.snapshot().global.vipJids || []; await ctx.send({ text: vips.length ? `💝 *VIPs*\n${vips.map(displayTag).join('\n')}` : 'Nenhum VIP cadastrado.', mentions: vips }); }
  });

  registry.register({
    name: 'advertir', category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true, usage: '<@pessoa> [motivo]', description: 'Aplica advertência; na terceira, remove automaticamente.',
    execute: async (ctx) => {
      const target = requireTargets(ctx)[0]; const key = digitsFromJid(target); const warnings = { ...(ctx.groupState.warnings || {}) };
      const current = warnings[key] || { jid: target, count: 0, history: [] }; current.count += 1; current.history.push({ at: new Date().toISOString(), by: ctx.sender, reason: ctx.argText || 'Sem motivo' }); warnings[key] = current;
      await ctx.store.updateGroup(ctx.chat, { warnings });
      if (current.count >= 3) { await ctx.sock.groupParticipantsUpdate(ctx.chat, [target], 'remove'); delete warnings[key]; await ctx.store.updateGroup(ctx.chat, { warnings }); return ctx.send({ text: `🌺 ${displayTag(target)} atingiu 3 advertências e foi removido.`, mentions: [target] }); }
      await ctx.send({ text: `🎀 ${displayTag(target)} recebeu advertência *${current.count}/3*.`, mentions: [target] });
    }
  });
  registry.register({
    name: 'advertencias', category: 'grupo', groupOnly: true, usage: '[@pessoa]', description: 'Consulta advertências.',
    execute: async (ctx) => { const target = getTargetJids(ctx)[0] || ctx.sender; const item = (ctx.groupState.warnings || {})[digitsFromJid(target)]; await ctx.send({ text: `${displayTag(target)} possui *${item?.count || 0}/3* advertência(s).`, mentions: [target] }); }
  });
  registry.register({
    name: 'deladvertencia', category: 'admin', groupOnly: true, adminOnly: true, usage: '<@pessoa>', description: 'Remove uma advertência.',
    execute: async (ctx) => { const target = requireTargets(ctx)[0]; const warnings = { ...(ctx.groupState.warnings || {}) }; const key = digitsFromJid(target); if (warnings[key]) warnings[key].count = Math.max(0, warnings[key].count - 1); await ctx.store.updateGroup(ctx.chat, { warnings }); await ctx.reply('💞 Advertência removida.'); }
  });
  registry.register({ name: 'resetadv', category: 'admin', groupOnly: true, adminOnly: true, usage: '<@pessoa>', description: 'Zera advertências.', execute: async (ctx) => { const target = requireTargets(ctx)[0]; const warnings = { ...(ctx.groupState.warnings || {}) }; delete warnings[digitsFromJid(target)]; await ctx.store.updateGroup(ctx.chat, { warnings }); await ctx.reply('🫧 Advertências zeradas.'); } });

  registry.register({
    name: 'setmenufoto', aliases: ['setmenu','setmenuimage','set-menu-image','setmenuimg','menufoto','mudarfotomenu','mudarfoto'],
    category: 'dono', ownerOnly: true, usage: '[categoria]',
    description: 'Troca persistentemente a foto de um menu respondendo a qualquer mensagem com foto.',
    execute: async (ctx) => {
      const args = [...ctx.args];
      if (String(args[0] || '').toLocaleLowerCase('pt-BR') === 'menu') args.shift();
      const quotedImage = mediaInfo(ctx.quoted?.message).type === 'imageMessage';
      const directImage = mediaInfo(ctx.message?.message).type === 'imageMessage';
      const mediaMessage = quotedImage ? ctx.quoted : (directImage ? ctx.message : null);
      if (!mediaMessage) {
        throw new Error(`Responda a uma mensagem que tenha foto usando ${ctx.config.prefix}setmenu [categoria].`);
      }

      const requestedKey = args[0] ? normalizeMenuKey(args[0]) : inferMenuKeyFromMessage(ctx.quoted?.message || ctx.message?.message);
      const key = requestedKey || 'principal';
      if (!MENU_KEYS.has(key)) throw new Error(`Categoria inválida. Use: ${[...MENU_KEYS].join(', ')}.`);
      if (mediaInfo(mediaMessage.message).fileLength > 12 * 1024 * 1024) throw new Error('A imagem precisa ter no máximo 12 MB.');

      const jpeg = await normalizeImageForWhatsApp(
        await downloadMessageMedia(ctx.sock, mediaMessage, ctx.logger, { timeoutMs: 30_000 })
      );
      const dir = path.join(ctx.config.assetsPath, 'menus');
      await fs.mkdir(dir, { recursive: true });
      const file = key === 'principal'
        ? path.join(ctx.config.assetsPath, 'menu.jpg')
        : path.join(dir, `${key}.jpg`);
      const tmp = `${file}.tmp-${process.pid}`;
      await fs.writeFile(tmp, jpeg);
      await fs.rename(tmp, file);
      if (key === 'principal') await fs.copyFile(file, path.join(dir, 'principal.jpg')).catch(() => {});
      await ctx.store.update((state) => {
        state.global.menuImages = { ...(state.global.menuImages || {}), [key]: file };
        state.global.menuMedia ||= {};
        delete state.global.menuMedia[key];
      });
      await ctx.reply([
        `🖼️ Foto do menu *${key}* atualizada.`,
        'A alteração é persistente e já vale para o próximo menu.'
      ].join('\n'));
    }
  });

  registry.register({ name: 'iphone', category: 'geral', description: 'Reserva do futuro sistema iPhone.', execute: async (ctx) => ctx.reply('📱 O sistema iPhone está registrado e será implementado em uma próxima atualização.') });
  registry.register({
    name: 'dublagem', category: 'geral', usage: '<sim|não|talvez>', description: 'Registra interesse no futuro sistema de dublagem.',
    execute: async (ctx) => { const answer = requireText(ctx).trim().toLocaleLowerCase('pt-BR'); await ctx.store.update((s) => { s.global.dubbingInterest = { ...(s.global.dubbingInterest || {}), [digitsFromJid(ctx.sender)]: { jid: ctx.sender, answer, at: new Date().toISOString() } }; }); await ctx.reply('🎙️ Interesse em dublagem registrado.'); }
  });

  registry.register({
    name: 'akinator', aliases: ['aki', 'ak'], category: 'jogos', usage: '[cancelar]',
    description: 'Akinator online em português; responda às perguntas apenas com sim ou não.',
    execute: async (ctx) => {
      const action = String(ctx.args[0] || '').toLocaleLowerCase('pt-BR');
      if (['cancelar', 'parar', 'sair', 'fim'].includes(action)) {
        await ctx.services.akinator.cancel({ chat: ctx.chat, sender: ctx.sender, send: ctx.send });
        return;
      }
      if (action) {
        throw new Error('Para responder, cite a última pergunta do Akinator e envie somente sim, não, não sei, provavelmente ou provavelmente não.');
      }
      await ctx.services.akinator.start(ctx);
    }
  });
}
