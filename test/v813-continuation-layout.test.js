import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSakuraLayout, sakuraText } from '../src/lib/sakura-style.js';

test('continuações preservam somente a barra lateral', () => {
  const text = sakuraText(
    'Use os botões para abrir categorias, suporte ou copiar o modelo de sugestão.',
    { title: 'CENTRAL', width: 24 }
  );
  const body = text.split('\n').filter((line) => line.startsWith('┃ '));

  assert.ok(body.length >= 4);
  assert.match(body[0], /^┃ 🌸⃞⵿፝֟͡░͡ /u);
  assert.ok(body.slice(1).every((line) => /^┃ (?!🌸⃞|🎀⃞|🩷⃞)/u.test(line)));
});

test('normalizar novamente não cria novo emoji nas continuações', () => {
  const once = sakuraText(
    'Uma frase longa precisa continuar em outras linhas sem repetir o ornamento decorativo.',
    { title: 'TESTE', width: 24 }
  );
  const twice = normalizeSakuraLayout(once, { width: 24 });
  const sigils = twice.match(/[🌸🎀🩷]⃞⵿፝֟͡░͡/gu) || [];

  assert.equal(sigils.length, 1);
  assert.equal(twice, once);
});
