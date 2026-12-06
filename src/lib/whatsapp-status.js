import fs from 'node:fs/promises';
import path from 'node:path';
import { uniqueIdentityJids } from './permissions.js';

const DEFAULT_INTERVAL_HOURS = 24;

function globalView(store) {
  try { return store?.getGlobal?.() || store?.snapshot?.().global || {}; }
  catch { return {}; }
}

export function automaticStatusSettings(store) {
  const saved = globalView(store)?.whatsappStatusAuto || {};
  return {
    enabled: saved.enabled !== false,
    intervalHours: Math.max(1, Math.min(168, Number(saved.intervalHours) || DEFAULT_INTERVAL_HOURS)),
    text: String(saved.text || '').trim(),
    lastPublishedAt: Number(saved.lastPublishedAt || 0)
  };
}

async function recipientJids(sock, config) {
  const groups = Object.values(await sock.groupFetchAllParticipating().catch(() => ({})));
  const owners = (config.owners || []).map((number) => `${String(number).replace(/\D/g, '')}@s.whatsapp.net`);
  return uniqueIdentityJids([
    owners,
    groups.flatMap((group) => (group.participants || []).flatMap((participant) => [
      participant.phoneNumber,
      participant.pn,
      String(participant.id || '').endsWith('@s.whatsapp.net') ? participant.id : null
    ]))
  ]).filter((jid) => String(jid).endsWith('@s.whatsapp.net')).slice(0, 10_000);
}

function defaultStatusText(config, registry) {
  return [
    '🌸 SAKURAJIMA ONLINE',
    `🎀 ${config.prefix}menu`,
    `🩷 ${registry.list().filter((command) => !command.hidden).length} comandos`,
    '₱ Economia e diversão em um só lugar.'
  ].join('\n');
}

async function statusContent(config, text) {
  const menuFile = path.join(config.assetsPath, 'menu.jpg');
  const image = await fs.readFile(menuFile).catch(() => null);
  if (image?.length > 128) return { image, caption: text };
  return { text };
}

export async function publishAutomaticStatus(sock, { config, store, registry, force = false, text = '' } = {}) {
  const settings = automaticStatusSettings(store);
  if (!force && !settings.enabled) return { sent: false, reason: 'disabled' };
  const waitMs = settings.intervalHours * 60 * 60_000;
  if (!force && settings.lastPublishedAt && Date.now() - settings.lastPublishedAt < waitMs) {
    return { sent: false, reason: 'interval' };
  }
  const recipients = await recipientJids(sock, config);
  if (!recipients.length) return { sent: false, reason: 'no-recipients' };
  const body = String(text || settings.text || defaultStatusText(config, registry)).trim();
  const content = await statusContent(config, body);
  await sock.sendMessage('status@broadcast', content, {
    broadcast: true,
    statusJidList: recipients,
    backgroundColor: '#ff5c8a',
    font: 2
  });
  await store.update((state) => {
    state.global ||= {};
    state.global.whatsappStatusAuto ||= {};
    state.global.whatsappStatusAuto.lastPublishedAt = Date.now();
    if (state.global.whatsappStatusAuto.enabled == null) state.global.whatsappStatusAuto.enabled = true;
    if (!state.global.whatsappStatusAuto.intervalHours) state.global.whatsappStatusAuto.intervalHours = DEFAULT_INTERVAL_HOURS;
  });
  return { sent: true, recipients: recipients.length, text: body };
}

export async function maybePublishAutomaticStatus(sock, options = {}) {
  await new Promise((resolve) => setTimeout(resolve, 4_000));
  return publishAutomaticStatus(sock, options);
}
