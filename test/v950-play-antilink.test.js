import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerDownloadCommands, downloadWithPlayFallback, validatedDownloadQuery } from '../src/commands/downloads.js';
import { buildYtDlpArgs, buildYtSearchArgs, clearYtDlpResolutionCache, downloadWithYtDlp, isInstagramUrl, isTikTokUrl, normalizeMediaQuery, parseYtSearchResults } from '../src/lib/downloader.js';
import { containsLink, isAllowedDownloadRequest, shouldBlockLinkMessage } from '../src/lib/link-policy.js';
import { runProcess } from '../src/lib/process.js';

const config = {
  name: 'Aiko', prefix: '.', maxMediaMB: 48, timezone: 'America/Recife',
  downloader: { useYutaPlay: true, maxHeight: 1080, maxFps: 60 }
};

test('play usa yt-dlp local antes de qualquer provedor externo', async () => {
  const order = [];
  const ctx = { config, command: 'play', logger: { warn() {} } };
  const expected = { buffer: Buffer.from('local'), filename: 'local.mp3' };
  const result = await downloadWithPlayFallback(ctx, 'música teste', 'audio', {
    localDownloader: async (_config, query, mode) => {
      order.push(`local:${mode}:${query}`);
      return expected;
    },
    fallbackDownloader: async () => { order.push('externo'); throw new Error('não deveria ser chamado'); }
  });
  assert.equal(result, expected);
  assert.deepEqual(order, ['local:audio:música teste']);
});

