import {
  addEconomyProgress,
  amount,
  chargeBalance,
  cooldownText,
  ensureContextAccount,
  ensureEconomy,
  mint,
  mutateGroupEconomy,
  total
} from './economy-v5.js';
import { MATERIAL_CATALOG } from './economy-v830.js';

const CURRENCY = 'Pétalas';
const BASE_MINING_COOLDOWN = 60 * 60_000;

export const CRAFT_RECIPES_V860 = Object.freeze({
  picareta_pedra: {
    id: 1,
    name: 'Picareta de Pedra',
    emoji: '⛏️',
    materials: { pedra: 15 },
    items: {},
    description: 'Reduz a mineração para 45 minutos e aumenta a recompensa.'
  },
  picareta_ferro: {
    id: 2,
    name: 'Picareta de Ferro',
    emoji: '⛏️',
    materials: { ferro: 8 },
    items: { picareta_pedra: 1 },
    description: 'Reduz a mineração para 30 minutos e aumenta a recompensa.'
  },
  picareta_diamante: {
    id: 3,
    name: 'Picareta de Diamante',
    emoji: '💎',
    materials: { diamante: 4 },
    items: { picareta_ferro: 1 },
    description: 'Reduz a mineração para 15 minutos e aumenta bastante a recompensa.'
  },
  mochila_mineira: {
    id: 4,
    name: 'Mochila Mineira',
    emoji: '🎒',
    materials: { pedra: 25, ferro: 10, carvao: 8 },
    items: {},
    description: 'Concede bônus permanente nas recompensas de mineração.'
  },
  amuleto_petalas: {
    id: 5,
    name: 'Amuleto de Pétalas',
    emoji: '🪷',
    materials: { diamante: 5, cristal: 8 },
    items: {},
    description: 'Aumenta em 10% as recompensas econômicas.'
  },
  picareta_sakura: {
    id: 6,
    name: 'Picareta Aiko',
    emoji: '🌸',
    materials: { diamante: 10, cristal: 15 },
    items: { picareta_diamante: 1 },
    description: 'Reduz a mineração para 8 minutos e concede o maior bônus.'
  }
});

const RECIPE_ORDER = Object.entries(CRAFT_RECIPES_V860)
  .sort(([, left], [, right]) => left.id - right.id);
const MATERIAL_ORDER = Object.keys(MATERIAL_CATALOG);

function normalize(value = '') {
  return String(value || '')
    .trim()
    .toLocaleLowerCase('pt-BR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function resolveMaterial(value) {
  const normalized = normalize(value);
  const numeric = Number(normalized);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= MATERIAL_ORDER.length) {
    return MATERIAL_ORDER[numeric - 1];
  }
  const aliases = {
    carvao: 'carvao', carvão: 'carvao', coal: 'carvao',
    pedra: 'pedra', stone: 'pedra',
    ferro: 'ferro', iron: 'ferro',
    cristal: 'cristal', crystal: 'cristal',
    diamante: 'diamante', diamond: 'diamante'
  };
  return aliases[normalized] || (MATERIAL_CATALOG[normalized] ? normalized : '');
}

function resolveRecipe(value) {
  const normalized = normalize(value);
  const numeric = Number(normalized);
  if (Number.isInteger(numeric)) return RECIPE_ORDER.find(([, recipe]) => recipe.id === numeric)?.[0] || '';
  if (CRAFT_RECIPES_V860[normalized]) return normalized;
  const byName = RECIPE_ORDER.find(([, recipe]) => normalize(recipe.name) === normalized);
  return byName?.[0] || '';
}

function itemLabel(economy, key) {
  return economy.shop?.[key]?.name || CRAFT_RECIPES_V860[key]?.name || key;
}

function materialLabel(key, quantity = 1) {
  const item = MATERIAL_CATALOG[key];
  return `${item?.emoji || '◽'} ${quantity}x ${item?.name || key}`;
}

