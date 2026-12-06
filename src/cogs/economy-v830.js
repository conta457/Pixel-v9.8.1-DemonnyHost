import { displayTag } from '../lib/message.js';
import { canonicalJid, getTargetJids, sameUser, uniqueIdentityJids } from '../lib/permissions.js';
import { findRegisteredUser } from '../lib/user-registration.js';
import {
  accountCirculation,
  addEconomyProgress,
  amount,
  availableSupply,
  burn,
  chargeBalance,
  economyDayKey,
  economyUserId,
  ensureAccount,
  ensureContextAccount,
  ensureEconomy,
  inventoryValue,
  materialValue,
  mint,
  mutateGroupEconomy,
  netWorth,
  total
} from './economy-v5.js';

const CURRENCY = 'Pétalas';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

export const MATERIAL_CATALOG = Object.freeze({
  pedra: { name: 'Pedra', emoji: '🪨', price: 120, resale: 65 },
  carvao: { name: 'Carvão', emoji: '⚫', price: 260, resale: 140 },
  ferro: { name: 'Ferro', emoji: '🔩', price: 700, resale: 385 },
  cristal: { name: 'Cristal Aiko', emoji: '🔮', price: 1_800, resale: 990 },
  diamante: { name: 'Diamante', emoji: '💎', price: 4_000, resale: 2_200 }
});

const BUSINESS_CATALOG = Object.freeze({
  cafeteria: { name: 'Cafeteria Aiko', emoji: '☕', cost: 18_000, incomePerHour: 90 },
  floricultura: { name: 'Floricultura Hanami', emoji: '💐', cost: 45_000, incomePerHour: 220 },
  oficina: { name: 'Oficina Mineira', emoji: '🛠️', cost: 95_000, incomePerHour: 480 },
  estudio: { name: 'Estúdio Digital', emoji: '🖥️', cost: 180_000, incomePerHour: 950 }
});

const MISSION_DEFINITIONS = Object.freeze([
  { id: 'colher3', action: 'colher', target: 3, reward: 180, label: 'Colher Pétalas 3 vezes' },
  { id: 'minerar1', action: 'minerar', target: 1, reward: 260, label: 'Minerar uma vez' },
  { id: 'trabalhar1', action: 'trabalhar', target: 1, reward: 320, label: 'Trabalhar uma vez' },
  { id: 'craft1', action: 'craft', target: 1, reward: 500, label: 'Fabricar um item' },
  { id: 'mercado1', action: 'mercado', target: 1, reward: 420, label: 'Negociar no mercado' }
]);

function identity(value) {
  return canonicalJid(value) || String(value || '');
}

function currentGlobal(store) {
  try {
    return typeof store?.getGlobal === 'function' ? store.getGlobal() : store?.snapshot?.().global || {};
  } catch {
    return {};
  }
}

function targetAliases(ctx, target) {
  const selfAliases = uniqueIdentityJids([
    ctx.sender,
    ctx.senderAliases || [],
    ctx.registration?.id,
    ctx.registration?.aliases || []
  ]);
  if (!target || selfAliases.some((alias) => alias === target || sameUser(alias, target))) return selfAliases;
  const registered = findRegisteredUser(currentGlobal(ctx.store), [target]);
  return uniqueIdentityJids([target, registered?.id, registered?.aliases || []]);
}

function mergeCountMap(target = {}, source = {}) {
  for (const [key, value] of Object.entries(source || {})) target[key] = amount(target[key]) + amount(value);
}

function countMapSignature(value = {}) {
  return JSON.stringify(Object.entries(value || {})
    .map(([key, quantity]) => [key, amount(quantity)])
    .filter(([, quantity]) => quantity > 0)
    .sort(([left], [right]) => left.localeCompare(right)));
}

function accountsAreMirrors(left = {}, right = {}) {
  const balancesMatch = ['wallet', 'bank', 'gold', 'earned', 'spent']
    .every((key) => amount(left[key]) === amount(right[key]));
  if (!balancesMatch) return false;
  if (amount(left.investments?.principal) !== amount(right.investments?.principal)) return false;
  if (countMapSignature(left.inventory) !== countMapSignature(right.inventory)) return false;
  if (countMapSignature(left.materials) !== countMapSignature(right.materials)) return false;
  return true;
}

function mergeStats(target = {}, source = {}) {
  target.actions = target.actions && typeof target.actions === 'object' ? target.actions : {};
  target.daily = target.daily && typeof target.daily === 'object' ? target.daily : {};
  mergeCountMap(target.actions, source?.actions || {});
  for (const [day, actions] of Object.entries(source?.daily || {})) {
    target.daily[day] = target.daily[day] && typeof target.daily[day] === 'object' ? target.daily[day] : {};
    mergeCountMap(target.daily[day], actions);
  }
  return target;
}

