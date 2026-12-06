import { canonicalJid, getTargetJids, sameUser } from '../lib/permissions.js';
import { displayTag } from '../lib/message.js';
import { setVipContract, formatVipExpiration } from '../lib/vip-subscriptions.js';

const CURRENCY = 'Pétalas';
const SYMBOL = '₱';
const DEFAULT_LIMIT = 1_000_000;
const DAY = 86_400_000;

const VIP_PRICE = 200_000;
const VIP_DAYS = 30;
const QUICK_COOLDOWN = 2 * 60_000;
const GOLD_COOLDOWN = 20 * 60_000;
const GOLD_TO_PETALS = 250;

export const DEFAULT_SHOP = Object.freeze({
  cafe: { name: 'Café da Aiko', emoji: '☕', price: 250, kind: 'comida', description: 'Um café virtual para seu inventário.' },
  buque: { name: 'Buquê de cerejeiras', emoji: '💐', price: 900, kind: 'presente', description: 'Um presente romântico.' },
  anel: { name: 'Anel de pétalas', emoji: '💍', price: 3_500, kind: 'presente', description: 'Item especial para relacionamentos.' },
  celular: { name: 'Celular rosado', emoji: '📱', price: 12_000, kind: 'eletronico', unique: true, description: 'Um celular estiloso para a sua coleção.' },
  computador: { name: 'PC Aiko', emoji: '🖥️', price: 30_000, kind: 'eletronico', unique: true, description: 'Computador gamer decorado com cerejeiras.' },
  bicicleta: { name: 'Bicicleta Aiko', emoji: '🚲', price: 10_000, kind: 'veiculo', performance: 1, unique: true, description: 'Veículo simples para começar na garagem.' },
  carro_popular: { name: 'Hatch das Pétalas', emoji: '🚗', price: 35_000, kind: 'veiculo', performance: 2, unique: true, description: 'Carro popular econômico e confiável.' },
  moto_rosa: { name: 'Moto Rosa', emoji: '🏍️', price: 55_000, kind: 'veiculo', performance: 3, unique: true, description: 'Moto rápida com pintura rosa.' },
  carro_esportivo: { name: 'Aiko GT', emoji: '🏎️', price: 120_000, kind: 'veiculo', performance: 5, unique: true, description: 'Carro esportivo para corridas.' },
  carro_luxo: { name: 'Aiko Lux', emoji: '🚘', price: 180_000, kind: 'veiculo', performance: 7, unique: true, description: 'Carro de luxo raro e confortável.' },
  casa: { name: 'Casa das Cerejeiras', emoji: '🏡', price: 250_000, kind: 'imovel', unique: true, description: 'Uma casa virtual para exibir riqueza.' },
  iate: { name: 'Iate Hanami', emoji: '🛥️', price: 400_000, kind: 'veiculo', performance: 8, unique: true, description: 'O item mais luxuoso da loja.' },
  coroa: { name: 'Coroa rosada', emoji: '👑', price: 8_000, kind: 'colecao', description: 'Item de prestígio.' },
  picareta_pedra: { name: 'Picareta de Pedra', emoji: '⛏️', price: 6_000, kind: 'ferramenta', unique: true, craftedOnly: true, miningCooldownMs: 45 * 60_000, materialBonus: 1, miningRewardMultiplier: 1.1, description: 'Reduz a espera da mineração para 45 minutos e concede 10% de bônus em Pétalas.' },
  picareta_ferro: { name: 'Picareta de Ferro', emoji: '⛏️', price: 18_000, kind: 'ferramenta', unique: true, craftedOnly: true, miningCooldownMs: 30 * 60_000, materialBonus: 2, miningRewardMultiplier: 1.2, description: 'Reduz a espera da mineração para 30 minutos e concede 20% de bônus em Pétalas.' },
  picareta_diamante: { name: 'Picareta de Diamante', emoji: '💎', price: 50_000, kind: 'ferramenta', unique: true, craftedOnly: true, miningCooldownMs: 15 * 60_000, materialBonus: 3, miningRewardMultiplier: 1.35, description: 'Reduz a espera da mineração para 15 minutos e concede 35% de bônus em Pétalas.' },
  picareta_sakura: { name: 'Picareta Aiko', emoji: '🌸', price: 120_000, kind: 'ferramenta', unique: true, craftedOnly: true, miningCooldownMs: 8 * 60_000, materialBonus: 5, miningRewardMultiplier: 1.6, description: 'Picareta avançada: espera de 8 minutos e 60% de bônus em Pétalas.' },
  mochila_mineira: { name: 'Mochila Mineira', emoji: '🎒', price: 30_000, kind: 'equipamento', unique: true, craftedOnly: true, materialCapacityBonus: 25, miningRewardMultiplier: 1.15, description: 'Concede 15% de bônus nas recompensas de mineração.' },
  amuleto_petalas: { name: 'Amuleto de Pétalas', emoji: '🪷', price: 70_000, kind: 'equipamento', unique: true, craftedOnly: true, rewardMultiplier: 1.1, description: 'Concede 10% de bônus em recompensas econômicas.' },
  titulo: { name: 'Título Aiko', emoji: '🎀', price: 15_000, kind: 'colecao', description: 'Um item raro de coleção.' }
});

export function amount(value) {
  return Math.max(0, Math.floor(Number(value) || 0));
}

function identity(value) {
  return canonicalJid(value) || String(value || '');
}

function blankAccount() {
  return {
    wallet: 0,
    bank: 0,
    gold: 0,
    inventory: {},
    materials: {},
    cooldowns: {},
    activeVehicle: '',
    activePickaxe: '',
    earned: 0,
    spent: 0,
    xp: 0,
    level: 1,
    reputation: 0,
    investments: { principal: 0, depositedAt: 0, lastYieldAt: 0 },
    business: {},
    missions: {},
    stats: {},
    migrations: {},
    createdAt: new Date().toISOString()
  };
}

