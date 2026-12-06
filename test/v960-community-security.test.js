import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { createAntiRaidGuard, createAntiFloodGuard } from '../src/lib/group-protection.js';
import { groupAuditNotice, createGroupParticipantsHandler } from '../src/events/group-participants.js';
import { matchJoinRequest, registerCommunityCommands } from '../src/commands/community.js';
import { registerGroupCommands } from '../src/commands/group.js';
import { registerDownloadCommands } from '../src/commands/downloads.js';
import { normalizeCommandName } from '../src/lib/permissions.js';
import { parseCommand } from '../src/lib/message.js';

const jid = (id) => `${id}@s.whatsapp.net`;
const groupId = '12345@g.us';
const creator = jid('558120117088');
const admin = jid('5581990000000');
const one = jid('5581981111111');
const two = jid('5581982222222');
const three = jid('5581983333333');
const bot = jid('5581979999999');
const activeContract = { ativo: true, tipo: 'vitalicio' };

test('prefixo ? funciona no parser e na manutenção dos comandos', () => {
  assert.equal(parseCommand('?play teste', '?').command, 'play');
  assert.equal(parseCommand('.play teste', '?'), null);
  assert.equal(normalizeCommandName('?antirajada'), 'antirajada');
});

test('anti-rajada aponta para antiflood e apaga sem expulsar por padrão', async () => {
  const registry = new CommandRegistry();
  registerGroupCommands(registry);
  assert.equal(registry.resolve('antirajada'), registry.resolve('antiflood'));
  assert.equal(registry.resolve('anti-rajada'), registry.resolve('antiflood'));
  const actions = [];
  const sock = {
    sendMessage: async (_chat, content) => { actions.push(content); },
    groupParticipantsUpdate: async () => { throw new Error('Nunca deveria remover'); }
  };
  const guard = createAntiFloodGuard({ logger: { warn() {} } });
  const options = { sock, config: { name: 'Aiko' }, groupState: { antiflood: true },
    chat: groupId, sender: one, text: 'ok', senderIsAdmin: false, senderIsOwner: false, botIsAdmin: true };
  for (let index = 1; index <= 3; index += 1) {
    assert.equal(await guard({ ...options, message: { key: { id: `curto${index}` } } }), false);
  }
  for (let index = 4; index <= 6; index += 1) {
    await guard({ ...options, message: { key: { id: `curto${index}` } } });
  }
  assert.ok(actions.some((item) => item.delete));
});

test('anti-rajada nunca atua sobre admin nem dono', async () => {
  const guard = createAntiFloodGuard({});
  const sock = { sendMessage: async () => { throw new Error('Não enviar'); } };
  for (let i = 0; i < 10; i += 1) {
    assert.equal(await guard({ sock, groupState: { antiflood: true }, chat: groupId,
      sender: admin, text: 'muita mensagem repetida', message: { key: { id: `${i}` } },
      senderIsAdmin: true, senderIsOwner: false, botIsAdmin: true }), false);
  }
});

test('anti-raid não considera entradas desconhecidas nem admins e só fecha por padrão', async () => {
  const calls = [];
  const sock = { user: { id: bot }, groupSettingUpdate: async (...args) => { calls.push(['setting', ...args]); },
    groupParticipantsUpdate: async () => { throw new Error('Não deve remover'); },
    sendMessage: async () => {} };
  const metadata = { owner: admin, participants: [
    { id: one }, { id: two }, { id: three }, { id: admin, admin: 'admin' }, { id: bot, admin: 'admin' }
  ] };
  const guard = createAntiRaidGuard({ config: { name: 'Aiko', prefix: '?' },
    store: { updateGroup: async () => {} }, logger: { warn() {} } });
  const result = await guard({ sock, groupJid: groupId,
    groupState: { antiraid: true, antiraidLimit: 3 }, metadata,
    participants: [one, one, admin, 'sem-identidade@lid', two, three] });
  assert.equal(result.triggered, true);
  assert.deepEqual([...result.removed], []);
  assert.deepEqual(calls, [['setting', groupId, 'announcement']]);
});

test('anti-raid em modo remover só alcança entrantes confirmados sem poder de admin', async () => {
  const removed = [];
  const sock = { user: { id: bot }, groupSettingUpdate: async () => {},
    groupParticipantsUpdate: async (_group, list, action) => { removed.push({ list, action }); },
    sendMessage: async () => {} };
  const metadata = { owner: admin, participants: [
    { id: one }, { id: two }, { id: three }, { id: admin, admin: 'superadmin' }, { id: bot, admin: 'admin' }
  ] };
  const guard = createAntiRaidGuard({ config: { name: 'Aiko', prefix: '?' },
    store: { updateGroup: async () => {} }, logger: { warn() {} } });
  const result = await guard({ sock, groupJid: groupId,
    groupState: { antiraid: true, antiraidLimit: 3, antiraidAction: 'remover' },
    metadata, participants: [one, two, three, admin, 'desconhecido@lid', bot] });
  assert.equal(result.triggered, true);
  assert.deepEqual(removed, [{ list: [one, two, three], action: 'remove' }]);
  assert.deepEqual([...result.removed], [one, two, three]);
});