function mergeAccountAliases(economy, aliases, preferred = '') {
  const candidates = uniqueIdentityJids(aliases);
  const primary = identity(preferred)
    || candidates.find((jid) => jid.endsWith('@s.whatsapp.net'))
    || candidates[0];
  const destination = ensureAccount(economy, primary);
  const matching = Object.keys(economy.users || {}).filter((key) =>
    candidates.some((alias) => key === alias || sameUser(key, alias))
  );
  for (const key of matching) {
    if (key === primary) continue;
    const source = ensureAccount(economy, key);
    const mirrored = accountsAreMirrors(destination, source);
    destination.wallet = mirrored ? Math.max(destination.wallet, source.wallet) : destination.wallet + source.wallet;
    destination.bank = mirrored ? Math.max(destination.bank, source.bank) : destination.bank + source.bank;
    destination.gold = mirrored ? Math.max(destination.gold, source.gold) : destination.gold + source.gold;
    destination.earned = mirrored
      ? Math.max(amount(destination.earned), amount(source.earned))
      : amount(destination.earned) + amount(source.earned);
    destination.spent = mirrored
      ? Math.max(amount(destination.spent), amount(source.spent))
      : amount(destination.spent) + amount(source.spent);
    destination.xp = mirrored ? Math.max(amount(destination.xp), amount(source.xp)) : amount(destination.xp) + amount(source.xp);
    destination.level = Math.max(destination.level, source.level);
    destination.reputation = mirrored
      ? Math.max(amount(destination.reputation), amount(source.reputation))
      : amount(destination.reputation) + amount(source.reputation);
    destination.investments.principal = mirrored
      ? Math.max(amount(destination.investments.principal), amount(source.investments?.principal))
      : amount(destination.investments.principal) + amount(source.investments?.principal);
    const depositDates = [destination.investments.depositedAt, source.investments?.depositedAt]
      .map(Number)
      .filter((value) => Number.isFinite(value) && value > 0);
    destination.investments.depositedAt = depositDates.length ? Math.min(...depositDates) : 0;
    destination.investments.lastYieldAt = Math.max(
      Number(destination.investments.lastYieldAt || 0),
      Number(source.investments?.lastYieldAt || 0)
    );
    if (!mirrored) {
      mergeCountMap(destination.inventory, source.inventory);
      mergeCountMap(destination.materials, source.materials);
      mergeStats(destination.stats, source.stats);
    }
    for (const [cooldown, timestamp] of Object.entries(source.cooldowns || {})) {
      destination.cooldowns[cooldown] = Math.max(Number(destination.cooldowns[cooldown] || 0), Number(timestamp || 0));
    }
    if (!Object.keys(destination.business || {}).length && Object.keys(source.business || {}).length) destination.business = source.business;
    destination.activeVehicle ||= source.activeVehicle || '';
    destination.activePickaxe ||= source.activePickaxe || '';
    delete economy.users[key];
  }
  destination.level = Math.max(1, Math.floor(Math.sqrt(amount(destination.xp) / 100)) + 1);
  return { id: primary, account: destination };
}

function legacyBalanceForState(state, aliases) {
  const matched = [];
  for (const [jid, user] of Object.entries(state?.users || {})) {
    if (!aliases.some((alias) => jid === alias || sameUser(jid, alias))) continue;
    matched.push({ jid, user });
  }
  return matched.reduce((result, { user }) => {
    const legacyWallet = amount(user?.carteira ?? user?.ouro);
    const legacyBank = amount(user?.saldo);
    result.wallet = Math.max(result.wallet, legacyWallet);
    result.bank = Math.max(result.bank, legacyBank);
    return result;
  }, { wallet: 0, bank: 0 });
}

async function consolidateAccount(ctx, target) {
  const aliases = targetAliases(ctx, target);
  const preferred = aliases.find((jid) => jid.endsWith('@s.whatsapp.net')) || aliases[0] || target;
  let output;
  if (typeof ctx.store?.updateAtomic === 'function') {
    await ctx.store.updateAtomic((state) => {
      state.groups[ctx.chat] ||= {};
      state.global ||= {};
      const economy = ensureEconomy(state.groups[ctx.chat]);
      const merged = mergeAccountAliases(economy, aliases, preferred);
      const importKey = identity(merged.id);
      state.global.economyV830LegacyImports ||= {};
      const legacy = legacyBalanceForState(state, aliases);
      const empty = accountCirculation(merged.account) === 0;
      if (!state.global.economyV830LegacyImports[importKey] && empty && (legacy.wallet || legacy.bank)) {
        merged.account.wallet += legacy.wallet;
        merged.account.bank += legacy.bank;
        merged.account.earned += legacy.wallet + legacy.bank;
        merged.account.migrations.legacyBalanceV830 = true;
        state.global.economyV830LegacyImports[importKey] = {
          group: ctx.chat,
          wallet: legacy.wallet,
          bank: legacy.bank,
          at: new Date().toISOString()
        };
      }
      economy.circulation = Object.values(economy.users).reduce((sum, account) => sum + accountCirculation(account), 0);
      state.groups[ctx.chat].economyV5 = economy;
      output = { economy, ...merged };
    });
    return output;
  }
  return mutateGroupEconomy(ctx, (economy) => ({ economy, ...mergeAccountAliases(economy, aliases, preferred) }));
}

