import fs from 'node:fs/promises';
import { getDevice } from '@itsliaaa/baileys';
import { parseCommand, getText, getQuotedMessage, getMentionedJids, getMessageType, getContextInfo, digitsFromJid, displayTag } from '../lib/message.js';
import { canonicalJid, getCommandMaintenance, isAdmin, isCommandBlocked, isOwnerIdentity, isVip, sameUser, uniqueIdentityJids } from '../lib/permissions.js';
import {
  ANIMATED_STICKER_LIMIT_SECONDS,
  assertMediaLimit,
  downloadMessageMedia,
  mediaInfo,
  normalizeImageForWhatsApp,
  toWebp
} from '../lib/media.js';
import { processAutoSticker } from '../lib/sticker-service.js';
import { TtlCache } from '../lib/cache.js';
import { BufferCache } from '../lib/buffer-cache.js';
import { buildClassicAudioMessage } from '../lib/classic-audio.js';
import { isSakuraAiText } from '../lib/sakura-ai.js';
import { sendSakuraText, sakuraTextCacheKey, updateSakuraPresence } from '../lib/sakura-send.js';
import { appendRecentQuestion, isEuNuncaAnswer } from '../lib/eu-nunca.js';
import { buildAfkNoticeText, buildAfkReturnText, findAfkRecord, removeAfkRecord } from '../lib/afk.js';
import {
  isCommandOnlyAudio,
  resolveAutomaticAudioTrigger as resolveClassicAudioTrigger,
  resolveContextSticker
} from '../lib/classic-reactions.js';
import {
  mapCuteReaction,
  sakuraText,
  normalizeSakuraLayout,
  styleOutgoingContent,
  PINK_SIGILS,
  sakuraWidthForDevice,
  SAKURA_WEB_BODY_WIDTH
} from '../lib/sakura-style.js';
import { canProcessGroupMessage } from '../services/contracts.js';
import { createAntiFloodGuard } from '../lib/group-protection.js';
import { createPrivateProtectionGuard } from '../lib/private-protection.js';
import { CustomStickerTriggerStore } from '../lib/custom-sticker-triggers.js';
import { isVipSubscriptionActive } from '../lib/vip-subscriptions.js';
import { ensurePrivateWelcomeMigration, hasPrivateWelcome, markPrivateWelcome } from '../lib/private-welcome.js';
import { appendPanelMessage } from '../lib/panel-journal.js';
import { linkIdentitiesInState } from '../lib/owner-identities.js';
import { shouldBlockLinkMessage } from '../lib/link-policy.js';
import { findRegisteredUser } from '../lib/user-registration.js';


function storeGlobalView(store) {
  try {
    if (typeof store?.getGlobal === 'function') return store.getGlobal() || {};
    return store?.snapshot?.().global || {};
  } catch {
    return {};
  }
}

export function resolveAutomaticAudioTrigger(value, audioMap, triggerIndex) {
  return resolveClassicAudioTrigger(value, audioMap, triggerIndex);
}

function commandReactionSettings(config) {
  const settings = config?.commands?.messageReactions || {};
  return {
    enabled: settings.enabled !== false,
    start: String(settings.start || '🌸').trim() || '🌸',
    success: String(settings.success || '🎀').trim() || '🎀',
    error: String(settings.error || '🩷').trim() || '🩷',
    denied: String(settings.denied || '🩷').trim() || '🩷'
  };
}

function inferCommandQueueType(command) {
  const explicit = String(command?.queueType || '').trim().toLocaleLowerCase('pt-BR');
  if (explicit) return explicit;
  const category = String(command?.category || '').toLocaleLowerCase('pt-BR');
  if (category === 'downloads') return 'downloads';
  if (category === 'figurinhas') return 'stickers';
  if (command?.heavy) return 'media';
  return '';
}

function queueLabel(type) {
  if (type === 'downloads') return 'downloads';
  if (type === 'stickers') return 'figurinhas';
  return 'tarefas de mídia';
}

function appendRentalButton(content, prefix) {
  if (!content || typeof content !== 'object') return content;
  const output = { ...content };
  const rentalId = `${prefix}alugarbot`;
  const hasRental = (values) => Array.isArray(values) && values.some((item) => item?.id === rentalId);
  const menuLike = output.sakuraMenu === true
    || (Array.isArray(output.buttons) && output.buttons.some((item) => Array.isArray(item?.sections)));

  if (menuLike && Array.isArray(output.buttons) && !hasRental(output.buttons)) {
    output.buttons = [...output.buttons, { text: `${PINK_SIGILS[2]} Alugar`, id: rentalId }];
  }
  if (output.sakuraMenu === true && Array.isArray(output.nativeFlow) && !hasRental(output.nativeFlow)) {
    output.nativeFlow = [...output.nativeFlow, { text: `${PINK_SIGILS[2]} Alugar`, id: rentalId }];
  }
  delete output.sakuraMenu;
  return output;
}



function interactiveButtonText(button = {}) {
  if (typeof button.text === 'string') return button.text;
  if (typeof button.buttonText === 'string') return button.buttonText;
  if (typeof button.buttonText?.displayText === 'string') return button.buttonText.displayText;
  return 'Abrir';
}

/**
 * O campo `buttons` do fork é serializado como ButtonsMessage legado, inclusive
 * quando contém single_select. Alguns clientes exibem “atualize o WhatsApp” ao
 * receber ou responder esse formato misto. Convertemos tudo para o formato
 * moderno InteractiveMessage.NativeFlowMessage antes do envio.
 */
export function convertLegacyButtonsToNativeFlow(content) {
  if (!content || typeof content !== 'object' || !Array.isArray(content.buttons)) return content;
  const output = { ...content };
  const actions = Array.isArray(output.nativeFlow) ? [...output.nativeFlow] : [];

  for (const button of output.buttons) {
    if (!button || typeof button !== 'object') continue;
    const text = interactiveButtonText(button);
    if (Array.isArray(button.sections)) actions.push({ text, sections: button.sections });
    else if (button.id || button.buttonId) actions.push({ text, id: button.id || button.buttonId });
    else if (button.copy || button.copyCode) actions.push({ text, copy: button.copy || button.copyCode });
    else if (button.url) actions.push({ text, url: button.url, useWebview: button.useWebview });
    else if (button.call || button.phoneNumber) actions.push({ text, call: button.call || button.phoneNumber });
    else if (button.name && button.paramsJson) actions.push({ name: button.name, paramsJson: button.paramsJson });
  }

  const seen = new Set();
  output.nativeFlow = actions.filter((action) => {
    const key = JSON.stringify([action.id || '', action.copy || '', action.url || '', action.call || '', action.name || '', action.sections || null]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  delete output.buttons;
  return output;
}

const INTERACTIVE_EMOJI_RE = /\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier})?)*/gu;

function cleanInteractiveLabel(value) {
  return String(value || '')
    .replace(INTERACTIVE_EMOJI_RE, '')
    .replace(/[\uFE0E\uFE0F]/gu, '')
    .replace(/[⃞⵿፝֟͡░]+/gu, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function isWebLikeDevice(device) {
  return /(?:web|desktop|windows|mac|electron)/i.test(String(device || ''));
}

/**
 * Padroniza botões, listas e quick replies para usar somente os três emojis
 * rosa do tema. IDs, URLs e textos copiados permanecem intactos.
 */
export function normalizeInteractiveTheme(content) {
  if (!content || typeof content !== 'object') return content;
  const output = { ...content };
  let index = 0;
  const nextLabel = (value) => {
    const clean = cleanInteractiveLabel(value) || 'Abrir';
    const label = `${PINK_SIGILS[index % PINK_SIGILS.length]} ${clean}`;
    index += 1;
    return label;
  };

  const themeSections = (sections) => (Array.isArray(sections) ? sections.map((section) => ({
    ...section,
    title: nextLabel(section.title || 'Opções').slice(0, 32),
    rows: Array.isArray(section.rows)
      ? section.rows.map((row) => {
          const fullTitle = cleanInteractiveLabel(row.title || row.id || 'Abrir') || 'Abrir';
          let description = cleanInteractiveLabel(row.description || '');
          // Os ornamentos PINK_SIGILS ocupam 9 unidades UTF-16. Ao adicioná-los
          // antes de uma linha limitada a 24 caracteres, comandos completos como
          // !statuscontrato apareciam como !statuscontrat. As opções da lista
          // ficam sem ornamento para reservar todo o limite ao nome real.
          if (fullTitle.length > 24 && !description.includes(fullTitle)) {
            description = `${fullTitle} — ${description}`.replace(/\s+—\s*$/, '');
          }
          const themed = {
            ...row,
            title: fullTitle.slice(0, 24),
            description: description.slice(0, 72)
          };
          // O WhatsApp renderiza `header` em cima de cada opção. Isso criava o
          // texto "COMANDOS" repetido e fora da identidade visual da Aiko.
          delete themed.header;
          return themed;
        })
      : []
  })) : []);

  if (Array.isArray(output.buttons)) {
    output.buttons = output.buttons.map((button) => {
      const themed = { ...button };
      if (themed.text || themed.buttonText) themed.text = nextLabel(interactiveButtonText(themed));
      if (Array.isArray(themed.sections)) themed.sections = themeSections(themed.sections);
      return themed;
    });
  }

  if (Array.isArray(output.nativeFlow)) {
    output.nativeFlow = output.nativeFlow.map((button) => {
      const themed = {
        ...button,
        text: nextLabel(button.text || 'Abrir')
      };
      if (Array.isArray(button.sections)) themed.sections = themeSections(button.sections);
      return themed;
    });
  }

  return output;
}

function collectInteractiveActions(content) {
  const actions = [];
  const add = (item = {}) => {
    const label = cleanInteractiveLabel(item.text || item.title || 'Abrir');
    const value = item.id || item.copy || item.url || '';
    const key = `${label}|${value}`;
    if (!actions.some((entry) => entry.key === key)) {
      actions.push({
        key,
        label,
        description: cleanInteractiveLabel(item.description || ''),
        id: item.id || '',
        copy: item.copy || '',
        url: item.url || ''
      });
    }
  };

  for (const button of content?.buttons || []) {
    if (Array.isArray(button?.sections)) {
      for (const section of button.sections) {
        for (const row of section?.rows || []) add(row);
      }
    } else {
      add(button);
    }
  }
  for (const button of content?.nativeFlow || []) add(button);
  return actions;
}

/**
 * O WhatsApp Web nem sempre renderiza listas e nativeFlow. Nesses casos a
 * mesma mensagem vira texto normal com os comandos/links, sem mostrar
 * “Não foi possível carregar a mensagem”.
 */
export function convertInteractiveForWeb(content) {
  if (!content || typeof content !== 'object') return content;
  const actions = collectInteractiveActions(content);
  if (!actions.length) {
    const plain = { ...content };
    delete plain.webFallbackTitle;
    return plain;
  }

  const output = { ...content };
  const base = String(output.caption || output.text || '').trim();
  const title = cleanInteractiveLabel(output.webFallbackTitle || 'Opções disponíveis');
  const lines = [base, '', title];

  actions.forEach((action, actionIndex) => {
    const emoji = PINK_SIGILS[actionIndex % PINK_SIGILS.length];
    lines.push(`${emoji} ${action.label}`);
    if (action.description) lines.push(action.description);
    if (action.id) lines.push(`Envie: ${action.id}`);
    else if (action.copy) lines.push(`Copie: ${action.copy}`);
    else if (action.url) lines.push(`Acesse: ${action.url}`);
  });

  const text = sakuraText(lines.join('\n'), { width: SAKURA_WEB_BODY_WIDTH });
  if (output.image || output.video || output.document) output.caption = text;
  else output.text = text;

  delete output.buttons;
  delete output.nativeFlow;
  delete output.footer;
  delete output.sakuraMenu;
  delete output.webFallbackTitle;
  return output;
}

async function reactSafely(sock, chat, key, emoji, logger) {
  if (!emoji || !key) return false;
  try {
    await withTimeout(
      sock.sendMessage(chat, { react: { text: mapCuteReaction(emoji), key } }),
      15_000,
      'O WhatsApp demorou para confirmar a reação.'
    );
    return true;
  } catch (error) {
    logger?.debug?.({ err: error, chat, emoji }, 'Não foi possível reagir à mensagem');
    return false;
  }
}


function editDistance(a, b) {
  const left = String(a || '').toLocaleLowerCase('pt-BR');
  const right = String(b || '').toLocaleLowerCase('pt-BR');
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const saved = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (left[i - 1] === right[j - 1] ? 0 : 1)
      );
      previous = saved;
    }
  }
  return row[right.length];
}