test('auditoria identifica promoção e rebaixamento com autor informado pelo WhatsApp', () => {
  const update = { action: 'demote', author: admin, participants: [{ id: creator }] };
  const rows = [{ rawIds: [creator], participant: creator, phoneJid: creator }];
  const notice = groupAuditNotice(update, rows, null);
  assert.match(notice.text, /Rebaixamento/);
  assert.match(notice.text, /5581990000000/);
  assert.ok(notice.mentions.includes(creator));
  assert.equal(groupAuditNotice({ ...update, action: 'promote' }, rows, null).affected[0], creator);
});

test('auditoria não inventa autor nem relata saída voluntária como expulsão', () => {
  const rows = [{ rawIds: [creator], participant: creator, phoneJid: creator }];
  assert.equal(groupAuditNotice({ action: 'remove', author: creator }, rows,
    { participants: [{ id: creator, admin: 'admin' }] }), null);
  assert.equal(groupAuditNotice({ action: 'remove', author: admin }, rows,
    { participants: [{ id: creator, admin: null }] }), null);
  assert.match(groupAuditNotice({ action: 'demote' }, rows, null).text, /não identificado/);
  assert.match(groupAuditNotice({ action: 'remove', author: admin }, rows,
    { participants: [{ id: creator, admin: 'admin' }] }).text, /Administrador removido/);
});

test('evento de pedido recusado informa pessoa e responsável no grupo', async () => {
  const notices = [];
  const handler = createGroupParticipantsHandler({
    config: { name: 'Aiko', prefix: '?' },
    store: { getGroup: () => ({ contract: activeContract }) },
    logger: { warn() {}, debug() {} }, metadataCache: { getStale() {}, delete() {} }
  });
  await handler.handleJoinRequest({ sendMessage: async (...args) => { notices.push(args); } }, {
    id: groupId, participantPn: one, authorPn: admin, action: 'reject'
  });
  assert.equal(notices.length, 1);
  assert.match(notices[0][1].text, /recusada\/cancelada/);
  assert.ok(notices[0][1].mentions.includes(admin));
});

test('rebaixamento do criador avisa o grupo e o privado do dono', async () => {
  const notices = [];
  const metadata = {
    subject: 'Meu grupo', owner: admin,
    participants: [{ id: creator }, { id: admin, admin: 'admin' }, { id: bot, admin: 'admin' }]
  };
  const handler = createGroupParticipantsHandler({
    config: { name: 'Aiko', prefix: '?', creator: { number: '558120117088' } },
    store: { getGroup: () => ({ contract: activeContract }) },
    logger: { warn() {}, debug() {} },
    metadataCache: { getStale: () => metadata, delete() {}, set() {} }
  });
  const sock = {
    user: { id: bot }, groupMetadata: async () => metadata,
    sendMessage: async (...args) => { notices.push(args); }
  };
  await handler(sock, { id: groupId, action: 'demote', authorPn: admin, participants: [{ id: creator }] });
  assert.equal(notices.length, 2);
  assert.equal(notices[0][0], groupId);
  assert.equal(notices[1][0], creator);
  assert.match(notices[1][1].text, /Meu grupo/);
});

test('pedidos de entrada só podem aprovar pendências específicas', async () => {
  const requests = [{ jid: one }, { jid: two }];
  assert.equal(matchJoinRequest(requests, '2', [one]).jid, two);
  assert.equal(matchJoinRequest(requests, '', [one]).jid, one);
  assert.equal(matchJoinRequest(requests, '3', []), null);
});

test('comandos de aprovação usam API do Baileys e bloqueiam erro da plataforma', async () => {
  const registry = new CommandRegistry();
  registerCommunityCommands(registry);
  assert.ok(registry.list().length >= 24);
  for (const command of ['aprovarentrada', 'recusarentrada', 'aprovacaoentrada']) {
    const c = registry.resolve(command);
    assert.ok(c.adminOnly && c.botAdminOnly && c.groupOnly);
  }
  const sent = [];
  const actions = [];
  const ctx = { chat: groupId, config: { prefix: '?' }, args: ['1'], groupState: {},
    sock: { groupRequestParticipantsList: async () => [{ jid: one }],
      groupRequestParticipantsUpdate: async (...args) => { actions.push(args); return [{ status: '200' }]; } },
    send: async (message) => { sent.push(message); } };
  await registry.resolve('aprovarentrada').execute(ctx);
  assert.deepEqual(actions[0], [groupId, [one], 'approve']);
  assert.match(sent[0].text, /aprovada/);
});

test('play envia áudio direto sem card, e mantém fallback local', async () => {
  const registry = new CommandRegistry();
  const audio = Buffer.from('MP3 SIMULADO');
  registerDownloadCommands(registry, {
    localDownloader: async () => ({ buffer: audio, filename: 'teste.mp3', size: audio.length }),
    fallbackDownloader: async () => { throw new Error('Não deveria consultar provedor'); }
  });
  const sent = [];
  await registry.resolve('play').execute({
    config: { prefix: '?', downloader: { useYutaPlay: true } },
    command: 'play', argText: 'música de teste',
    logger: { warn() {}, debug() {} },
    send: async (message) => { sent.push(message); }
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].audio, audio);
  assert.equal(sent[0].mimetype, 'audio/mpeg');
});