function materialRows(account) {
  return Object.entries(MATERIAL_CATALOG).map(([key, item]) =>
    `┃ ${item.emoji} ${item.name}: *${amount(account.materials?.[key]).toLocaleString('pt-BR')}*`
  );
}

function profileLevel(account) {
  const level = Math.max(1, amount(account.level || 1));
  const nextLevelXp = level * level * 100;
  return { level, nextLevelXp, remaining: Math.max(0, nextLevelXp - amount(account.xp)) };
}

function investmentYield(account, now = Date.now()) {
  const principal = amount(account.investments?.principal);
  if (!principal) return { principal: 0, yieldAmount: 0, hours: 0 };
  const since = Math.max(Number(account.investments?.lastYieldAt || account.investments?.depositedAt || now), now - 7 * DAY);
  const hours = Math.max(0, Math.min(168, (now - since) / HOUR));
  // 0,12% por hora, limitado a sete dias por resgate.
  const yieldAmount = Math.floor(principal * 0.0012 * hours);
  return { principal, yieldAmount, hours };
}

function liquidWithdraw(account, requested) {
  const value = amount(requested);
  if (!value || total(account) < value) return null;
  const fromWallet = Math.min(account.wallet, value);
  const fromBank = value - fromWallet;
  account.wallet -= fromWallet;
  account.bank -= fromBank;
  return { value, fromWallet, fromBank };
}

function normalizeBusiness(value) {
  return String(value || '').trim().toLocaleLowerCase('pt-BR').replace(/\s+/g, '_');
}

function businessIncome(business, catalog, now = Date.now()) {
  if (!business?.type || !catalog) return { amount: 0, hours: 0 };
  const last = Number(business.lastCollectedAt || business.openedAt || now);
  const hours = Math.max(0, Math.min(24, (now - last) / HOUR));
  const level = Math.max(1, amount(business.level || 1));
  return { amount: Math.floor(catalog.incomePerHour * level * hours), hours };
}

function missionSet(account, now = Date.now()) {
  const day = economyDayKey(now);
  account.missions ||= {};
  if (account.missions.day !== day) {
    const seed = [...String(day)].reduce((sum, char) => sum + char.charCodeAt(0), amount(account.xp) % 31);
    const chosen = [...MISSION_DEFINITIONS]
      .sort((a, b) => ((seed + a.id.length * 17) % 97) - ((seed + b.id.length * 17) % 97))
      .slice(0, 3);
    account.missions = { day, claimed: [], definitions: chosen.map((mission) => mission.id) };
  }
  const ids = Array.isArray(account.missions.definitions) ? account.missions.definitions : [];
  return ids.map((id) => MISSION_DEFINITIONS.find((mission) => mission.id === id)).filter(Boolean);
}

function missionProgress(account, mission, now = Date.now()) {
  const day = economyDayKey(now);
  return Math.min(mission.target, amount(account.stats?.daily?.[day]?.[mission.action]));
}

