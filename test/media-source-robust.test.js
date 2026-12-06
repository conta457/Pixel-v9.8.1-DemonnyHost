import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMediaSource } from '../src/commands/media.js';
import { getMessageType, getText } from '../src/lib/message.js';
import { mediaInfo } from '../src/lib/media.js';

test('detecta imagem anexada mesmo quando messageContextInfo aparece primeiro', () => {
  const image = { caption: '!s', mimetype: 'image/jpeg', fileLength: 1024 };
  const direct = {
    key: { id: 'direct-image' },
    message: {
      messageContextInfo: { deviceListMetadataVersion: 2 },
      senderKeyDistributionMessage: { groupId: 'grupo@g.us' },
      imageMessage: image
    }
  };
  const quoted = { key: { id: 'quoted' }, message: { videoMessage: { mimetype: 'video/mp4' } } };

  assert.equal(getText(direct.message), '!s');
  assert.equal(getMessageType(direct.message), 'imageMessage');
  const source = resolveMediaSource({ message: direct, quoted }, ['imageMessage', 'videoMessage']);
  assert.equal(source, direct);
  assert.equal(mediaInfo(source.message).type, 'imageMessage');
});

test('detecta vídeo encapsulado em deviceSentMessage', () => {
  const video = { caption: '!s', mimetype: 'video/mp4', seconds: 1 };
  const direct = {
    key: { id: 'device-video' },
    message: {
      messageContextInfo: { deviceListMetadataVersion: 2 },
      deviceSentMessage: { message: { videoMessage: video } }
    }
  };

  const source = resolveMediaSource({ message: direct, quoted: null }, ['imageMessage', 'videoMessage']);
  assert.ok(source);
  assert.equal(mediaInfo(source.message).type, 'videoMessage');
  assert.equal(mediaInfo(source.message).content, video);
});

test('detecta mídia view-once e não confunde com a mídia citada', () => {
  const directImage = { caption: '!s', mimetype: 'image/jpeg' };
  const direct = {
    key: { id: 'view-once' },
    message: {
      messageContextInfo: { deviceListMetadataVersion: 2 },
      viewOnceMessageV2: { message: { imageMessage: directImage } }
    }
  };
  const quoted = { key: { id: 'quoted-video' }, message: { videoMessage: { mimetype: 'video/mp4' } } };

  const source = resolveMediaSource({ message: direct, quoted }, ['imageMessage', 'videoMessage']);
  assert.ok(source);
  assert.equal(mediaInfo(source.message).type, 'imageMessage');
});

test('usa a mídia respondida quando a mensagem atual realmente não contém mídia', () => {
  const command = {
    key: { id: 'text-command' },
    message: {
      messageContextInfo: { deviceListMetadataVersion: 2 },
      extendedTextMessage: { text: '!s' }
    }
  };
  const quoted = { key: { id: 'quoted-image' }, message: { imageMessage: { mimetype: 'image/jpeg' } } };

  assert.equal(resolveMediaSource({ message: command, quoted }, ['imageMessage', 'videoMessage']), quoted);
});