test('play executa processo local de yt-dlp e entrega arquivo sem consultar provedor remoto', {
  skip: process.platform === 'win32', timeout: 30_000
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-local-yt-'));
  try {
    clearYtDlpResolutionCache();
    const command = path.join(dir, 'yt-dlp-mock.cjs');
    const fake = [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      'const args = process.argv.slice(2);',
      "if (args.includes('--version')) { console.log('2026.fake'); process.exit(0); }",
      "const index = args.indexOf('-o');",
      "if (index < 0) process.exit(2);",
      'const directory = path.dirname(args[index + 1]);',
      "fs.writeFileSync(path.join(directory, 'musica-teste.mp3'), Buffer.from('MP3 SIMULADO'));",
      "fs.writeFileSync(path.join(directory, 'musica.info.json'), JSON.stringify({title:'Música teste',webpage_url:'https://youtu.be/dQw4w9WgXcQ',duration:90}));"
    ].join('\n');
    await fs.writeFile(command, fake, { mode: 0o755 });
    await fs.chmod(command, 0o755);
    const localConfig = {
      ...config, rootDir: dir,
      downloader: { ...config.downloader, ytDlpCommand: command, autoDownload: false }
    };
    const result = await downloadWithYtDlp(localConfig, 'música teste', 'audio');
    assert.equal(result.strategy, 'default');
    assert.equal(result.buffer.toString('utf8'), 'MP3 SIMULADO');
    assert.equal(result.metadata.title, 'Música teste');
  } finally {
    clearYtDlpResolutionCache();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('TikTok tenta a rota local alternativa quando a primeira falha', {
  skip: process.platform === 'win32', timeout: 30_000
}, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiko-tiktok-local-'));
  try {
    clearYtDlpResolutionCache();
    const fixture = path.join(dir, 'origem.mp4');
    await runProcess('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=96x96:rate=10:duration=1',
      '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', fixture
    ], { timeoutMs: 15_000 });
    const command = path.join(dir, 'yt-dlp-mock.cjs');
    const fake = [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      'const args = process.argv.slice(2);',
      "if (args.includes('--version')) { console.log('2026.fake'); process.exit(0); }",
      "if (!args.includes('--impersonate')) { console.error('HTTP Error 403'); process.exit(1); }",
      "const directory = path.dirname(args[args.indexOf('-o') + 1]);",
      `fs.copyFileSync(${JSON.stringify(fixture)}, path.join(directory, 'tiktok.mp4'));`,
      "fs.writeFileSync(path.join(directory, 'tiktok.info.json'), JSON.stringify({title:'TikTok teste',webpage_url:'https://vt.tiktok.com/ABC/'}));"
    ].join('\n');
    await fs.writeFile(command, fake, { mode: 0o755 });
    await fs.chmod(command, 0o755);
    const localConfig = {
      ...config, rootDir: dir,
      downloader: { ...config.downloader, ytDlpCommand: command, autoDownload: false }
    };
    const result = await downloadWithYtDlp(localConfig, 'https://vt.tiktok.com/ABC/', 'tiktok');
    assert.equal(result.strategy, 'tiktok-impersonate');
    assert.equal(result.sourceKind, 'tiktok');
    assert.equal(result.metadata.title, 'TikTok teste');
    assert.equal(result.media.width, 96);
  } finally {
    clearYtDlpResolutionCache();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('fallback só é usado para YouTube, nunca para TikTok ou Instagram', async () => {
  const log = [];
  const ctx = { config, command: 'play', logger: { warn() {} } };
  const drivers = {
    localDownloader: async () => { log.push('local'); throw new Error('falhou local'); },
    fallbackDownloader: async () => { log.push('alternativo'); return { strategy: 'yuta-savetube' }; }
  };
  const youtube = await downloadWithPlayFallback(ctx, 'https://youtu.be/abc123', 'audio', drivers);
  assert.equal(youtube.strategy, 'yuta-savetube');
  assert.deepEqual(log, ['local', 'alternativo']);
  log.length = 0;
  await assert.rejects(() => downloadWithPlayFallback(ctx, 'https://vt.tiktok.com/XYZ/', 'tiktok', drivers), /falhou local/);
  await assert.rejects(() => downloadWithPlayFallback(ctx, 'https://www.instagram.com/reel/XYZ/', 'video', drivers), /falhou local/);
  assert.deepEqual(log, ['local', 'local']);
});

test('links copiados de TikTok e Instagram são normalizados e validados', () => {
  assert.equal(normalizeMediaQuery('Olha esse vídeo: https://vt.tiktok.com/ABC123/ #tiktok'), 'https://vt.tiktok.com/ABC123/');
  assert.equal(normalizeMediaQuery('Reel: www.instagram.com/reel/C456/'), 'https://www.instagram.com/reel/C456/');
  assert.equal(validatedDownloadQuery('https://youtu.be/abc123', 'youtube'), 'https://youtu.be/abc123');
  assert.equal(validatedDownloadQuery('Confira https://vt.tiktok.com/ABC/', 'tiktok'), 'https://vt.tiktok.com/ABC/');
  assert.equal(validatedDownloadQuery('Reel https://www.instagram.com/reel/ABC/', 'instagram'), 'https://www.instagram.com/reel/ABC/');
  assert.equal(isTikTokUrl('https://vm.tiktok.com/ABC/'), true);
  assert.equal(isInstagramUrl('https://instagr.am/p/ABC/'), true);
  assert.throws(() => validatedDownloadQuery('https://instagram.com/reel/ABC', 'tiktok'), /TikTok/);
  assert.throws(() => validatedDownloadQuery('https://tiktok.com/@x/video/123', 'instagram'), /Instagram/);
});

test('yt-dlp mantém rotas locais específicas para YouTube, TikTok e Instagram', () => {
  const youtube = buildYtDlpArgs(config, 'teste', 'audio', '/tmp/y.%(ext)s');
  const tiktok = buildYtDlpArgs(config, 'https://vt.tiktok.com/ABC/', 'tiktok', '/tmp/t.%(ext)s');
  const instagram = buildYtDlpArgs(config, 'https://www.instagram.com/reel/ABC/', 'video', '/tmp/i.%(ext)s');
  assert.equal(youtube.sourceKind, 'youtube');
  assert.equal(youtube.args.at(-1), 'ytsearch1:teste');
  assert.ok(youtube.args.includes('--audio-format'));
  assert.equal(tiktok.sourceKind, 'tiktok');
  assert.ok(tiktok.args.includes('--remux-video'));
  assert.equal(instagram.sourceKind, 'instagram');
  assert.ok(instagram.args.includes('--remux-video'));
  assert.equal(instagram.args[instagram.args.indexOf('-f') + 1], 'b[ext=mp4]/b');
});

test('busca do YouTube monta ytsearch local e transforma JSONL em lista', () => {
  const args = buildYtSearchArgs('naruto edits', 6);
  assert.equal(args.at(-1), 'ytsearch6:naruto edits');
  assert.ok(args.includes('--flat-playlist'));
  assert.ok(args.includes('--skip-download'));
  const rows = [
    JSON.stringify({ id: 'dQw4w9WgXcQ', title: 'Vídeo teste', duration: 95, view_count: 250, channel: 'Canal' }),
    '{ inválido',
    JSON.stringify({ id: 'dQw4w9WgXcQ', title: 'Segundo', webpage_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
  ].join('\n');
  const results = parseYtSearchResults(rows, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0].url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(results[0].timestamp, '1:35');
  assert.equal(results[0].author.name, 'Canal');
});

test('comandos play, yt, tiktok, insta e instagram preservam aliases antigos', async () => {
  const calls = [];
  const registry = new CommandRegistry();
  registerDownloadCommands(registry, {
    localDownloader: async (_cfg, query, mode) => {
      calls.push({ query, mode });
      return {
        buffer: Buffer.from('mídia fictícia'), size: 15,
        filename: mode === 'audio' ? 'musica.mp3' : 'video.mp4',
        strategy: 'local', metadata: { title: 'Teste', url: query }
      };
    },
    fallbackDownloader: async () => { throw new Error('não usar'); }
  });
  for (const alias of ['play', 'yt', 'playmp3']) assert.equal(registry.resolve(alias)?.name, 'play');
  for (const alias of ['playvideo', 'ytvideo', 'playvid']) assert.equal(registry.resolve(alias)?.name, 'playvideo');
  for (const alias of ['tiktok', 'tt', 'baixartiktok']) assert.equal(registry.resolve(alias)?.name, 'tiktok');
  for (const alias of ['instagram', 'insta', 'ig']) assert.equal(registry.resolve(alias)?.name, 'instagram');

  const messages = [];
  const context = (argText) => ({ config, argText, command: 'teste', send: async (sent) => { messages.push(sent); } });
  await registry.resolve('play').execute(context('nome da música'));
  await registry.resolve('tiktok').execute(context('https://vt.tiktok.com/ABC/'));
  await registry.resolve('instagram').execute(context('https://www.instagram.com/reel/ABC/'));
  assert.deepEqual(calls.map(({ mode }) => mode), ['audio', 'tiktok', 'video']);
  assert.equal(messages.filter((msg) => msg.audio).length, 1);
  assert.equal(messages.filter((msg) => msg.video).length, 2);
});

test('anti-link bloqueia convites e links comuns, mas respeita downloads oficiais do bot', () => {
  const registry = new CommandRegistry();
  registerDownloadCommands(registry);
  const entry = (command, argText) => ({ command, argText });
  const check = (text, parsed = null, extra = {}) => shouldBlockLinkMessage({
    enabled: true, isGroup: true, text, parsed, registry, ...extra
  });
  assert.equal(containsLink('chat.whatsapp.com/convite'), true);
  assert.equal(check('https://chat.whatsapp.com/convite'), true);
  assert.equal(check('discord.gg/abc'), true);
  assert.equal(check('https://exemplo.com/download'), true);
  assert.equal(check('https://exemplo.com', null, { fromMe: true }), false);
  assert.equal(check('https://exemplo.com', null, { botGenerated: true }), false);
  assert.equal(check('https://exemplo.com', null, { isAdmin: true }), false);
  assert.equal(check('https://exemplo.com', null, { isOwner: true }), false);
  assert.equal(check('https://exemplo.com', null, { enabled: false }), false);
  assert.equal(check('https://exemplo.com', null, { isGroup: false }), false);
  assert.equal(check('.play https://youtu.be/abc', entry('play', 'https://youtu.be/abc')), false);
  assert.equal(check('.yt https://youtu.be/abc', entry('yt', 'https://youtu.be/abc')), false);
  assert.equal(check('.tiktok https://vt.tiktok.com/abc/', entry('tiktok', 'https://vt.tiktok.com/abc/')), false);
  assert.equal(check('.insta https://instagram.com/reel/abc/', entry('insta', 'https://instagram.com/reel/abc/')), false);
  assert.equal(check('.playvideo https://instagram.com/reel/abc/', entry('playvideo', 'https://instagram.com/reel/abc/')), false);
  assert.equal(isAllowedDownloadRequest(entry('tiktok', 'https://vt.tiktok.com/abc/ https://discord.gg/abc'), registry), false);
  assert.equal(check('.tiktok https://vt.tiktok.com/abc/ https://discord.gg/abc', entry('tiktok', 'https://vt.tiktok.com/abc/ https://discord.gg/abc')), true);
  assert.equal(check('.tiktok https://discord.gg/abc', entry('tiktok', 'https://discord.gg/abc')), true);
  assert.equal(check('.outro https://youtu.be/abc', entry('outro', 'https://youtu.be/abc')), true);
});
