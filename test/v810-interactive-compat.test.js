import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertInteractiveForWeb,
  convertLegacyButtonsToNativeFlow
} from '../src/events/message-handler.js';

test('botões legados e listas são convertidos para nativeFlow puro', () => {
  const result = convertLegacyButtonsToNativeFlow({
    text: 'Menu',
    buttons: [
      { buttonText: { displayText: 'Abrir menu' }, buttonId: '!menu' },
      { text: 'Copiar sugestão', copy: '!sugestao minha ideia' },
      { text: 'Categorias', sections: [{ title: 'Menu', rows: [{ title: 'Geral', id: '!m principal' }] }] }
    ]
  });

  assert.equal('buttons' in result, false);
  assert.equal(result.nativeFlow.length, 3);
  assert.ok(result.nativeFlow.some((button) => button.id === '!menu'));
  assert.ok(result.nativeFlow.some((button) => button.copy === '!sugestao minha ideia'));
  assert.ok(result.nativeFlow.some((button) => Array.isArray(button.sections)));
});

test('fallback do WhatsApp Web conserva comandos e texto copiado', () => {
  const result = convertInteractiveForWeb({
    text: 'Central',
    nativeFlow: [
      { text: 'Suporte', id: '!suporte' },
      { text: 'Sugestão', copy: '!sugestao escreva aqui' }
    ],
    webFallbackTitle: 'Opções'
  });

  assert.equal(result.nativeFlow, undefined);
  assert.match(result.text, /Envie: !suporte/);
  assert.match(result.text, /Copie: !sugestao escreva aqui/);
});
