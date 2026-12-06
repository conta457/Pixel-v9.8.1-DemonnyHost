import { displayTag } from '../lib/message.js';
import {
  amount,
  addEconomyProgress,
  cooldownText,
  ensureAccount,
  ensureContextAccount,
  economyUserId,
  ensureEconomy,
  mint,
  mutateGroupEconomy
} from './economy-v5.js';

const CURRENCY = 'Pétalas';
const BASE_MINING_COOLDOWN = 60 * 60_000;

const RECIPES = Object.freeze({
  picareta_pedra: {
    name: 'Picareta de Pedra',
    materials: { pedra: 15 },
    items: {}
  },
  picareta_ferro: {
    name: 'Picareta de Ferro',
    materials: { ferro: 8 },
    items: { picareta_pedra: 1 }
  },
  picareta_diamante: {
    name: 'Picareta de Diamante',
    materials: { diamante: 4 },
    items: { picareta_ferro: 1 }
  },
  mochila_mineira: {
    name: 'Mochila Mineira',
    materials: { pedra: 25, ferro: 10, carvao: 8 },
    items: {}
  },
  amuleto_petalas: {
    name: 'Amuleto de Pétalas',
    materials: { diamante: 5, cristal: 8 },
    items: {}
  },
  picareta_sakura: {
    name: 'Picareta Aiko',
    materials: { diamante: 10, cristal: 15 },
    items: { picareta_diamante: 1 }
  }
});

function activePetalEvent(economy, now = Date.now()) {
  const event = economy.petalEvent || {};
  const endsAt = Number(event.endsAt || 0);
  const multiplier = Number(event.multiplier || 1);
  if (endsAt <= now || multiplier <= 1) return null;
  return { ...event, multiplier, endsAt };
}

function rewardMint(economy, account, baseAmount, action = 'economia') {
  const event = activePetalEvent(economy);
  const eventMultiplier = event?.multiplier || 1;
  const equipmentMultiplier = amount(account.inventory?.amuleto_petalas) > 0 ? 1.1 : 1;
  const multiplier = Math.round(eventMultiplier * equipmentMultiplier * 100) / 100;
  const requested = Math.max(0, Math.floor(amount(baseAmount) * multiplier));
  const earned = mint(economy, account, requested);
  addEconomyProgress(account, action, { xp: Math.max(1, Math.floor(amount(baseAmount) / 20)) });
  return {
    earned,
    base: amount(baseAmount),
    multiplier,
    event,
    equipmentMultiplier
  };
}

function rewardSuffix(result) {
  return result.multiplier > 1 ? ` Evento ativo: *${result.multiplier}x*.` : '';
}

function itemName(economy, key) {
  return economy.shop?.[key]?.name || key;
}

function selectedPickaxe(economy, account) {
  const ordered = ['picareta_diamante', 'picareta_ferro', 'picareta_pedra'];
  if (account.activePickaxe && amount(account.inventory[account.activePickaxe]) > 0) {
    return { key: account.activePickaxe, item: economy.shop[account.activePickaxe] || {} };
  }
  const key = ordered.find((candidate) => amount(account.inventory[candidate]) > 0) || '';
  if (!key) return { key: '', item: {} };
  account.activePickaxe = key;
  return { key, item: economy.shop[key] || {} };
}

function randomMaterialDrops(tool = {}, account = {}) {
  const bonus = Math.max(0, amount(tool.materialBonus));
  const backpack = amount(account.inventory?.mochila_mineira) > 0 ? 2 : 0;
  const drops = {
    pedra: 1 + Math.floor(Math.random() * 3) + bonus + backpack,
    ferro: Math.random() < Math.min(0.88, 0.15 + bonus * 0.12 + backpack * 0.04) ? 1 + Math.floor((bonus + backpack) / 3) : 0,
    diamante: Math.random() < Math.min(0.32, 0.02 + bonus * 0.035 + backpack * 0.015) ? 1 : 0,
    carvao: Math.random() < Math.min(0.9, 0.35 + bonus * 0.08) ? 1 + Math.floor(Math.random() * 2) + backpack : 0,
    cristal: Math.random() < Math.min(0.22, 0.015 + bonus * 0.025) ? 1 : 0
  };
  return drops;
}

function addDrops(account, drops) {
  account.materials ||= {};
  for (const [key, value] of Object.entries(drops)) {
    account.materials[key] = amount(account.materials[key]) + amount(value);
  }
}