function recipeMissing(economy, account, recipe) {
  const materials = [];
  const items = [];
  let materialCost = 0;
  for (const [key, needed] of Object.entries(recipe.materials || {})) {
    const owned = amount(account.materials?.[key]);
    const missing = Math.max(0, amount(needed) - owned);
    if (missing) {
      materials.push({ key, needed: amount(needed), owned, missing });
      materialCost += missing * amount(MATERIAL_CATALOG[key]?.price);
    }
  }
  for (const [key, needed] of Object.entries(recipe.items || {})) {
    const owned = amount(account.inventory?.[key]);
    const missing = Math.max(0, amount(needed) - owned);
    if (missing) items.push({ key, needed: amount(needed), owned, missing, name: itemLabel(economy, key) });
  }
  return { materials, items, materialCost, ready: materials.length === 0 && items.length === 0 };
}

function recipeRequirements(economy, recipe) {
  return [
    ...Object.entries(recipe.materials || {}).map(([key, quantity]) => materialLabel(key, quantity)),
    ...Object.entries(recipe.items || {}).map(([key, quantity]) => `🧰 ${quantity}x ${itemLabel(economy, key)}`)
  ];
}

function snapshotAccount(ctx) {
  const economy = ensureEconomy(ctx.store.getGroup(ctx.chat));
  const account = ensureContextAccount(economy, ctx);
  return { economy, account };
}

function renderCraftList(ctx, economy, account) {
  const rows = [];
  for (const [key, recipe] of RECIPE_ORDER) {
    const missing = recipeMissing(economy, account, recipe);
    const owned = amount(account.inventory?.[key]) > 0;
    const state = owned ? 'já possui' : (missing.ready ? '🟢 pronto' : `🟡 falta ${missing.materials.length + missing.items.length}`);
    rows.push(`┃ *${recipe.id}.* ${recipe.emoji} *${recipe.name}* — ${state}`);
    rows.push(`┃    ${recipeRequirements(economy, recipe).join(' + ')}`);
    if (!owned && missing.materialCost > 0) rows.push(`┃    Kit restante: ${missing.materialCost.toLocaleString('pt-BR')} ${CURRENCY}`);
  }
  return [
    '╭━━⪩ 🧰 *CRAFT INTUITIVO* ⪨━━',
    '┃ Escolha pelo número ou pelo nome:',
    '┃',
    ...rows,
    '┃',
    `┃ 🔎 Ver receita: *${ctx.config.prefix}receita 2*`,
    `┃ 🛒 Comprar o que falta: *${ctx.config.prefix}kitcraft 2*`,
    `┃ 🧰 Fabricar: *${ctx.config.prefix}craft 2*`,
    `┃ 🎒 Materiais e preços: *${ctx.config.prefix}materiais*`,
    '╰━━⪩ 🎀 ⪨━━'
  ].join('\n');
}

function renderRecipe(ctx, key, economy, account) {
  const recipe = CRAFT_RECIPES_V860[key];
  const missing = recipeMissing(economy, account, recipe);
  const missingRows = [
    ...missing.materials.map((row) => `┃ ${materialLabel(row.key, row.missing)} faltando — você tem ${row.owned}/${row.needed}`),
    ...missing.items.map((row) => `┃ 🧰 ${row.missing}x ${row.name} faltando — você tem ${row.owned}/${row.needed}`)
  ];
  return [
    `╭━━⪩ ${recipe.emoji} *RECEITA ${recipe.id}* ⪨━━`,
    `┃ Item: *${recipe.name}*`,
    `┃ Efeito: ${recipe.description}`,
    '┃',
    '┃ *Necessário:*',
    ...recipeRequirements(economy, recipe).map((line) => `┃ ${line}`),
    '┃',
    ...(amount(account.inventory?.[key]) > 0
      ? ['┃ Você já possui este item.']
      : missing.ready
        ? [`┃ 🟢 Tudo pronto. Use *${ctx.config.prefix}craft ${recipe.id}*.`]
        : [
            '┃ 🟡 Ainda falta:',
            ...missingRows,
            ...(missing.materialCost ? [`┃ Custo dos materiais faltantes: *${missing.materialCost.toLocaleString('pt-BR')} ${CURRENCY}*`] : []),
            `┃ Compre automaticamente: *${ctx.config.prefix}kitcraft ${recipe.id}*`
          ]),
    '╰━━⪩ 🎀 ⪨━━'
  ].join('\n');
}

