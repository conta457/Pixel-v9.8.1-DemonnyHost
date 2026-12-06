import QRCode from 'qrcode';

import { getText, parseCommand } from './message.js';
import { isOwnerIdentity } from './permissions.js';
import { executeMaintenanceCommand } from './maintenance-console.js';
import { isContractActive } from '../services/contracts.js';

const HELP_COMMANDS = new Set(['minimal', 'menuminimal', 'ajudaminimal']);
const GENERIC_HELP_COMMANDS = new Set(['menu', 'ajuda', 'help']);
const STATUS_COMMANDS = new Set(['statuscompleta', 'statussakura']);
const GENERIC_STATUS_COMMANDS = new Set(['status']);
const RESET_COMMANDS = new Set(['resetarcompleta', 'resetarsessao', 'novoqr']);
const QR_COMMANDS = new Set(['qrcompleta', 'qrsakura']);
const RESTART_COMMANDS = new Set(['reiniciarcompleta', 'restartcompleta']);
const PING_COMMANDS = new Set(['pingminimal']);
const GENERIC_PING_COMMANDS = new Set(['ping', 'p']);
const MAINTENANCE_COMMANDS = new Set(['rasp', 'raspajuda', 'raspstatus', 'raspdisco', 'rasplog', 'raspprocessos', 'raspreiniciarbot', 'terminal', 'terminalajuda', 'terminalstatus', 'terminaldisco', 'terminallog', 'terminalprocessos', 'terminalreiniciar']);

function senderIdentities(message, sock) {
  const chat = message?.key?.remoteJid;
  return [
    message?.key?.participant,
    message?.key?.participantAlt,
    message?.key?.remoteJidAlt,
    message?.key?.fromMe ? sock?.user?.id : null,
    chat && !chat.endsWith('@g.us') ? chat : null
  ].filter(Boolean);
}

function stateLabel(status) {
  return ({
    starting: 'iniciando',
    connecting: 'conectando',
    online: 'online',
    reconnecting: 'reconectando',
    offline: 'offline',
    logged_out: 'sessão desconectada',
    replaced: 'sessão substituída',
    resetting: 'apagando a sessão',
    waiting_qr: 'aguardando leitura do QR',
    disabled: 'desativada'
  })[status] || String(status || 'desconhecido');
}

export function formatFallbackStatus(fullStatus = {}, fallbackStatus = {}) {
  const fullSince = fullStatus.connectedAt
    ? `\nConectada desde: ${new Date(fullStatus.connectedAt).toLocaleString('pt-BR')}`
    : '';
  const reason = fullStatus.lastReason ? `\nÚltimo código: ${fullStatus.lastReason}` : '';
  const takeover = fullStatus.status === 'online'
    ? 'A Minimal está em espera.'
    : 'A Minimal está em modo de recuperação.';

  return [
    '🌸 *SAKURA — ESTADO DAS INSTÂNCIAS*',
    '',
    `Completa: *${stateLabel(fullStatus.status)}*${fullSince}${reason}`,
    `Minimal: *${stateLabel(fallbackStatus.status)}*`,
    '',
    takeover
  ].join('\n');
}

async function qrBuffer(qr) {
  return QRCode.toBuffer(qr, {
    type: 'png',
    width: 900,
    margin: 3,
    errorCorrectionLevel: 'M'
  });
}

async function sendQr(sock, chat, qr, message, prefix) {
  const image = await qrBuffer(qr);
  return sock.sendMessage(chat, {
    image,
    caption: [
      '🌸 *QR DA SAKURA COMPLETA*',
      '',
      'Abra no celular que será a Aiko Completa:',
      'WhatsApp → Aparelhos conectados → Conectar aparelho.',
      '',
      `Este QR expira. Caso demore, use *${prefix}qrcompleta* para receber o mais recente.`
    ].join('\n')
  }, { quoted: message });
}

function helpText(prefix) {
  return [
    '🌸 *SAKURA MINIMAL — RECUPERAÇÃO*',
    '',
    `${prefix}statuscompleta — mostra as duas conexões`,
    `${prefix}resetarcompleta — apaga a sessão da Completa e envia um novo QR`,
    `${prefix}qrcompleta — reenvia o QR atual da Completa`,
    `${prefix}reiniciarcompleta — reinicia a Completa sem apagar a sessão`,
    `${prefix}pingminimal — testa a Minimal`,
    `${prefix}raspstatus — status seguro da Raspberry`,
    `${prefix}rasplog 60 — lê o log sem abrir shell`,
    '',
    '🔒 Apenas o dono configurado pode usar estes comandos.'
  ].join('\n');
}

