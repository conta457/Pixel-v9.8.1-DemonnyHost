import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PINK_SIGILS,
  sakuraText,
  sakuraWidthForDevice,
  styleOutgoingContent,
  wrapSakuraLine
} from '../src/lib/sakura-style.js';
import { convertInteractiveForWeb } from '../src/events/message-handler.js';

test('layout móvel mantém a barra e remove o ornamento das continuações', () => {
  assert.equal(sakuraWidthForDevice('android'), 96);
  assert.equal(sakuraWidthForDevice('ios'), 96);
  assert.equal(sakuraWidthForDevice('web'), 120);

  const original = sakuraText(
    'Use os botões para abrir categorias, suporte ou copiar o modelo de sugestão.',
    { title: 'CENTRAL' }
  );
  const result = styleOutgoingContent({ text: original, sakuraWidth: 24 });
  const body = result.text.split('\n').filter((line) => line.startsWith('┃ '));

  assert.ok(body.length >= 4);
  assert.ok(PINK_SIGILS.some((sigil) => body[0].startsWith(`┃ ${sigil} `)));
  assert.ok(body.slice(1).every((line) => !PINK_SIGILS.some((sigil) => line.startsWith(`┃ ${sigil} `))));
  assert.match(result.text, /┃ 🌸⃞⵿፝֟͡░͡ Use os botões para abrir/u);
  assert.match(result.text, /┃ categorias, suporte ou/u);
  assert.match(result.text, /┃ copiar o modelo de/u);
  assert.match(result.text, /┃ sugestão\./u);
});

test('frase inteira em negrito continua com marcadores equilibrados', () => {
  const parts = wrapSakuraLine('*O contrato do grupo não foi alterado e continua funcionando normalmente.*', { width: 24 });
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.startsWith('*') && part.endsWith('*')));
});

test('fallback web remove asteriscos literais e ornamentos duplicados dos botões', () => {
  const result = convertInteractiveForWeb({
    text: sakuraText('*Nome:* Aiko', { title: 'CENTRAL' }),
    nativeFlow: [
      { text: '🌸⃞⵿፝֟͡░͡ *Categorias*', id: '!categorias' },
      { text: '🎀⃞⵿፝֟͡░͡ *Suporte*', id: '!suporte' },
      { text: '🩷⃞⵿፝֟͡░͡ *Sugestão*', copy: '!sugestao minha ideia' }
    ],
    webFallbackTitle: '*Categorias disponíveis*'
  });

  assert.doesNotMatch(result.text, /\*Categorias\*/u);
  assert.doesNotMatch(result.text, /\*Suporte\*/u);
  assert.doesNotMatch(result.text, /\*Sugestão\*/u);
  assert.doesNotMatch(result.text, /⃞⵿፝֟͡░͡\s+⃞⵿፝֟͡░͡/u);
  assert.match(result.text, /Categorias disponíveis/u);
  assert.match(result.text, /Envie: !suporte/u);
  assert.match(result.text, /Copie: !sugestao minha ideia/u);
});
