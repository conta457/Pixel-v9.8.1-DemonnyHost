import { isContractActive } from './contracts.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { setVipContract, removeVipContract, activeVipContracts } from '../lib/vip-subscriptions.js';

const POLL_MS = 1_000;
const RUNTIME_PUBLISH_MS = 5_000;
const RESPONSE_CLEANUP_MS = 60_000;
const MAX_REQUEST_AGE_MS = 5 * 60_000;

function cleanPhone(value) {
  return String(value || '').replace(/\D/g, '');
}

function normalizeJid(value, { group = false } = {}) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('Destino não informado.');
  if (raw.includes('@')) return raw;
  const digits = cleanPhone(raw);
  if (!digits) throw new Error('Destino inválido.');
  return `${digits}@${group ? 'g.us' : 's.whatsapp.net'}`;
}

function textOfContent(content = {}) {
  return String(content.text || content.caption || content.poll?.name || '').slice(0, 4000);
}

async function atomicWriteJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temp, file);
}

export class PanelBridge {
  constructor({ rootDir, logger, getSocket, config, store, registry }) {
    this.rootDir = rootDir;
    this.logger = logger;
    this.getSocket = getSocket;
    this.config = config;
    this.store = store;
    this.registry = registry;
    this.baseDir = path.join(rootDir, 'data', 'panel-rpc');
    this.requestsDir = path.join(this.baseDir, 'requests');
    this.responsesDir = path.join(this.baseDir, 'responses');
    this.runtimeFile = path.join(this.baseDir, 'runtime.json');
    this.timer = null;
    this.running = false;
    this.processing = false;
    this.lastRuntimePublishAt = 0;
    this.lastResponseCleanupAt = 0;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    await fs.mkdir(this.requestsDir, { recursive: true });
    await fs.mkdir(this.responsesDir, { recursive: true });
    await this.publishRuntime().catch(() => {});
    this.lastRuntimePublishAt = Date.now();
    this.timer = setInterval(() => {
      void this.tick().catch((error) => this.logger?.warn?.({ err: error }, 'Falha no bridge do painel'));
    }, POLL_MS);
    this.timer.unref?.();
  }

