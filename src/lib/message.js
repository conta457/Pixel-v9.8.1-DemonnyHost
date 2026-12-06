const WRAPPERS = new Set([
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'deviceSentMessage',
  'groupMentionedMessage',
  'associatedChildMessage',
  'futureProofMessage'
]);

// Alguns aparelhos/versões do WhatsApp colocam metadados antes do conteúdo
// real da mensagem. Nunca devemos tratar essas chaves como o tipo da mídia.
const NON_CONTENT_KEYS = new Set([
  'messageContextInfo',
  'senderKeyDistributionMessage',
  'deviceContextInfo'
]);

function objectKeys(message) {
  return Object.keys(message || {}).filter((key) => {
    if (NON_CONTENT_KEYS.has(key)) return false;
    return message?.[key] !== null && message?.[key] !== undefined;
  });
}

function wrapperPayload(message) {
  for (const key of objectKeys(message)) {
    if (!WRAPPERS.has(key)) continue;
    const nested = message?.[key]?.message;
    if (nested && typeof nested === 'object') return nested;
  }
  return null;
}

export function unwrapMessage(message) {
  let current = message || {};
  const seen = new Set();
  for (let i = 0; i < 12; i += 1) {
    if (!current || typeof current !== 'object' || seen.has(current)) break;
    seen.add(current);

    // Se já existe conteúdo normal no mesmo nível, não o descarte só porque
    // messageContextInfo/senderKeyDistributionMessage veio antes no objeto.
    const keys = objectKeys(current);
    const directContent = keys.find((key) => !WRAPPERS.has(key));
    if (directContent) break;

    const nested = wrapperPayload(current);
    if (!nested) break;
    current = nested;
  }
  return current || {};
}

export function getMessageType(message) {
  const unwrapped = unwrapMessage(message);
  const keys = objectKeys(unwrapped);

  // Tipos de conteúdo do usuário terminam em Message. Metadados já foram
  // removidos acima, então a ordem das propriedades deixa de causar falhas.
  return keys.find((key) => key.endsWith('Message')) || keys[0] || null;
}

/**
 * Localiza uma mídia mesmo quando ela vem encapsulada por wrappers novos do
 * WhatsApp. A busca não entra em contextInfo/quotedMessage, evitando confundir
 * a mídia anexada ao comando com a mensagem respondida.
 */
export function findMessageContent(message, allowedTypes = []) {
  const allowed = new Set((allowedTypes || []).filter(Boolean));
  const queue = [message];
  const seen = new Set();

  for (let depth = 0; queue.length && depth < 32; depth += 1) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);

    for (const type of allowed) {
      if (current[type] && typeof current[type] === 'object') {
        return { type, content: current[type] };
      }
    }

    const unwrapped = unwrapMessage(current);
    if (unwrapped !== current) queue.unshift(unwrapped);

    for (const [key, value] of Object.entries(current)) {
      if (!value || typeof value !== 'object') continue;
      if (['contextInfo', 'quotedMessage', 'messageContextInfo'].includes(key)) continue;

      if (key === 'protocolMessage' && value.editedMessage) {
        queue.push(value.editedMessage);
        continue;
      }

      if (key === 'message' || WRAPPERS.has(key)) {
        queue.push(value.message && typeof value.message === 'object' ? value.message : value);
        continue;
      }

      // Compatibilidade com wrappers futuros que carreguem uma propriedade
      // interna chamada message, sem varrer thumbnails/chaves da mídia.
      if (value.message && typeof value.message === 'object') queue.push(value.message);
    }
  }

  return null;
}

export function getContextInfo(message) {
  const unwrapped = unwrapMessage(message);
  const type = getMessageType(unwrapped);
  return type ? unwrapped[type]?.contextInfo || {} : {};
}

function nativeFlowText(paramsJson) {
  const raw = String(paramsJson || '').trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    return String(
      parsed?.id
      || parsed?.selectedId
      || parsed?.selected_id
      || parsed?.button_id
      || parsed?.row_id
      || parsed?.command
      || parsed?.text
      || ''
    );
  } catch {
    return raw;
  }
}

export function getText(message) {
  const m = unwrapMessage(message);
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId ||
    m.templateButtonReplyMessage?.selectedId ||
    nativeFlowText(m.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson) ||
    ''
  );
}

export function parseCommand(text, prefix) {
  if (typeof text !== 'string' || !text.startsWith(prefix)) return null;
  const body = text.slice(prefix.length).trim();
  if (!body) return null;
  const firstSpace = body.search(/\s/);
  const command = (firstSpace === -1 ? body : body.slice(0, firstSpace)).toLocaleLowerCase('pt-BR');
  const argText = firstSpace === -1 ? '' : body.slice(firstSpace).trim();
  return { command, argText, args: argText ? argText.split(/\s+/) : [] };
}

export function getQuotedMessage(message, chatJid) {
  const context = getContextInfo(message);
  if (!context.quotedMessage || !context.stanzaId) return null;
  const participant = context.participant || context.participantAlt || context.remoteJid || '';
  return {
    key: {
      remoteJid: chatJid,
      id: context.stanzaId,
      participant,
      participantAlt: context.participantAlt || '',
      fromMe: context.fromMe === true
    },
    participantAliases: [context.participant, context.participantAlt, context.remoteJid].filter(Boolean),
    message: context.quotedMessage
  };
}

export function getMentionedJids(message) {
  return getContextInfo(message).mentionedJid || [];
}

export function digitsFromJid(jid) {
  const local = String(jid || '').split('@')[0].split(':')[0];
  return local.replace(/\D/g, '');
}

export function displayTag(jid) {
  return `@${digitsFromJid(jid) || 'usuario'}`;
}