function commandSuggestions(registry, requested, limit = 3) {
  const query = String(requested || '').toLocaleLowerCase('pt-BR');
  if (!query) return [];
  return registry.list()
    .filter((command) => !command.hidden)
    .map((command) => {
      const names = [command.name, ...(command.aliases || [])];
      const score = Math.min(...names.map((name) => editDistance(query, name)));
      const starts = names.some((name) => name.startsWith(query) || query.startsWith(name));
      return { command, score: starts ? Math.max(0, score - 2) : score };
    })
    .filter((item) => item.score <= Math.max(3, Math.ceil(query.length * 0.55)))
    .sort((a, b) => a.score - b.score || a.command.name.localeCompare(b.command.name, 'pt-BR'))
    .slice(0, limit)
    .map((item) => item.command);
}

function commandMatchScore(command, requested) {
  const query = String(requested || '').toLocaleLowerCase('pt-BR');
  const names = [command?.name, ...(command?.aliases || [])].filter(Boolean);
  return names.length ? Math.min(...names.map((name) => editDistance(query, name))) : Number.POSITIVE_INFINITY;
}

function canAutoCorrectTo(command) {
  if (!command || command.ownerOnly || command.adminOnly || command.botAdminOnly) return false;
  return !/(?:ban|kick|remov|delete|del|reset|nuke|sair|leave|block|bloque|promov|rebaix|apagar|limpar|fechar|abrir|contrato)/i.test(command.name);
}

export function isStrictPrivateVip(store, aliases = []) {
  const candidates = uniqueIdentityJids(aliases).map(canonicalJid).filter(Boolean);
  if (!candidates.length) return false;

  const global = store?.snapshot?.().global || {};
  if (global.vipSubscriptionVersion || Object.keys(global.vipContracts || {}).length) {
    return isVipSubscriptionActive(global, candidates);
  }

  const savedJids = new Set(
    uniqueIdentityJids([global.vipJids || [], global.vips || []])
      .map(canonicalJid)
      .filter(Boolean)
  );
  const savedPhones = new Set(
    (global.vipPhones || [])
      .map((value) => String(value).replace(/\D/g, ''))
      .filter(Boolean)
  );

  return candidates.some((jid) => {
    if (savedJids.has(jid)) return true;
    if (!jid.endsWith('@s.whatsapp.net')) return false;
    const phone = digitsFromJid(jid);
    return Boolean(phone && savedPhones.has(phone));
  });
}

function privateWelcomeMessage(config, senderIsVip, { donationsEnabled = false } = {}) {
  const owners = (config.owners || []).map((value) => String(value).replace(/\D/g, '')).filter(Boolean);
  const mentions = owners.map((number) => `${number}@s.whatsapp.net`);
  const ownerName = String(config.ai?.ownerName || config.ownerName || 'Dono').trim() || 'Dono';
  const ownerLabel = owners.length
    ? `${ownerName} (${owners.map((number) => `@${number}`).join(' • ')})`
    : ownerName;
  return {
    text: normalizeSakuraLayout([
      '╭━━⪩ 🌸 *BEM-VINDO(A) AO PV* ⪨━━',
      '',
      `🌸 Eu sou *${config.name || 'Pixel'}*, um bot automático do WhatsApp.`,
      `🎀 Meu dono é: *${ownerLabel}*`,
      `💎 Seu acesso: *${senderIsVip ? 'VIP liberado' : 'sem VIP'}*`,
      '',
      '🫧 Os comandos no privado são exclusivos para usuários VIP.',
      '🍓 Sem VIP, os comandos não serão executados.',
      '',
      '✨ Comandos disponíveis após ativar o VIP:',
      `🌷 ${config.prefix}menu — ver categorias`,
      `🌸 ${config.prefix}pixel pergunta — conversar com a IA`,
      `🎀 ${config.prefix}buscar assunto — pesquisar`,
      `💎 ${config.prefix}s — criar figurinha`,
      `🫧 ${config.prefix}tiktok link — baixar vídeo`,
      ...(donationsEnabled && !senderIsVip ? [
        '',
        `💝 Doações estão ativas: use *${config.prefix}doar valor* para enviar uma solicitação ao dono.`,
        `🌷 Consulte o acumulado com *${config.prefix}doacaostatus*.`
      ] : []),
      '',
      `🩷 Para solicitar VIP, fale com *${ownerLabel}*.` ,
      '╰━━─「🎀」─━━'
    ].join('\n')),
    mentions
  };
}

function withTimeout(promise, timeoutMs, message) {
  let timer; const timeout = new Promise((_, reject) => { timer=setTimeout(()=>reject(new Error(message)),timeoutMs); timer.unref?.(); });
  return Promise.race([promise, timeout]).finally(()=>clearTimeout(timer));
}