  async stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.publishRuntime({ stopping: true }).catch(() => {});
  }

  async publishRuntime(extra = {}) {
    const sock = this.getSocket?.();
    const global = this.store?.snapshot?.().global || {};
    const runtime = {
      at: new Date().toISOString(),
      online: Boolean(sock?.user),
      user: sock?.user?.id || null,
      name: this.config.name,
      version: this.config.version,
      prefix: this.config.prefix,
      commandCount: this.registry?.list?.().length || 0,
      vipCount: activeVipContracts(global).length,
      ...extra
    };
    await atomicWriteJson(this.runtimeFile, runtime);
  }

  async tick() {
    if (!this.running || this.processing) return;
    this.processing = true;
    try {
      const now = Date.now();
      const names = (await fs.readdir(this.requestsDir).catch(() => []))
        .filter((name) => name.endsWith('.json'))
        .sort();
      for (const name of names.slice(0, 20)) await this.processFile(name);

      // A versão anterior reescrevia runtime.json e varria respostas duas
      // vezes por segundo. Em cartão SD isso gerava I/O constante e podia
      // deixar os comandos lentos depois de algumas horas.
      if (names.length || now - this.lastRuntimePublishAt >= RUNTIME_PUBLISH_MS) {
        await this.publishRuntime();
        this.lastRuntimePublishAt = now;
      }
      if (now - this.lastResponseCleanupAt >= RESPONSE_CLEANUP_MS) {
        await this.cleanupResponses();
        this.lastResponseCleanupAt = now;
      }
    } finally {
      this.processing = false;
    }
  }

  async cleanupResponses() {
    const names = await fs.readdir(this.responsesDir).catch(() => []);
    const cutoff = Date.now() - 15 * 60_000;
    await Promise.all(names.map(async (name) => {
      const file = path.join(this.responsesDir, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) await fs.rm(file, { force: true }).catch(() => {});
    }));
  }

  async processFile(name) {
    const file = path.join(this.requestsDir, name);
    let request;
    try {
      request = JSON.parse(await fs.readFile(file, 'utf8'));
      const age = Date.now() - Number(new Date(request.createdAt || 0));
      if (age > MAX_REQUEST_AGE_MS) throw new Error('Solicitação expirada.');
      const result = await this.handle(request.action, request.payload || {});
      await atomicWriteJson(path.join(this.responsesDir, `${request.id}.json`), {
        id: request.id,
        ok: true,
        result,
        finishedAt: new Date().toISOString()
      });
    } catch (error) {
      const id = request?.id || path.basename(name, '.json');
      await atomicWriteJson(path.join(this.responsesDir, `${id}.json`), {
        id,
        ok: false,
        error: String(error?.message || error),
        finishedAt: new Date().toISOString()
      }).catch(() => {});
      this.logger?.warn?.({ err: error, action: request?.action }, 'Ação do painel falhou');
    } finally {
      await fs.rm(file, { force: true }).catch(() => {});
    }
  }

  requireSocket() {
    const sock = this.getSocket?.();
    if (!sock?.user) throw new Error('A Aiko Completa ainda não está conectada ao WhatsApp.');
    return sock;
  }

  assertGroupContract(jid) {
    if (String(jid || '').endsWith('@g.us') && !isContractActive(this.store?.getGroup?.(jid) || {})) {
      throw new Error('Este grupo está sem contrato ativo. Ative o contrato antes de enviar mensagens pelo painel.');
    }
  }

  async handle(action, payload) {
    switch (String(action || '')) {
      case 'send_message': return this.sendMessage(payload);
      case 'send_media': return this.sendMedia(payload);
      case 'send_poll': return this.sendPoll(payload);
      case 'send_reaction': return this.sendReaction(payload);
      case 'delete_message': return this.deleteMessage(payload);
      case 'set_presence': return this.setPresence(payload);
      case 'list_groups': return this.listGroups();
      case 'group_action': return this.groupAction(payload);
      case 'list_commands': return this.listCommands();
      case 'toggle_command': return this.toggleCommand(payload);
      case 'list_vips': return this.listVips();
      case 'add_vip': return this.addVip(payload);
      case 'remove_vip': return this.removeVip(payload);
      case 'runtime': return this.runtime();
      default: throw new Error(`Ação desconhecida: ${action}`);
    }
  }

  async runtime() {
    const sock = this.getSocket?.();
    return {
      online: Boolean(sock?.user),
      user: sock?.user?.id || null,
      commandCount: this.registry?.list?.().length || 0,
      version: this.config.version
    };
  }

  async sendMessage(payload) {
    const sock = this.requireSocket();
    const jid = normalizeJid(payload.jid, { group: String(payload.jid || '').endsWith('@g.us') });
    this.assertGroupContract(jid);
    const text = String(payload.text || '').trim();
    if (!text) throw new Error('Digite a mensagem.');
    const mentions = (payload.mentions || []).map((value) => normalizeJid(value)).filter(Boolean);
    const sent = await sock.sendMessage(jid, { text, ...(mentions.length ? { mentions } : {}) });
    return { jid, id: sent?.key?.id || '', text };
  }

  async sendMedia(payload) {
    const sock = this.requireSocket();
    const jid = normalizeJid(payload.jid, { group: String(payload.jid || '').endsWith('@g.us') });
    this.assertGroupContract(jid);
    const file = path.resolve(String(payload.file || ''));
    const allowedRoot = path.resolve(path.join(this.rootDir, '.panel-tmp', 'uploads'));
    if (!file.startsWith(`${allowedRoot}${path.sep}`)) throw new Error('Arquivo fora da área de uploads do painel.');
    const buffer = await fs.readFile(file);
    const type = ['image', 'video', 'audio', 'document', 'sticker'].includes(payload.type) ? payload.type : 'document';
    const caption = String(payload.caption || '').slice(0, 4000);
    const content = { [type]: buffer };
    if (caption && !['audio', 'sticker'].includes(type)) content.caption = caption;
    if (type === 'audio') {
      content.mimetype = String(payload.mimetype || 'audio/ogg; codecs=opus');
      content.ptt = payload.ptt === true;
    }
    if (type === 'document') {
      content.fileName = String(payload.fileName || path.basename(file));
      content.mimetype = String(payload.mimetype || 'application/octet-stream');
    }
    const sent = await sock.sendMessage(jid, content);
    await fs.rm(file, { force: true }).catch(() => {});
    return { jid, id: sent?.key?.id || '', type };
  }

  async sendPoll(payload) {
    const sock = this.requireSocket();
    const jid = normalizeJid(payload.jid, { group: String(payload.jid || '').endsWith('@g.us') });
    this.assertGroupContract(jid);
    const name = String(payload.name || '').trim();
    const values = (payload.values || []).map(String).map((v) => v.trim()).filter(Boolean).slice(0, 12);
    if (!name || values.length < 2) throw new Error('A enquete precisa de título e pelo menos duas opções.');
    const sent = await sock.sendMessage(jid, { poll: { name, values, selectableCount: Math.max(1, Number(payload.selectableCount) || 1) } });
    return { jid, id: sent?.key?.id || '' };
  }

  async sendReaction(payload) {
    const sock = this.requireSocket();
    const jid = normalizeJid(payload.jid, { group: String(payload.jid || '').endsWith('@g.us') });
    this.assertGroupContract(jid);
    const id = String(payload.id || '').trim();
    if (!id) throw new Error('ID da mensagem não informado.');
    await sock.sendMessage(jid, { react: { text: String(payload.emoji || '❤️'), key: { remoteJid: jid, id, fromMe: payload.fromMe === true, participant: payload.participant || undefined } } });
    return { jid, id };
  }

  async deleteMessage(payload) {
    const sock = this.requireSocket();
    const jid = normalizeJid(payload.jid, { group: String(payload.jid || '').endsWith('@g.us') });
    const id = String(payload.id || '').trim();
    if (!id) throw new Error('ID da mensagem não informado.');
    await sock.sendMessage(jid, { delete: { remoteJid: jid, id, fromMe: payload.fromMe !== false, participant: payload.participant || undefined } });
    return { jid, id };
  }

  async setPresence(payload) {
    const sock = this.requireSocket();
    const allowed = new Set(['available', 'unavailable', 'composing', 'recording', 'paused']);
    const presence = allowed.has(payload.presence) ? payload.presence : 'available';
    const jid = payload.jid ? normalizeJid(payload.jid, { group: String(payload.jid).endsWith('@g.us') }) : undefined;
    await sock.sendPresenceUpdate(presence, jid);
    return { presence, jid: jid || null };
  }

  async listGroups() {
    const sock = this.requireSocket();
    const groups = await sock.groupFetchAllParticipating();
    return Object.values(groups || {}).map((group) => ({
      id: group.id,
      subject: group.subject || group.id,
      owner: group.owner || '',
      size: group.size || group.participants?.length || 0,
      announce: group.announce === true,
      restrict: group.restrict === true,
      desc: group.desc || '',
      participants: (group.participants || []).map((p) => ({ id: p.id || p.phoneNumber || p.lid || '', admin: p.admin || null }))
    })).sort((a, b) => a.subject.localeCompare(b.subject, 'pt-BR'));
  }

  async groupAction(payload) {
    const sock = this.requireSocket();
    const jid = normalizeJid(payload.jid, { group: true });
    const action = String(payload.action || '');
    if (action === 'open') await sock.groupSettingUpdate(jid, 'not_announcement');
    else if (action === 'close') await sock.groupSettingUpdate(jid, 'announcement');
    else if (action === 'subject') await sock.groupUpdateSubject(jid, String(payload.value || '').trim());
    else if (action === 'description') await sock.groupUpdateDescription(jid, String(payload.value || ''));
    else if (action === 'revoke_link') await sock.groupRevokeInvite(jid);
    else if (action === 'get_link') return { jid, link: `https://chat.whatsapp.com/${await sock.groupInviteCode(jid)}` };
    else if (['add', 'remove', 'promote', 'demote'].includes(action)) {
      const participants = (payload.participants || [payload.participant])
        .filter(Boolean).map((value) => normalizeJid(value));
      if (!participants.length) throw new Error('Participante não informado.');
      await sock.groupParticipantsUpdate(jid, participants, action);
    } else throw new Error('Ação de grupo inválida.');
    return { jid, action, value: payload.value || null };
  }

  listCommands() {
    const maintenance = this.store?.snapshot?.().global?.commandMaintenance || {};
    return this.registry.list().map((command) => ({
      name: command.name,
      aliases: command.aliases || [],
      category: command.category,
      description: command.description,
      ownerOnly: command.ownerOnly,
      adminOnly: command.adminOnly,
      vipOnly: command.vipOnly,
      groupOnly: command.groupOnly,
      hidden: command.hidden,
      maintenance: maintenance[command.name] || null
    }));
  }

  async toggleCommand(payload) {
    const name = String(payload.name || '').replace(/^[!./#]+/, '').toLocaleLowerCase('pt-BR');
    const command = this.registry.resolve(name);
    if (!command) throw new Error('Comando não encontrado.');
    const enabled = payload.enabled !== false;
    await this.store.update((state) => {
      state.global.commandMaintenance ||= {};
      if (enabled) delete state.global.commandMaintenance[command.name];
      else state.global.commandMaintenance[command.name] = {
        reason: String(payload.reason || 'Desativado pelo painel web.'),
        at: new Date().toISOString(),
        by: 'painel-v6'
      };
    });
    return { name: command.name, enabled };
  }

  listVips() {
    return activeVipContracts(this.store?.snapshot?.().global || {}).map((contract) => ({
      key: contract.key,
      jid: contract.jid,
      phone: contract.phone,
      displayName: contract.displayName,
      expiresAt: contract.expiresAt,
      lifetime: contract.lifetime
    }));
  }

  async addVip(payload) {
    const phone = cleanPhone(payload.phone || payload.jid);
    if (!phone) throw new Error('Número do VIP inválido.');
    let contract;
    await this.store.update((state) => {
      state.global ||= {};
      contract = setVipContract(state.global, [`${phone}@s.whatsapp.net`], {
        days: Math.max(1, Number(payload.days) || 30),
        lifetime: payload.lifetime === true,
        renew: payload.renew !== false,
        addedBy: 'painel-v6',
        displayName: String(payload.displayName || '')
      });
    });
    return contract;
  }

  async removeVip(payload) {
    const phone = cleanPhone(payload.phone || payload.jid);
    if (!phone) throw new Error('Número do VIP inválido.');
    let removed;
    await this.store.update((state) => {
      removed = removeVipContract(state.global || {}, [`${phone}@s.whatsapp.net`]);
    });
    return { removed: Boolean(removed), contract: removed || null };
  }
}
