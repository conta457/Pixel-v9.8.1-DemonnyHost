import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sakuraText,
  styleOutgoingContent,
  PINK_SIGILS
} from '../src/lib/sakura-style.js';
import {
  convertInteractiveForWeb,
  isWebLikeDevice,
  normalizeInteractiveTheme
} from '../src/events/message-handler.js';

const OTHER_EMOJIS = /[📚💌🏠👑✅🥺💎🛡️📥🤖💰🧠🎮💞🖼️🎧🎨⚙️]/u;
const UNDECORATED_PINK = /(?:🌸|🎀|🩷)(?!⃞⵿፝֟͡░͡)/u;

test('tema global converte molduras antigas para três emojis rosa ornamentados', () => {
  const old = '╭━━⪩ 💰 LOJA SAKURAJIMA ⪨━━\n\n▢ • 🚗 Carro: 35.000 Pétalas\n▢ • Disponível\n╰━━━━━━━━━━━━━━╯';
  const themed = sakuraText(old, { title: '𝐋𝐎𝐉𝐀' });
  assert.match(themed, /𝐋𝐎𝐉𝐀/);
  assert.ok(PINK_SIGILS.every((sigil) => themed.includes(sigil) || PINK_SIGILS.indexOf(sigil) === 2));
  assert.doesNotMatch(themed, OTHER_EMOJIS);
  assert.doesNotMatch(themed.split('\n').slice(1, -1).join('\n'), UNDECORATED_PINK);
  assert.doesNotMatch(themed, /LOJA SAKURAJIMA/);
});

test('todo texto de comando recebe o tema ornamental unificado', () => {
  const output = styleOutgoingContent({ text: 'Operação concluída.\n💰 Saldo atualizado.' }, { name: 'Aiko', version: '8.0.0' });
  assert.match(output.text, /𝐒𝐀𝐊𝐔𝐑𝐀𝐉𝐈𝐌𝐀/);
  assert.doesNotMatch(output.text, /✅|💰/u);
  assert.doesNotMatch(output.text.split('\n').slice(1, -1).join('\n'), UNDECORATED_PINK);
});

test('botões móveis usam os três emojis ornamentados', () => {
  const content = normalizeInteractiveTheme({
    buttons: [{ text: '📚 Ver comandos', sections: [{ title: 'Lista', rows: [
      { title: '🏠 Principal', description: 'Abrir', id: '!m principal' },
      { title: '💰 Economia', description: 'Abrir loja', id: '!m economia' }
    ] }] }],
    nativeFlow: [{ text: '💌 Alugar', id: '!alugarbot' }]
  });
  const serialized = JSON.stringify(content);
  assert.doesNotMatch(serialized, OTHER_EMOJIS);
  assert.ok(PINK_SIGILS.some((sigil) => serialized.includes(sigil)));
  assert.doesNotMatch(serialized, UNDECORATED_PINK);
  assert.equal(content.buttons[0].sections[0].rows[0].id, '!m principal');
});

test('WhatsApp Web recebe texto normal no lugar de mensagem interativa incompatível', () => {
  const content = convertInteractiveForWeb(normalizeInteractiveTheme({
    text: sakuraText('Escolha uma opção.', { title: '𝐀𝐉𝐔𝐃𝐀' }),
    buttons: [{ text: '📚 Comandos', sections: [{ title: 'Lista', rows: [
      { title: '!colher', description: 'Ganhar Pétalas', id: '!aj colher' }
    ] }] }],
    nativeFlow: [
      { text: '▶️ Executar', id: '!colher' },
      { text: '💌 Alugar', url: 'https://wa.me/558199434137' }
    ],
    webFallbackTitle: 'Ações'
  }));
  assert.equal(content.buttons, undefined);
  assert.equal(content.nativeFlow, undefined);
  assert.match(content.text, /Envie: !aj colher/);
  assert.match(content.text, /Envie: !colher/);
  assert.match(content.text, /Acesse: https:\/\/wa\.me\/558199434137/);
  assert.doesNotMatch(content.text.split('\n').slice(1, -1).join('\n'), UNDECORATED_PINK);
});

test('detecção diferencia clientes Web e mobile', () => {
  assert.equal(isWebLikeDevice('web'), true);
  assert.equal(isWebLikeDevice('desktop'), true);
  assert.equal(isWebLikeDevice('android'), false);
  assert.equal(isWebLikeDevice('ios'), false);
});