export function createFallbackMessageHandler({ config, controller, logger, store }) {
  const prefix = config.fallback?.prefix || config.prefix || '!';

  return async function handleFallbackMessage(sock, message) {
    const chat = message?.key?.remoteJid;
    if (!chat || !message?.message) return;
    if (chat === 'status@broadcast') {
      await Promise.resolve(sock.readMessages?.([message.key])).catch(() => {});
      return;
    }
    if (!message.key.fromMe) await Promise.resolve(sock.readMessages?.([message.key])).catch(() => {});

    const parsed = parseCommand(getText(message.message).trim(), prefix);
    if (!parsed) return;

    const identities = senderIdentities(message, sock);
    const owner = Boolean(message.key.fromMe)
      || isOwnerIdentity(config, store, identities);
    if (!owner) return;

    const command = parsed.command;
    const explicitCommands = new Set([
      ...HELP_COMMANDS, ...STATUS_COMMANDS, ...RESET_COMMANDS, ...QR_COMMANDS,
      ...RESTART_COMMANDS, ...PING_COMMANDS, ...MAINTENANCE_COMMANDS
    ]);
    const genericCommands = new Set([
      ...GENERIC_HELP_COMMANDS, ...GENERIC_STATUS_COMMANDS, ...GENERIC_PING_COMMANDS
    ]);
    const fallbackHasTakenOver = typeof controller.canFallbackTakeOver === 'function'
      ? Boolean(controller.canFallbackTakeOver())
      : controller.getFullStatus().status !== 'online';
    if (!explicitCommands.has(command) && !(fallbackHasTakenOver && genericCommands.has(command))) return;

    const isGroup = chat.endsWith('@g.us');
    if (isGroup && !isContractActive(store.getGroup(chat))) return;

    await Promise.resolve(sock.presenceSubscribe?.(chat)).catch(() => {});
    await Promise.resolve(sock.sendPresenceUpdate?.('composing', chat)).catch(() => {});
    const reply = (content) => sock.sendMessage(chat, content, { quoted: message });

    try {
      if (HELP_COMMANDS.has(command) || (fallbackHasTakenOver && GENERIC_HELP_COMMANDS.has(command))) {
        await reply({ text: helpText(prefix) });
        return;
      }

      if (PING_COMMANDS.has(command) || (fallbackHasTakenOver && GENERIC_PING_COMMANDS.has(command))) {
        const full = controller.getFullStatus();
        await reply({
          text: full.status === 'online'
            ? '🌸 Aiko Minimal online. A Completa também está online.'
            : '🌸 Aiko Minimal online e mantendo o modo de recuperação ativo.'
        });
        return;
      }

      if (STATUS_COMMANDS.has(command) || (fallbackHasTakenOver && GENERIC_STATUS_COMMANDS.has(command))) {
        await reply({ text: formatFallbackStatus(controller.getFullStatus(), controller.getFallbackStatus()) });
        return;
      }

      if (MAINTENANCE_COMMANDS.has(command)) {
        const result = await executeMaintenanceCommand({
          command,
          args: parsed.args,
          config: { ...config, prefix },
          controller
        });
        if (result) {
          await reply({ text: result.text });
          result.afterSend?.();
        }
        return;
      }

      if (RESTART_COMMANDS.has(command)) {
        await reply({ text: '🌸 Reiniciando a Aiko Completa sem apagar a sessão...' });
        await controller.restartFull();
        await reply({ text: `Reinicialização solicitada. Use ${prefix}statuscompleta para acompanhar.` });
        return;
      }

      if (RESET_COMMANDS.has(command)) {
        if (isGroup) {
          await reply({ text: '🔒 Por segurança, envie esse comando no privado da Aiko Minimal. O QR nunca é enviado em grupo.' });
          return;
        }
        await reply({
          text: '[AVISO] Vou desconectar a sessão local da Aiko Completa, apagar as chaves e gerar um novo QR.'
        });
        const qr = await controller.resetFullSession();
        await sendQr(sock, chat, qr, message, prefix);
        return;
      }

      if (QR_COMMANDS.has(command)) {
        if (isGroup) {
          await reply({ text: '🔒 Por segurança, solicite o QR no privado da Aiko Minimal.' });
          return;
        }
        const qr = controller.getLatestFullQr();
        if (!qr) {
          const full = controller.getFullStatus();
          await reply({
            text: full.status === 'online'
              ? 'A Aiko Completa já está conectada e não possui QR pendente.'
              : `Ainda não há QR disponível. Use *${prefix}resetarcompleta* para criar uma sessão nova.`
          });
          return;
        }
        await sendQr(sock, chat, qr, message, prefix);
      }
    } catch (error) {
      logger.error({ err: error, command, chat }, 'Falha no comando da Aiko Minimal');
      await reply({
        text: `🥺 Não consegui concluir: ${error?.message || error}\nTente *${prefix}statuscompleta* e depois repita o comando.`
      }).catch(() => {});
    } finally {
      await Promise.resolve(sock.sendPresenceUpdate?.('paused', chat)).catch(() => {});
    }
  };
}
