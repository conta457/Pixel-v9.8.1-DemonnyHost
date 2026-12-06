import pkg from '../../package.json' with { type: 'json' };
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { calculate } from '../lib/calculator.js';
import { digitsFromJid, displayTag } from '../lib/message.js';
import {
  sakuraText,
  PINK_EMOJIS,
  PINK_SIGILS,
  SAKURA_WEB_BODY_WIDTH,
  wrapSakuraLine
} from '../lib/sakura-style.js';
import { pick, requireText } from './helpers.js';
import { mediaRuntimeStatus } from '../lib/media.js';
import { buildClassicAudioMessage } from '../lib/classic-audio.js';
import { activeProcessCount } from '../lib/process.js';
import { linkIdentitiesInState, ownerDisplayJids } from '../lib/owner-identities.js';
import { registerUserInState, registeredUserCount } from '../lib/user-registration.js';
import { ensureEconomy, ensureContextAccount, total as economyTotal } from '../cogs/economy-v5.js';

const CATEGORY_DEFINITIONS = Object.freeze([
  { key: 'principal', icon: PINK_EMOJIS[0], title: 'Principal', description: 'Informações, utilidades e ajuda', categories: ['geral', 'configuração'] },
  { key: 'grupos', icon: PINK_EMOJIS[1], title: 'Grupos', description: 'Configurações e recursos coletivos', categories: ['grupo'] },
  { key: 'adm', icon: PINK_EMOJIS[2], title: 'Administração', description: 'Moderação, proteção e organização', categories: ['admin'] },
  { key: 'downloads', icon: PINK_EMOJIS[0], title: 'Downloads', description: 'Músicas, vídeos e outras mídias', categories: ['downloads'] },
  { key: 'ia', icon: PINK_EMOJIS[1], title: 'IA', description: 'Conversa, pesquisa e ferramentas inteligentes', categories: ['IA', 'ia'] },
  { key: 'economia', icon: PINK_EMOJIS[2], title: 'Economia', description: 'Pétalas, ouro, veículos e loja', categories: ['economia'] },
  { key: 'vip', icon: PINK_EMOJIS[0], title: 'Área VIP', description: 'Benefícios e comandos exclusivos', categories: ['vip'] },
  { key: 'quiz', icon: PINK_EMOJIS[1], title: 'Quizzes', description: 'Séries, filmes, futebol e mais', categories: ['quiz'] },
  { key: 'jogos', icon: PINK_EMOJIS[2], title: 'Jogos e brincadeiras', description: 'Diversão e interações no grupo', categories: ['diversão', 'games', 'jogos'] },
  { key: 'relacionamentos', icon: PINK_EMOJIS[0], title: 'Relacionamentos', description: 'Casais, afinidade e interações', categories: ['relacionamentos'] },
  { key: 'figurinhas', icon: PINK_EMOJIS[1], title: 'Figurinhas', description: 'BRAT, efeitos reais e conversão 512×512', categories: ['figurinhas', 'mídia'] },
  { key: 'audios', icon: PINK_EMOJIS[2], title: 'Áudios', description: 'Efeitos e áudios clássicos', categories: ['áudios'] },
  { key: 'dono', icon: PINK_EMOJIS[1], title: 'Painel do dono', description: 'Configuração, segurança e manutenção', categories: ['dono'] }
]);


function storeGlobalView(store) {
  try {
    if (typeof store?.getGlobal === 'function') return store.getGlobal() || {};
    return store?.snapshot?.().global || {};
  } catch {
    return {};
  }
}

function normalize(value) {
  const key = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
  if (['admin', 'admins', 'administracao'].includes(key)) return 'adm';
  if (['midia', 'sticker', 'stickers'].includes(key)) return 'figurinhas';
  if (key === 'audio') return 'audios';
  if (['quizzes', 'perguntas'].includes(key)) return 'quiz';
  if (['inteligencia artificial', 'inteligenciaartificial', 'ai'].includes(key)) return 'ia';
  return key || 'principal';
}

function visibleCategories(registry, isOwner = false) {
  const commands = registry.list().filter((command) => !command.hidden && (isOwner || !command.ownerOnly));
  const known = new Set(CATEGORY_DEFINITIONS.flatMap((item) => item.categories));
  const extras = [...new Set(commands.map((command) => command.category).filter((category) => category && !known.has(category)))]
    .sort((a, b) => a.localeCompare(b, 'pt-BR'))
    .map((category, index) => ({
      key: normalize(category),
      icon: PINK_EMOJIS[index % PINK_EMOJIS.length],
      title: category,
      description: 'Outros comandos',
      categories: [category]
    }));
  return [...CATEGORY_DEFINITIONS, ...extras].filter((section) =>
    commands.some((command) => section.categories.includes(command.category))
  );
}

function ownerJids(config, store) {
  return ownerDisplayJids(config, structuredClone(storeGlobalView(store)));
}

function formatUptime(totalSeconds = process.uptime()) {
  let seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const days = Math.floor(seconds / 86_400); seconds %= 86_400;
  const hours = Math.floor(seconds / 3_600); seconds %= 3_600;
  const minutes = Math.floor(seconds / 60); seconds %= 60;
  return [days ? `${days}d` : '', hours ? `${hours}h` : '', `${minutes}min`, `${seconds}s`].filter(Boolean).join(' ');
}

export function deviceDisplayName(device) {
  const value = String(device || '').trim().toLocaleLowerCase('pt-BR');
  if (/(?:ios|iphone|ipad)/i.test(value)) return 'iPhone';
  if (/android/i.test(value)) return 'Android';
  if (/(?:web|desktop|windows|mac|electron)/i.test(value)) return 'Web';
  return 'Desconhecido';
}

function pushWrappedWebLine(lines, value, index = 0, width = 40) {
  const sigil = PINK_SIGILS[Math.abs(Number(index) || 0) % PINK_SIGILS.length];
  for (const part of wrapSakuraLine(value, { width })) lines.push(`┃ ${sigil} ${part}`);
}

