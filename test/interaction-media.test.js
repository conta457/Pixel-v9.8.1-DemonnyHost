import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  listInteractionMedia,
  normalizeInteractionName,
  removeInteractionMedia,
  saveInteractionMedia,
  sendInteractionMedia
} from '../src/lib/interaction-media.js';
import { ACTIONS, registerClassicCommands } from '../src/commands/classic.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { loadConfig } from '../src/config.js';
import { loadLegacyCommands } from '../src/lib/legacy.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function temporaryProject() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-interactions-'));
  const assetsPath = path.join(dir, 'assets');
  await fs.mkdir(assetsPath, { recursive: true });
  await fs.copyFile(path.join(root, 'assets', 'menu.jpg'), path.join(assetsPath, 'menu.jpg'));
  return {
    dir,
    config: { rootDir: dir, assetsPath },
    cleanup: () => fs.rm(dir, { recursive: true, force: true })
  };
}

test('nomes de brincadeiras são normalizados e mídias podem ser adicionadas/removidas', async () => {
  const project = await temporaryProject();
  try {
    assert.equal(normalizeInteractionName('Abraço Fofo'), 'abraco-fofo');
    const saved = await saveInteractionMedia(project.config, 'Abraço', Buffer.alloc(512, 3), { mimetype: 'image/jpeg' });
    assert.equal(saved.action, 'abraco');
    assert.equal((await listInteractionMedia(project.config, 'abraço')).length, 1);
    const removed = await removeInteractionMedia(project.config, 'abraço', '1');
    assert.equal(removed.removed.length, 1);
    assert.equal((await listInteractionMedia(project.config, 'abraço')).length, 0);
  } finally {
    await project.cleanup();
  }
});

test('mídia personalizada é enviada com legenda e marcações', async () => {
  const project = await temporaryProject();
  try {
    await saveInteractionMedia(project.config, 'hug', Buffer.alloc(768, 4), { mimetype: 'image/jpeg' });
    let sent;
    const ctx = {
      config: project.config,
      sender: '5511111111111@s.whatsapp.net',
      logger: { warn() {} },
      send: async (content) => { sent = content; return { key: { id: 'sent' } }; }
    };
    await sendInteractionMedia(ctx, {
      action: 'hug',
      caption: 'abraço de teste',
      mentions: ['5511111111111@s.whatsapp.net', '5522222222222@s.whatsapp.net'],
      target: '5522222222222@s.whatsapp.net'
    });
    assert.ok(Buffer.isBuffer(sent.image));
    assert.equal(sent.caption, 'abraço de teste');
    assert.equal(sent.mentions.length, 2);
  } finally {
    await project.cleanup();
  }
});

test('sem arquivo personalizado a Aiko cria GIF em vídeo com fotos de perfil', { timeout: 120_000 }, async () => {
  const project = await temporaryProject();
  try {
    let sent;
    const ctx = {
      config: project.config,
      sender: '5511111111111@s.whatsapp.net',
      metadata: { participants: [] },
      sock: { async profilePictureUrl() { throw new Error('sem foto'); } },
      logger: { warn() {} },
      send: async (content) => { sent = content; return { key: { id: 'sent' } }; }
    };
    await sendInteractionMedia(ctx, {
      action: 'chute',
      caption: 'chute de teste',
      mentions: ['5511111111111@s.whatsapp.net', '5522222222222@s.whatsapp.net'],
      target: '5522222222222@s.whatsapp.net'
    });
    assert.ok(Buffer.isBuffer(sent.video));
    assert.ok(sent.video.length > 2_000);
    assert.equal(sent.gifPlayback, true);
    assert.equal(sent.mimetype, 'video/mp4');
  } finally {
    await project.cleanup();
  }
});

test('todas as ações clássicas são registradas com suporte de mídia', () => {
  const config = loadConfig();
  const registry = new CommandRegistry();
  registerClassicCommands(registry, {
    config,
    legacyCommands: loadLegacyCommands(config.rootDir),
    assets: null
  });
  for (const name of Object.keys(ACTIONS)) {
    const command = registry.resolve(name);
    assert.ok(command, `comando ausente: ${name}`);
    assert.equal(command.heavy, true, `mídia não ativada em ${name}`);
    assert.match(command.description, /foto|GIF/i);
  }
  assert.equal(registry.resolve('abraço')?.name, 'hug');
  assert.equal(registry.resolve('cafuné')?.name, 'pat');
  assert.ok(registry.resolve('addbrincadeira')?.ownerOnly);
});