async function buyMaterial(ctx, rawKey = ctx.args?.[0], rawQuantity = ctx.args?.[1]) {
  const key = resolveMaterial(rawKey);
  const quantity = Math.max(1, Math.min(1_000, amount(rawQuantity || 1)));
  const material = MATERIAL_CATALOG[key];
  if (!material) throw new Error(`Material inexistente. Use ${ctx.config.prefix}materiais para ver a lista numerada.`);
  const result = await mutateGroupEconomy(ctx, (economy) => {
    const account = ensureContextAccount(economy, ctx);
    const cost = amount(material.price) * quantity;
    const charge = chargeBalance(economy, account, cost);
    if (!charge) return { insufficient: true, cost, balance: total(account) };
    account.materials[key] = amount(account.materials?.[key]) + quantity;
    addEconomyProgress(account, 'comprarmaterial', { xp: Math.max(1, Math.floor(quantity / 2)) });
    return { cost, quantity, balance: total(account), charge };
  }, { immediate: true });
  if (result.insufficient) {
    throw new Error(`Saldo insuficiente: custa ${result.cost.toLocaleString('pt-BR')} ${CURRENCY} e você possui ${result.balance.toLocaleString('pt-BR')}.`);
  }
  return { key, material, ...result };
}

async function buyRecipeKit(ctx, rawRecipe) {
  const key = resolveRecipe(rawRecipe);
  const recipe = CRAFT_RECIPES_V860[key];
  if (!recipe) throw new Error(`Receita inexistente. Use ${ctx.config.prefix}craft para ver a lista.`);
  const result = await mutateGroupEconomy(ctx, (economy) => {
    const account = ensureContextAccount(economy, ctx);
    if (amount(account.inventory?.[key]) > 0) return { owned: true, recipe };
    const missing = recipeMissing(economy, account, recipe);
    if (missing.items.length) return { missingItems: missing.items, recipe, missing };
    if (!missing.materials.length) return { nothing: true, recipe };
    const charge = chargeBalance(economy, account, missing.materialCost);
    if (!charge) return { insufficient: true, recipe, cost: missing.materialCost, balance: total(account) };
    for (const row of missing.materials) {
      account.materials[row.key] = amount(account.materials?.[row.key]) + row.missing;
    }
    addEconomyProgress(account, 'kitcraft', { xp: Math.max(1, missing.materials.length * 2) });
    return { recipe, cost: missing.materialCost, purchased: missing.materials, balance: total(account) };
  }, { immediate: true });
  if (result.owned) throw new Error(`Você já possui ${result.recipe.name}.`);
  if (result.missingItems) {
    const list = result.missingItems.map((row) => `${row.missing}x ${row.name}`).join(', ');
    throw new Error(`Antes do kit, fabrique o item necessário: ${list}.`);
  }
  if (result.nothing) return { ...result, cost: 0, purchased: [] };
  if (result.insufficient) throw new Error(`O kit custa ${result.cost.toLocaleString('pt-BR')} ${CURRENCY}; seu saldo é ${result.balance.toLocaleString('pt-BR')}.`);
  return result;
}

async function craftRecipe(ctx, rawRecipe) {
  const key = resolveRecipe(rawRecipe);
  const recipe = CRAFT_RECIPES_V860[key];
  if (!recipe) throw new Error(`Receita inexistente. Use ${ctx.config.prefix}craft para ver a lista numerada.`);
  const result = await mutateGroupEconomy(ctx, (economy) => {
    const account = ensureContextAccount(economy, ctx);
    if (amount(account.inventory?.[key]) > 0) return { owned: true, recipe };
    const missing = recipeMissing(economy, account, recipe);
    if (!missing.ready) return { missing, recipe };
    for (const [material, count] of Object.entries(recipe.materials || {})) account.materials[material] -= amount(count);
    for (const [itemKey, count] of Object.entries(recipe.items || {})) account.inventory[itemKey] -= amount(count);
    account.inventory[key] = amount(account.inventory?.[key]) + 1;
    if ((economy.shop?.[key] || {}).kind === 'ferramenta') account.activePickaxe = key;
    addEconomyProgress(account, 'craft', { xp: 35 });
    return { recipe, item: economy.shop?.[key] || recipe };
  }, { immediate: true });
  if (result.owned) throw new Error(`Você já possui ${result.recipe.name}.`);
  if (result.missing) {
    const materialText = result.missing.materials.map((row) => `${row.missing}x ${MATERIAL_CATALOG[row.key]?.name || row.key}`).join(', ');
    const itemText = result.missing.items.map((row) => `${row.missing}x ${row.name}`).join(', ');
    const missingText = [materialText, itemText].filter(Boolean).join(' e ');
    throw new Error(`Ainda falta ${missingText}. Use ${ctx.config.prefix}kitcraft ${recipe.id} para comprar os materiais faltantes.`);
  }
  return result;
}