const MENU_ASSET_CACHE_TTL_MS = 4 * 60 * 60_000;
const menuAssetCache = new Map();

async function cachedAsset(candidates, { minimumSize = 1 } = {}) {
  const key = candidates.join('|');
  const cached = menuAssetCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  for (const file of candidates) {
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size < minimumSize) continue;
      const value = { file, buffer: await fs.readFile(file), size: stat.size, mtimeMs: stat.mtimeMs };
      menuAssetCache.set(key, { value, expiresAt: Date.now() + MENU_ASSET_CACHE_TTL_MS });
      return value;
    } catch {}
  }
  menuAssetCache.set(key, { value: null, expiresAt: Date.now() + 30_000 });
  return null;
}

async function menuImage(config) {
  const asset = await cachedAsset([
    path.join(config.assetsPath, 'menu.jpg'),
    path.join(config.assetsPath, 'menus', 'principal.jpg'),
    path.join(config.assetsPath, 'aiko.jpg'),
    path.join(config.assetsPath, 'sakura.jpg')
  ], { minimumSize: 128 });
  return asset?.buffer || null;
}

async function menuAudioFile(config) {
  const asset = await cachedAsset([
    path.join(config.assetsPath, 'audios-ready', 'menu.mp3'),
    path.join(config.assetsPath, 'audios', 'menu.mp3'),
    path.join(config.assetsPath, 'audios', 'menu.m4a'),
    path.join(config.assetsPath, 'audios-ready', 'audiomenu.mp3'),
    path.join(config.assetsPath, 'audios', 'audiomenu.m4a')
  ], { minimumSize: 128 });
  return asset?.file || null;
}

export function clearCoreMenuAssetCache() {
  const size = menuAssetCache.size;
  menuAssetCache.clear();
  return size;
}

function cachedTemplate(ctx, key, factory) {
  const revision = ctx.registry?.revision || 0;
  const cacheKey = `${ctx.config.version}:${ctx.config.prefix}:${revision}:${key}`;
  return ctx.services?.messageTemplates?.getOrCreate?.(cacheKey, factory) ?? factory();
}

function rentalButton(ctx) {
  return { text: `${PINK_EMOJIS[2]} Alugar`, id: `${ctx.config.prefix}alugarbot` };
}

function supportButton(ctx) {
  return { text: `${PINK_EMOJIS[0]} Suporte`, id: `${ctx.config.prefix}suporte` };
}

function suggestionCopyText(ctx) {
  return `${ctx.config.prefix}sugestao Escreva aqui uma sugestão de correção ou adição de comando para o ${ctx.config.name || 'Pixel'}: `;
}

function suggestionButton(ctx) {
  return { text: `${PINK_EMOJIS[1]} Sugestão`, copy: suggestionCopyText(ctx) };
}

function categoryRows(ctx) {
  return cachedTemplate(ctx, `category-rows-v8:${ctx.isOwner ? 'owner' : 'user'}`, () => visibleCategories(ctx.registry, ctx.isOwner).map((section) => ({
    header: 'CATEGORIAS',
    title: `${section.icon} ${section.title}`.slice(0, 24),
    description: String(section.description || 'Abrir esta categoria').slice(0, 72),
    id: `${ctx.config.prefix}m ${section.key}`
  })));
}

function categoryButtons(ctx) {
  return [{
    text: `${PINK_EMOJIS[0]} Categorias`,
    sections: [{ title: 'Escolha uma categoria', rows: categoryRows(ctx) }]
  }, supportButton(ctx), suggestionButton(ctx), rentalButton(ctx)];
}

function formatOwnerContact(jid) {
  const digits = digitsFromJid(jid);
  const brazil = digits.match(/^55(\d{2})(\d{4,5})(\d{4})$/u);
  if (brazil) return `@+55 ${brazil[1]} ${brazil[2]}-${brazil[3]}`;
  return digits ? `@+${digits}` : '@não configurado';
}

function currentPetalBalance(ctx) {
  try {
    if (!ctx?.chat || typeof ctx.store?.getGroup !== 'function') return 0;
    const group = ctx.store.getGroup(ctx.chat);
    if (!group || typeof group !== 'object') return 0;
    const economy = ensureEconomy(group);
    const account = ensureContextAccount(economy, ctx);
    return Math.max(0, economyTotal(account));
  } catch {
    return 0;
  }
}

function menuCaption(ctx, owners) {
  const ownerText = owners.length ? owners.map(formatOwnerContact).join(' • ') : '@não configurado';
  const publicCommands = ctx.registry.list().filter((command) => !command.hidden && !command.ownerOnly).length;
  const petals = currentPetalBalance(ctx).toLocaleString('pt-BR');
  return sakuraText([
    `*Nome:* ${ctx.config.name}`,
    `*Versão:* ${pkg.version}`,
    `*Prefixo:* ${ctx.config.prefix}`,
    `*Status:* online • ${publicCommands} comandos`,
    `*Pétalas:* ₱${petals}`,
    `*Donos:* ${ownerText}`,
    `*Registro:* ${ctx.config.prefix}rg`
  ].join('\n'), { title: '𝐂𝐄𝐍𝐓𝐑𝐀𝐋', width: 120 });
}