export function ensureEconomy(group = {}) {
  const source = group.economyV5 && typeof group.economyV5 === 'object' ? group.economyV5 : {};
  const economy = structuredClone(source);
  economy.version = 3;
  economy.currency = CURRENCY;
  economy.symbol = SYMBOL;
  economy.maxSupply = Math.max(10_000, amount(economy.maxSupply || DEFAULT_LIMIT));
  economy.users = economy.users && typeof economy.users === 'object' ? economy.users : {};
  const storedShop = economy.shop && typeof economy.shop === 'object' ? economy.shop : {};
  economy.shop = { ...structuredClone(DEFAULT_SHOP), ...storedShop };
  economy.market = economy.market && typeof economy.market === 'object' ? economy.market : {};
  economy.market.nextId = Math.max(1, amount(economy.market.nextId || 1));
  economy.market.listings = economy.market.listings && typeof economy.market.listings === 'object' ? economy.market.listings : {};
  economy.petalEvent = economy.petalEvent && typeof economy.petalEvent === 'object' ? economy.petalEvent : {};
  economy.circulation = Object.values(economy.users).reduce((totalValue, account) => totalValue + accountCirculation(account), 0);
  return economy;
}

export function ensureAccount(economy, jid) {
  const key = identity(jid);
  economy.users[key] = { ...blankAccount(), ...(economy.users[key] || {}) };
  economy.users[key].wallet = amount(economy.users[key].wallet);
  economy.users[key].bank = amount(economy.users[key].bank);
  economy.users[key].gold = amount(economy.users[key].gold);
  economy.users[key].inventory = economy.users[key].inventory && typeof economy.users[key].inventory === 'object' ? economy.users[key].inventory : {};
  economy.users[key].materials = economy.users[key].materials && typeof economy.users[key].materials === 'object' ? economy.users[key].materials : {};
  for (const material of ['pedra', 'ferro', 'diamante', 'carvao', 'cristal']) economy.users[key].materials[material] = amount(economy.users[key].materials[material]);
  economy.users[key].activePickaxe = String(economy.users[key].activePickaxe || '');
  economy.users[key].cooldowns = economy.users[key].cooldowns && typeof economy.users[key].cooldowns === 'object' ? economy.users[key].cooldowns : {};
  economy.users[key].activeVehicle = String(economy.users[key].activeVehicle || '');
  economy.users[key].xp = amount(economy.users[key].xp);
  economy.users[key].level = Math.max(1, amount(economy.users[key].level || 1));
  economy.users[key].reputation = amount(economy.users[key].reputation);
  economy.users[key].investments = economy.users[key].investments && typeof economy.users[key].investments === 'object' ? economy.users[key].investments : {};
  economy.users[key].investments.principal = amount(economy.users[key].investments.principal);
  economy.users[key].investments.depositedAt = Number(economy.users[key].investments.depositedAt || 0);
  economy.users[key].investments.lastYieldAt = Number(economy.users[key].investments.lastYieldAt || economy.users[key].investments.depositedAt || 0);
  economy.users[key].business = economy.users[key].business && typeof economy.users[key].business === 'object' ? economy.users[key].business : {};
  economy.users[key].missions = economy.users[key].missions && typeof economy.users[key].missions === 'object' ? economy.users[key].missions : {};
  economy.users[key].stats = economy.users[key].stats && typeof economy.users[key].stats === 'object' ? economy.users[key].stats : {};
  economy.users[key].migrations = economy.users[key].migrations && typeof economy.users[key].migrations === 'object' ? economy.users[key].migrations : {};
  return economy.users[key];
}

export function economyDayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function addEconomyProgress(account, action = 'economia', { xp = 1, count = 1, now = Date.now() } = {}) {
  account.stats = account.stats && typeof account.stats === 'object' ? account.stats : {};
  account.stats.actions = account.stats.actions && typeof account.stats.actions === 'object' ? account.stats.actions : {};
  account.stats.daily = account.stats.daily && typeof account.stats.daily === 'object' ? account.stats.daily : {};
  const normalizedAction = String(action || 'economia').toLocaleLowerCase('pt-BR');
  account.stats.actions[normalizedAction] = amount(account.stats.actions[normalizedAction]) + Math.max(1, amount(count));
  const day = economyDayKey(now);
  account.stats.daily[day] = account.stats.daily[day] && typeof account.stats.daily[day] === 'object' ? account.stats.daily[day] : {};
  account.stats.daily[day][normalizedAction] = amount(account.stats.daily[day][normalizedAction]) + Math.max(1, amount(count));
  account.xp = amount(account.xp) + Math.max(0, amount(xp));
  account.level = Math.max(1, Math.floor(Math.sqrt(account.xp / 100)) + 1);
  account.reputation = amount(account.reputation) + (normalizedAction === 'mercado' ? 1 : 0);
  const oldDays = Object.keys(account.stats.daily).sort().slice(0, -14);
  for (const oldDay of oldDays) delete account.stats.daily[oldDay];
  return { xp: account.xp, level: account.level, action: normalizedAction, day };
}

export function economyUserId(ctx) {
  return identity(
    ctx?.registration?.id
    || ctx?.senderAliases?.find((jid) => String(jid).endsWith('@s.whatsapp.net'))
    || ctx?.sender
  );
}

function mergeCountMap(target = {}, source = {}) {
  for (const [key, value] of Object.entries(source || {})) target[key] = amount(target[key]) + amount(value);
  return target;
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
  if (countMapSignature(left.inventory) !== countMapSignature(right.inventory)) return false;
  if (countMapSignature(left.materials) !== countMapSignature(right.materials)) return false;
  return true;
}

export function ensureContextAccount(economy, ctx) {
  const primary = economyUserId(ctx);
  const aliases = [ctx?.sender, ...(ctx?.senderAliases || []), ...(ctx?.registration?.aliases || [])].filter(Boolean);
  const matching = Object.keys(economy.users || {}).filter((key) => aliases.some((alias) => key === alias || sameUser(key, alias)));
  const destination = ensureAccount(economy, primary);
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
    if (!mirrored) {
      mergeCountMap(destination.inventory, source.inventory);
      mergeCountMap(destination.materials, source.materials);
    }
    for (const [cooldown, timestamp] of Object.entries(source.cooldowns || {})) {
      destination.cooldowns[cooldown] = Math.max(Number(destination.cooldowns[cooldown] || 0), Number(timestamp || 0));
    }
    destination.activeVehicle ||= source.activeVehicle || '';
    destination.activePickaxe ||= source.activePickaxe || '';
    delete economy.users[key];
  }
  return destination;
}