// SAKURA_AFK_LOOP_FIX_1_1_26_START
function isAfkSystemOutput(message, text) {
  if (!message?.key?.fromMe) return false;
  const value = String(text || '').replace(/[*_~`]/g, ' ').replace(/\s+/g, ' ').trim();
  return /(?:agora esta|esta) afk(?: ha)?/i.test(
    value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  ) || /voltou apos .* de afk/i.test(
    value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  );
}
// SAKURA_AFK_LOOP_FIX_1_1_26_END

// SAKURA_REACTION_PATCH_1_1_25_START
function normalizeLaughText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLaughMessage(value) {
  const words = normalizeLaughText(value).split(' ').filter(Boolean);
  return words.some((word) =>
    /^(?:k{3,}|[ka]{4,}|(?:ha){2,}h?a?|(?:rs){2,}r?s?|(?:he){2,}h?e?|(?:hue){2,}|(?:ks){2,}k?s?)$/.test(word)
  );
}

function findFunAssetByBaseName(assets, baseName) {
  const pattern = new RegExp(`(?:^|[\\\\/])${baseName}\\.(?:png|jpe?g|webp)$`, 'i');
  return assets?.funImageFiles?.find((file) => pattern.test(String(file))) || null;
}

async function readReactionSticker(file, assets) {
  if (assets?.readStickerAsset) return assets.readStickerAsset(file);
  const buffer = await fs.readFile(file);
  return /\.webp$/i.test(file) ? buffer : toWebp(buffer);
}
// SAKURA_REACTION_PATCH_1_1_25_END

function normalizeReactionText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLaughTriggerText(value) {
  const normalized = normalizeReactionText(value);
  if (!normalized) return false;
  return /(^| )(k{3,}|(ha){2,}|(ka){2,}|(rs){2,})( |$)/.test(normalized);
}

async function readAutomaticStickerFile(file) {
  const buffer = await fs.readFile(file);
  if (/\.webp$/i.test(file)) return buffer;
  return toWebp(buffer);
}

function resolveGreetingSticker(audioName, assets) {
  const normalized = String(audioName || '').toLocaleLowerCase('pt-BR');

  if (normalized === 'boatarde') {
    return assets?.funImageFiles?.find((file) => /(^|[\\/])boatarde\.(png|jpe?g|webp)$/i.test(file)) || null;
  }

  const preferred = {
    bomdia: ['figu52.webp', 'oi.webp', 'figu37.webp', 'figu3.webp'],
    bumdia: ['figu52.webp', 'oi.webp', 'figu37.webp', 'figu3.webp'],
    boanoite: ['figu16.webp', 'oi.webp', 'figu37.webp']
  };

  const candidates = preferred[normalized] || [];

  for (const name of candidates) {
    const file = assets?.logoMap?.get?.(String(name).toLocaleLowerCase('pt-BR'));
    if (file) return file;
  }

  return null;
}

function resolveAutomaticSticker(text, automaticAudioName, assets) {
  if (isLaughTriggerText(text)) {
    const laughSticker = assets?.funImageFiles?.find((file) => /(^|[\\/])risada\.(png|jpe?g|webp)$/i.test(file)) || null;
    if (laughSticker) return laughSticker;
  }

  const isGreetingAudio = ['bomdia', 'bumdia', 'boatarde', 'boanoite']
    .includes(String(automaticAudioName || '').toLocaleLowerCase('pt-BR'));

  const greetingSticker = isGreetingAudio
    ? resolveGreetingSticker(automaticAudioName, assets)
    : null;

  return resolveContextSticker(text, assets.logoMap) || greetingSticker;
}



const GREETING_AUDIO_NAMES = new Set(['bomdia', 'bumdia', 'boatarde', 'boanoite']);

function shouldIgnoreJid(jid) {
  return !jid || jid === 'status@broadcast' || jid.endsWith('@broadcast') || jid.endsWith('@newsletter');
}

function commandNeedsGroupMetadata(command) {
  if (!command) return false;
  if (command.needsMetadata === true || command.adminOnly || command.botAdminOnly) return true;
  if (command.groupOnly && ['grupo', 'admin'].includes(String(command.category || '').toLocaleLowerCase('pt-BR'))) return true;
  return ['grupo', 'admin'].includes(String(command.category || '').toLocaleLowerCase('pt-BR'));
}

function groupNeedsMetadata(groupState = {}) {
  return Boolean(
    groupState.blacklist?.length
    || groupState.antiflood === true
    || groupState.antilink === true
    || groupState.antiBadWord === true
    || groupState.antiImage === true
    || groupState.antiAudio === true
    || groupState.antiVideo === true
    || groupState.antiSticker === true
    || groupState.antiDocument === true
    || groupState.antiContact === true
    || groupState.antiLocation === true
    || groupState.antiPorn === true
    || Number(groupState.textLimit || 0) > 0
  );
}

function collectIdentityIds(...values) {
  return [...new Set(
    values
      .flat(Infinity)
      .map((value) => String(value || '').trim())
      .filter(Boolean)
  )];
}

const metadataParticipantIndexes = new WeakMap();

function metadataParticipantIndex(metadata) {
  if (!metadata || typeof metadata !== 'object') return null;
  const cached = metadataParticipantIndexes.get(metadata);
  if (cached) return cached;

  const index = new Map();
  for (const participant of metadata.participants || []) {
    const ids = collectIdentityIds(
      participant?.id,
      participant?.phoneNumber,
      participant?.lid,
      participant?.jid,
      participant?.pn
    );
    for (const id of ids) {
      index.set(id, participant);
      const canonical = canonicalJid(id);
      if (canonical) index.set(canonical, participant);
    }
  }
  metadataParticipantIndexes.set(metadata, index);
  return index;
}

function metadataParticipantForIds(metadata, ids) {
  const normalizedIds = collectIdentityIds(ids);
  const index = metadataParticipantIndex(metadata);
  if (index) {
    for (const id of normalizedIds) {
      const direct = index.get(id) || index.get(canonicalJid(id));
      if (direct) return direct;
    }
  }

  return metadata?.participants?.find((participant) => {
    const participantIds = collectIdentityIds(
      participant?.id,
      participant?.phoneNumber,
      participant?.lid,
      participant?.jid,
      participant?.pn
    );

    return participantIds.some((participantId) =>
      normalizedIds.some((id) => sameUser(participantId, id) || participantId === id)
    );
  }) || null;
}

function metadataParticipantIds(participant) {
  return collectIdentityIds(
    participant?.id,
    participant?.phoneNumber,
    participant?.lid,
    participant?.jid,
    participant?.pn
  );
}

function metadataParticipantName(participant) {
  return String(
    participant?.notify
    || participant?.pushName
    || participant?.name
    || participant?.verifiedName
    || ''
  ).trim();
}

function fallbackMemberName(ids) {
  const preferred = ids.find((id) => String(id).includes('@s.whatsapp.net'))
    || ids.find((id) => !String(id).includes('@lid'))
    || ids[0];
  const digits = digitsFromJid(preferred);
  return digits ? `Pessoa •${digits.slice(-4)}` : 'Pessoa';
}

function resolveAiMemberName({ message, metadata, ai, chat, ids, registeredUser = null, fromMe = false }) {
  if (fromMe) return ai?.ownerName || 'Drux';

  const participant = metadataParticipantForIds(metadata, ids);
  return String(
    message?.pushName
    || registeredUser?.name
    || metadataParticipantName(participant)
    || ai?.getMemberName?.(chat, ids)
    || fallbackMemberName(ids)
  ).trim();
}

function isBotGeneratedOwnMessage(message, text, chat, aiMessageCache) {
  if (!message?.key?.fromMe) return false;

  const id = message?.key?.id;
  if (id && aiMessageCache.get(`${chat}:${id}`)) return true;
  if (isSakuraAiText(text)) return true;

  const value = String(text || '').trim();
  if (!value) return true;
  if (aiMessageCache.get(sakuraTextCacheKey(chat, value))) return true;

  // Saídas decoradas dos comandos não devem acordar a IA quando voltam
  // pelo evento messages.upsert da própria conta conectada.
  if (/^[\u200B-\u200D\u2060\u2063\uFEFF]*╭[━─═]/u.test(value)) {
    return true;
  }

  if (value.includes('𝐒𝐀𝐊𝐔𝐑𝐀 𝐕𝟐') || value.includes('𝐒𝐀𝐊𝐔𝐑𝐀 𝐕𝟑')) return true;
  if (/^🌸\s*\*?(?:Aiko|Pixel)\*?/i.test(value)) return true;

  return false;
}

function quotedSakuraMessage(message, chat, aiMessageCache, ai) {
  const context = getContextInfo(message?.message);
  if (!context?.quotedMessage || !context?.stanzaId) return false;

  if (aiMessageCache.get(`${chat}:${context.stanzaId}`)) return true;

  const quotedText = getText(context.quotedMessage);
  if (isSakuraAiText(quotedText)) return true;

  // IDs enviados pela IA são persistidos, então replies continuam
  // funcionando inclusive após reiniciar o bot.
  if (ai?.isKnownResponse?.(chat, context.stanzaId, quotedText)) {
    return true;
  }

  // Compatibilidade com respostas antigas que tinham cabeçalho.
  return /^🌸\s*\*?(?:Aiko|Pixel)\*?/i.test(String(quotedText || '').trim());
}

export function createMessageHandler({ registry, config, store, logger, metadataCache, activity, legacyCommands, assets, ai, services = {} }) {
  const cacheProfile = services.cacheProfile || {};
  const seen = new TtlCache(
    cacheProfile.handlerSeenTtlMs || 10 * 60_000,
    cacheProfile.handlerSeenMaxItems || 10_000
  );
  const reactionCooldown = new TtlCache(config.classicReactions?.cooldownMs || 4_000, 4_000);
  const afkNoticeCooldown = new TtlCache(8_000, 2_000);
  const commandBlockNoticeCooldown = new TtlCache(30_000, 1_000);
  const antiPvNoticeCooldown = new TtlCache(5 * 60_000, 4_000);
  const privateWelcomeCooldown = new TtlCache(60_000, 30_000);
  const privateWelcomeMigration = ensurePrivateWelcomeMigration(store, logger)
    .catch((error) => logger?.warn?.({ err: error }, 'Falha ao migrar recepções antigas do PV'));
  const aiMessageCache = new TtlCache(
    7 * 24 * 60 * 60_000,
    cacheProfile.aiMessageCacheMaxItems || 5_000
  );
  const outgoingImageCache = new BufferCache({
    maxBytes: cacheProfile.outgoingImageCacheBytes || 32 * 1024 * 1024,
    ttlMs: cacheProfile.outgoingImageCacheTtlMs || 30 * 60_000
  });
  const identityLinkCooldown = new TtlCache(6 * 60 * 60_000, 20_000);
  const registrationNoticeCooldown = new TtlCache(2 * 60_000, 10_000);
  const automaticReactionQueues = new Map();
  const automaticReactionReady = [];
  const automaticReactionReadySet = new Set();
  const automaticReactionConcurrency = Number(services.cacheProfile?.mediaConcurrency) === 1 ? 1 : 2;
  let automaticReactionActive = 0;
  let automaticReactionPumping = false;

  function markAutomaticReactionReady(chatId, state) {
    if (!state || state.running || !state.pending.length || automaticReactionReadySet.has(chatId)) return;
    automaticReactionReadySet.add(chatId);
    automaticReactionReady.push(chatId);
  }

  function pumpAutomaticReactions() {
    if (automaticReactionPumping) return;
    automaticReactionPumping = true;
    try {
      while (automaticReactionActive < automaticReactionConcurrency && automaticReactionReady.length) {
        const chatId = automaticReactionReady.shift();
        automaticReactionReadySet.delete(chatId);
        const state = automaticReactionQueues.get(chatId);
        const next = state?.pending.shift();
        if (!state || !next || state.running) continue;
        state.running = true;
        automaticReactionActive += 1;
        Promise.resolve()
          .then(next)
          .catch((error) => logger?.debug?.({ err: error, chat: chatId }, 'Autorresposta automática ignorada'))
          .finally(() => {
            state.running = false;
            automaticReactionActive = Math.max(0, automaticReactionActive - 1);
            if (state.pending.length) markAutomaticReactionReady(chatId, state);
            else automaticReactionQueues.delete(chatId);
            setImmediate(pumpAutomaticReactions);
          });
      }
    } finally {
      automaticReactionPumping = false;
    }
  }

  function scheduleAutomaticReaction(chatId, task) {
    let state = automaticReactionQueues.get(chatId);
    if (!state) {
      state = { running: false, pending: [] };
      automaticReactionQueues.set(chatId, state);
    }
    // Autorrespostas são decorativas. Duas pendências por grupo bastam; acima
    // disso descartamos a mais nova para preservar comandos e conexão.
    if (state.pending.length >= 2) return false;
    state.pending.push(task);
    markAutomaticReactionReady(chatId, state);
    setImmediate(pumpAutomaticReactions);
    return true;
  }
  services.automaticReactionQueueStatus = () => ({
    groups: automaticReactionQueues.size,
    pending: [...automaticReactionQueues.values()].reduce((sum, state) => sum + state.pending.length, 0),
    active: automaticReactionActive,
    concurrency: automaticReactionConcurrency
  });
  const antiFloodGuard = createAntiFloodGuard({ logger });
  const privateProtectionGuard = createPrivateProtectionGuard({ logger });
  const customStickerTriggers = services.customStickerTriggers ||= new CustomStickerTriggerStore({
    rootDir: config.rootDir,
    logger
  });
  services.clearRuntimeMessageCaches = () => (
    seen.clear()
    + aiMessageCache.clear()
    + outgoingImageCache.clear()
  );
  services.trimRuntimeMessageCaches = (ratio = 0.5) => (
    seen.trim(ratio)
    + aiMessageCache.trim(ratio)
    + outgoingImageCache.trim(ratio)
  );
  services.runtimeMessageCacheStatus = () => ({
    seen: seen.status(),
    aiMessages: aiMessageCache.status(),
    outgoingImages: outgoingImageCache.status()
  });
  async function readCachedOutgoingImage(file) {
    if (!file) return null;
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) return null;
    const key = `${file}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    const cached = outgoingImageCache.get(key);
    if (cached) return cached;
    // Imagens do próprio acervo já estão prontas para o WhatsApp. Reencodá-las
    // em cada comando gastava CPU da Raspberry e alterava bytes sem necessidade.
    const raw = await fs.readFile(file);
    outgoingImageCache.set(key, raw);
    return raw;
  }

  return async function handleMessage(sock, message) {
    const handlerStartedAt = performance.now();
    const scheduledAt = Number(message?.__sakuraScheduledAt || handlerStartedAt);
    const chat = message?.key?.remoteJid;
    const id = message?.key?.id;
    const device = (() => {
      try { return getDevice(id) || 'unknown'; } catch { return 'unknown'; }
    })();
    if (chat === 'status@broadcast' && message?.message && id) {
      await Promise.resolve(sock.readMessages?.([message.key])).catch(() => {});
      return;
    }
    const seenKey = `${chat || ''}:${id || ''}`;
    if (!message?.message || shouldIgnoreJid(chat) || !id || seen.get(seenKey)) return;
    seen.set(seenKey, true);

    const isGroup = chat.endsWith('@g.us');
    const senderAlt = message.key.participantAlt
      || message.key.participantPn
      || message.key.participantLid
      || message.key.remoteJidAlt;
    // Em conversas privadas recentes o WhatsApp pode entregar remoteJid como
    // LID e o número real em remoteJidAlt. Nos grupos, participant continua
    // sendo a identidade principal do remetente.
    const sender = message.key.participant
      || message.key.participantAlt
      || message.key.participantPn
      || message.key.participantLid
      || (message.key.fromMe ? sock.user?.id : (message.key.remoteJidAlt || chat));
    const text = getText(message.message).trim();
    const parsed = parseCommand(text, config.prefix);
    const privatePublicCommand = Boolean(!isGroup && parsed && [
      'doar', 'donate', 'doacaostatus', 'minhasdoacoes',
      'rg', 'registro', 'registrar',
      'suporte', 'support',
      'sugestao', 'sugestão', 'bug', 'avalie'
    ].includes(parsed.command));
    const preliminarySenderAliases = collectIdentityIds(
      sender,
      senderAlt,
      message.key.participant,
      message.key.participantAlt,
      message.key.participantPn,
      message.key.participantLid,
      message.key.senderPn,
      message.key.senderLid,
      !isGroup ? message.key.remoteJid : null,
      !isGroup ? message.key.remoteJidAlt : null,
      message.key.fromMe ? [sock.user?.id, sock.user?.lid] : []
    );
    const registeredUser = findRegisteredUser(storeGlobalView(store), preliminarySenderAliases);
    const groupState = isGroup ? store.getGroup(chat) : {};
    const preliminaryOwner = Boolean(message.key.fromMe)
      || isOwnerIdentity(config, store, preliminarySenderAliases);

    // Rejeita cedo grupos sem contrato e usuários ainda não registrados. Assim
    // mensagens comuns não consultam metadados, não entram nas filas e não
    // executam automações desnecessárias em grupos grandes.
    if (isGroup && !canProcessGroupMessage(groupState, parsed?.command || '', preliminaryOwner, config)) {
      logger?.debug?.({ chat, command: parsed?.command || null }, 'Mensagem ignorada: grupo sem contrato ativo');
      return;
    }
    const registrationCommand = Boolean(parsed && ['rg', 'registro', 'registrar'].includes(parsed.command));
    const registrationRequired = config.commands?.requireRegistration !== false;
    if (registrationRequired && !preliminaryOwner && !registeredUser && !registrationCommand) {
      if (parsed) {
        const noticeKey = `${chat}:registro:${canonicalJid(preliminarySenderAliases[0] || sender || chat)}`;
        if (!registrationNoticeCooldown.get(noticeKey)) {
          registrationNoticeCooldown.set(noticeKey, true);
          const notice = normalizeSakuraLayout([
            '╭━━⪩ 🌸 *REGISTRO* ⪨━━',
            `┃ 🌸⃞⵿፝֟͡░͡ Para usar ${config.name || 'Pixel'}, envie *${config.prefix}rg* uma vez.`,
            '╰━━⪩ 🎀 ⪨━━'
          ].join('\n'), { width: sakuraWidthForDevice(device) });
          await sock.sendMessage(chat, { text: notice }, { quoted: message }).catch(() => {});
        }
      }
      return;
    }

    let commandPresenceTimer = null;
    const pauseCommandPresence = async () => {};

    // A presença começa antes da consulta de metadados. Mesmo no primeiro
    // comando de um grupo, o usuário recebe retorno visual imediatamente.
    if (parsed) {
      commandPresenceTimer = setTimeout(() => {
        commandPresenceTimer = null;
      }, 9_000);
      commandPresenceTimer.unref?.();
    }

    let metadata = null;
    if (isGroup) {
      try {
        const freshMetadata = metadataCache.get(chat) || null;
        const staleMetadata = freshMetadata ? null : (metadataCache.getStale?.(chat) || null);
        const hintedCommand = parsed ? registry.resolve(parsed.command) : null;
        const commandRequiresMetadata = commandNeedsGroupMetadata(hintedCommand);
        const fastRegisteredPath = Boolean(
          registeredUser
          && hintedCommand
          && !commandRequiresMetadata
        );
        const fastCommandPath = hintedCommand?.fastGroup === true;
        const mustResolveMetadata = commandRequiresMetadata
          || (!fastRegisteredPath && !fastCommandPath && groupNeedsMetadata(groupState));

        if (freshMetadata) {
          metadata = freshMetadata;
        } else if (mustResolveMetadata && typeof metadataCache.resolve === 'function') {
          metadata = await metadataCache.resolve(sock, chat, {
            timeoutMs: 8_000,
            allowStale: true,
            backgroundRefresh: true
          });
        } else if (!freshMetadata && mustResolveMetadata) {
          metadata = await withTimeout(sock.groupMetadata(chat), 8_000, 'O WhatsApp demorou para carregar os dados do grupo.');
          metadataCache.set(chat, metadata);
        } else {
          // Conversa comum sem proteções não precisa esperar groupMetadata().
          metadata = staleMetadata;
          if (typeof metadataCache.refresh === 'function') {
            void metadataCache.refresh(sock, chat, { timeoutMs: 8_000 }).catch(() => {});
          }
        }
      } catch (error) {
        // Alguns grupos (principalmente subgrupos/comunidades) podem falhar ao
        // entregar metadados mesmo com as mensagens chegando normalmente.
        // Isso não pode derrubar !ping, !menu nem os comandos de contrato.
        metadata = metadataCache.getStale?.(chat) || null;
        logger.warn(
          { err: error, chat, command: parsed?.command || null },
          'Metadados do grupo indisponíveis; continuando o processamento sem bloquear a conversa'
        );
      }
    }
    const botJid = sock.user?.id;
    let senderIsAdmin = isGroup ? isAdmin(metadata, sender) || isAdmin(metadata, senderAlt) : false;
    const botIsAdmin = isGroup ? isAdmin(metadata, botJid) || isAdmin(metadata, sock.user?.lid) : false;
    let senderIsOwner = Boolean(message.key.fromMe);
    let senderIsVip = senderIsOwner;

    const replyingToSakura = quotedSakuraMessage(
      message,
      chat,
      aiMessageCache,
      ai
    );
    const botGeneratedOwnMessage = isBotGeneratedOwnMessage(
      message,
      text,
      chat,
      aiMessageCache
    );

    // Qualquer participante pode chamar a Aiko. Mensagens fromMe só são
    // descartadas quando foram comprovadamente geradas pelo próprio bot.
    const canTreatAsHumanMessage = !botGeneratedOwnMessage;

    const metadataSender = metadataParticipantForIds(
      metadata,
      collectIdentityIds(
        sender,
        senderAlt,
        message.key.participant,
        message.key.participantAlt,
        message.key.participantPn,
        message.key.participantLid,
        !isGroup ? message.key.remoteJid : null,
        !isGroup ? message.key.remoteJidAlt : null
      )
    );
    const senderAliases = collectIdentityIds(
      sender,
      senderAlt,
      message.key.participant,
      message.key.participantAlt,
      message.key.participantPn,
      message.key.participantLid,
      message.key.senderPn,
      message.key.senderLid,
      !isGroup ? message.key.remoteJid : null,
      !isGroup ? message.key.remoteJidAlt : null,
      metadataParticipantIds(metadataSender),
      registeredUser?.aliases || [],
      message.key.fromMe ? [sock.user?.id, sock.user?.lid] : []
    );
    const aiSenderName = resolveAiMemberName({
      message,
      metadata,
      ai,
      chat,
      ids: senderAliases,
      registeredUser,
      fromMe: Boolean(message.key.fromMe)
    });

    // Consolida PN ↔ LID. No privado e para donos a persistência continua
    // imediata; em grupos, usuários comuns não bloqueiam o comando enquanto o
    // state.json inteiro é gravado. Esse era um dos maiores atrasos em grupos
    // grandes, especialmente após reiniciar a bot.
    const canonicalAliases = uniqueIdentityJids(senderAliases);
    if (canonicalAliases.length > 1) {
      const identityKey = canonicalAliases.slice().sort().join('|');
      if (!identityLinkCooldown.get(identityKey)) {
        identityLinkCooldown.set(identityKey, true);
        const immediate = !isGroup
          || message.key.fromMe
          || isOwnerIdentity(config, store, canonicalAliases);
        const persistIdentityLink = () => typeof store.updateGlobalAtomic === 'function'
          ? store.updateGlobalAtomic((global) => {
              linkIdentitiesInState(global, canonicalAliases);
            }, { immediate })
          : store.update((state) => {
              state.global ||= {};
              linkIdentitiesInState(state.global, canonicalAliases);
            });
        if (immediate) {
          await persistIdentityLink().catch((error) => logger.warn({ err: error }, 'Não foi possível salvar a ligação de identidade do participante'));
        } else {
          void persistIdentityLink().catch((error) => logger.warn({ err: error }, 'Não foi possível salvar a ligação de identidade do participante'));
        }
      }
    }

    // Contrato é a primeira trava funcional do grupo. Sem contrato ativo, a
    // Aiko fica completamente silenciosa: não reage, não toca áudio,
    // não responde IA, não executa automações e não processa comandos comuns.
    // Somente o dono pode usar os comandos de contrato para ativar o grupo.
    senderIsOwner = Boolean(message.key.fromMe)
      || isOwnerIdentity(config, store, senderAliases);
    senderIsVip = senderIsOwner || (
      isGroup
        ? isVip(store, senderAliases)
        : isStrictPrivateVip(store, senderAliases)
    );
    void appendPanelMessage(config.rootDir, {
      direction: message.key.fromMe ? 'out' : 'in',
      chat,
      chatType: isGroup ? 'group' : 'private',
      chatName: metadata?.subject || '',
      sender,
      senderName: message.pushName || aiSenderName || '',
      messageType: getMessageType(message.message) || 'message',
      text,
      command: parsed?.command || '',
      id: message.key.id || '',
      participant: message.key.participant || message.key.participantAlt || '',
      fromMe: message.key.fromMe === true
    }).catch((error) => logger?.debug?.({ err: error }, 'Falha ao registrar entrada no painel'));

    // Recalcula com todas as identidades (PN/LID). Isso corrige grupos onde o
    // WhatsApp entrega o remetente em um formato e os metadados em outro.
    if (isGroup && !senderIsAdmin) {
      senderIsAdmin = senderAliases.some((jid) => isAdmin(metadata, jid));
    }

    // A ligação já foi persistida antes das travas de PV. Recalcule as
    // permissões usando o estado consolidado.
    senderIsOwner = Boolean(message.key.fromMe)
      || isOwnerIdentity(config, store, senderAliases);
    senderIsVip = senderIsOwner || (
      isGroup
        ? isVip(store, senderAliases)
        : isStrictPrivateVip(store, senderAliases)
    );

    // No modo terminal, mensagens do dono no PV são tratadas como entrada de
    // manutenção e respondidas sem molduras, mídia ou reações.
    if (
      !isGroup
      && senderIsOwner
      && text
      && services.ownerTerminal?.isActive?.(senderAliases)
      && parsed?.command !== 'terminal'
    ) {
      try {
        const result = await services.ownerTerminal.execute(text, { aliases: senderAliases, services, config });
        if (result?.text) await sock.sendMessage(chat, { text: String(result.text) });
        result?.afterSend?.();
      } catch (error) {
        await sock.sendMessage(chat, { text: `error: ${error?.message || 'falha no terminal'}` }).catch(() => {});
      }
      return;
    }

    // A Aiko confirma leitura de status, PV e grupos. Mensagens próprias não precisam de recibo.
    if (!message.key.fromMe) void Promise.resolve(sock.readMessages?.([message.key])).catch(() => {});

    if (canTreatAsHumanMessage) {
      activity.add({
        user: sender,
        group: isGroup ? chat : null,
        command: Boolean(parsed),
        messageType: getMessageType(message.message),
        device,
        timestamp: new Date().toISOString()
      });
    }

    if (
      !isGroup
      && !message.key.fromMe
      && canTreatAsHumanMessage
      && typeof store?.snapshot === 'function'
      && typeof store?.update === 'function'
    ) {
      await privateWelcomeMigration;
      const globalSnapshot = storeGlobalView(store);
      const welcomeKey = `pv-welcome:${canonicalJid(senderAliases[0] || sender || chat)}`;
      if (!hasPrivateWelcome(globalSnapshot, senderAliases) && !privateWelcomeCooldown.get(welcomeKey)) {
        privateWelcomeCooldown.set(welcomeKey, true);
        const welcome = privateWelcomeMessage(config, senderIsVip, {
          donationsEnabled: globalSnapshot?.donationsV451?.enabled === true
        });
        try {
          await sock.sendMessage(chat, welcome, { quoted: message });
          await markPrivateWelcome(store, senderAliases, { source: 'private-first-message' });
        } catch (error) {
          privateWelcomeCooldown.delete(welcomeKey);
          logger.warn({ err: error, chat }, 'Não foi possível enviar ou registrar a recepção do privado');
        }
      }
    }

    if (parsed && !senderIsOwner && isCommandBlocked(store, senderAliases)) {
      const noticeKey = `${chat}:command-block:${senderAliases[0] || sender}`;
      if (!commandBlockNoticeCooldown.get(noticeKey)) {
        commandBlockNoticeCooldown.set(noticeKey, true);
        await sock.sendMessage(chat, {
          text: `🚫 Você foi bloqueado pelo dono de utilizar os comandos do ${config.name || 'Pixel'}.`
        }, { quoted: message }).catch(() => {});
      }
      await reactSafely(sock, chat, message.key, '🥺', logger);
      return;
    }

    // O anti-PV só reage a mensagens que realmente chegaram no privado.
    // Ligações, inclusive ligações em grupo, nunca passam por este trecho.
    const privateProtection = config.security?.private || config.security?.antiPv || {};
    if (
      !isGroup
      && privateProtection.enabled === true
      && !senderIsVip
      && !senderIsOwner
      && !privatePublicCommand
      && !message.key.fromMe
      && canTreatAsHumanMessage
    ) {
      const mode = ['block', 'vip', 'warn'].includes(privateProtection.mode)
        ? privateProtection.mode
        : 'warn';
      const noticeKey = `antipv:${canonicalJid(senderAliases[0] || sender || chat)}`;
      if (!antiPvNoticeCooldown.get(noticeKey)) {
        antiPvNoticeCooldown.set(noticeKey, true);
        const antiPvText = mode === 'block'
          ? '🚫 Meu privado está protegido. Como você enviou uma mensagem no PV, o contato será bloqueado.'
          : '🎀 Meu privado está protegido e aceita apenas o dono e usuários VIP.';
        await sock.sendMessage(chat, {
          text: sakuraText(antiPvText, { icon: '🛡️' })
        }, { quoted: message }).catch(() => {});
      }
      if (mode === 'block' && typeof sock.updateBlockStatus === 'function') {
        await sock.updateBlockStatus(chat, 'block').catch((error) => {
          logger?.warn?.({ err: error, chat }, 'Não foi possível bloquear contato pelo anti-PV');
        });
      }
      await reactSafely(sock, chat, message.key, commandReactionSettings(config).denied, logger);
      return;
    }

    // Mesmo com o anti-PV geral desligado, o privado continua protegido contra
    // pornografia, spam repetido e rajadas de flood. Grupos não entram aqui.
    const blockedByPrivateSafety = await privateProtectionGuard({
      sock,
      config,
      services,
      chat,
      sender,
      senderAliases,
      message,
      text,
      isGroup,
      senderIsOwner,
      senderIsVip,
      canTreatAsHumanMessage
    });
    if (blockedByPrivateSafety) return;

    // No privado, todo comando exige VIP. A recepção e as mensagens comuns
    // continuam disponíveis, mas nenhum comando é executado sem VIP.
    if (!isGroup && parsed && !senderIsVip && !senderIsOwner && !message.key.fromMe && canTreatAsHumanMessage) {
      if (!privatePublicCommand) {
        const owners = (config.owners || []).map((value) => String(value).replace(/\D/g, '')).filter(Boolean);
        const mentions = owners.map((number) => `${number}@s.whatsapp.net`);
        const ownerName = String(config.ai?.ownerName || config.ownerName || 'Dono').trim() || 'Dono';
        const ownerLabel = owners.length
          ? `${ownerName} (${owners.map((number) => `@${number}`).join(' • ')})`
          : ownerName;
        await sock.sendMessage(chat, {
          text: normalizeSakuraLayout([
            '╭━━⪩ 💎 *COMANDO VIP* ⪨━━',
            '',
            '💎 Este comando só pode ser usado no privado por usuários VIP.',
            `🎀 Para ativar o VIP, fale com *${ownerLabel}*.` ,
            '',
            '╰━━─「🎀」─━━'
          ].join('\n')),
          mentions
        }, { quoted: message }).catch(() => {});
        await reactSafely(sock, chat, message.key, commandReactionSettings(config).denied, logger);
        return;
      }
    }

    // Usuários comuns têm uma franquia diária no privado; VIP e dono são ilimitados.
    // A contagem fica no state.json, então continua após reinícios.
    if (!isGroup && !privatePublicCommand && !senderIsVip && !senderIsOwner && !message.key.fromMe && canTreatAsHumanMessage && typeof store.updateUser === 'function') {
      const limit = Math.max(0, Number(config.privateFreeMessages ?? 20));
      if (limit > 0) {
        const userKey = canonicalJid(senderAliases[0] || sender);
        const now = Date.now();
        const updated = await store.updateUser(userKey, (user) => {
          const previous = user.privateQuota && typeof user.privateQuota === 'object' ? user.privateQuota : {};
          const resetAt = Number(previous.resetAt) || 0;
          const activeWindow = resetAt > now;
          const used = activeWindow ? Number(previous.used || 0) : 0;
          return {
            ...user,
            privateQuota: {
              used: used + 1,
              resetAt: activeWindow ? resetAt : now + 24 * 60 * 60_000
            }
          };
        });
        const used = Number(updated?.privateQuota?.used || 0);
        if (used > limit) {
          if (used === limit + 1 || parsed) {
            const resetAt = new Date(updated.privateQuota.resetAt).toLocaleString('pt-BR', { timeZone: config.timezone });
            await sock.sendMessage(chat, {
              text: `🎀 Você usou as *${limit} mensagens gratuitas* do privado.
A franquia renova em *${resetAt}*. Usuários VIP não possuem esse limite.`
            }, { quoted: message }).catch(() => {});
          }
          return;
        }
      }
    }

    const currentContextInfo = getContextInfo(message.message);
    const currentQuotedText = getText(
      currentContextInfo?.quotedMessage || ''
    );
    const quotedRawIds = collectIdentityIds(
      currentContextInfo?.participant,
      currentContextInfo?.participantAlt,
      currentContextInfo?.remoteJid
    );
    const metadataQuotedSender = metadataParticipantForIds(metadata, quotedRawIds);
    const quotedSenderAliases = collectIdentityIds(
      quotedRawIds,
      metadataParticipantIds(metadataQuotedSender)
    );
    const quotedSenderName = replyingToSakura
      ? (config.name || 'Pixel')
      : (
          ai?.getMemberName?.(chat, quotedSenderAliases)
          || metadataParticipantName(metadataQuotedSender)
          || (
            quotedSenderAliases.some((quotedId) =>
              senderAliases.some((senderId) => sameUser(quotedId, senderId) || quotedId === senderId)
            )
              ? aiSenderName
              : fallbackMemberName(quotedSenderAliases)
          )
        );

    if (canTreatAsHumanMessage && text && ai?.observe) {
      void ai.observe({
        chatId: chat,
        text,
        quotedText: currentQuotedText,
        senderName: aiSenderName,
        senderId: sender,
        senderAliases,
        messageId: id,
        quotedSenderName,
        quotedSenderId: replyingToSakura ? '' : (quotedSenderAliases[0] || ''),
        quotedSenderAliases: replyingToSakura ? [] : quotedSenderAliases,
        isOwner: senderIsOwner
      }).catch((error) => {
        logger.warn(
          { err: error, chat, sender },
          'Não foi possível guardar o contexto da Aiko'
        );
      });
    }

    if (
      isGroup
      && groupState.antiPorn === true
      && !message.key.fromMe
      && !senderIsAdmin
      && !senderIsOwner
      && services.contentSafety?.inspect
    ) {
      const verdict = await services.contentSafety.inspect({ sock, message, text });
      if (verdict?.blocked) {
        if (botIsAdmin && config.security?.antiPorn?.deleteDetected !== false) {
          await sock.sendMessage(chat, { delete: message.key }).catch(() => {});
        }
        if (config.security?.antiPorn?.warnUser !== false) {
          await sock.sendMessage(chat, {
            text: `🚫 Conteúdo adulto bloqueado pelo anti-pornô. Motivo: *${verdict.reason || 'conteúdo impróprio'}*.`,
            mentions: [sender]
          }, { quoted: message }).catch(() => {});
        }
        return;
      }
    }

    if (isGroup && canTreatAsHumanMessage && !isAfkSystemOutput(message, text)) {
      let afkMap = store.getGroup(chat).afk || {};
      const ownAfk = findAfkRecord(afkMap, senderAliases);

      // A própria mensagem que ativa !afk não pode remover o AFK logo depois.
      if (ownAfk && parsed?.command !== 'afk') {
        const { records, removed } = removeAfkRecord(afkMap, senderAliases);
        afkMap = records;
        await store.updateGroup(chat, { afk: records });
        await sock.sendMessage(chat, {
          text: buildAfkReturnText(sender, removed.since, { device }),
          mentions: [sender]
        }, { quoted: message }).catch(() => {});
      }

      // Não interpreta a menção usada em !afk como uma pessoa a ser avisada.
      if (parsed?.command !== 'afk') {
        const referencedJids = collectIdentityIds(
          getMentionedJids(message.message),
          currentContextInfo?.participant,
          currentContextInfo?.participantAlt
        );
        const warned = new Set();
        const notices = [];
        const mentions = [];

        for (const referenced of referencedJids) {
          if (senderAliases.some((identity) => identity === referenced || sameUser(identity, referenced))) continue;
          const found = findAfkRecord(afkMap, [referenced]);
          if (!found || warned.has(found.key)) continue;

          const cooldownKey = `${chat}:afk-notice:${found.key}`;
          if (afkNoticeCooldown.get(cooldownKey)) continue;

          warned.add(found.key);
          afkNoticeCooldown.set(cooldownKey, true);
          mentions.push(found.record.jid);
          notices.push({
            jid: found.record.jid,
            since: found.record.since,
            reason: found.record.reason
          });
        }

        if (notices.length) {
          await sock.sendMessage(chat, {
            text: buildAfkNoticeText(notices, { device }),
            mentions: [...new Set(mentions)]
          }, { quoted: message }).catch(() => {});
        }
      }
    }

    if (isGroup && groupState.blacklist?.some((jid) => sameUser(jid, sender)) && !senderIsOwner) {
      if (botIsAdmin) {
        await sock.sendMessage(chat, { delete: message.key }).catch(() => {});
        await sock.groupParticipantsUpdate(chat, [sender], 'remove').catch(() => {});
      }
      return;
    }

    if (isGroup) {
      const blockedByFlood = await antiFloodGuard({
        sock, config, groupState, chat, sender, message,
        senderIsAdmin, senderIsOwner, botIsAdmin
      });
      if (blockedByFlood) return;
    }

    if (shouldBlockLinkMessage({
      enabled: groupState.antilink,
      isGroup,
      text,
      parsed,
      registry,
      fromMe: message.key.fromMe === true,
      botGenerated: botGeneratedOwnMessage,
      isAdmin: senderIsAdmin,
      isOwner: senderIsOwner
    })) {
      if (botIsAdmin) {
        await sock.sendMessage(chat, { delete: message.key }).catch(() => {});
        await sock.sendMessage(chat, {
          text: sakuraText('Links não são permitidos aqui, docinho. 🚫', { name: config.name, icon: '🎀' })
        }).catch(() => {});
        await sock.groupParticipantsUpdate(chat, [sender], 'remove').catch(() => {});
      } else {
        await sock.sendMessage(chat, {
          text: sakuraText('Detectei um link, mas preciso ser administradora para apagar e remover. 🥺', { name: config.name, icon: '🌸' })
        }, { quoted: message }).catch(() => {});
      }
      return;
    }

    if (isGroup && groupState.antiBadWord && !senderIsAdmin && !senderIsOwner && text) {
      const normalizedText = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR');
      const matchedWord = (groupState.badWords || []).find((word) => {
        const normalizedWord = String(word).normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR').trim();
        return normalizedWord && normalizedText.includes(normalizedWord);
      });
      if (matchedWord) {
        if (botIsAdmin) await sock.sendMessage(chat, { delete: message.key }).catch(() => {});
        await sock.sendMessage(chat, {
          text: sakuraText('Essa palavra está bloqueada neste grupo, docinho. 🎀', { name: config.name })
        }, { quoted: message }).catch(() => {});
        return;
      }
    }

    if (isGroup && !senderIsAdmin && !senderIsOwner) {
      const messageType = getMessageType(message.message);
      const blockedMedia = (
        (groupState.antiImage && messageType === 'imageMessage')
        || (groupState.antiAudio && messageType === 'audioMessage')
        || (groupState.antiVideo && messageType === 'videoMessage')
        || (groupState.antiSticker && messageType === 'stickerMessage')
        || (groupState.antiDocument && messageType === 'documentMessage')
        || (groupState.antiContact && messageType === 'contactMessage')
        || (groupState.antiLocation && ['locationMessage', 'liveLocationMessage'].includes(messageType))
      );
      if (blockedMedia) {
        if (botIsAdmin) {
          await sock.sendMessage(chat, { delete: message.key }).catch(() => {});
          await sock.sendMessage(chat, {
            text: sakuraText('Essa mídia está bloqueada neste grupo, docinho. 🎀', { name: config.name })
          }).catch(() => {});
        }
        return;
      }
      const textLimit = Number(groupState.textLimit || 0);
      if (textLimit > 0 && text.length > textLimit) {
        if (botIsAdmin) await sock.sendMessage(chat, { delete: message.key }).catch(() => {});
        await sock.sendMessage(chat, {
          text: sakuraText(`O limite é de ${textLimit} caracteres por mensagem. 🥺`, { name: config.name })
        }, { quoted: message }).catch(() => {});
        return;
      }
    }

    if (!parsed) {
      const akinatorContext = getContextInfo(message?.message);
      if (canTreatAsHumanMessage && services.akinator?.handleReply) {
        const handledByAkinator = await services.akinator.handleReply({
          chat,
          sender,
          text,
          quotedMessageId: String(akinatorContext?.stanzaId || ''),
          send: (content) => sock.sendMessage(
            chat,
            styleOutgoingContent(content, config),
            { quoted: message }
          )
        });
        if (handledByAkinator) return;
      }

      const euNuncaState = groupState.euNunca || {};
      const euNuncaContext = getContextInfo(message?.message);
      const quotedEuNuncaMessageId = String(euNuncaContext?.stanzaId || '');
      const isReplyToCurrentEuNunca = Boolean(
        euNuncaState.lastMessageId
        && quotedEuNuncaMessageId
        && quotedEuNuncaMessageId === String(euNuncaState.lastMessageId)
      );
      if (
        euNuncaState.active
        && isReplyToCurrentEuNunca
        && canTreatAsHumanMessage
        && isEuNuncaAnswer(text)
        && ai?.generateEuNunca
      ) {
        try {
          updateSakuraPresence(sock, 'composing', chat, logger);
          const question = await ai.generateEuNunca({ chatId: chat, recentQuestions: euNuncaState.recent || [] });
          const recent = appendRecentQuestion(euNuncaState.recent, question, 50);
          const sent = await sock.sendMessage(chat, {
            text: `🙈 *EU NUNCA*\n${question}\n\nResponda diretamente a esta mensagem com *nunca* ou *eu já* para continuar.`
          }, { quoted: message });
          await store.updateGroup(chat, {
            euNunca: {
              ...euNuncaState,
              active: true,
              lastQuestion: question,
              lastMessageId: String(sent?.key?.id || ''),
              recent,
              lastAnsweredBy: sender,
              updatedAt: new Date().toISOString()
            }
          });
        } catch (error) {
          logger.error({ err: error, chat, sender }, 'Falha ao continuar o Eu Nunca pela Groq');
          await sock.sendMessage(chat, {
            text: 'Não consegui gerar uma nova pergunta agora. As chaves da Groq serão tentadas novamente na próxima rodada.'
          }, { quoted: message }).catch(() => {});
        } finally {
          updateSakuraPresence(sock, 'paused', chat, logger);
        }
        return;
      }

      const normalizedAutomaticText = normalizeReactionText(text);
      const quotedForReaction = getQuotedMessage(message.message, chat);

      if (senderIsOwner && /\ba eden quer desafiar a (?:aiko|pixel|sakura) em um debate\b/.test(normalizedAutomaticText)) {
        const file = assets.resolveAudio?.('exaltei') || assets.audioMap?.get?.('exaltei');
        if (file) await sock.sendMessage(chat, await buildClassicAudioMessage(file, logger), { quoted: message });
        return;
      }

      if (
        senderIsOwner
        && /\bolha (?:aiko|pixel|sakura) como .+ (?:ta|esta) me tratando\b/.test(normalizedAutomaticText)
        && quotedForReaction
      ) {
        const file = assets.resolveAudio?.('inseto') || assets.audioMap?.get?.('inseto');
        if (file) await sock.sendMessage(chat, await buildClassicAudioMessage(file, logger), { quoted: quotedForReaction });
        return;
      }

      const mentioned = getMentionedJids(message.message);
      const botIdentities = collectIdentityIds(sock.user?.id, sock.user?.lid, botJid);
      const botMentioned = mentioned.some((jid) =>
        botIdentities.some((botId) => jid === botId || sameUser(jid, botId))
      );
      let preSentAudioName = null;
      const automaticReactionSettings = storeGlobalView(store).automaticReactions || {};
      const automaticAudiosEnabled = config.classicReactions?.audios !== false
        && automaticReactionSettings.audios !== false
        && (!isGroup || groupState.autoReactionAudios !== false);
      const automaticStickersEnabled = config.classicReactions?.stickers !== false
        && automaticReactionSettings.stickers !== false
        && (!isGroup || groupState.autoReactionStickers !== false);

      if (botMentioned && automaticAudiosEnabled) {
        const file = assets.resolveAudio?.('qsaco') || assets.audioMap?.get?.('qsaco');
        const key = `${chat}:audio:qsaco`;
        if (file && !reactionCooldown.get(key)) {
          await sock.sendMessage(chat, await buildClassicAudioMessage(file, logger), { quoted: message })
            .catch((error) => logger.warn({ err: error, chat }, 'Falha no áudio ao mencionar a Aiko'));
          reactionCooldown.set(key, true);
          preSentAudioName = 'qsaco';
        }
      }

      const calledSakura = ai?.shouldRespond?.(text) === true;
      const automaticAiEnabled = isGroup
        ? groupState.aiAutoResponse !== false
        : config.aiAutoResponse !== false;
      const shouldAnswerAi = Boolean(
        automaticAiEnabled
        && ai?.enabled !== false
        && ai?.respond
        && canTreatAsHumanMessage
        && (text || replyingToSakura)
        && (calledSakura || replyingToSakura)
      );

      if (calledSakura || replyingToSakura) {
        logger.info({
          chat,
          sender,
          fromMe: Boolean(message.key.fromMe),
          calledSakura,
          replyingToSakura,
          automaticAiEnabled,
          botGeneratedOwnMessage,
          canTreatAsHumanMessage,
          shouldAnswerAi
        }, 'Gatilho da Aiko detectado');
      }

      if (shouldAnswerAi) {
        try {
          updateSakuraPresence(sock, 'composing', chat, logger);

          const answer = await ai.respond({
            chatId: chat,
            text: text || 'Continue a conversa com base na mensagem respondida.',
            quotedText: currentQuotedText,
            senderName: aiSenderName,
            senderId: sender,
            senderAliases,
            messageId: id,
            quotedSenderName,
            quotedSenderId: replyingToSakura ? '' : (quotedSenderAliases[0] || ''),
            quotedSenderAliases: replyingToSakura ? [] : quotedSenderAliases,
            isOwner: senderIsOwner
          });

          await sendSakuraText({
            sock,
            chat,
            answer,
            ai,
            cache: aiMessageCache,
            logger,
            quotedMessage: message
          });
        } catch (error) {
          logger.error(
            { err: error, chat, sender },
            'Falha ao enviar a resposta da Aiko IA'
          );
        } finally {
          updateSakuraPresence(sock, 'paused', chat, logger);
        }

        return;
      }

      const reactionsEnabled = config.classicReactions?.enabled !== false;
      const allowAutomatic = reactionsEnabled
        && !message.key.fromMe
        && Boolean(text)
        && services.healthMonitor?.isBusy?.() !== true;
      let stickerReacted = false;
      let audioReacted = Boolean(preSentAudioName);

      const detectedAutomaticAudioName = allowAutomatic
        ? (
            assets.resolveAudioTrigger?.(text)
            || resolveAutomaticAudioTrigger(text, assets.audioMap)
          )
        : null;

      const greetingAudioName = ['bomdia', 'bumdia', 'boatarde', 'boanoite']
        .includes(String(detectedAutomaticAudioName || '').toLocaleLowerCase('pt-BR'))
          ? detectedAutomaticAudioName
          : null;

      // Risadas continuam usando somente figurinha.
      if (allowAutomatic && automaticStickersEnabled && isLaughMessage(text)) {
        const laughStickerFile = findFunAssetByBaseName(assets, 'risada');
        const key = laughStickerFile ? `${chat}:laugh-sticker:${laughStickerFile}` : null;

        if (laughStickerFile && !reactionCooldown.get(key)) {
          const accepted = scheduleAutomaticReaction(chat, async () => {
            const sticker = await readReactionSticker(laughStickerFile, assets);
            await sock.sendMessage(chat, { sticker }, { quoted: message });
          });
          if (accepted) reactionCooldown.set(key, true);
        }
        return;
      }

      // Uma mensagem pode receber um áudio e uma figurinha na mesma resposta.
      // O áudio sai primeiro para manter a reação principal previsível.
      if (allowAutomatic && automaticAudiosEnabled) {
        const automaticAudioName = isCommandOnlyAudio(detectedAutomaticAudioName)
          ? null
          : detectedAutomaticAudioName;
        const automaticAudioFile = automaticAudioName
          ? (assets.resolveAudio?.(automaticAudioName) || assets.audioMap.get(automaticAudioName))
          : null;
        const key = automaticAudioName ? `${chat}:audio:${automaticAudioName}` : null;

        if (automaticAudioFile && automaticAudioName !== preSentAudioName && !reactionCooldown.get(key)) {
          const accepted = scheduleAutomaticReaction(chat, async () => {
            const content = await buildClassicAudioMessage(automaticAudioFile, logger);
            await sock.sendMessage(chat, content, { quoted: message });
          });
          if (accepted) {
            reactionCooldown.set(key, true);
            audioReacted = true;
          }
        }
      }

      const customStickerEntry = (automaticStickersEnabled && !message.key.fromMe && text)
        ? await customStickerTriggers.resolve(text).catch((error) => {
            logger.warn({ err: error, chat }, 'Falha ao consultar figurinha personalizada por palavra');
            return null;
          })
        : null;

      if (automaticStickersEnabled && (customStickerEntry || allowAutomatic)) {
        const stickerFile = customStickerEntry?.absolutePath
          || assets.resolveReactionSticker?.(text)
          || (greetingAudioName ? resolveGreetingSticker(greetingAudioName, assets) : null)
          || assets.resolveAutomaticFunImage?.(text)
          || resolveContextSticker(text, assets.logoMap);
        const key = stickerFile ? `${chat}:sticker:${stickerFile}` : null;
        if (stickerFile && !reactionCooldown.get(key)) {
          const accepted = scheduleAutomaticReaction(chat, async () => {
            const sticker = await readReactionSticker(stickerFile, assets);
            await sock.sendMessage(chat, { sticker }, { quoted: message });
          });
          if (accepted) {
            reactionCooldown.set(key, true);
            stickerReacted = true;
          }
        }
      }

      if (stickerReacted || audioReacted) return;

      const autoStickerType = isGroup && groupState.autoSticker ? getMessageType(message.message) : '';
      if (autoStickerType === 'imageMessage' || autoStickerType === 'videoMessage') {
        try {
          assertMediaLimit(message, config.maxMediaMB);
          const isVideo = autoStickerType === 'videoMessage';
          const duration = isVideo ? mediaInfo(message.message).durationSeconds : 0;
          // Só transforma vídeos curtos com duração conhecida; vídeos longos
          // não entram automaticamente na fila pesada de figurinhas.
          if (isVideo && (!duration || duration > ANIMATED_STICKER_LIMIT_SECONDS)) return;
          const input = await downloadMessageMedia(sock, message, logger);
          const sticker = await processAutoSticker({
            enabled: true,
            isImage: !isVideo,
            isVideo,
            media: input,
            metadata: {
              username: message.pushName || '',
              botName: `🌸 ${config.name || 'Pixel'}`,
              categories: ['🌸', '🎀']
            }
          });
          await sock.sendMessage(chat, { sticker }, { quoted: message });
        } catch (error) {
          logger.warn({ err: error }, 'Falha na autofigurinha');
        }
      }
      return;
    }

    let command = registry.resolve(parsed.command);
    let autoCorrectedFrom = '';

    if (!command) {
      const globalCorrection = storeGlobalView(store).commandAutoCorrect !== false;
      const groupCorrection = !isGroup || groupState.commandAutoCorrect !== false;
      if (globalCorrection && groupCorrection) {
        const candidates = commandSuggestions(registry, parsed.command, 2);
        const best = candidates[0];
        const bestScore = commandMatchScore(best, parsed.command);
        const secondScore = commandMatchScore(candidates[1], parsed.command);
        const threshold = String(parsed.command || '').length <= 4 ? 1 : 2;
        if (best && bestScore <= threshold && secondScore > bestScore && canAutoCorrectTo(best)) {
          autoCorrectedFrom = parsed.command;
          command = best;
          parsed.command = best.name;
        }
      }
    }

    // Plugins de grupo só existem na conversa em que foram instalados. Eles
    // nunca entram no registro global e cada execução ocorre fora do processo
    // principal, dentro do container configurado pelo GroupPluginManager.
    const groupPlugin = !command && isGroup
      ? services.groupPlugins?.resolve?.(chat, parsed.command)
      : null;
    if (groupPlugin) {
      command = {
        name: groupPlugin.name,
        aliases: groupPlugin.aliases || [],
        category: 'plugins',
        description: groupPlugin.description || 'Plugin exclusivo deste grupo.',
        groupOnly: true,
        heavy: false,
        execute: async (ctx) => {
          const result = await services.groupPlugins.execute(ctx.chat, parsed.command, {
            command: parsed.command,
            args: parsed.args,
            argText: parsed.argText,
            senderName: ctx.aiSenderName,
            groupName: ctx.metadata?.subject || 'grupo',
            isAdmin: ctx.isAdmin || ctx.isOwner,
            now: new Date().toISOString()
          });
          if (!result?.output?.text) throw new Error('O plugin não retornou uma resposta válida.');
          await ctx.reply(result.output.text);
        }
      };
    }

    if (autoCorrectedFrom && command) {
      void sock.sendMessage(chat, { react: { text: '✏️', key: message.key } }).catch(() => {});
      logger.info({ chat, from: autoCorrectedFrom, to: command.name }, 'Comando corrigido automaticamente');
    }

    const maintenance = command
      ? getCommandMaintenance(store, parsed.command, command.name)
      : null;
    if (maintenance && !senderIsOwner) {
      await sock.sendMessage(chat, {
        text: [
          `🛠️ O comando *${config.prefix}${command.name}* está em manutenção.`,
          maintenance.reason ? `Motivo: ${maintenance.reason}` : 'Tente novamente mais tarde.'
        ].join('\n')
      }, { quoted: message }).catch(() => {});
      await reactSafely(sock, chat, message.key, '🛠️', logger);
      await pauseCommandPresence();
      return;
    }

    const directFunImageFile = !command ? assets.resolveFunImageByName?.(parsed.command) : null;
    if (directFunImageFile) {
      const sticker = assets.readStickerAsset
        ? await assets.readStickerAsset(directFunImageFile)
        : await toWebp(await fs.readFile(directFunImageFile));
      await sock.sendMessage(chat, { sticker }, { quoted: message });
      return;
    }

    const directAudioFile = (
      !command
      && !isCommandOnlyAudio(parsed.command)
    )
      ? (
          assets.resolveAudio?.(
            `${parsed.command}${parsed.argText ? ` ${parsed.argText}` : ''}`
          )
          || assets.resolveAudio?.(parsed.command)
          || assets.audioMap.get(parsed.command)
        )
      : null;

    if (directAudioFile) {
      const content = await buildClassicAudioMessage(directAudioFile, logger);
      await sock.sendMessage(chat, content, { quoted: message });
      await sock.sendMessage(chat, { react: { text: '🎧', key: message.key } }).catch(() => {});
      return;
    }

    if (!command) {
      if (legacyCommands.has(parsed.command)) {
        await sock.sendMessage(chat, {
          text: sakuraText(
            `O comando *${config.prefix}${parsed.command}* existia na v6, mas o serviço antigo deixou de funcionar. Ele continua catalogado para ser reconstruído sem interromper o ${config.name || 'Pixel'}.`,
            { name: config.name, icon: '🥺' }
          )
        }, { quoted: message });
        return;
      }

      const suggestions = commandSuggestions(registry, parsed.command);
      const suggestionLines = suggestions.map((item) => `▢ • ${config.prefix}${item.name} — ${item.description || 'comando do Pixel'}`);
      await sock.sendMessage(chat, {
        text: normalizeSakuraLayout([
          '╭━━⪩ 🌸 *COMANDO NÃO ENCONTRADO* ⪨━━',
          '',
          `▢ • 🥺 Não encontrei *${config.prefix}${parsed.command}*.` ,
          ...(suggestionLines.length ? ['', '▢ • 🎀 Talvez você queira usar:', ...suggestionLines] : []),
          '',
          `▢ • 🌸 Abra o menu com *${config.prefix}m*.` ,
          '╰━━─「🎀」─━━'
        ].join('\n'))
      }, { quoted: message }).catch(() => {});
      await reactSafely(sock, chat, message.key, '🥺', logger);
      return;
    }

    const quoted = getQuotedMessage(message.message, chat);
    const mentionedJids = getMentionedJids(message.message);
    let didReact = false;
    let commandSentMedia = false;

    const scheduleSend = (task, { count = true } = {}) => services.safetyLimits?.scheduleSend
      ? services.safetyLimits.scheduleSend(chat, task, { count })
      : task();

    async function sendStyled(content, options = {}) {
      const layoutWidth = sakuraWidthForDevice(device);
      const prepared = content && typeof content === 'object'
        ? { ...content, sakuraWidth: content.sakuraWidth || layoutWidth }
        : content;
      let styled = styleOutgoingContent(prepared, config);
      styled = appendRentalButton(styled, config.prefix);
      styled = convertLegacyButtonsToNativeFlow(styled);
      styled = normalizeInteractiveTheme(styled);
      if (isWebLikeDevice(device)) styled = convertInteractiveForWeb(styled);
      if (styled && typeof styled === 'object') {
        delete styled.skipCommandImage;
        delete styled.sakuraStyle;
        delete styled.webFallbackTitle;
      }
      const containsMedia = Boolean(
        styled?.image || styled?.video || styled?.audio || styled?.sticker
        || styled?.document || styled?.poll
      );
      const sendTimeoutMs = containsMedia ? 60_000 : 30_000;
      return withTimeout(
        scheduleSend(() => sock.sendMessage(chat, styled, { quoted: message, ...options }), {
          count: !styled?.edit && !styled?.react && !styled?.delete
        }),
        sendTimeoutMs,
        'O WhatsApp demorou para confirmar o envio da mensagem.'
      );
    }

    let commandProgressUsed = false;
    const progressFactory = () => {
      commandProgressUsed = true;
      return {
        start: async () => {}, update: async () => {}, finish: async () => {}, fail: async () => {}, stop: async () => {}
      };
    };

    const ctx = {
      sock, config, store, logger, registry, metadataCache, assets, ai, aiMessageCache, services,
      message, chat, sender, senderAlt, senderAliases, aiSenderName, text, device,
      handlerStartedAt, scheduledAt,
      queueWaitMs: Math.max(0, handlerStartedAt - scheduledAt),
      scheduledLane: message.__sakuraLane || '',
      registration: registeredUser,
      isRegistered: Boolean(registeredUser),
      isWebClient: isWebLikeDevice(device),
      command: parsed.command, argText: parsed.argText, args: parsed.args,
      quoted, mentionedJids, isGroup, metadata, groupState,
      quotedSenderName,
      quotedSenderId: replyingToSakura ? '' : (quotedSenderAliases[0] || ''),
      quotedSenderAliases: replyingToSakura ? [] : quotedSenderAliases,
      isAdmin: senderIsAdmin, isBotAdmin: botIsAdmin, isOwner: senderIsOwner, isVip: senderIsVip,
      async markAiMessage(sent, answer = '') {
        const messageId = sent?.key?.id;
        if (!messageId) return;
        aiMessageCache.set(`${chat}:${messageId}`, true);
        await ai?.markSentMessage?.({
          chatId: chat,
          messageId,
          text: answer
        }).catch((error) => {
          logger.warn(
            { err: error, chat, messageId },
            'Mensagem da IA enviada, mas o ID não pôde ser persistido'
          );
        });
      },
      progress: progressFactory,
      send: sendStyled,
      reply(content, options = {}) {
        return sendStyled({ text: String(content) }, options);
      },
      react(emoji) {
        didReact = true;
        return withTimeout(sock.sendMessage(chat, { react: { text: mapCuteReaction(emoji), key: message.key } }), 15_000, 'O WhatsApp demorou para confirmar a reação.');
      }
    };

    const commandReactions = commandReactionSettings(config);
    const busyMode = services.healthMonitor?.isBusy?.() === true;
    if (commandReactions.enabled && !message.key.fromMe && !busyMode) {
      void reactSafely(sock, chat, message.key, commandReactions.start, logger);
    }

    try {
      services.safetyLimits?.assertCommandCooldown?.({
        chat,
        sender: canonicalJid(senderAliases[0] || sender),
        command: command.name,
        owner: senderIsOwner,
        heavy: command.heavy === true,
        cooldownMs: command.cooldownMs
      });
      // Trava final de segurança: no PV, nenhum comando chega ao execute()
      // sem VIP direto ou permissão de dono, mesmo após hot reload/plugins.
      const publicPrivateCommand = ['doar', 'doacaostatus', 'rg', 'suporte', 'sugestao'].includes(command.name);
      if (!isGroup && !senderIsVip && !senderIsOwner && !message.key.fromMe) {
        if (!publicPrivateCommand) {
          throw new Error(`Os comandos no privado do ${config.name || 'Pixel'} são exclusivos para usuários VIP.`);
        }
      }
      if (command.privateOnly && isGroup) throw new Error(`Esse comando só funciona no privado do ${config.name || 'Pixel'}.`);
      if (command.groupOnly && !isGroup) throw new Error('Esse comando só funciona em grupos.');
      if (command.ownerOnly && !senderIsOwner) throw new Error('Esse comando é exclusivo do dono.');
      if (command.vipOnly && !senderIsVip) {
        const audioName = command.name === 'menuvip' ? 'sovip' : 'vip';
        const vipAudio = assets.resolveAudio?.(audioName) || assets.audioMap?.get?.(audioName);
        if (vipAudio) {
          await sock.sendMessage(chat, await buildClassicAudioMessage(vipAudio, logger), { quoted: message })
            .catch((error) => logger.warn({ err: error, chat, audioName }, 'Falha ao tocar o aviso VIP'));
        }
        void reactSafely(sock, chat, message.key, commandReactions.denied, logger);
        return;
      }
      if (command.adminOnly && !senderIsAdmin && !senderIsOwner) {
        const adminAudio = assets.resolveAudio?.('apenasadm') || assets.audioMap?.get?.('apenasadm');
        if (adminAudio) {
          await sock.sendMessage(chat, await buildClassicAudioMessage(adminAudio, logger), { quoted: message })
            .catch((error) => logger.warn({ err: error, chat }, 'Falha ao tocar o aviso de administrador'));
        }
        void reactSafely(sock, chat, message.key, commandReactions.denied, logger);
        return;
      }
      if (command.botAdminOnly && !botIsAdmin && !senderIsOwner) throw new Error('Eu preciso ser administradora do grupo para fazer isso.');

      const queueType = inferCommandQueueType(command);
      if (command.heavy === true && services.healthMonitor?.isCritical?.() === true) {
        throw new Error(`${config.name || 'Pixel'} está ocupado com tarefas pesadas. Aguarde alguns segundos e tente novamente.`);
      }
      // V9: execução direta, sem limitar usuários por fila.
      // As proteções de saúde, timeout e concorrência interna do FFmpeg permanecem ativas.
      await command.execute(ctx);
      if (commandReactions.enabled && !didReact && !message.key.fromMe && !busyMode) {
        void reactSafely(sock, chat, message.key, commandReactions.success, logger);
      }
    } catch (error) {
      logger.error({ err: error, command: parsed.command, chat, sender: digitsFromJid(sender) }, 'Erro ao executar comando');
      if (commandReactions.enabled && !message.key.fromMe) {
        void reactSafely(sock, chat, message.key, commandReactions.error, logger);
      }
      await sock.sendMessage(chat, { text: sakuraText(`🥺 ${error?.message || 'O comando falhou.'}`, { icon: '🥺' }) }, { quoted: message }).catch(() => {});
    } finally {
      await pauseCommandPresence();
    }
  };
}