async function sendMainMenu(ctx) {
  const image = await menuImage(ctx.config);
  const owners = ownerJids(ctx.config, ctx.store);
  const caption = menuCaption(ctx, owners);
  const webDevice = deviceDisplayName(ctx.device) === 'Web';
  const content = {
    caption,
    footer: 'Central',
    ...(webDevice ? {} : { nativeFlow: categoryButtons(ctx) }),
    sakuraStyle: false,
    sakuraMenu: true,
    webFallbackTitle: 'Categorias disponíveis',
    skipCommandImage: true
  };
  if (image) content.image = image;
  else content.text = caption;

  const menuMessage = await ctx.send(content);
  // O áudio é opcional e não segura a resposta do menu. Em hardware pequeno,
  // preparar a nota de voz na mesma espera fazia o comando parecer travado.
  void (async () => {
    try {
      const voiceFile = await menuAudioFile(ctx.config);
      if (voiceFile) {
        const voiceNote = await buildClassicAudioMessage(voiceFile, ctx.logger);
        await ctx.send({ ...voiceNote, sakuraStyle: false, skipCommandImage: true });
      }
    } catch (error) {
      ctx.logger?.warn?.({ err: error }, 'Não foi possível enviar o áudio do menu como nota de voz');
    }
  })();
  return menuMessage;
}

async function sendCategorySelector(ctx) {
  return ctx.send({
    text: sakuraText('Escolha uma categoria abaixo.\nNo WhatsApp Web, toque ou copie o comando exibido.', { title: '𝐂𝐀𝐓𝐄𝐆𝐎𝐑𝐈𝐀𝐒' }),
    footer: 'Categorias',
    nativeFlow: categoryButtons(ctx),
    sakuraStyle: false,
    sakuraMenu: true,
    webFallbackTitle: 'Categorias disponíveis',
    skipCommandImage: true
  });
}

const LIST_CATEGORY_PAGE_SIZE = 8;
const LIST_COMMAND_PAGE_SIZE = 7;

function listVisibleCommands(ctx) {
  return ctx.registry.list().filter((command) =>
    !command.hidden
    && (ctx.isOwner || !command.ownerOnly)
    && (ctx.isOwner || ctx.isAdmin || !command.adminOnly)
    && (ctx.isOwner || ctx.isVip || !command.vipOnly)
    && (!ctx.isGroup || !command.privateOnly)
    && (ctx.isGroup || !command.groupOnly)
  );
}