function selectedPickaxe(economy, account) {
  const order = ['picareta_sakura', 'picareta_diamante', 'picareta_ferro', 'picareta_pedra'];
  const active = normalize(account.activePickaxe);
  const key = amount(account.inventory?.[active]) > 0 ? active : order.find((candidate) => amount(account.inventory?.[candidate]) > 0) || '';
  if (key) account.activePickaxe = key;
  return { key, item: economy.shop?.[key] || {} };
}

function miningMultiplier(account, pickaxe) {
  const explicit = Number(pickaxe.item?.miningRewardMultiplier || 0);
  const legacyBonus = amount(pickaxe.item?.materialBonus);
  const pickaxeMultiplier = explicit > 1 ? explicit : (1 + legacyBonus * 0.1);
  const backpackMultiplier = amount(account.inventory?.mochila_mineira) > 0 ? 1.15 : 1;
  return Math.max(1, pickaxeMultiplier * backpackMultiplier);
}

function materialShopText(ctx, account) {
  const rows = MATERIAL_ORDER.map((key, index) => {
    const item = MATERIAL_CATALOG[key];
    return `┃ *${index + 1}.* ${item.emoji} ${item.name} — ${item.price.toLocaleString('pt-BR')} ${CURRENCY} • estoque: ${amount(account.materials?.[key]).toLocaleString('pt-BR')}`;
  });
  return [
    '╭━━⪩ 🛒 *MATERIAIS DE CRAFT* ⪨━━',
    '┃ Materiais são comprados na loja; mineração não entrega materiais.',
    '┃',
    ...rows,
    '┃',
    `┃ Comprar pelo número: *${ctx.config.prefix}cmat 3 5*`,
    `┃ Comprar pelo nome: *${ctx.config.prefix}comprar ferro 5*`,
    `┃ Ver receitas: *${ctx.config.prefix}craft*`,
    `┃ Comprar um kit: *${ctx.config.prefix}kitcraft 2*`,
    '╰━━⪩ 🎀 ⪨━━'
  ].join('\n');
}