export function total(account) {
  return amount(account.wallet) + amount(account.bank);
}

export function accountCirculation(account = {}) {
  return total(account) + amount(account?.investments?.principal);
}

export function inventoryValue(economy, account = {}) {
  return Object.entries(account.inventory || {}).reduce((sum, [key, quantity]) => {
    const price = amount(economy?.shop?.[key]?.price);
    return sum + price * amount(quantity);
  }, 0);
}

export function materialValue(account = {}, prices = {}) {
  return Object.entries(account.materials || {}).reduce((sum, [key, quantity]) => {
    return sum + amount(prices[key]?.price || prices[key] || 0) * amount(quantity);
  }, 0);
}

export function netWorth(economy, account = {}, materialPrices = {}) {
  return accountCirculation(account) + inventoryValue(economy, account) + materialValue(account, materialPrices);
}

export function availableSupply(economy) {
  return Math.max(0, amount(economy.maxSupply) - amount(economy.circulation));
}

export function mint(economy, account, requested) {
  const value = Math.min(amount(requested), availableSupply(economy));
  if (!value) return 0;
  account.wallet += value;
  account.earned = amount(account.earned) + value;
  economy.circulation += value;
  return value;
}

export function burn(economy, account, requested) {
  const value = Math.min(amount(requested), amount(account.wallet));
  account.wallet -= value;
  account.spent = amount(account.spent) + value;
  economy.circulation = Math.max(0, economy.circulation - value);
  return value;
}

export function chargeBalance(economy, account, requested) {
  const value = amount(requested);
  if (!value || total(account) < value) return false;
  const fromWallet = Math.min(account.wallet, value);
  const fromBank = value - fromWallet;
  account.wallet -= fromWallet;
  account.bank -= fromBank;
  account.spent = amount(account.spent) + value;
  economy.circulation = Math.max(0, economy.circulation - value);
  return { value, fromWallet, fromBank };
}

function itemEmoji(item = {}) {
  return String(item.emoji || '🎀');
}

function isVehicle(item = {}) {
  return item.kind === 'veiculo';
}

function resaleValue(item = {}, quantity = 1) {
  return Math.max(1, Math.floor(amount(item.price) * Math.max(1, amount(quantity)) * 0.6));
}

export function cooldownText(timestamp) {
  const remaining = Math.max(0, Number(timestamp || 0) - Date.now());
  if (!remaining) return '';
  const minutes = Math.ceil(remaining / 60_000);
  return `${minutes} minuto(s)`;
}

function parseAmount(args, maxValue = Infinity) {
  const token = [...(args || [])].reverse().find((value) => /^\d+$/.test(String(value)));
  if (!token) return 0;
  return Math.min(amount(token), maxValue);
}

function parseWalletAmount(args, wallet) {
  const normalized = (args || []).map((value) => String(value).toLocaleLowerCase('pt-BR'));
  if (normalized.some((value) => ['tudo', 'all', 'max'].includes(value))) return amount(wallet);
  return parseAmount(args, wallet);
}

export async function mutateGroupEconomy(ctx, mutator, { immediate = false } = {}) {
  let result;
  const apply = (group) => {
    const economy = ensureEconomy(group);
    result = mutator(economy, group);
    economy.circulation = Object.values(economy.users).reduce((sum, account) => sum + accountCirculation(account), 0);
    group.economyV5 = economy;
  };
  if (typeof ctx.store.updateGroupAtomic === 'function') {
    await ctx.store.updateGroupAtomic(ctx.chat, apply, { immediate });
  } else {
    await ctx.store.update((state) => {
      state.groups[ctx.chat] ||= {};
      apply(state.groups[ctx.chat]);
    });
  }
  return result;
}

function targetJid(ctx) {
  return getTargetJids(ctx)[0] || ctx.sender;
}

function economyCard(jid, account, economy) {
  return [
    '╭━━⪩ 🌸 *CARTEIRA* ⪨━━',
    '',
    `▢ • 👤 Pessoa: ${displayTag(jid)}`,
    `▢ • 🌸 Carteira: *${amount(account.wallet).toLocaleString('pt-BR')} ${CURRENCY}*`,
    `▢ • 🏦 Banco: *${amount(account.bank).toLocaleString('pt-BR')} ${CURRENCY}*`,
    `▢ • 💎 Total: *${total(account).toLocaleString('pt-BR')} ${CURRENCY}*`,
    `▢ • 🪙 Ouro: *${amount(account.gold).toLocaleString('pt-BR')} pepita(s)*`,
    '',
    `▢ • 📊 Circulação do grupo: *${amount(economy.circulation).toLocaleString('pt-BR')}/${amount(economy.maxSupply).toLocaleString('pt-BR')}*`,
    '',
    '╰━━─「🎀」─━━'
  ].join('\n');
}

