import { formatSakuraAiMessage } from './sakura-ai.js';

const SEND_TIMEOUT_MS = 30_000;

export function sakuraTextCacheKey(chat, text) {
  return `${chat}:sakura-text:${String(text || '').trim()}`;
}

export function updateSakuraPresence(sock, state, chat, logger) {
  // Presença é apenas visual. Ela jamais pode bloquear a geração ou o envio.
  void Promise.resolve()
    .then(() => sock?.sendPresenceUpdate?.(state, chat))
    .catch((error) => {
      logger?.debug?.(
        { err: error, chat, state },
        'Falha ignorada ao atualizar presença da Aiko'
      );
    });
}

function sendWithTimeout(sock, chat, text, quotedMessage) {
  let timer;

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(
        `O WhatsApp não confirmou o envio da Aiko em ${SEND_TIMEOUT_MS / 1000} segundos.`
      );
      error.code = 'SAKURA_SEND_TIMEOUT';
      reject(error);
    }, SEND_TIMEOUT_MS);
  });

  const sendPromise = quotedMessage
    ? sock.sendMessage(chat, { text }, { quoted: quotedMessage })
    : sock.sendMessage(chat, { text });

  return Promise.race([
    sendPromise,
    timeout
  ]).finally(() => {
    clearTimeout(timer);
  });
}

export async function sendSakuraText({
  sock,
  chat,
  answer,
  ai,
  cache,
  logger,
  quotedMessage
}) {
  const text = formatSakuraAiMessage(answer).trim();
  if (!text) throw new Error('A Aiko gerou uma resposta vazia.');

  const textKey = sakuraTextCacheKey(chat, text);
  cache?.set?.(textKey, true);

  logger?.info?.(
    { chat, answerLength: text.length, replying: Boolean(quotedMessage) },
    'Enviando resposta da Aiko'
  );

  // O erro anterior estava aqui: o código aguardava o "paused" terminar.
  // Em algumas sessões do Baileys essa promessa fica pendurada e o texto
  // nunca chega a ser enviado. Agora a presença é disparada sem await.
  updateSakuraPresence(sock, 'paused', chat, logger);

  try {
    const sent = await sendWithTimeout(sock, chat, text, quotedMessage);
    const messageId = sent?.key?.id;

    if (!messageId) {
      throw new Error('O WhatsApp não devolveu o ID da mensagem enviada.');
    }

    cache?.set?.(`${chat}:${messageId}`, true);

    await ai?.markSentMessage?.({
      chatId: chat,
      messageId,
      text
    }).catch((error) => {
      logger?.warn?.(
        { err: error, chat, messageId },
        'A mensagem foi enviada, mas o ID não pôde ser salvo'
      );
    });

    logger?.info?.(
      { chat, messageId, answerLength: text.length },
      'Aiko IA enviada ao chat'
    );

    return sent;
  } catch (error) {
    cache?.delete?.(textKey);
    logger?.error?.(
      { err: error, chat, answerLength: text.length },
      'Falha real ao enviar resposta da Aiko'
    );
    throw error;
  } finally {
    updateSakuraPresence(sock, 'paused', chat, logger);
  }
}