export default async function setup({ registry }) {
  const previousBuy = registry.resolve('comprar');
  const previousShop = registry.resolve('loja');

  registry.register({
    name: 'minerar', aliases: ['mina'], override: true,
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Minera apenas Pétalas. Materiais de craft são comprados na loja.',
    execute: async (ctx) => {
      const result = await mutateGroupEconomy(ctx, (economy) => {
        const account = ensureContextAccount(economy, ctx);
        const pickaxe = selectedPickaxe(economy, account);
        const cooldownMs = Math.max(5 * 60_000, amount(pickaxe.item?.miningCooldownMs) || BASE_MINING_COOLDOWN);
        const wait = cooldownText(account.cooldowns?.minerar);
        if (wait) return { wait };
        const multiplier = miningMultiplier(account, pickaxe);
        const base = 65 + Math.floor(Math.random() * 136);
        const earned = mint(economy, account, Math.floor(base * multiplier));
        addEconomyProgress(account, 'minerar', { xp: 8 });
        account.cooldowns.minerar = Date.now() + cooldownMs;
        return { earned, multiplier, cooldownMs, pickaxe };
      });
      if (result.wait) throw new Error(`Você poderá minerar novamente em ${result.wait}.`);
      if (!result.earned) throw new Error('O limite econômico deste grupo foi atingido.');
      const pickaxeName = result.pickaxe.key ? (result.pickaxe.item?.name || CRAFT_RECIPES_V860[result.pickaxe.key]?.name) : 'Mãos';
      await ctx.reply([
        '╭━━⪩ ⛏️ *MINERAÇÃO* ⪨━━',
        `┃ Você recebeu *${result.earned.toLocaleString('pt-BR')} ${CURRENCY}*.` ,
        `┃ Ferramenta: *${pickaxeName}*`,
        `┃ Bônus total: *${Math.round((result.multiplier - 1) * 100)}%*`,
        `┃ Próxima mineração: *${Math.round(result.cooldownMs / 60_000)} minutos*`,
        `┃ Materiais de craft: *${ctx.config.prefix}materiais*`,
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'materiais', aliases: ['material', 'lojademateriais', 'lojamateriais'], override: true,
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Mostra a lista numerada, preços e estoque de materiais compráveis.',
    execute: async (ctx) => {
      const { account } = snapshotAccount(ctx);
      await ctx.reply(materialShopText(ctx, account));
    }
  });

  registry.register({
    name: 'comprarmaterial', aliases: ['comprarmateriais', 'buymaterial', 'cmat', 'comprarmat'], override: true,
    category: 'economia', groupOnly: true, usage: '<número|material> [quantidade]',
    description: 'Compra materiais de craft pelo número ou nome.',
    execute: async (ctx) => {
      if (!ctx.args?.length) throw new Error(`Use ${ctx.config.prefix}materiais para ver a lista e depois ${ctx.config.prefix}cmat número quantidade.`);
      const result = await buyMaterial(ctx);
      await ctx.reply(`${result.material.emoji} Comprado: *${result.quantity}x ${result.material.name}* por *${result.cost.toLocaleString('pt-BR')} ${CURRENCY}*. Saldo: *${result.balance.toLocaleString('pt-BR')}*.`);
    }
  });

  registry.register({
    name: 'craft', aliases: ['criaritem', 'fabricar', 'receitas'], override: true,
    category: 'economia', groupOnly: true, usage: '[lista|número|nome|comprar número]',
    description: 'Lista receitas numeradas, compra kits e fabrica itens.',
    execute: async (ctx) => {
      const action = normalize(ctx.args?.[0]);
      const { economy, account } = snapshotAccount(ctx);
      if (!action || ['lista', 'menu', 'ajuda', 'help'].includes(action)) {
        await ctx.reply(renderCraftList(ctx, economy, account));
        return;
      }
      if (['ver', 'info', 'receita'].includes(action)) {
        const key = resolveRecipe(ctx.args?.[1]);
        if (!key) throw new Error(`Escolha uma receita de 1 a ${RECIPE_ORDER.length}.`);
        await ctx.reply(renderRecipe(ctx, key, economy, account));
        return;
      }
      if (['comprar', 'kit', 'materiais'].includes(action)) {
        const result = await buyRecipeKit(ctx, ctx.args?.[1]);
        if (!result.purchased?.length) {
          await ctx.reply(`Você já possui todos os materiais de *${result.recipe.name}*. Agora use *${ctx.config.prefix}craft ${result.recipe.id}*.`);
          return;
        }
        await ctx.reply([
          `🛒 Kit de *${result.recipe.name}* comprado por *${result.cost.toLocaleString('pt-BR')} ${CURRENCY}*.` ,
          `Materiais: ${result.purchased.map((row) => materialLabel(row.key, row.missing)).join(', ')}`,
          `Agora use *${ctx.config.prefix}craft ${result.recipe.id}*.`
        ].join('\n'));
        return;
      }
      const result = await craftRecipe(ctx, action);
      await ctx.reply(`${result.recipe.emoji} Você fabricou *${result.item.name || result.recipe.name}* com sucesso.${String(result.item.kind || '').includes('ferramenta') ? ' Ela foi equipada.' : ''}`);
    }
  });

  registry.register({
    name: 'receita', aliases: ['receitacraft', 'verreceita'],
    category: 'economia', groupOnly: true, usage: '<número|nome>',
    description: 'Mostra uma receita e exatamente o que ainda falta.',
    execute: async (ctx) => {
      const key = resolveRecipe(ctx.args?.[0]);
      if (!key) throw new Error(`Use ${ctx.config.prefix}receita 1 ou consulte ${ctx.config.prefix}craft.`);
      const { economy, account } = snapshotAccount(ctx);
      await ctx.reply(renderRecipe(ctx, key, economy, account));
    }
  });

  registry.register({
    name: 'kitcraft', aliases: ['comprarkit', 'kitdecrafter', 'kitreceita'],
    category: 'economia', groupOnly: true, usage: '<número|nome>',
    description: 'Compra automaticamente somente os materiais que faltam para uma receita.',
    execute: async (ctx) => {
      const result = await buyRecipeKit(ctx, ctx.args?.[0]);
      if (!result.purchased?.length) {
        await ctx.reply(`Você já possui os materiais de *${result.recipe.name}*. Use *${ctx.config.prefix}craft ${result.recipe.id}*.`);
        return;
      }
      await ctx.reply(`🛒 Kit comprado por *${result.cost.toLocaleString('pt-BR')} ${CURRENCY}*. Agora use *${ctx.config.prefix}craft ${result.recipe.id}*.`);
    }
  });

  if (previousBuy) registry.register({
    name: 'comprar', aliases: [...new Set([...(previousBuy.aliases || []), 'compras'])], override: true,
    category: previousBuy.category || 'economia', groupOnly: true,
    usage: '<item|material|número> [quantidade]',
    description: 'Compra itens antigos da loja ou materiais de craft.',
    execute: async (ctx) => {
      const materialKey = resolveMaterial(ctx.args?.[0]);
      if (!materialKey) return previousBuy.execute(ctx);
      const result = await buyMaterial(ctx, materialKey, ctx.args?.[1]);
      await ctx.reply(`${result.material.emoji} Comprado: *${result.quantity}x ${result.material.name}* por *${result.cost.toLocaleString('pt-BR')} ${CURRENCY}*.`);
    }
  });

  if (previousShop) registry.register({
    name: 'loja', aliases: [...new Set([...(previousShop.aliases || []), 'store'])], override: true,
    category: previousShop.category || 'economia', groupOnly: true,
    usage: '[materiais|categoria]',
    description: 'Mantém a loja antiga e abre a lista de materiais quando solicitado.',
    execute: async (ctx) => {
      const filter = normalize(ctx.args?.[0]);
      if (['material', 'materiais', 'craft', 'mineracao', 'mineração'].includes(filter)) {
        const { account } = snapshotAccount(ctx);
        return ctx.reply(materialShopText(ctx, account));
      }
      return previousShop.execute(ctx);
    }
  });

  registry.register({
    name: 'economia', aliases: ['econ', 'petalas'], override: true,
    category: 'economia', groupOnly: true, fastGroup: true,
    description: 'Menu intuitivo da economia, mantendo todos os comandos antigos.',
    execute: async (ctx) => {
      await ctx.reply([
        '╭━━⪩ 🌸 *ECONOMIA INTUITIVA* ⪨━━',
        '┃ *1. Ganhar Pétalas*',
        `┃ ${ctx.config.prefix}colher • ${ctx.config.prefix}bico • ${ctx.config.prefix}trabalhar • ${ctx.config.prefix}diario • ${ctx.config.prefix}minerar`,
        '┃',
        '┃ *2. Ver seu dinheiro*',
        `┃ ${ctx.config.prefix}saldo • ${ctx.config.prefix}extrato • ${ctx.config.prefix}patrimonio`,
        '┃',
        '┃ *3. Comprar e fabricar*',
        `┃ ${ctx.config.prefix}materiais • ${ctx.config.prefix}cmat • ${ctx.config.prefix}craft • ${ctx.config.prefix}kitcraft`,
        `┃ ${ctx.config.prefix}loja • ${ctx.config.prefix}comprar • ${ctx.config.prefix}inventario`,
        '┃',
        '┃ *4. Negociar e crescer*',
        `┃ ${ctx.config.prefix}mercado • ${ctx.config.prefix}venderitem • ${ctx.config.prefix}compraritem`,
        `┃ ${ctx.config.prefix}investir • ${ctx.config.prefix}empresas • ${ctx.config.prefix}missoes • ${ctx.config.prefix}ranking`,
        '┃',
        `┃ Comece por *${ctx.config.prefix}saldo*, depois *${ctx.config.prefix}materiais* e *${ctx.config.prefix}craft*.` ,
        '╰━━⪩ 🎀 ⪨━━'
      ].join('\n'));
    }
  });
}
