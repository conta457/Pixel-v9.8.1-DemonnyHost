import test from 'node:test';
import assert from 'node:assert/strict';
import { sakuraText, styleOutgoingContent, wrapSakuraLine } from '../src/lib/sakura-style.js';
import { deviceDisplayName } from '../src/commands/core.js';

test('device é apresentado como iPhone, Android ou Web', () => {
  assert.equal(deviceDisplayName('ios'), 'iPhone');
  assert.equal(deviceDisplayName('android'), 'Android');
  assert.equal(deviceDisplayName('web'), 'Web');
  assert.equal(deviceDisplayName('desktop'), 'Web');
  assert.equal(deviceDisplayName('unknown'), 'Desconhecido');
});

test('frases longas mantêm o ornamento somente na primeira linha', () => {
  const text = sakuraText(
    'Use os botões para abrir categorias, suporte ou copiar o modelo de sugestão.',
    { title: '𝐂𝐄𝐍𝐓𝐑𝐀𝐋' }
  );
  assert.match(text, /┃ 🌸⃞⵿፝֟͡░͡ Use os botões para abrir categorias, suporte ou copiar o modelo de sugestão\./u);
  assert.equal(text.split('\n').filter((line) => line.startsWith('┃ ')).length, 1);
  assert.deepEqual(wrapSakuraLine('uma frase pequena', { width: 40 }), ['uma frase pequena']);
});

test('rawText preserva vários quadros do menu web', () => {
  const first = sakuraText('Primeiro bloco.', { title: 'UM' });
  const second = sakuraText('Segundo bloco.', { title: 'DOIS' });
  const output = styleOutgoingContent({ text: `${first}\n\n${second}`, rawText: true });
  assert.match(output.text, /\*UM\*/);
  assert.match(output.text, /\*DOIS\*/);
  assert.equal((output.text.match(/╭━━⪩/gu) || []).length, 2);
});