function normalizeMaterialKey(value = '') {
  return String(value || '')
    .toLocaleLowerCase('pt-BR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '');
}

async function buyCraftMaterial(ctx, rawKey = ctx.args?.[0], rawQuantity = ctx.args?.[1]) {
  const key = normalizeMaterialKey(rawKey);
  const quantity = Math.max(1, Math.min(1_000, amount(rawQuantity || 1)));
  const material = MATERIAL_CATALOG[key];
  if (!material) throw new Error(`Material inexistente. Use ${ctx.config.prefix}loja materiais.`);
  const result = await mutateGroupEconomy(ctx, (economy) => {
    const account = ensureContextAccount(economy, ctx);
    const cost = material.price * quantity;
    const charge = chargeBalance(economy, account, cost);
    if (!charge) return { insufficient: true, cost };
    account.materials[key] = amount(account.materials[key]) + quantity;
    addEconomyProgress(account, 'comprarmaterial', { xp: Math.max(1, Math.floor(quantity / 2)) });
    return { cost, quantity, balance: total(account), chargedFrom: charge };
  });
  if (result.insufficient) throw new Error(`Você precisa de ${result.cost.toLocaleString('pt-BR')} ${CURRENCY} na carteira ou no banco.`);
  return { key, material, ...result };
}

async function sendMaterialShop(ctx) {
  const result = await consolidateAccount(ctx, ctx.sender);
  const prices = Object.entries(MATERIAL_CATALOG).map(([key, item]) =>
    `┃ ${item.emoji} *${key}* • ${item.price.toLocaleString('pt-BR')} ${CURRENCY} • você tem ${amount(result.account.materials?.[key]).toLocaleString('pt-BR')}`
  );
  return ctx.reply([
    '╭━━⪩ ⛏️ *LOJA DE MATERIAIS* ⪨━━',
    ...prices,
    '┃',
    `┃ 🛒 Comprar: ${ctx.config.prefix}comprar pedra 2`,
    `┃ 🎀 Também funciona: ${ctx.config.prefix}comprarmaterial pedra 2`,
    `┃ ♻️ Vender: ${ctx.config.prefix}vendermaterial pedra 2`,
    '╰━━⪩ 🎀 ⪨━━'
  ].join('\n'));
}

function economyCard(jid, account, economy) {
  const investment = investmentYield(account);
  const business = BUSINESS_CATALOG[account.business?.type];
  const businessPending = businessIncome(account.business, business).amount;
  const worth = netWorth(economy, account, MATERIAL_CATALOG) + businessPending;
  const level = profileLevel(account);
  return [
    '╭━━⪩ 🌸 *CARTEIRA* ⪨━━',
    `┃ 👤 Pessoa: ${displayTag(jid)}`,
    `┃ 🌸 Carteira: *${amount(account.wallet).toLocaleString('pt-BR')} ${CURRENCY}*`,
    `┃ 🏦 Banco: *${amount(account.bank).toLocaleString('pt-BR')} ${CURRENCY}*`,
    `┃ 📈 Investido: *${investment.principal.toLocaleString('pt-BR')} ${CURRENCY}*`,
    `┃ 💎 Saldo disponível: *${total(account).toLocaleString('pt-BR')} ${CURRENCY}*`,
    `┃ 👑 Patrimônio estimado: *${worth.toLocaleString('pt-BR')} ${CURRENCY}*`,
    `┃ 🪙 Ouro: *${amount(account.gold).toLocaleString('pt-BR')}*`,
    `┃ 🎀 Nível: *${level.level}* • XP: *${amount(account.xp).toLocaleString('pt-BR')}*`,
    `┃ 📊 Circulação: *${amount(economy.circulation).toLocaleString('pt-BR')}/${amount(economy.maxSupply).toLocaleString('pt-BR')}*`,
    '╰━━⪩ 🎀 ⪨━━'
  ].join('\n');
}

export default async function setup({ registry }) {
  const previousBuyCommand = registry.resolve('comprar');
  const previousShopCommand = registry.resolve('loja');

  registry.register({
    name: 'saldo', aliases: ['carteira', 'bal', 'balance'], override: true,
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra os valores consolidados da carteira, banco e patrimônio.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0] || ctx.sender;
      const result = await consolidateAccount(ctx, target);
      await ctx.send({ text: economyCard(result.id, result.account, result.economy), mentions: [result.id] });
    }
  });

  registry.register({
    name: 'economia', aliases: ['econ', 'petalas'], override: true,
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra os recursos da economia de Pétalas.',
    execute: async (ctx) => {
      await ctx.reply([
        '╭━━⪩ 🌸 *ECONOMIA* ⪨━━',
        `┃ 🌸 ${ctx.config.prefix}saldo • ${ctx.config.prefix}extrato • ${ctx.config.prefix}patrimonio`,
        `┃ 🎀 ${ctx.config.prefix}colher • ${ctx.config.prefix}bico • ${ctx.config.prefix}trabalhar • ${ctx.config.prefix}diario`,
        `┃ ⛏️ ${ctx.config.prefix}minerar • ${ctx.config.prefix}materiais • ${ctx.config.prefix}craft`,
        `┃ 🛒 ${ctx.config.prefix}comprarmaterial • ${ctx.config.prefix}vendermaterial`,
        `┃ 🛍️ ${ctx.config.prefix}loja • ${ctx.config.prefix}comprar • ${ctx.config.prefix}inventario`,
        `┃ 🤝 ${ctx.config.prefix}mercado • ${ctx.config.prefix}venderitem • ${ctx.config.prefix}compraritem`,
        `┃ 📈 ${ctx.config.prefix}investir • ${ctx.config.prefix}investimentos • ${ctx.config.prefix}resgatar`,
        `┃ 🏪 ${ctx.config.prefix}empresas • ${ctx.config.prefix}abrirempresa • ${ctx.config.prefix}coletarempresa`,
        `┃ 📋 ${ctx.config.prefix}missoes • ${ctx.config.prefix}coletarmissao`,
        `┃ 🎟️ ${ctx.config.prefix}raspadinha • ${ctx.config.prefix}caixamisteriosa`,
        `┃ 🏆 ${ctx.config.prefix}ranking • ${ctx.config.prefix}rankpatrimonio`,
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'materiais', aliases: ['material', 'lojademateriais', 'lojamateriais'],
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra materiais de craft, estoque e preços.',
    execute: sendMaterialShop
  });

  registry.register({
    name: 'comprarmaterial', aliases: ['comprarmateriais', 'buymaterial', 'cmat', 'comprarmat'],
    category: 'economia', groupOnly: true, usage: '<material> [quantidade]',
    description: 'Compra materiais de craft usando carteira ou banco.',
    execute: async (ctx) => {
      const result = await buyCraftMaterial(ctx);
      await ctx.reply(`${result.material.emoji} Você comprou *${result.quantity}x ${result.material.name}* por *${result.cost.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  if (previousBuyCommand) registry.register({
    name: 'comprar', aliases: [...new Set([...(previousBuyCommand.aliases || []), 'compras'])], override: true,
    category: previousBuyCommand.category || 'economia', groupOnly: true,
    usage: '<item|material> [quantidade]',
    description: 'Compra itens da loja ou materiais de craft usando carteira e banco.',
    execute: async (ctx) => {
      const key = normalizeMaterialKey(ctx.args?.[0]);
      if (!MATERIAL_CATALOG[key]) return previousBuyCommand.execute(ctx);
      const result = await buyCraftMaterial(ctx, key, ctx.args?.[1]);
      await ctx.reply(`${result.material.emoji} Você comprou *${result.quantity}x ${result.material.name}* por *${result.cost.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  if (previousShopCommand) registry.register({
    name: 'loja', aliases: [...new Set([...(previousShopCommand.aliases || []), 'store'])], override: true,
    category: previousShopCommand.category || 'economia', groupOnly: true,
    usage: '[materiais|categoria]',
    description: 'Mostra itens e também a loja de materiais para craft.',
    execute: async (ctx) => {
      const filter = normalizeMaterialKey(ctx.args?.[0]);
      if (['material', 'materiais', 'craft', 'mineracao'].includes(filter)) return sendMaterialShop(ctx);
      return previousShopCommand.execute(ctx);
    }
  });

  registry.register({
    name: 'vendermaterial', aliases: ['vendermateriais', 'sellmaterial'],
    category: 'economia', groupOnly: true, usage: '<material> [quantidade]',
    description: 'Vende materiais guardados para a loja.',
    execute: async (ctx) => {
      const key = String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const requested = Math.max(1, Math.min(1_000, amount(ctx.args?.[1] || 1)));
      const material = MATERIAL_CATALOG[key];
      if (!material) throw new Error(`Material inexistente. Use ${ctx.config.prefix}materiais.`);
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const owned = amount(account.materials[key]);
        if (!owned) return { missing: true };
        const quantity = Math.min(owned, requested);
        const reward = mint(economy, account, material.resale * quantity);
        if (!reward) return { supply: true };
        const actualQuantity = Math.max(1, Math.floor(reward / material.resale));
        account.materials[key] = owned - actualQuantity;
        addEconomyProgress(account, 'vendermaterial', { xp: Math.max(1, actualQuantity) });
        return { quantity: actualQuantity, reward };
      });
      if (result.missing) throw new Error(`Você não possui ${material.name}.`);
      if (result.supply) throw new Error('O limite econômico do grupo não permite esta venda agora.');
      await ctx.reply(`${material.emoji} Você vendeu *${result.quantity}x ${material.name}* por *${result.reward.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'patrimonio', aliases: ['riqueza', 'networth', 'perfilfinanceiro'],
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Calcula saldo, itens, materiais, investimento e empresa.',
    execute: async (ctx) => {
      const result = await consolidateAccount(ctx, ctx.sender);
      const business = BUSINESS_CATALOG[result.account.business?.type];
      const pending = businessIncome(result.account.business, business).amount;
      const itemWorth = inventoryValue(result.economy, result.account);
      const materialsWorth = materialValue(result.account, MATERIAL_CATALOG);
      const totalWorth = netWorth(result.economy, result.account, MATERIAL_CATALOG) + pending;
      await ctx.reply([
        '╭━━⪩ 👑 *PATRIMÔNIO* ⪨━━',
        `┃ 🌸 Líquido: *${total(result.account).toLocaleString('pt-BR')}*`,
        `┃ 📈 Investimentos: *${amount(result.account.investments?.principal).toLocaleString('pt-BR')}*`,
        `┃ 🎒 Itens: *${itemWorth.toLocaleString('pt-BR')}*`,
        `┃ ⛏️ Materiais: *${materialsWorth.toLocaleString('pt-BR')}*`,
        `┃ 🏪 Produção pendente: *${pending.toLocaleString('pt-BR')}*`,
        `┃ 👑 Total estimado: *${totalWorth.toLocaleString('pt-BR')} ${CURRENCY}*`,
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'investir', aliases: ['investimento', 'aplicar'],
    category: 'economia', groupOnly: true, usage: '<valor>',
    description: 'Investe Pétalas e rende 0,12% por hora, limitado a sete dias.',
    execute: async (ctx) => {
      const value = amount(ctx.args?.find((token) => /^\d+$/.test(String(token))));
      if (value < 100) throw new Error('O investimento mínimo é 100 Pétalas.');
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const moved = liquidWithdraw(account, value);
        if (!moved) return { insufficient: true };
        account.investments.principal += value;
        account.investments.depositedAt ||= Date.now();
        account.investments.lastYieldAt ||= Date.now();
        addEconomyProgress(account, 'investir', { xp: Math.max(1, Math.floor(value / 1_000)) });
        return { principal: account.investments.principal };
      });
      if (result.insufficient) throw new Error('Saldo disponível insuficiente.');
      await ctx.reply(`📈 Investimento realizado. Total aplicado: *${result.principal.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'investimentos', aliases: ['meuinvestimento', 'rendimentos'],
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra o valor aplicado e o rendimento disponível.',
    execute: async (ctx) => {
      const result = await consolidateAccount(ctx, ctx.sender);
      const investment = investmentYield(result.account);
      await ctx.reply([
        '╭━━⪩ 📈 *INVESTIMENTOS* ⪨━━',
        `┃ 🌸 Aplicado: *${investment.principal.toLocaleString('pt-BR')}*`,
        `┃ 🎀 Rendimento disponível: *${investment.yieldAmount.toLocaleString('pt-BR')}*`,
        `┃ ⏱️ Período calculado: *${investment.hours.toFixed(1)}h*`,
        `┃ Use ${ctx.config.prefix}resgatar para retirar tudo.`,
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'resgatar', aliases: ['resgatarinvestimento', 'sacarinvestimento'],
    category: 'economia', groupOnly: true,
    description: 'Resgata o investimento e os rendimentos acumulados.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const investment = investmentYield(account);
        if (!investment.principal) return { empty: true };
        account.investments.principal = 0;
        account.investments.depositedAt = 0;
        account.investments.lastYieldAt = Date.now();
        account.wallet += investment.principal;
        const yieldPaid = mint(economy, account, investment.yieldAmount);
        addEconomyProgress(account, 'resgatar', { xp: 10 });
        return { principal: investment.principal, yieldPaid };
      });
      if (result.empty) throw new Error('Você não possui investimento ativo.');
      await ctx.reply(`📈 Resgate concluído: *${result.principal.toLocaleString('pt-BR')}* de principal e *${result.yieldPaid.toLocaleString('pt-BR')}* de rendimento.`);
    }
  });

  registry.register({
    name: 'empresas', aliases: ['lojaempresas', 'negocios'],
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra os negócios disponíveis e a renda por hora.',
    execute: async (ctx) => {
      const rows = Object.entries(BUSINESS_CATALOG).map(([key, item]) =>
        `┃ ${item.emoji} *${key}* • ${item.cost.toLocaleString('pt-BR')} • ${item.incomePerHour}/h`
      );
      await ctx.reply(['╭━━⪩ 🏪 *EMPRESAS* ⪨━━', ...rows, `┃ Use ${ctx.config.prefix}abrirempresa nome`, '╰━━⪩ 🎀 ⪨━━'].join('\n'));
    }
  });

  registry.register({
    name: 'abrirempresa', aliases: ['comprarnegocio'],
    category: 'economia', groupOnly: true, usage: '<empresa>',
    description: 'Abre uma empresa que produz Pétalas com o tempo.',
    execute: async (ctx) => {
      const key = normalizeBusiness(ctx.args?.[0]);
      const catalog = BUSINESS_CATALOG[key];
      if (!catalog) throw new Error(`Empresa inexistente. Use ${ctx.config.prefix}empresas.`);
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        if (account.business?.type) return { owned: true };
        const charge = chargeBalance(economy, account, catalog.cost);
        if (!charge) return { insufficient: true };
        account.business = { type: key, level: 1, openedAt: Date.now(), lastCollectedAt: Date.now() };
        addEconomyProgress(account, 'empresa', { xp: 50 });
        return { business: account.business };
      });
      if (result.owned) throw new Error('Você já possui uma empresa.');
      if (result.insufficient) throw new Error(`Você precisa de ${catalog.cost.toLocaleString('pt-BR')} ${CURRENCY}.`);
      await ctx.reply(`${catalog.emoji} Você abriu *${catalog.name}*.`);
    }
  });

  registry.register({
    name: 'empresa', aliases: ['minhaempresa', 'negocio'],
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra sua empresa e a produção disponível.',
    execute: async (ctx) => {
      const result = await consolidateAccount(ctx, ctx.sender);
      const catalog = BUSINESS_CATALOG[result.account.business?.type];
      if (!catalog) throw new Error(`Você ainda não possui empresa. Use ${ctx.config.prefix}empresas.`);
      const income = businessIncome(result.account.business, catalog);
      const level = Math.max(1, amount(result.account.business.level));
      const upgrade = catalog.cost * level;
      await ctx.reply([
        `╭━━⪩ ${catalog.emoji} *${catalog.name.toLocaleUpperCase('pt-BR')}* ⪨━━`,
        `┃ 🎀 Nível: *${level}*`,
        `┃ 🌸 Produção: *${(catalog.incomePerHour * level).toLocaleString('pt-BR')}/h*`,
        `┃ 🏦 Disponível: *${income.amount.toLocaleString('pt-BR')}*`,
        `┃ 🛠️ Próxima melhoria: *${upgrade.toLocaleString('pt-BR')}*`,
        `┃ Use ${ctx.config.prefix}coletarempresa ou ${ctx.config.prefix}melhorarempresa`,
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'coletarempresa', aliases: ['lucroempresa', 'coletarlucro'],
    category: 'economia', groupOnly: true,
    description: 'Coleta a produção da empresa, acumulada por até 24 horas.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const catalog = BUSINESS_CATALOG[account.business?.type];
        if (!catalog) return { missing: true };
        const income = businessIncome(account.business, catalog);
        if (income.amount < 1) return { wait: true };
        const paid = mint(economy, account, income.amount);
        account.business.lastCollectedAt = Date.now();
        addEconomyProgress(account, 'empresa', { xp: Math.max(1, Math.floor(paid / 100)) });
        return { paid, catalog };
      });
      if (result.missing) throw new Error(`Você ainda não possui empresa. Use ${ctx.config.prefix}empresas.`);
      if (result.wait) throw new Error('Sua empresa ainda não acumulou uma Pétala inteira.');
      if (!result.paid) throw new Error('O limite econômico do grupo não permite pagar a produção agora.');
      await ctx.reply(`${result.catalog.emoji} Você coletou *${result.paid.toLocaleString('pt-BR')} ${CURRENCY}* da empresa.`);
    }
  });

  registry.register({
    name: 'melhorarempresa', aliases: ['upgradeempresa'],
    category: 'economia', groupOnly: true,
    description: 'Aumenta o nível e a produção da sua empresa.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const catalog = BUSINESS_CATALOG[account.business?.type];
        if (!catalog) return { missing: true };
        const level = Math.max(1, amount(account.business.level));
        if (level >= 10) return { maximum: true };
        const cost = catalog.cost * level;
        const charge = chargeBalance(economy, account, cost);
        if (!charge) return { insufficient: true, cost };
        account.business.level = level + 1;
        addEconomyProgress(account, 'empresa', { xp: 75 });
        return { level: account.business.level, cost, catalog };
      });
      if (result.missing) throw new Error(`Você ainda não possui empresa. Use ${ctx.config.prefix}empresas.`);
      if (result.maximum) throw new Error('Sua empresa já está no nível máximo.');
      if (result.insufficient) throw new Error(`Você precisa de ${result.cost.toLocaleString('pt-BR')} ${CURRENCY}.`);
      await ctx.reply(`${result.catalog.emoji} Empresa melhorada para o nível *${result.level}*.`);
    }
  });

  registry.register({
    name: 'missoes', aliases: ['missao', 'tarefaseconomia'],
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra três missões econômicas diárias.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const missions = missionSet(account);
        return { account, missions };
      });
      const rows = result.missions.map((mission) => {
        const progress = missionProgress(result.account, mission);
        const claimed = result.account.missions.claimed.includes(mission.id);
        return `┃ ${claimed ? '🎀' : '🌸'} ${mission.label}: *${progress}/${mission.target}* • ${mission.reward}`;
      });
      await ctx.reply(['╭━━⪩ 📋 *MISSÕES* ⪨━━', ...rows, `┃ Use ${ctx.config.prefix}coletarmissao`, '╰━━⪩ 🎀 ⪨━━'].join('\n'));
    }
  });

  registry.register({
    name: 'coletarmissao', aliases: ['claimmissao', 'recebermissao'],
    category: 'economia', groupOnly: true,
    description: 'Recebe as recompensas das missões concluídas.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const missions = missionSet(account);
        let requested = 0;
        const completed = [];
        for (const mission of missions) {
          if (account.missions.claimed.includes(mission.id)) continue;
          if (missionProgress(account, mission) < mission.target) continue;
          requested += mission.reward;
          completed.push(mission.id);
        }
        if (!completed.length) return { empty: true };
        const paid = mint(economy, account, requested);
        if (!paid) return { supply: true };
        account.missions.claimed.push(...completed);
        addEconomyProgress(account, 'missao', { xp: 40 * completed.length, count: completed.length });
        return { paid, count: completed.length };
      });
      if (result.empty) throw new Error('Você não possui missão concluída para coletar.');
      if (result.supply) throw new Error('O limite econômico do grupo não permite pagar as missões agora.');
      await ctx.reply(`📋 Você recebeu *${result.paid.toLocaleString('pt-BR')} ${CURRENCY}* por *${result.count} missão(ões)*.`);
    }
  });

  registry.register({
    name: 'raspadinha', aliases: ['raspa', 'scratch'],
    category: 'economia', groupOnly: true,
    description: 'Compra uma raspadinha por 150 Pétalas.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const cost = 150;
        if (!burn(economy, account, cost)) return { insufficient: true, cost };
        const roll = Math.random();
        const prize = roll < 0.01 ? 8_000 : roll < 0.08 ? 1_000 : roll < 0.32 ? 250 : 0;
        const paid = prize ? mint(economy, account, prize) : 0;
        addEconomyProgress(account, 'raspadinha', { xp: 2 });
        return { prize: paid, cost };
      });
      if (result.insufficient) throw new Error(`Você precisa de ${result.cost} ${CURRENCY} na carteira.`);
      await ctx.reply(result.prize ? `🎟️ Você ganhou *${result.prize.toLocaleString('pt-BR')} ${CURRENCY}*!` : '🎟️ A raspadinha não trouxe prêmio desta vez.');
    }
  });

  registry.register({
    name: 'caixamisteriosa', aliases: ['caixaeco', 'mysterybox'],
    category: 'economia', groupOnly: true,
    description: 'Abre uma caixa por 1.500 Pétalas e recebe item, material ou prêmio.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const cost = 1_500;
        if (!burn(economy, account, cost)) return { insufficient: true, cost };
        const roll = Math.random();
        if (roll < 0.45) {
          const keys = Object.keys(MATERIAL_CATALOG);
          const key = keys[Math.floor(Math.random() * keys.length)];
          const quantity = 1 + Math.floor(Math.random() * 5);
          account.materials[key] = amount(account.materials[key]) + quantity;
          return { kind: 'material', key, quantity };
        }
        if (roll < 0.8) {
          const prize = mint(economy, account, 300 + Math.floor(Math.random() * 2_701));
          return { kind: 'petalas', prize };
        }
        const itemKeys = ['cafe', 'buque', 'coroa', 'titulo'];
        const key = itemKeys[Math.floor(Math.random() * itemKeys.length)];
        account.inventory[key] = amount(account.inventory[key]) + 1;
        return { kind: 'item', key, item: economy.shop[key] };
      });
      if (result.insufficient) throw new Error(`Você precisa de ${result.cost.toLocaleString('pt-BR')} ${CURRENCY} na carteira.`);
      if (result.kind === 'material') {
        const material = MATERIAL_CATALOG[result.key];
        await ctx.reply(`🎁 A caixa trouxe *${result.quantity}x ${material.name}*.`);
      } else if (result.kind === 'petalas') {
        await ctx.reply(`🎁 A caixa trouxe *${result.prize.toLocaleString('pt-BR')} ${CURRENCY}*.`);
      } else {
        await ctx.reply(`🎁 A caixa trouxe *${result.item?.name || result.key}*.`);
      }
    }
  });

  registry.register({
    name: 'rankpatrimonio', aliases: ['topriqueza', 'rankriqueza'],
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra os maiores patrimônios econômicos do grupo.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const rows = Object.entries(economy.users)
        .map(([jid, account]) => ({ jid, value: netWorth(economy, ensureAccount(economy, jid), MATERIAL_CATALOG) }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 10);
      await ctx.send({
        text: ['╭━━⪩ 👑 *RANKING DE PATRIMÔNIO* ⪨━━', ...rows.map((row, index) => `┃ ${index + 1}. ${displayTag(row.jid)} • *${row.value.toLocaleString('pt-BR')}*`), '╰━━⪩ 🎀 ⪨━━'].join('\n'),
        mentions: rows.map((row) => row.jid)
      });
    }
  });

  registry.register({
    name: 'economiastatus', aliases: ['statuseconomia'],
    category: 'administração', groupOnly: true, adminOnly: true, fastGroup: true,
    description: 'Mostra a saúde e os totais da economia do grupo.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const accounts = Object.values(economy.users || {});
      const investments = accounts.reduce((sum, account) => sum + amount(account?.investments?.principal), 0);
      const businesses = accounts.filter((account) => account?.business?.type).length;
      await ctx.reply([
        '╭━━⪩ 📊 *ECONOMIA DO GRUPO* ⪨━━',
        `┃ 👤 Contas: *${accounts.length}*`,
        `┃ 🌸 Circulação: *${amount(economy.circulation).toLocaleString('pt-BR')}*`,
        `┃ 📦 Limite: *${amount(economy.maxSupply).toLocaleString('pt-BR')}*`,
        `┃ 💗 Disponível para emissão: *${availableSupply(economy).toLocaleString('pt-BR')}*`,
        `┃ 📈 Investido: *${investments.toLocaleString('pt-BR')}*`,
        `┃ 🏪 Empresas: *${businesses}*`,
        `┃ 🤝 Anúncios: *${Object.keys(economy.market?.listings || {}).length}*`,
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });
}

export const __economyV830Internals = {
  BUSINESS_CATALOG,
  MATERIAL_CATALOG,
  MISSION_DEFINITIONS,
  businessIncome,
  investmentYield,
  mergeAccountAliases,
  missionProgress,
  missionSet
};