function formatDrops(drops) {
  const labels = { pedra: 'pedra', ferro: 'ferro', diamante: 'diamante', carvao: 'carvão', cristal: 'cristal' };
  return Object.entries(drops)
    .filter(([, value]) => amount(value) > 0)
    .map(([key, value]) => `${amount(value)} ${labels[key] || key}`)
    .join(', ');
}

function normalizeItemKey(value) {
  return String(value || '').trim().toLocaleLowerCase('pt-BR').replace(/\s+/g, '_');
}

function marketListings(economy) {
  economy.market ||= { nextId: 1, listings: {} };
  economy.market.listings ||= {};
  return economy.market.listings;
}

function sellerListingCount(economy, seller) {
  return Object.values(marketListings(economy)).filter((listing) => listing?.seller === seller).length;
}

function renderEvent(event) {
  if (!event) return 'nenhum evento ativo';
  const minutes = Math.max(1, Math.ceil((event.endsAt - Date.now()) / 60_000));
  return `${event.multiplier}x por mais ${minutes} minuto(s)`;
}

export default async function setup({ registry }) {
  registry.register({
    name: 'colher', aliases: ['colherpetalas', 'petalasrapidas', 'ganharpetalas', 'petalar'], override: true,
    category: 'economia', groupOnly: true, description: 'Colhe Pétalas a cada 2 minutos.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.colher);
        if (wait) return { wait };
        const reward = rewardMint(economy, account, 8 + Math.floor(Math.random() * 13), 'colher');
        account.cooldowns.colher = Date.now() + 2 * 60_000;
        return reward;
      });
      if (result.wait) throw new Error(`As cerejeiras florescem novamente em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`🌺 Você colheu *${result.earned} ${CURRENCY}*.${rewardSuffix(result)}`);
    }
  });

  registry.register({
    name: 'bico', aliases: ['bicos', 'freela', 'freelance'], override: true,
    category: 'economia', groupOnly: true, description: 'Faz um bico rápido a cada 10 minutos.',
    execute: async (ctx) => {
      const tasks = ['lavou uma vitrine', 'organizou flores', 'entregou um pacote', 'ajudou na cafeteria', 'editou uma foto'];
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.bico);
        if (wait) return { wait };
        const reward = rewardMint(economy, account, 25 + Math.floor(Math.random() * 41), 'bico');
        account.cooldowns.bico = Date.now() + 10 * 60_000;
        return { ...reward, task: tasks[Math.floor(Math.random() * tasks.length)] };
      });
      if (result.wait) throw new Error(`Você poderá fazer outro bico em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`🧹 Você ${result.task} e recebeu *${result.earned} ${CURRENCY}*.${rewardSuffix(result)}`);
    }
  });

  registry.register({
    name: 'trabalhar', aliases: ['trampar', 'work'], override: true,
    category: 'economia', groupOnly: true, description: 'Trabalha e recebe Pétalas a cada 45 minutos.',
    execute: async (ctx) => {
      const jobs = ['organizou uma biblioteca', 'cuidou de um jardim', 'programou um bot', 'entregou doces', 'editou figurinhas', 'ajudou numa cafeteria'];
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.trabalhar);
        if (wait) return { wait };
        const reward = rewardMint(economy, account, 90 + Math.floor(Math.random() * 151), 'trabalhar');
        account.cooldowns.trabalhar = Date.now() + 45 * 60_000;
        return { ...reward, job: jobs[Math.floor(Math.random() * jobs.length)] };
      });
      if (result.wait) throw new Error(`Você poderá trabalhar novamente em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`💼 Você ${result.job} e recebeu *${result.earned} ${CURRENCY}*.${rewardSuffix(result)}`);
    }
  });

  registry.register({
    name: 'diario', aliases: ['daily', 'presente'], override: true,
    category: 'economia', groupOnly: true, description: 'Recebe uma recompensa diária em Pétalas.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.diario);
        if (wait) return { wait };
        const reward = rewardMint(economy, account, 300 + Math.floor(Math.random() * 301), 'diario');
        account.cooldowns.diario = Date.now() + 86_400_000;
        return reward;
      });
      if (result.wait) throw new Error(`Sua próxima recompensa diária estará disponível em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`🎁 Você recebeu *${result.earned} ${CURRENCY}*.${rewardSuffix(result)}`);
    }
  });

  registry.register({
    name: 'minerar', aliases: ['mina'], override: true,
    category: 'economia', groupOnly: true, description: 'Minera Pétalas e materiais; picaretas reduzem a espera.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const pickaxe = selectedPickaxe(economy, account);
        const cooldownMs = Math.max(5 * 60_000, amount(pickaxe.item.miningCooldownMs) || BASE_MINING_COOLDOWN);
        const wait = cooldownText(account.cooldowns.minerar);
        if (wait) return { wait, cooldownMs };
        const bonus = amount(pickaxe.item.materialBonus);
        const reward = rewardMint(economy, account, 50 + bonus * 20 + Math.floor(Math.random() * 131), 'minerar');
        const drops = randomMaterialDrops(pickaxe.item, account);
        addDrops(account, drops);
        account.cooldowns.minerar = Date.now() + cooldownMs;
        return { ...reward, drops, pickaxe, cooldownMs };
      });
      if (result.wait) throw new Error(`Você poderá minerar novamente em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      const minutes = Math.round(result.cooldownMs / 60_000);
      await ctx.reply([
        `⛏️ Você encontrou *${result.earned} ${CURRENCY}*.${rewardSuffix(result)}`,
        `Materiais: *${formatDrops(result.drops)}*`,
        `Picareta: *${result.pickaxe.key ? itemName(ensureEconomy(ctx.store.getGroup(ctx.chat)), result.pickaxe.key) : 'mãos'}*`,
        `Próxima mineração: *${minutes} minutos*`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'corrida', aliases: ['correr', 'racha'], override: true,
    category: 'economia', groupOnly: true, description: 'Corre com seu veículo e recebe Pétalas.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const wait = cooldownText(account.cooldowns.corrida);
        if (wait) return { wait };
        const vehicles = Object.keys(account.inventory).filter((key) => amount(account.inventory[key]) > 0 && economy.shop[key]?.kind === 'veiculo');
        const vehicleKey = vehicles.includes(account.activeVehicle) ? account.activeVehicle : vehicles[0];
        if (!vehicleKey) return { noVehicle: true };
        const item = economy.shop[vehicleKey];
        account.activeVehicle = vehicleKey;
        account.cooldowns.corrida = Date.now() + 15 * 60_000;
        const performance = Math.max(1, amount(item.performance));
        const won = Math.random() < Math.min(0.82, 0.42 + performance * 0.045);
        const base = won ? 35 + performance * 12 + Math.floor(Math.random() * 46) : 5 + Math.floor(Math.random() * 16);
        return { ...rewardMint(economy, account, base), item, won };
      });
      if (result.wait) throw new Error(`A próxima corrida estará disponível em ${result.wait}.`);
      if (result.noVehicle) throw new Error(`Você precisa comprar um veículo em ${ctx.config.prefix}lojacarros.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      await ctx.reply(`${result.won ? '🏁 Você venceu' : '🎀 Você terminou'} com *${result.item.name}* e recebeu *${result.earned} ${CURRENCY}*.${rewardSuffix(result)}`);
    }
  });

  registry.register({
    name: 'craft', aliases: ['criaritem', 'fabricar', 'receitas'],
    category: 'economia', groupOnly: true, usage: '[picareta_pedra|picareta_ferro|picareta_diamante]',
    description: 'Mostra receitas ou fabrica uma picareta.',
    execute: async (ctx) => {
      const key = normalizeItemKey(ctx.args?.[0]);
      if (!key) {
        const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
        const rows = Object.entries(RECIPES).map(([recipeKey, recipe]) => {
          const needs = [
            ...Object.entries(recipe.materials).map(([name, count]) => `${count} ${name}`),
            ...Object.entries(recipe.items).map(([name, count]) => `${count} ${itemName(economy, name)}`)
          ].join(' + ');
          return `▢ • *${recipeKey}* — ${needs}`;
        });
        await ctx.reply(['╭━━⪩ 🌸 *CRAFT* ⪨━━', '', ...rows, '', `Use *${ctx.config.prefix}craft receita*.`, '', '╰━━⪩ 🎀 ⪨━━'].join('\n'));
        return;
      }
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const recipe = RECIPES[key];
        if (!recipe) return { missing: true };
        const account = ensureContextAccount(economy, ctx);
        if (amount(account.inventory[key]) > 0) return { owned: true, recipe };
        for (const [material, count] of Object.entries(recipe.materials)) {
          if (amount(account.materials[material]) < count) return { lacking: `${count} ${material}` };
        }
        for (const [itemKey, count] of Object.entries(recipe.items)) {
          if (amount(account.inventory[itemKey]) < count) return { lacking: `${count} ${itemName(economy, itemKey)}` };
        }
        for (const [material, count] of Object.entries(recipe.materials)) account.materials[material] -= count;
        for (const [itemKey, count] of Object.entries(recipe.items)) account.inventory[itemKey] -= count;
        account.inventory[key] = amount(account.inventory[key]) + 1;
        if ((economy.shop[key] || {}).kind === 'ferramenta') account.activePickaxe = key;
        addEconomyProgress(account, 'craft', { xp: 35 });
        return { recipe, item: economy.shop[key] || { name: recipe.name } };
      }, { immediate: true });
      if (result.missing) throw new Error(`Receita inexistente. Use ${ctx.config.prefix}craft.`);
      if (result.owned) throw new Error(`Você já possui ${result.recipe.name}.`);
      if (result.lacking) throw new Error(`Falta ${result.lacking}.`);
      await ctx.reply(`🧰 Você fabricou *${result.item.name}* e ela foi equipada.`);
    }
  });

  registry.register({
    name: 'equiparpicareta', aliases: ['usarpicareta', 'picareta'],
    category: 'economia', groupOnly: true, usage: '<nome>', description: 'Seleciona a picareta usada na mineração.',
    execute: async (ctx) => {
      const key = normalizeItemKey(ctx.args?.[0]);
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const item = economy.shop[key];
        if (!item || item.kind !== 'ferramenta') return { missing: true };
        if (amount(account.inventory[key]) < 1) return { notOwned: true, item };
        account.activePickaxe = key;
        return { item };
      });
      if (result.missing) throw new Error(`Picareta inexistente. Use ${ctx.config.prefix}craft.`);
      if (result.notOwned) throw new Error(`Você não possui ${result.item.name}.`);
      await ctx.reply(`⛏️ Você equipou *${result.item.name}*.`);
    }
  });

  registry.register({
    name: 'venderitem', aliases: ['anunciaritem', 'vendermercado'],
    category: 'economia', groupOnly: true, usage: '<item> <preço> [quantidade]',
    description: 'Anuncia um item para outras pessoas comprarem.',
    execute: async (ctx) => {
      const key = normalizeItemKey(ctx.args?.[0]);
      const price = amount(ctx.args?.[1]);
      const requestedQuantity = Math.max(1, Math.min(20, amount(ctx.args?.[2] || 1)));
      if (!key || !price) throw new Error(`Use ${ctx.config.prefix}venderitem item preço [quantidade].`);
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const seller = ensureContextAccount(economy, ctx);
        const sellerId = economyUserId(ctx);
        const item = economy.shop[key];
        if (!item) return { missing: true };
        if (sellerListingCount(economy, sellerId) >= 5) return { limit: true };
        const owned = amount(seller.inventory[key]);
        if (!owned) return { notOwned: true, item };
        const quantity = Math.min(owned, item.unique ? 1 : requestedQuantity);
        seller.inventory[key] = owned - quantity;
        if (seller.activeVehicle === key && seller.inventory[key] < 1) seller.activeVehicle = '';
        if (seller.activePickaxe === key && seller.inventory[key] < 1) seller.activePickaxe = '';
        const id = String(economy.market.nextId++);
        marketListings(economy)[id] = {
          id, seller: sellerId, itemKey: key, quantity, price,
          createdAt: new Date().toISOString()
        };
        return { id, item, quantity, price };
      }, { immediate: true });
      if (result.missing) throw new Error(`Item inexistente. Use ${ctx.config.prefix}inventario.`);
      if (result.limit) throw new Error('Você já possui 5 anúncios ativos.');
      if (result.notOwned) throw new Error(`Você não possui ${result.item.name}.`);
      await ctx.reply(`🏷️ Anúncio *#${result.id}*: ${result.quantity}x *${result.item.name}* por *${result.price.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'mercado', aliases: ['market', 'feira'], category: 'economia', groupOnly: true,
    description: 'Mostra itens anunciados por outros usuários.',
    execute: async (ctx) => {
      const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
      const rows = Object.values(marketListings(economy))
        .sort((a, b) => Number(a.id) - Number(b.id))
        .slice(0, 50)
        .map((listing) => `▢ • *#${listing.id}* — ${listing.quantity}x ${itemName(economy, listing.itemKey)} — *${amount(listing.price).toLocaleString('pt-BR')} ${CURRENCY}* — ${displayTag(listing.seller)}`);
      await ctx.send({
        text: ['╭━━⪩ 🌸 *MERCADO* ⪨━━', '', ...(rows.length ? rows : ['▢ • Nenhum anúncio ativo.']), '', `Compre com *${ctx.config.prefix}compraritem número*.`, '', '╰━━⪩ 🎀 ⪨━━'].join('\n'),
        mentions: Object.values(marketListings(economy)).map((entry) => entry.seller)
      });
    }
  });

  registry.register({
    name: 'compraritem', aliases: ['comprarmercado'], category: 'economia', groupOnly: true,
    usage: '<número>', description: 'Compra um anúncio do mercado.',
    execute: async (ctx) => {
      const id = String(ctx.args?.[0] || '').replace(/\D/g, '');
      if (!id) throw new Error(`Use ${ctx.config.prefix}compraritem número.`);
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const listing = marketListings(economy)[id];
        if (!listing) return { missing: true };
        const buyerId = economyUserId(ctx);
        if (listing.seller === buyerId) return { own: true };
        const buyer = ensureAccount(economy, buyerId);
        const seller = ensureAccount(economy, listing.seller);
        const price = amount(listing.price);
        if (buyer.wallet < price) return { insufficient: true, price };
        buyer.wallet -= price;
        seller.wallet += price;
        buyer.inventory[listing.itemKey] = amount(buyer.inventory[listing.itemKey]) + amount(listing.quantity);
        addEconomyProgress(buyer, 'mercado', { xp: 15 });
        addEconomyProgress(seller, 'mercado', { xp: 10 });
        delete economy.market.listings[id];
        return { listing, item: economy.shop[listing.itemKey] || {}, price };
      }, { immediate: true });
      if (result.missing) throw new Error('Esse anúncio não existe mais.');
      if (result.own) throw new Error('Você não pode comprar seu próprio anúncio.');
      if (result.insufficient) throw new Error(`Você precisa de ${result.price.toLocaleString('pt-BR')} ${CURRENCY} na carteira.`);
      await ctx.reply(`🤝 Compra concluída: ${result.listing.quantity}x *${result.item.name || result.listing.itemKey}* por *${result.price.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  registry.register({
    name: 'cancelarvenda', aliases: ['removeranuncio'], category: 'economia', groupOnly: true,
    usage: '<número>', description: 'Cancela seu anúncio e devolve o item.',
    execute: async (ctx) => {
      const id = String(ctx.args?.[0] || '').replace(/\D/g, '');
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const listing = marketListings(economy)[id];
        if (!listing) return { missing: true };
        const userId = economyUserId(ctx);
        if (listing.seller !== userId && !ctx.isOwner) return { denied: true };
        const seller = ensureAccount(economy, listing.seller);
        seller.inventory[listing.itemKey] = amount(seller.inventory[listing.itemKey]) + amount(listing.quantity);
        delete economy.market.listings[id];
        return { listing, item: economy.shop[listing.itemKey] || {} };
      }, { immediate: true });
      if (result.missing) throw new Error('Anúncio inexistente.');
      if (result.denied) throw new Error('Esse anúncio pertence a outra pessoa.');
      await ctx.reply(`🎀 Anúncio #${id} cancelado. *${result.item.name || result.listing.itemKey}* voltou ao inventário.`);
    }
  });

  registry.register({
    name: 'eventopetalas', aliases: ['eventopetala', 'petalasevento', 'eventoeco'],
    category: 'administração', groupOnly: true, adminOnly: true,
    usage: '<multiplicador> <minutos>|off', description: 'Ativa um multiplicador temporário de recompensas.',
    execute: async (ctx) => {
      const action = String(ctx.args?.[0] || '').toLocaleLowerCase('pt-BR');
      if (!action) {
        const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
        await ctx.reply(`🌸 Evento de Pétalas: *${renderEvent(activePetalEvent(economy))}*.`);
        return;
      }
      if (['off', 'desligar', 'parar'].includes(action)) {
        await mutateGroupEconomy(ctx, (economy) => { economy.petalEvent = {}; }, { immediate: true });
        await ctx.reply('🎀 O evento de Pétalas foi encerrado.');
        return;
      }
      const multiplier = Number(String(ctx.args?.[0] || '').replace(',', '.'));
      const minutes = amount(ctx.args?.[1]);
      if (!Number.isFinite(multiplier) || multiplier < 1.1 || multiplier > 5 || minutes < 1 || minutes > 1_440) {
        throw new Error(`Use ${ctx.config.prefix}eventopetalas 2 30. Multiplicador: 1.1 a 5; duração: 1 a 1440 minutos.`);
      }
      const endsAt = Date.now() + minutes * 60_000;
      await mutateGroupEconomy(ctx, (economy) => {
        economy.petalEvent = {
          multiplier: Math.round(multiplier * 100) / 100,
          endsAt,
          startedAt: Date.now(),
          startedBy: ctx.sender
        };
      }, { immediate: true });
      await ctx.reply(`🌸 Evento ativado: *${multiplier}x* nas recompensas por *${minutes} minuto(s)*.`);
    }
  });
}

export { activePetalEvent, rewardMint, RECIPES };