export default async function setup({ registry }) {
  registry.register({
    name: 'economia', aliases: ['econ', 'petalas'], category: 'economia', groupOnly: true,
    description: 'Mostra o sistema econômico e os principais comandos.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      await ctx.reply([
        '╭━━⪩ 🌸 *ECONOMIA DE PÉTALAS* ⪨━━',
        '',
        `▢ • 🌸 Moeda: *${CURRENCY}*`,
        `▢ • 📊 Circulação: *${economy.circulation.toLocaleString('pt-BR')}/${economy.maxSupply.toLocaleString('pt-BR')}*`,
        '',
        `▢ • 🎀 ${ctx.config.prefix}saldo — sua carteira`,
        `▢ • 🌺 ${ctx.config.prefix}colher — Pétalas a cada 2 minutos`,
        `▢ • 💼 ${ctx.config.prefix}trabalhar — recompensa maior`,
        `▢ • 🧹 ${ctx.config.prefix}bico — trabalho rápido`,
        `▢ • 🎁 ${ctx.config.prefix}diario — recompensa diária`,
        `▢ • ⛏️ ${ctx.config.prefix}minerar — mineração de Pétalas`,
        `▢ • 🪙 ${ctx.config.prefix}minerarouro — encontre pepitas`,
        `▢ • 🔄 ${ctx.config.prefix}trocarouro — converta ouro em Pétalas`,
        `▢ • 🏦 ${ctx.config.prefix}depositar / ${ctx.config.prefix}sacar`,
        `▢ • 💞 ${ctx.config.prefix}pagar @pessoa valor`,
        `▢ • 🎰 ${ctx.config.prefix}apostar valor`,
        `▢ • 🛍️ ${ctx.config.prefix}loja / ${ctx.config.prefix}comprar item`,
        `▢ • 🧰 ${ctx.config.prefix}craft — fabricar picaretas`,
        `▢ • 🤝 ${ctx.config.prefix}mercado — comprar de outros usuários`,
        `▢ • 🏷️ ${ctx.config.prefix}venderitem — anunciar um item`,
        `▢ • 🚗 ${ctx.config.prefix}lojacarros / ${ctx.config.prefix}garagem`,
        `▢ • 🏁 ${ctx.config.prefix}corrida — correr com seu veículo`,
        `▢ • 💎 ${ctx.config.prefix}comprarvip — VIP automático por 200 mil`,
        `▢ • 📒 ${ctx.config.prefix}extrato — histórico econômico`,
        `▢ • 🏆 ${ctx.config.prefix}ranking`,
        '',
        '╰━━─「🎀」─━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'saldo', aliases: ['carteira', 'bal', 'balance'], override: true,
    category: 'economia', groupOnly: true, description: 'Mostra suas Pétalas na carteira e no banco.',
    execute: async (ctx) => {
      const target = targetJid(ctx);
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const account = ensureAccount(economy, target);
      await ctx.send({ text: economyCard(target, account, economy), mentions: [target] });
    }
  });

  registry.register({
    name: 'colher', aliases: ['colherpetalas', 'petalasrapidas', 'ganharpetalas', 'petalar'],
    category: 'economia', groupOnly: true,
    description: 'Colhe poucas Pétalas a cada 2 minutos.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.colher);
        if (wait) return { wait };
        const requested = 8 + Math.floor(Math.random() * 13);
        const earned = mint(economy, account, requested);
        account.cooldowns.colher = Date.now() + QUICK_COOLDOWN;
        return { earned };
      });
      if (result.wait) throw new Error(`As cerejeiras florescem novamente em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`🌺 Você colheu *${result.earned} ${CURRENCY}*. Volte em 2 minutos.`);
    }
  });

  registry.register({
    name: 'bico', aliases: ['bicos', 'freela', 'freelance'], category: 'economia', groupOnly: true,
    description: 'Faz um bico rápido a cada 10 minutos.',
    execute: async (ctx) => {
      const tasks = ['lavou uma vitrine', 'organizou flores', 'entregou um pacote', 'ajudou na cafeteria', 'editou uma foto'];
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.bico);
        if (wait) return { wait };
        const earned = mint(economy, account, 25 + Math.floor(Math.random() * 41));
        account.cooldowns.bico = Date.now() + 10 * 60_000;
        return { earned, task: tasks[Math.floor(Math.random() * tasks.length)] };
      });
      if (result.wait) throw new Error(`Você poderá fazer outro bico em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`🧹 Você ${result.task} e recebeu *${result.earned} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'trabalhar', aliases: ['trampar', 'work'], category: 'economia', groupOnly: true,
    description: 'Trabalha e recebe Pétalas a cada 45 minutos.',
    execute: async (ctx) => {
      const jobs = ['organizou uma biblioteca', 'cuidou de um jardim', 'programou um bot', 'entregou doces', 'editou figurinhas', 'ajudou numa cafeteria'];
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.trabalhar);
        if (wait) return { wait };
        const requested = 90 + Math.floor(Math.random() * 151);
        const earned = mint(economy, account, requested);
        account.cooldowns.trabalhar = Date.now() + 45 * 60_000;
        return { earned, job: jobs[Math.floor(Math.random() * jobs.length)], capped: earned < requested };
      });
      if (result.wait) throw new Error(`Você poderá trabalhar novamente em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido. Peça ao dono para aumentar o limite.');
      await ctx.reply(`💼 Você ${result.job} e recebeu *${result.earned} ${CURRENCY}*${result.capped ? ' — o limite do grupo reduziu a recompensa.' : '.'}`);
    }
  });

  registry.register({
    name: 'diario', aliases: ['daily', 'presente'], category: 'economia', groupOnly: true,
    description: 'Recebe uma recompensa diária em Pétalas.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.diario);
        if (wait) return { wait };
        const requested = 300 + Math.floor(Math.random() * 301);
        const earned = mint(economy, account, requested);
        account.cooldowns.diario = Date.now() + DAY;
        return { earned };
      });
      if (result.wait) throw new Error(`Sua próxima recompensa diária estará disponível em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`🎁 Você recebeu *${result.earned} ${CURRENCY}* na recompensa diária.`);
    }
  });

  registry.register({
    name: 'minerar', aliases: ['mina'], override: true, category: 'economia', groupOnly: true,
    description: 'Minera Pétalas cristalizadas uma vez por hora.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.minerar);
        if (wait) return { wait };
        const earned = mint(economy, account, 50 + Math.floor(Math.random() * 131));
        account.cooldowns.minerar = Date.now() + 60 * 60_000;
        return { earned };
      });
      if (result.wait) throw new Error(`Você poderá minerar novamente em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`⛏️ Você encontrou *${result.earned} ${CURRENCY}* cristalizadas.`);
    }
  });

  registry.register({
    name: 'minerarouro', aliases: ['minaouro', 'garimpar', 'ouro'], category: 'economia', groupOnly: true,
    description: 'Minera de 1 a 5 pepitas de ouro a cada 20 minutos.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.minerarouro);
        if (wait) return { wait };
        const gold = 1 + Math.floor(Math.random() * 5);
        account.gold = amount(account.gold) + gold;
        account.cooldowns.minerarouro = Date.now() + GOLD_COOLDOWN;
        return { gold, totalGold: account.gold };
      });
      if (result.wait) throw new Error(`A mina de ouro ficará disponível novamente em ${result.wait}.`);
      await ctx.reply(`🪙 Você encontrou *${result.gold} pepita(s) de ouro*. Agora possui *${result.totalGold}*.`);
    }
  });

  registry.register({
    name: 'trocarouro', aliases: ['venderouro', 'ouroempetalas'], category: 'economia', groupOnly: true,
    usage: '<quantidade|tudo>', description: `Troca ouro por Pétalas. Cada pepita vale ${GOLD_TO_PETALS}.`,
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wantsAll = (ctx.args || []).some((value) => ['tudo', 'all', 'max'].includes(String(value).toLocaleLowerCase('pt-BR')));
        const requestedGold = wantsAll ? amount(account.gold) : parseAmount(ctx.args, account.gold);
        if (!requestedGold) return { invalid: true, gold: account.gold };
        const maximumConvertible = Math.floor(availableSupply(economy) / GOLD_TO_PETALS);
        const exchangedGold = Math.min(requestedGold, amount(account.gold), maximumConvertible);
        if (!exchangedGold) return { supply: true, gold: account.gold };
        const petals = exchangedGold * GOLD_TO_PETALS;
        account.gold -= exchangedGold;
        const earned = mint(economy, account, petals);
        return { exchangedGold, petals: earned, gold: account.gold };
      });
      if (result.invalid) throw new Error(`Informe a quantidade. Exemplo: ${ctx.config.prefix}trocarouro 3 ou ${ctx.config.prefix}trocarouro tudo.`);
      if (result.supply) throw new Error('O limite de Pétalas do grupo não permite essa troca agora.');
      await ctx.reply(`🔄 Você trocou *${result.exchangedGold} pepita(s)* por *${result.petals.toLocaleString('pt-BR')} ${CURRENCY}*. Ouro restante: *${result.gold}*.`);
    }
  });

  registry.register({
    name: 'meuouro', aliases: ['saldoouro', 'ourostatus'], category: 'economia', groupOnly: true,
    description: 'Mostra suas pepitas e a cotação atual.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const account = ensureContextAccount(economy, ctx);
      await ctx.reply(`🪙 Você possui *${account.gold} pepita(s)*. Cotação: *1 ouro = ${GOLD_TO_PETALS} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'depositar', aliases: ['dep'], category: 'economia', groupOnly: true, usage: '<valor|tudo>',
    description: 'Move Pétalas da carteira para o banco.',
    execute: async (ctx) => {
      const moved = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const value = parseWalletAmount(ctx.args, account.wallet);
        if (!value) return 0;
        account.wallet -= value;
        account.bank += value;
        return value;
      });
      if (!moved) throw new Error('Informe um valor válido ou use “tudo”.');
      await ctx.reply(`🏦 Você depositou *${moved} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'sacar', aliases: ['saque'], category: 'economia', groupOnly: true, usage: '<valor|tudo>',
    description: 'Move Pétalas do banco para a carteira.',
    execute: async (ctx) => {
      const moved = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const normalized = (ctx.args || []).map((value) => String(value).toLocaleLowerCase('pt-BR'));
        const value = normalized.some((value) => ['tudo', 'all', 'max'].includes(value)) ? account.bank : parseAmount(ctx.args, account.bank);
        if (!value) return 0;
        account.bank -= value;
        account.wallet += value;
        return value;
      });
      if (!moved) throw new Error('Informe um valor válido ou use “tudo”.');
      await ctx.reply(`🌸 Você sacou *${moved} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'pagar', aliases: ['pay'], override: true, category: 'economia', groupOnly: true,
    usage: '<@pessoa> <valor>', description: 'Transfere Pétalas para outra pessoa do grupo.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      if (!target) throw new Error('Marque ou responda à pessoa que receberá o pagamento.');
      if (sameUser(target, ctx.sender)) throw new Error('Você não pode pagar a si mesmo.');
      const value = parseAmount(ctx.args);
      if (!value) throw new Error('Informe um valor válido.');
      const ok = await mutateGroupEconomy(ctx, (economy) => {
        const from = ensureContextAccount(economy, ctx);
        const to = ensureAccount(economy, target);
        if (from.wallet < value) return false;
        from.wallet -= value;
        to.wallet += value;
        return true;
      });
      if (!ok) throw new Error('Você não possui Pétalas suficientes na carteira.');
      await ctx.send({ text: `💞 ${displayTag(ctx.sender)} enviou *${value} ${CURRENCY}* para ${displayTag(target)}.`, mentions: [ctx.sender, target] });
    }
  });

  registry.register({
    name: 'apostar', aliases: ['bet'], category: 'economia', groupOnly: true, usage: '<valor>',
    description: 'Aposta Pétalas com chance de dobrar o valor.',
    execute: async (ctx) => {
      const value = parseAmount(ctx.args, 50_000);
      if (value < 10) throw new Error(`A aposta mínima é 10 ${CURRENCY}.`);
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        if (account.wallet < value) return { insufficient: true };
        burn(economy, account, value);
        const win = Math.random() < 0.45;
        if (!win) return { win: false, value };
        const payout = mint(economy, account, value * 2);
        return { win: true, value, payout };
      });
      if (result.insufficient) throw new Error('Pétalas insuficientes na carteira.');
      await ctx.reply(result.win
        ? `🎰 Você ganhou! Recebeu *${result.payout} ${CURRENCY}*.`
        : `🎐 Você perdeu *${result.value} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'roubar', aliases: ['assaltar'], override: true, category: 'economia', groupOnly: true, usage: '<@pessoa>',
    description: 'Tenta roubar Pétalas da carteira de outra pessoa.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      if (!target) throw new Error('Marque ou responda à pessoa.');
      if (sameUser(target, ctx.sender)) throw new Error('Você não pode roubar a si mesmo.');
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const thief = ensureContextAccount(economy, ctx);
        const victim = ensureAccount(economy, target);
        const wait = cooldownText(thief.cooldowns.roubar);
        if (wait) return { wait };
        thief.cooldowns.roubar = Date.now() + 2 * 60 * 60_000;
        const success = Math.random() < 0.4 && victim.wallet > 0;
        if (success) {
          const stolen = Math.min(victim.wallet, 30 + Math.floor(Math.random() * 171));
          victim.wallet -= stolen;
          thief.wallet += stolen;
          return { success, value: stolen };
        }
        const fine = Math.min(thief.wallet, 20 + Math.floor(Math.random() * 81));
        thief.wallet -= fine;
        victim.wallet += fine;
        return { success, value: fine };
      });
      if (result.wait) throw new Error(`Você poderá tentar novamente em ${result.wait}.`);
      await ctx.send({
        text: result.success ? `🥷 Você roubou *${result.value} ${CURRENCY}*.` : `🚨 Você falhou e pagou *${result.value} ${CURRENCY}* à vítima.`,
        mentions: [target]
      });
    }
  });

  registry.register({
    name: 'loja', aliases: ['shop'], category: 'economia', groupOnly: true,
    description: 'Mostra os itens disponíveis na loja do grupo.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const filter = String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR');
      const entries = Object.entries(economy.shop).filter(([, item]) => !item.craftedOnly && (!filter || item.kind === filter || (filter === 'carros' && isVehicle(item))));
      const rows = entries.map(([key, item]) => `▢ • ${itemEmoji(item)} *${key}* — ${item.name}: *${amount(item.price).toLocaleString('pt-BR')} ${CURRENCY}*\n   ${item.description || ''}`);
      await ctx.reply(['╭━━⪩ 🌸 *LOJA SAKURAJIMA* ⪨━━', '', ...rows, '', `Use *${ctx.config.prefix}comprar item [quantidade]*.`, `Carros: *${ctx.config.prefix}lojacarros*`, `VIP: *${ctx.config.prefix}lojavip*`, '', '╰━━─「🎀」─━━'].join('\n'));
    }
  });

  registry.register({
    name: 'comprar', aliases: ['buy'], category: 'economia', groupOnly: true, usage: '<item> [quantidade]',
    description: 'Compra um item da loja usando Pétalas.',
    execute: async (ctx) => {
      const itemKey = String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR');
      const requestedQuantity = Math.max(1, Math.min(20, amount(ctx.args?.[1] || 1)));
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const item = economy.shop[itemKey];
        if (!item) return { missing: true };
        if (item.craftedOnly) return { craftedOnly: true, item };
        const account = ensureContextAccount(economy, ctx);
        const quantity = item.unique ? 1 : requestedQuantity;
        if (item.unique && amount(account.inventory[itemKey]) > 0) return { duplicate: true, item };
        const cost = amount(item.price) * quantity;
        if (account.wallet < cost) return { insufficient: true, cost };
        burn(economy, account, cost);
        account.inventory[itemKey] = amount(account.inventory[itemKey]) + quantity;
        if (isVehicle(item) && !account.activeVehicle) account.activeVehicle = itemKey;
        return { item, cost, quantity };
      });
      if (result.missing) throw new Error(`Item inexistente. Use ${ctx.config.prefix}loja.`);
      if (result.craftedOnly) throw new Error(`${result.item.name} é fabricada com ${ctx.config.prefix}craft.`);
      if (result.duplicate) throw new Error(`Você já possui ${result.item.name}.`);
      if (result.insufficient) throw new Error(`Você precisa de ${result.cost} ${CURRENCY} na carteira.`);
      await ctx.reply(`🛍️ Você comprou *${result.quantity}x ${itemEmoji(result.item)} ${result.item.name}* por *${result.cost.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'inventario', aliases: ['inv'], category: 'economia', groupOnly: true,
    description: 'Mostra os itens comprados por você.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const account = ensureContextAccount(economy, ctx);
      const rows = Object.entries(account.inventory).filter(([, value]) => amount(value) > 0)
        .map(([key, value]) => {
          const item = economy.shop[key] || {};
          const active = account.activeVehicle === key
            ? ' — *em uso*'
            : (account.activePickaxe === key ? ' — *equipada*' : '');
          return `▢ • ${itemEmoji(item)} ${item.name || key}: *${amount(value)}*${active}`;
        });
      const materials = Object.entries(account.materials)
        .filter(([, value]) => amount(value) > 0)
        .map(([key, value]) => `▢ • ${key}: *${amount(value)}*`);
      await ctx.reply([
        '╭━━⪩ 🌸 *INVENTÁRIO* ⪨━━', '',
        ...(rows.length ? rows : ['▢ • Nenhum item guardado.']),
        ...(materials.length ? ['', '*Materiais*', ...materials] : []),
        '', '╰━━─「🎀」─━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'lojacarros', aliases: ['carros', 'lojaveiculos'], category: 'economia', groupOnly: true,
    description: 'Mostra os carros e veículos disponíveis.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const rows = Object.entries(economy.shop)
        .filter(([, item]) => isVehicle(item))
        .map(([key, item]) => `▢ • ${itemEmoji(item)} *${key}* — ${item.name}\n   🌸 ${amount(item.price).toLocaleString('pt-BR')} Pétalas • 🏁 nível ${amount(item.performance)}`);
      await ctx.reply(['╭━━⪩ 🚗 *LOJA DE VEÍCULOS* ⪨━━', '', ...rows, '', `Compre com *${ctx.config.prefix}comprar nome_do_carro*.`, '', '╰━━─「🎀」─━━'].join('\n'));
    }
  });

  registry.register({
    name: 'garagem', aliases: ['meuscarros', 'veiculos'], category: 'economia', groupOnly: true,
    description: 'Mostra seus carros e o veículo em uso.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const account = ensureContextAccount(economy, ctx);
      const rows = Object.entries(account.inventory)
        .filter(([key, count]) => amount(count) > 0 && isVehicle(economy.shop[key]))
        .map(([key, count]) => {
          const item = economy.shop[key];
          return `▢ • ${itemEmoji(item)} *${key}* — ${item.name}${account.activeVehicle === key ? ' • *EM USO*' : ''}${amount(count) > 1 ? ` x${amount(count)}` : ''}`;
        });
      await ctx.reply(['╭━━⪩ 🚘 *SUA GARAGEM* ⪨━━', '', ...(rows.length ? rows : ['▢ • Você ainda não possui veículos.']), '', `Use *${ctx.config.prefix}equiparcar nome*.`, '', '╰━━─「🎀」─━━'].join('\n'));
    }
  });

  registry.register({
    name: 'equiparcar', aliases: ['usarcarro', 'selecionarcarro'], category: 'economia', groupOnly: true, usage: '<carro>',
    description: 'Seleciona o veículo usado nas corridas.',
    execute: async (ctx) => {
      const itemKey = String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR');
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const item = economy.shop[itemKey];
        const account = ensureContextAccount(economy, ctx);
        if (!item || !isVehicle(item)) return { missing: true };
        if (amount(account.inventory[itemKey]) < 1) return { notOwned: true, item };
        account.activeVehicle = itemKey;
        return { item };
      });
      if (result.missing) throw new Error(`Veículo inexistente. Use ${ctx.config.prefix}lojacarros.`);
      if (result.notOwned) throw new Error(`Você ainda não comprou ${result.item.name}.`);
      await ctx.reply(`🚘 Agora você está usando *${itemEmoji(result.item)} ${result.item.name}*.`);
    }
  });

  registry.register({
    name: 'corrida', aliases: ['correr', 'racha'], category: 'economia', groupOnly: true,
    description: 'Corre com seu veículo e pode ganhar Pétalas a cada 15 minutos.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.corrida);
        if (wait) return { wait };
        const ownedVehicles = Object.keys(account.inventory).filter((key) => amount(account.inventory[key]) > 0 && isVehicle(economy.shop[key]));
        const vehicleKey = ownedVehicles.includes(account.activeVehicle) ? account.activeVehicle : ownedVehicles[0];
        if (!vehicleKey) return { noVehicle: true };
        const item = economy.shop[vehicleKey];
        account.activeVehicle = vehicleKey;
        account.cooldowns.corrida = Date.now() + 15 * 60_000;
        const performance = Math.max(1, amount(item.performance));
        const won = Math.random() < Math.min(0.82, 0.42 + performance * 0.045);
        const requested = won ? 35 + performance * 12 + Math.floor(Math.random() * 46) : 5 + Math.floor(Math.random() * 16);
        const earned = mint(economy, account, requested);
        return { item, won, earned };
      });
      if (result.wait) throw new Error(`A próxima corrida estará disponível em ${result.wait}.`);
      if (result.noVehicle) throw new Error(`Você precisa comprar um veículo em ${ctx.config.prefix}lojacarros.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(result.won
        ? `🏁 Você venceu com *${itemEmoji(result.item)} ${result.item.name}* e recebeu *${result.earned} ${CURRENCY}*!`
        : `🎀 Você terminou a corrida com *${itemEmoji(result.item)} ${result.item.name}* e recebeu *${result.earned} ${CURRENCY}* de participação.`);
    }
  });

  registry.register({
    name: 'vender', aliases: ['sell'], category: 'economia', groupOnly: true, usage: '<item> [quantidade]',
    description: 'Vende itens por 60% do preço original.',
    execute: async (ctx) => {
      const itemKey = String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR');
      const requested = Math.max(1, Math.min(20, amount(ctx.args?.[1] || 1)));
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const item = economy.shop[itemKey];
        const account = ensureContextAccount(economy, ctx);
        const owned = amount(account.inventory[itemKey]);
        if (!item) return { missing: true };
        if (!owned) return { notOwned: true, item };
        const quantity = Math.min(owned, item.unique ? 1 : requested);
        const requestedRefund = resaleValue(item, quantity);
        const refunded = mint(economy, account, requestedRefund);
        if (!refunded) return { capped: true };
        account.inventory[itemKey] = owned - quantity;
        if (account.activeVehicle === itemKey && account.inventory[itemKey] < 1) account.activeVehicle = '';
        return { item, quantity, refunded };
      });
      if (result.missing) throw new Error(`Item inexistente. Use ${ctx.config.prefix}loja.`);
      if (result.notOwned) throw new Error(`Você não possui ${result.item.name}.`);
      if (result.capped) throw new Error('O limite econômico do grupo impede esta venda agora.');
      await ctx.reply(`🎀 Você vendeu *${result.quantity}x ${itemEmoji(result.item)} ${result.item.name}* por *${result.refunded.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'extrato', aliases: ['historicoeco', 'statseco'], category: 'economia', groupOnly: true,
    description: 'Mostra seus ganhos, gastos e patrimônio.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const account = ensureContextAccount(economy, ctx);
      const items = Object.values(account.inventory).reduce((sum, value) => sum + amount(value), 0);
      await ctx.reply([
        '╭━━⪩ 📒 *EXTRATO DE PÉTALAS* ⪨━━', '',
        `▢ • 🌸 Carteira: *${amount(account.wallet).toLocaleString('pt-BR')}*`,
        `▢ • 🏦 Banco: *${amount(account.bank).toLocaleString('pt-BR')}*`,
        `▢ • 💗 Ganhos acumulados: *${amount(account.earned).toLocaleString('pt-BR')}*`,
        `▢ • 🛍️ Gastos acumulados: *${amount(account.spent).toLocaleString('pt-BR')}*`,
        `▢ • 🎀 Itens guardados: *${items}*`, '',
        '╰━━─「🌸」─━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'lojavip', aliases: ['viploja', 'vipspetalas'], category: 'economia', groupOnly: true,
    description: 'Mostra a compra automática de VIP por Pétalas.',
    execute: async (ctx) => {
      await ctx.reply([
        '╭━━⪩ 💎 *VIP AUTOMÁTICO* ⪨━━', '',
        `▢ • 🎀 Duração: *${VIP_DAYS} dias*`,
        `▢ • 🌸 Preço: *${VIP_PRICE.toLocaleString('pt-BR')} ${CURRENCY}*`,
        `▢ • 💗 O pagamento usa carteira e banco.`, '',
        `Use *${ctx.config.prefix}comprarvip confirmar*.`, '',
        '╰━━─「🌸」─━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'comprarvip', aliases: ['vipcomprar', 'assinarvip'], category: 'economia', groupOnly: true,
    usage: 'confirmar', description: 'Compra 30 dias de VIP automaticamente por 200 mil Pétalas.',
    execute: async (ctx) => {
      if (String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR') !== 'confirmar') {
        throw new Error(`A compra custa ${VIP_PRICE.toLocaleString('pt-BR')} Pétalas. Use ${ctx.config.prefix}comprarvip confirmar.`);
      }
      let result;
      await ctx.store.update((state) => {
        state.global ||= {};
        state.groups[ctx.chat] ||= {};
        const economy = ensureEconomy(state.groups[ctx.chat]);
        const account = ensureContextAccount(economy, ctx);
        const charge = chargeBalance(economy, account, VIP_PRICE);
        if (!charge) {
          result = { insufficient: true, balance: total(account) };
          state.groups[ctx.chat].economyV5 = economy;
          return;
        }
        const contract = setVipContract(state.global, [ctx.senderAliases || [], ctx.sender], {
          days: VIP_DAYS,
          renew: true,
          addedBy: 'compra-automatica-petalas',
          displayName: ctx.pushName || ''
        });
        economy.circulation = Object.values(economy.users).reduce((sum, current) => sum + total(current), 0);
        state.groups[ctx.chat].economyV5 = economy;
        result = { contract, charge, balance: total(account) };
      });
      if (result.insufficient) {
        throw new Error(`Você possui ${result.balance.toLocaleString('pt-BR')} Pétalas e precisa de ${VIP_PRICE.toLocaleString('pt-BR')}.`);
      }
      await ctx.reply([
        '╭━━⪩ 💎 *VIP ATIVADO* ⪨━━', '',
        `▢ • 🌸 Pagamento: *${VIP_PRICE.toLocaleString('pt-BR')} ${CURRENCY}*`,
        `▢ • 🎀 Validade: *${formatVipExpiration(result.contract, ctx.config.timezone)}*`,
        `▢ • 💗 Saldo restante: *${result.balance.toLocaleString('pt-BR')} ${CURRENCY}*`, '',
        '╰━━─「🌸」─━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'ranking', aliases: ['top', 'toppetalas', 'topouro'], override: true,
    category: 'economia', groupOnly: true, description: 'Mostra o ranking de Pétalas deste grupo.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const rows = Object.entries(economy.users).map(([jid, account]) => ({ jid, value: total(account) }))
        .sort((a, b) => b.value - a.value).slice(0, 8);
      await ctx.send({
        text: `🏆 *RANKING ₱*\n\n${rows.map((row, index) => `${index + 1}. ${displayTag(row.jid)} — *₱${row.value.toLocaleString('pt-BR')}*`).join('\n') || 'Sem participantes.'}`,
        mentions: rows.map((row) => row.jid),
        sakuraWidth: 60
      });
    }
  });

  registry.register({
    name: 'limitepetalas', aliases: ['limiteeconomia'], category: 'dono', ownerOnly: true, groupOnly: true,
    usage: '<valor>', description: 'Define o limite de Pétalas em circulação neste grupo.',
    execute: async (ctx) => {
      const value = parseAmount(ctx.args, 1_000_000_000);
      if (value < 10_000) throw new Error('O limite mínimo é 10.000 Pétalas.');
      const result = await mutateGroupEconomy(ctx, (economy) => {
        if (value < economy.circulation) return { tooLow: true, circulation: economy.circulation };
        economy.maxSupply = value;
        return { value };
      });
      if (result.tooLow) throw new Error(`O limite não pode ser menor que a circulação atual de ${result.circulation} Pétalas.`);
      await ctx.reply(`📊 Limite econômico definido em *${value.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'addpetalas', aliases: ['darpétalas', 'darpetalas'], category: 'dono', ownerOnly: true, groupOnly: true,
    usage: '<@pessoa> <valor>', description: 'Adiciona Pétalas respeitando o limite do grupo.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      const value = parseAmount(ctx.args, 100_000_000);
      if (!target || !value) throw new Error('Marque uma pessoa e informe o valor.');
      const added = await mutateGroupEconomy(ctx, (economy) => mint(economy, ensureAccount(economy, target), value));
      if (!added) throw new Error('O limite econômico do grupo foi atingido.');
      await ctx.send({ text: `🌸 Foram adicionadas *${added} ${CURRENCY}* para ${displayTag(target)}.`, mentions: [target] });
    }
  });

  registry.register({
    name: 'delpetalas', aliases: ['tirarpetalas'], category: 'dono', ownerOnly: true, groupOnly: true,
    usage: '<@pessoa> <valor>', description: 'Remove Pétalas da carteira de uma pessoa.',
    execute: async (ctx) => {
      const target = getTargetJids(ctx)[0];
      const value = parseAmount(ctx.args, 100_000_000);
      if (!target || !value) throw new Error('Marque uma pessoa e informe o valor.');
      const removed = await mutateGroupEconomy(ctx, (economy) => burn(economy, ensureAccount(economy, target), value));
      await ctx.send({ text: `🫧 Foram removidas *${removed} ${CURRENCY}* de ${displayTag(target)}.`, mentions: [target] });
    }
  });

  registry.register({
    name: 'resetareconomia', aliases: ['reseteco'], category: 'dono', ownerOnly: true, groupOnly: true,
    usage: 'confirmar', description: 'Zera toda a economia deste grupo.',
    execute: async (ctx) => {
      if (String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR') !== 'confirmar') {
        throw new Error(`Use ${ctx.config.prefix}resetareconomia confirmar.`);
      }
      await ctx.store.updateGroup(ctx.chat, { economyV5: ensureEconomy({}) });
      await ctx.reply('🌸 A economia deste grupo foi reiniciada.');
    }
  });
}