export function listMenuRows(ctx, requested = '', page = 1) {
  const prefix = ctx.config.prefix || '?';
  const commands = listVisibleCommands(ctx);
  const requestedText = String(requested || '').trim();
  const requestedKey = requestedText ? normalize(requestedText) : '';
  const category = requestedText ? visibleCategories(ctx.registry, ctx.isOwner)
    .find((section) => section.key === requestedKey || normalize(section.title) === requestedKey) : null;
  const search = String(requested || '').toLocaleLowerCase('pt-BR').startsWith('buscar ')
    ? String(requested || '').slice(7).trim()
    : '';
  const favoriteMode = requestedKey === 'favoritos';
  const favorites = Array.isArray(ctx.store?.getUser?.(ctx.sender)?.menuFavorites)
    ? ctx.store.getUser(ctx.sender).menuFavorites : [];

  let selected = [];
  let title = 'Categorias';
  let pageSize = LIST_CATEGORY_PAGE_SIZE;

  if (category) {
    title = category.title;
    pageSize = LIST_COMMAND_PAGE_SIZE;
    selected = commands.filter((command) => category.categories.includes(command.category));
    if (!selected.length) throw new Error(`Categoria indisponível para você. Use ${prefix}lista.`);
  } else if (search) {
    title = `Busca: ${search.slice(0, 26)}`;
    pageSize = LIST_COMMAND_PAGE_SIZE;
    const query = search.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
    selected = commands.filter((command) =>
      [command.name, command.description, ...(command.aliases || [])]
        .some((value) => String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').includes(query)));
  } else if (favoriteMode) {
    title = 'Meus favoritos';
    pageSize = LIST_COMMAND_PAGE_SIZE;
    selected = favorites.map((name) => commands.find((command) => command.name === name)).filter(Boolean);
  } else if (requested && requestedKey !== 'pagina' && requestedKey !== 'principal') {
    throw new Error(`Categoria não encontrada. Use ${prefix}lista ou ${prefix}lista buscar música.`);
  } else {
    selected = visibleCategories(ctx.registry, ctx.isOwner)
      .filter((section) => commands.some((command) => section.categories.includes(command.category)));
  }

  const totalPages = Math.max(1, Math.ceil(selected.length / pageSize));
  const safePage = Math.min(totalPages, Math.max(1, Number.parseInt(page, 10) || 1));
  const current = selected.slice((safePage - 1) * pageSize, safePage * pageSize);
  const base = category || favoriteMode || search ? `${prefix}lista ${requested}` : `${prefix}lista pagina`;
  const rows = current.map((item) => {
    if (item.categories) return {
      title: `${item.icon} ${item.title}`.slice(0, 24),
      description: `${commands.filter((command) => item.categories.includes(command.category)).length} comandos • ${item.description}`.slice(0, 72),
      id: `${prefix}lista ${item.key}`
    };
    return {
      title: `${prefix}${item.name}`.slice(0, 24),
      description: String(item.description || 'Ver comando e instruções').slice(0, 72),
      id: `${prefix}aj ${item.name}`
    };
  });
  if (safePage < totalPages) rows.push({ title: '➡️ Próxima página', description: `Página ${safePage + 1} de ${totalPages}`, id: `${base} ${safePage + 1}` });
  if (safePage > 1) rows.push({ title: '⬅️ Página anterior', description: `Página ${safePage - 1} de ${totalPages}`, id: `${base} ${safePage - 1}` });
  if (category || search || favoriteMode) rows.push({ title: '🏠 Todas as categorias', description: 'Voltar à lista principal', id: `${prefix}lista` });
  else rows.push({ title: '⭐ Meus favoritos', description: 'Comandos salvos para você', id: `${prefix}lista favoritos` });

  return { title, rows, page: safePage, pages: totalPages, total: selected.length };
}

async function sendListMenu(ctx, requested = '', page = 1) {
  const view = listMenuRows(ctx, requested, page);
  const prefix = ctx.config.prefix || '?';
  const sampleLines = view.rows.filter((row) => !/página|voltar|favoritos/i.test(row.title))
    .slice(0, 7).map((row) => `• ${row.title}`);
  const text = [
    `💜 *${String(ctx.config.name || 'Pixel').trim().slice(0, 48).toLocaleUpperCase('pt-BR')} • CENTRAL INTERATIVA*`,
    `✨ ${view.title} • ${view.total} opções`,
    `📖 Página ${view.page}/${view.pages}  |  Prefixo: ${prefix}`,
    '',
    ...sampleLines,
    '',
    '👇 Toque em *Abrir lista* para escolher.',
    `📱 Se não aparecer, digite ${prefix}lista ${requested || 'adm'}`.trim(),
    `🔎 Pesquisar: ${prefix}lista buscar palavra`,
    `⭐ Salvar comando: ${prefix}favoritos add nome`
  ].join('\n');
  return ctx.send({
    text,
    footer: `${ctx.config.name || 'Pixel'} • menus rápidos`,
    nativeFlow: [
      { text: '📋 Abrir lista', sections: [{ title: view.title.slice(0, 30), rows: view.rows }] },
      supportButton(ctx),
      suggestionButton(ctx)
    ],
    sakuraStyle: false,
    sakuraMenu: true,
    webFallbackTitle: `${view.title} — comandos disponíveis`,
    skipCommandImage: true
  });
}

function compactCommandName(ctx, command) {
  return ctx.registry?.shortAliasFor?.(command) || command?.name || '';
}

function splitMenuRows(rows, sectionTitle, chunkSize = 20) {
  const size = Math.max(1, Number(chunkSize) || 20);
  const sections = [];
  for (let index = 0; index < rows.length; index += size) {
    const part = rows.slice(index, index + size);
    sections.push({
      title: rows.length > size
        ? `${sectionTitle} ${Math.floor(index / size) + 1}`
        : sectionTitle,
      rows: part
    });
  }
  return sections;
}

async function sendCategory(ctx, requested) {
  const parts = String(requested || '').trim().split(/\s+/).filter(Boolean);
  const key = normalize(parts[0]);
  const section = visibleCategories(ctx.registry, ctx.isOwner).find((item) => item.key === key || normalize(item.title) === key);
  if (!section) throw new Error(`Categoria não encontrada. Use ${ctx.config.prefix}menu.`);

  const allCommands = ctx.registry.list()
    .filter((command) => (
      !command.hidden
      && section.categories.includes(command.category)
      && (ctx.isOwner || !command.ownerOnly)
    ))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  const rows = allCommands.map((command) => {
    const compactName = compactCommandName(ctx, command);
    const fullName = compactName !== command.name ? `${ctx.config.prefix}${command.name} • ` : '';
    return {
      title: `${ctx.config.prefix}${compactName}`,
      description: `${fullName}${String(command.description || 'Comando do Pixel')}`.slice(0, 72),
      id: `${ctx.config.prefix}aj ${compactName}`
    };
  });
  rows.push({
    title: 'Voltar à central',
    description: 'Abrir o menu principal',
    id: `${ctx.config.prefix}menu`
  });

  const text = sakuraText([
    `*Categoria:* ${section.title}`,
    `*Comandos:* ${allCommands.length}`,
    section.description,
    'Os botões usam atalhos curtos. Toque em um deles para ver o nome completo e o modo de uso.'
  ].join('\n'), { title: '𝐋𝐈𝐒𝐓𝐀 𝐃𝐄 𝐂𝐎𝐌𝐀𝐍𝐃𝐎𝐒' });

  return ctx.send({
    text,
    footer: section.title,
    nativeFlow: [{
      text: `${PINK_EMOJIS[1]} Ver comandos`,
      sections: splitMenuRows(rows, section.title)
    }, supportButton(ctx), suggestionButton(ctx), rentalButton(ctx)],
    sakuraStyle: false,
    sakuraMenu: true,
    webFallbackTitle: `${section.title} — lista completa`,
    skipCommandImage: true
  });
}

function commandAccessLabel(command) {
  if (command.ownerOnly) return '[dono]';
  if (command.adminOnly || command.botAdminOnly) return '[admin]';
  if (command.vipOnly) return '[VIP]';
  return '[livre]';
}

export function buildWebMenu(ctx) {
  const device = deviceDisplayName(ctx.device);
  return cachedTemplate(ctx, `menu-web-v814:${ctx.isOwner ? 'owner' : 'user'}:${ctx.isRegistered ? 'registered' : 'guest'}:${device}`, () => {
    const commands = ctx.registry.list()
      .filter((command) => !command.hidden && (ctx.isOwner || !command.ownerOnly));
    const used = new Set();
    const lines = [
      sakuraText([
        `*Bot:* ${ctx.config.name}`,
        `*Versão:* ${pkg.version}`,
        `*Prefixo:* ${ctx.config.prefix}`,
        `*Device:* ${device}`,
        `*Comandos visíveis:* ${commands.length}`,
        `*Registro rápido:* ${ctx.isRegistered ? 'ativo' : `use ${ctx.config.prefix}rg`}`
      ].join('\n'), { title: '𝐌𝐄𝐍𝐔 𝐖𝐄𝐁' }),
      '',
      sakuraText([
        'No computador, use Ctrl+F para procurar um comando.',
        `Para detalhes, envie ${ctx.config.prefix}aj nome-do-comando.`,
        `Para suporte, envie ${ctx.config.prefix}suporte.`,
        `Para sugerir correções ou comandos, envie ${ctx.config.prefix}sugestao sua ideia.`
      ].join('\n'), { title: '𝐂𝐎𝐌𝐎 𝐔𝐒𝐀𝐑' }),
      '',
      sakuraText([
        '[livre] qualquer usuário',
        '[VIP] somente usuários VIP',
        '[admin] administradores do grupo',
        '[dono] somente donos'
      ].join('\n'), { title: '𝐋𝐄𝐆𝐄𝐍𝐃𝐀' })
    ];

    let sectionIndex = 0;
    for (const section of visibleCategories(ctx.registry, ctx.isOwner)) {
      const sectionCommands = commands
        .filter((command) => section.categories.includes(command.category) && !used.has(command.name))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      if (!sectionCommands.length) continue;

      lines.push('', sakuraText([
        `*Categoria:* ${section.title}`,
        `*Comandos:* ${sectionCommands.length}`,
        section.description
      ].join('\n'), { title: section.title.toUpperCase() }));

      for (const command of sectionCommands) {
        used.add(command.name);
        const usage = command.usage ? ` ${command.usage}` : '';
        const aliases = Array.isArray(command.aliases) && command.aliases.length
          ? ` Atalhos: ${command.aliases.slice(0, 4).map((alias) => `${ctx.config.prefix}${alias}`).join(', ')}.`
          : '';
        lines.push(`${commandAccessLabel(command)} ${ctx.config.prefix}${command.name}${usage}`);
        pushWrappedWebLine(
          lines,
          `${String(command.description || 'Comando do Pixel').trim()}${aliases}`,
          sectionIndex,
          SAKURA_WEB_BODY_WIDTH
        );
      }
      sectionIndex += 1;
    }

    const leftovers = commands
      .filter((command) => !used.has(command.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    if (leftovers.length) {
      lines.push('', sakuraText([
        `*Comandos:* ${leftovers.length}`,
        'Comandos sem uma categoria principal definida.'
      ].join('\n'), { title: '𝐎𝐔𝐓𝐑𝐎𝐒' }));
      for (const command of leftovers) {
        const usage = command.usage ? ` ${command.usage}` : '';
        lines.push(`${commandAccessLabel(command)} ${ctx.config.prefix}${command.name}${usage}`);
        pushWrappedWebLine(
          lines,
          String(command.description || 'Comando do Pixel').trim(),
          sectionIndex,
          SAKURA_WEB_BODY_WIDTH
        );
      }
    }

    lines.push('', sakuraText([
      `Use ${ctx.config.prefix}menu para voltar ao menu visual.`,
      `Use ${ctx.config.prefix}aj comando para ver exemplos e permissões.`
    ].join('\n'), { title: '𝐅𝐈𝐌 𝐃𝐀 𝐋𝐈𝐒𝐓𝐀' }));
    return lines.join('\n');
  });
}

function buildWebMenuSummary(ctx) {
  const commands = ctx.registry.list().filter((command) => !command.hidden && (ctx.isOwner || !command.ownerOnly));
  const sections = visibleCategories(ctx.registry, ctx.isOwner)
    .map((section) => ({
      title: section.title,
      count: commands.filter((command) => section.categories.includes(command.category)).length
    }))
    .filter((section) => section.count > 0);

  return [
    sakuraText([
      `*Comandos organizados:* ${commands.length}`,
      `*Prefixo:* ${ctx.config.prefix}`,
      `*Device:* ${deviceDisplayName(ctx.device)}`,
      `*Registro:* ${ctx.isRegistered ? 'ativo' : `envie ${ctx.config.prefix}rg`}`
    ].join('\n'), { title: '𝐌𝐄𝐍𝐔 𝐖𝐄𝐁' }),
    '',
    sakuraText(
      sections.map((section) => `${section.title}: ${section.count}`).join('\n'),
      { title: '𝐂𝐀𝐓𝐄𝐆𝐎𝐑𝐈𝐀𝐒' }
    ),
    '',
    sakuraText([
      'A lista completa foi enviada em arquivo de texto para manter o WhatsApp Web leve.',
      'Abra o arquivo e use Ctrl+F para localizar qualquer comando.',
      `Também é possível enviar ${ctx.config.prefix}aj comando.`
    ].join('\n'), { title: '𝐂𝐎𝐌𝐎 𝐔𝐒𝐀𝐑' })
  ].join('\n');
}

async function sendWebMenu(ctx) {
  const text = buildWebMenu(ctx);
  const fileName = `aiko-menuweb-${pkg.version}.txt`;

  if (Buffer.byteLength(text, 'utf8') > 12_000) {
    await ctx.send({ text: buildWebMenuSummary(ctx), rawText: true, skipCommandImage: true });
    return ctx.send({
      document: Buffer.from(text, 'utf8'),
      mimetype: 'text/plain; charset=utf-8',
      fileName,
      caption: sakuraText([
        'Lista completa, organizada por categoria.',
        'Abra o arquivo e use Ctrl+F para localizar qualquer comando.'
      ].join('\n'), { title: '𝐌𝐄𝐍𝐔 𝐖𝐄𝐁' }),
      sakuraStyle: false,
      skipCommandImage: true
    });
  }

  return ctx.send({ text, rawText: true, skipCommandImage: true });
}

function commandHelp(ctx, command) {
  const compactName = compactCommandName(ctx, command);
  return cachedTemplate(ctx, `help-v850:${command.name}:${compactName}`, () => {
    const permission = command.ownerOnly
      ? 'somente dono'
      : command.adminOnly
        ? 'administradores'
        : command.vipOnly
          ? 'usuários VIP'
          : 'todos';
    const otherAliases = (command.aliases || [])
      .filter((alias) => alias !== compactName)
      .map((alias) => `${ctx.config.prefix}${alias}`);
    return sakuraText([
      `*Comando rápido:* ${ctx.config.prefix}${compactName}`,
      compactName !== command.name ? `*Nome completo:* ${ctx.config.prefix}${command.name}` : '',
      `*Descrição:* ${command.description || 'Sem descrição.'}`,
      command.usage ? `*Uso:* ${ctx.config.prefix}${compactName} ${command.usage}` : '',
      `*Categoria:* ${command.category || 'geral'}`,
      `*Acesso:* ${permission}`,
      otherAliases.length ? `*Outros atalhos:* ${otherAliases.join(', ')}` : '',
      '',
      command.usage
        ? 'Copie o modelo, complete os dados e envie.'
        : 'Execute diretamente pelo botão ou envie o comando rápido mostrado.'
    ].filter(Boolean).join('\n'), { title: '𝐀𝐉𝐔𝐃𝐀' });
  });
}

async function sendCommandHelp(ctx, command) {
  const compactName = compactCommandName(ctx, command);
  const model = `${ctx.config.prefix}${compactName}${command.usage ? ` ${command.usage}` : ''}`;
  const nativeFlow = command.usage
    ? [{ text: `${PINK_EMOJIS[0]} Copiar modelo`, copy: model }]
    : [{ text: `${PINK_EMOJIS[1]} Executar`, id: `${ctx.config.prefix}${compactName}` }];
  nativeFlow.push({ text: '⭐ Favoritar', id: `${ctx.config.prefix}favoritos add ${command.name}` });
  nativeFlow.push({ text: `${PINK_EMOJIS[2]} Alugar`, id: `${ctx.config.prefix}alugarbot` });
  return ctx.send({
    text: commandHelp(ctx, command),
    footer: 'Ajuda',
    nativeFlow,
    sakuraMenu: true,
    sakuraStyle: false,
    webFallbackTitle: 'Ações disponíveis'
  });
}

async function sendRentalMenu(ctx) {
  const owners = ownerJids(ctx.config, ctx.store);
  const owner = owners.find((jid) => jid.endsWith('@s.whatsapp.net')) || owners[0] || '';
  const number = String(owner || '').split('@')[0].replace(/\D/g, '');
  const tag = owner ? displayTag(owner) : 'não configurado';
  const nativeFlow = [];
  if (number) {
    nativeFlow.push({ text: `${PINK_EMOJIS[0]} Falar com o dono`, url: `https://wa.me/${number}` });
    nativeFlow.push({ text: `${PINK_EMOJIS[1]} Copiar número`, copy: `+${number}` });
  }
  nativeFlow.push({ text: `${PINK_EMOJIS[2]} Voltar`, id: `${ctx.config.prefix}menu` });
  return ctx.send({
    text: sakuraText([
      `*Responsável:* ${tag}`,
      `*Número:* ${number ? `+${number}` : 'não configurado'}`,
      'Fale diretamente com o dono para consultar valores, ativação e duração do contrato.'
    ].join('\n'), { title: '𝐀𝐋𝐔𝐆𝐔𝐄 𝐀 𝐁𝐎𝐓' }),
    mentions: owner ? [owner] : [],
    nativeFlow,
    sakuraMenu: true,
    sakuraStyle: false,
    webFallbackTitle: 'Contato e navegação'
  });
}


async function sendSupportMenu(ctx) {
  const owners = ownerJids(ctx.config, ctx.store);
  const owner = owners.find((jid) => jid.endsWith('@s.whatsapp.net')) || owners[0] || '';
  const number = String(owner || '').split('@')[0].replace(/\D/g, '');
  const nativeFlow = [];
  if (number) {
    nativeFlow.push({ text: `${PINK_EMOJIS[0]} Abrir conversa`, url: `https://wa.me/${number}` });
    nativeFlow.push({ text: `${PINK_EMOJIS[1]} Copiar número`, copy: `+${number}` });
  }
  nativeFlow.push(suggestionButton(ctx));
  nativeFlow.push({ text: `${PINK_EMOJIS[2]} Voltar`, id: `${ctx.config.prefix}menu` });

  return ctx.send({
    text: sakuraText([
      `*Responsável:* ${owner ? displayTag(owner) : 'não configurado'}`,
      `*Contato:* ${number ? `+${number}` : 'não configurado'}`,
      '',
      'Use o suporte para relatar falhas de comandos, problemas de acesso ou dúvidas sobre o Pixel.',
      `Para sugerir uma correção ou um comando novo, use ${ctx.config.prefix}sugestao e escreva a ideia.`,
      'As sugestões são encaminhadas diretamente ao privado do dono.'
    ].join('\n'), { title: '𝐒𝐔𝐏𝐎𝐑𝐓𝐄' }),
    mentions: owner ? [owner] : [],
    nativeFlow,
    sakuraMenu: true,
    sakuraStyle: false,
    webFallbackTitle: 'Suporte e sugestões',
    skipCommandImage: true
  });
}

async function registerCurrentUser(ctx) {
  const displayName = String(ctx.message?.pushName || ctx.aiSenderName || displayTag(ctx.sender)).trim();
  let result = null;
  const mutateGlobal = (global) => {
    linkIdentitiesInState(global, ctx.senderAliases || [ctx.sender]);
    result = registerUserInState(global, ctx.senderAliases || [ctx.sender], {
      name: displayName,
      device: ctx.device,
      group: ctx.isGroup ? ctx.chat : ''
    });
  };
  if (typeof ctx.store.updateGlobalAtomic === 'function') {
    await ctx.store.updateGlobalAtomic(mutateGlobal, { immediate: true });
  } else {
    await ctx.store.update((state) => {
      state.global ||= {};
      mutateGlobal(state.global);
    });
  }

  const record = result.record;
  const total = registeredUserCount(storeGlobalView(ctx.store));
  return ctx.send({
    text: sakuraText([
      `*Nome:* ${record.name}`,
      `*Identidade:* ${displayTag(record.id)}`,
      `*Status:* ${result.created ? 'registro criado' : 'registro atualizado'}`,
      `*Device:* ${deviceDisplayName(ctx.device)}`,
      `*Perfis registrados:* ${total}`,
      '',
      'Seu nome e suas identidades do WhatsApp ficaram em cache persistente.',
      'Isso reduz buscas de participantes e gravações bloqueantes nos grupos.',
      '*O contrato do grupo não foi alterado.*'
    ].join('\n'), { title: '𝐑𝐄𝐆𝐈𝐒𝐓𝐑𝐎 𝐑𝐀́𝐏𝐈𝐃𝐎' }),
    mentions: record.id ? [record.id] : [],
    nativeFlow: [
      { text: `${PINK_EMOJIS[0]} Abrir menu`, id: `${ctx.config.prefix}menu` },
      supportButton(ctx),
      suggestionButton(ctx)
    ],
    sakuraMenu: true,
    sakuraStyle: false,
    webFallbackTitle: 'Registro concluído',
    skipCommandImage: true
  });
}

export function registerCore(registry, services = {}) {
  services.clearMenuAssetCache = clearCoreMenuAssetCache;
  registry.register({
    name: 'menu', aliases: ['m', 'ajuda', 'aj', 'help', 'comandos', 'menup', 'menuprincipal'],
    category: 'geral', description: 'Abre a central interativa por listas, com categorias e busca.', fastGroup: true,
    execute: async (ctx) => {
      const request = String(ctx.argText || '').trim();
      if (!request) return sendListMenu(ctx);
      if (['foto', 'imagem', 'classico'].includes(normalize(request))) return sendMainMenu(ctx);
      if (['lista', 'categorias'].includes(normalize(request))) return sendListMenu(ctx);
      const command = ctx.registry.resolve(request.split(/\s+/)[0]);
      if (['ajuda', 'aj', 'help'].includes(ctx.command) && command) return sendCommandHelp(ctx, command);
      return sendCategory(ctx, request);
    }
  });

  registry.register({
    name: 'lista', aliases: ['menulista', 'listabot', 'menuinterativo', 'painellista'], category: 'geral',
    description: 'Abre listas interativas por categoria, com páginas e pesquisa.', fastGroup: true,
    usage: '[categoria|buscar texto|pagina número]',
    execute: async (ctx) => {
      const parts = String(ctx.argText || '').trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return sendListMenu(ctx);
      if (['pagina', 'página'].includes(normalize(parts[0]))) return sendListMenu(ctx, 'pagina', parts[1] || 1);
      if (['buscar', 'pesquisar', 'busca'].includes(normalize(parts[0]))) {
        const rest = parts.slice(1);
        const last = rest.at(-1);
        const page = rest.length > 1 && /^\d+$/.test(last) ? rest.pop() : 1;
        const query = rest.join(' ').trim();
        if (!query) throw new Error(`Use ${ctx.config.prefix}lista buscar palavra.`);
        return sendListMenu(ctx, `buscar ${query}`, page);
      }
      return sendListMenu(ctx, parts[0], parts[1] || 1);
    }
  });

  registry.register({
    name: 'listabusca', aliases: ['buscarcomando'], category: 'geral', fastGroup: true,
    description: 'Explica como pesquisar qualquer comando nas listas.', usage: '[palavra]',
    execute: async (ctx) => {
      if (String(ctx.argText || '').trim()) return sendListMenu(ctx, `buscar ${ctx.argText.trim()}`);
      return ctx.reply(`🔎 *BUSCA DE COMANDOS*\nEnvie ${ctx.config.prefix}lista buscar música, ${ctx.config.prefix}lista buscar admin ou qualquer outra palavra.\nToque nas opções para ver a ajuda e favoritar.`);
    }
  });

  registry.register({
    name: 'favoritos', aliases: ['meuscomandos'], category: 'geral', fastGroup: true,
    description: 'Salva e abre seus comandos favoritos em uma lista pessoal.', usage: '[add|del] [nome]',
    execute: async (ctx) => {
      const action = normalize(ctx.args?.[0]);
      if (!['add', 'adicionar', 'del', 'remover'].includes(action)) return sendListMenu(ctx, 'favoritos');
      const rawName = String(ctx.args?.[1] || '').replace(/^[?!.#/]+/, '').toLocaleLowerCase('pt-BR');
      const command = ctx.registry.resolve(rawName);
      if (!command || !listVisibleCommands(ctx).includes(command)) {
        throw new Error('Comando inexistente ou sem permissão para o seu perfil.');
      }
      if (!ctx.sender || typeof ctx.store?.updateUser !== 'function') {
        throw new Error('Não consegui acessar seu cadastro de favoritos agora.');
      }
      const save = ['add', 'adicionar'].includes(action);
      await ctx.store.updateUser(ctx.sender, (current) => {
        const selected = new Set(Array.isArray(current.menuFavorites) ? current.menuFavorites : []);
        if (save && selected.size >= 20 && !selected.has(command.name)) {
          throw new Error('Você já salvou 20 favoritos. Remova algum para incluir outro.');
        }
        if (save) selected.add(command.name);
        else selected.delete(command.name);
        current.menuFavorites = [...selected];
        return current;
      });
      return ctx.reply(`⭐ ${ctx.config.prefix}${command.name} ${save ? 'adicionado aos' : 'removido dos'} favoritos! Use ${ctx.config.prefix}favoritos para abrir a lista.`);
    }
  });

  registry.register({
    name: 'menuvisual', aliases: ['menuimagem', 'menucapa'], category: 'geral', fastGroup: true,
    description: 'Mostra o menu clássico com imagem e áudio opcionais.', execute: sendMainMenu
  });

  registry.register({
    name: 'menuweb', aliases: ['webmenu', 'comandosweb', 'listacomandos'],
    category: 'geral', description: 'Envia uma lista pesquisável e organizada para o WhatsApp Web.', fastGroup: true,
    execute: sendWebMenu
  });

  registry.register({
    name: 'categorias', aliases: ['menucategorias', 'categoriasmenu'], category: 'geral', hidden: true,
    description: 'Abre o seletor de categorias.', fastGroup: true, execute: sendCategorySelector
  });

  registry.register({
    name: 'alugarbot', aliases: ['contratarbot', 'aluguelsakurajima'], category: 'geral',
    description: 'Mostra o contato do dono para alugar a bot.', fastGroup: true, execute: sendRentalMenu
  });

  registry.register({
    name: 'suporte', aliases: ['support', 'ajudasuporte'], category: 'geral',
    description: 'Abre o contato do dono e explica como relatar problemas.', fastGroup: true,
    execute: sendSupportMenu
  });

  registry.register({
    name: 'rg', aliases: ['registro', 'registrar'], category: 'geral',
    description: 'Cria ou atualiza seu registro rápido de usuário.', fastGroup: true,
    execute: registerCurrentUser
  });

  registry.register({
    name: 'ping', aliases: ['velocidade'], category: 'geral', description: 'Mede fila, processamento e confirmação do WhatsApp.', fastGroup: true,
    execute: async (ctx) => {
      const processMs = Math.max(0, performance.now() - Number(ctx.handlerStartedAt || performance.now()));
      const sendStartedAt = performance.now();
      const probe = await ctx.send({
        text: 'medindo...',
        sakuraStyle: false,
        skipCommandImage: true
      });
      const whatsappMs = Math.max(0, performance.now() - sendStartedAt);
      const health = ctx.services.healthMonitor?.status?.() || {};
      const queueMs = Math.max(0, Number(ctx.queueWaitMs || 0));
      const totalMs = queueMs + processMs + whatsappMs;
      const text = [
        'Pong',
        `Fila: ${queueMs.toFixed(1)} ms`,
        `Processamento: ${processMs.toFixed(1)} ms`,
        `Confirmação do WhatsApp: ${whatsappMs.toFixed(1)} ms`,
        `Event loop p95: ${Number(health.eventLoopP95Ms || 0).toFixed(1)} ms`,
        `Total observado: ${totalMs.toFixed(1)} ms`,
        `Uptime: ${formatUptime()}`
      ].join('\n');
      if (probe?.key) {
        await ctx.send({ text, edit: probe.key, sakuraStyle: false, skipCommandImage: true });
      } else {
        await ctx.send({ text, sakuraStyle: false, skipCommandImage: true });
      }
    }
  });

  registry.register({
    name: 'bot', aliases: ['status', 'infobot'], category: 'geral', description: 'Mostra o estado da bot.',
    execute: async (ctx) => {
      const memory = Math.round(process.memoryUsage().rss / 1024 / 1024);
      const media = mediaRuntimeStatus();
      await ctx.reply([
        `*Nome:* ${ctx.config.name}`,
        `*Versão:* ${pkg.version}`,
        `*Node:* ${process.version}`,
        `*Ativa há:* ${formatUptime()}`,
        `*Memória:* ${memory} MB`,
        `*Sistema:* ${os.platform()} ${os.arch()}`,
        `*Mídia:* ${media.active}/${media.concurrency} ativa(s), ${media.queued} na fila`,
        `*FFmpeg:* ${media.ffmpegThreads} thread(s) por tarefa`,
        `*Processos auxiliares:* ${activeProcessCount()}`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'dono', aliases: ['criador'], category: 'geral', description: 'Mostra o criador oficial e os donos autorizados.',
    execute: async (ctx) => {
      const owners = ownerJids(ctx.config, ctx.store);
      if (!owners.length) return ctx.reply(`Nenhum dono foi configurado. Use ${ctx.config.prefix}configurar.`);
      const creatorNumber = String(ctx.config.creator?.number || '').replace(/\D/g, '');
      const creatorJid = creatorNumber ? `${creatorNumber}@s.whatsapp.net` : '';
      const otherOwners = owners.filter((jid) => digitsFromJid(jid) !== creatorNumber);
      const lines = [
        ctx.config.creator?.name ? `👑 *Criador:* ${ctx.config.creator.name}` : '',
        creatorJid ? `📞 *Contato:* ${displayTag(creatorJid)}` : '',
        otherOwners.length ? `*Outros donos:*\n${otherOwners.map(displayTag).join('\n')}` : ''
      ].filter(Boolean);
      await ctx.send({
        text: sakuraText(lines.join('\n'), { title: '𝐂𝐑𝐈𝐀𝐃𝐎𝐑 𝐄 𝐃𝐎𝐍𝐎𝐒' }),
        mentions: [...new Set([...owners, creatorJid].filter(Boolean))],
        sakuraStyle: false
      });
    }
  });

  registry.register({ name: 'repetir', aliases: ['echo'], category: 'geral', usage: '<texto>', description: 'Repete uma mensagem.', execute: async (ctx) => ctx.reply(requireText(ctx)) });
  registry.register({ name: 'calcular', aliases: ['calc'], category: 'geral', usage: '<expressão>', description: 'Calculadora segura.', execute: async (ctx) => ctx.reply(`*Resultado:* ${calculate(requireText(ctx, 'Exemplo: !calcular (2+2)*3'))}`) });
  registry.register({ name: 'tagme', category: 'geral', description: 'Marca você na conversa.', execute: async (ctx) => ctx.send({ text: displayTag(ctx.sender), mentions: [ctx.sender] }) });
  registry.register({ name: 'sn', aliases: ['simounao'], category: 'diversão', usage: '<pergunta>', description: 'Responde sim ou não.', execute: async (ctx) => ctx.reply(pick(['Sim.', 'Não.', 'Talvez.', 'Com certeza.', 'Melhor não.'])) });
  registry.register({
    name: 'conselho', aliases: ['frases'], category: 'diversão', description: 'Envia uma frase curta.',
    execute: async (ctx) => ctx.reply(pick([
      'Nem toda resposta precisa ser imediata.', 'Faça simples primeiro; melhore depois.',
      'Quem respeita seus limites merece ficar.', 'Descansar também faz parte do progresso.',
      'Não confunda saudade com motivo para voltar.'
    ]))
  });
}
