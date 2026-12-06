import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerCore } from '../src/commands/core.js';
import { normalizeInteractiveTheme } from '../src/events/message-handler.js';
import { PINK_SIGILS } from '../src/lib/sakura-style.js';
import { buildAfkActiveText, buildAfkNoticeText, buildAfkReturnText } from '../src/lib/afk.js';

function makeContext(registry) {
  const sent = [];
  return {
    sent,
    ctx: {
      config: {
        name: 'Aiko', version: '8.1.4', prefix: '!',
        owners: ['558199434137'], assetsPath: '/arquivo-inexistente'
      },
      store: { snapshot: () => ({ global: {} }) },
      registry,
      argText: 'economia 99', args: ['economia', '99'], command: 'menu',
      device: 'android', isOwner: true, isRegistered: true,
      send: async (content) => { sent.push(content); return content; },
      reply: async () => {}
    }
  };
}

test('categoria envia todos os comandos numa única lista, sem paginação', async () => {
  const registry = new CommandRegistry();
  registerCore(registry);
  for (let index = 1; index <= 47; index += 1) {
    registry.register({
      name: `eco${String(index).padStart(2, '0')}`,
      category: 'economia',
      description: `Comando econômico número ${index}.`,
      execute: async () => {}
    });
  }

  const { ctx, sent } = makeContext(registry);
  await registry.resolve('menu').execute(ctx);
  assert.equal(sent.length, 1);

  const payload = sent[0];
  assert.doesNotMatch(payload.text, /Página|Próxima página|Página anterior/u);
  assert.doesNotMatch(payload.text, /sem páginas|categoria sem páginas/iu);

  const listButton = payload.nativeFlow[0];
  const rows = listButton.sections.flatMap((section) => section.rows);
  for (let index = 1; index <= 47; index += 1) {
    const name = `eco${String(index).padStart(2, '0')}`;
    assert.ok(rows.some((row) => row.id === `!aj ${registry.shortAliasFor(name)}`));
  }
  assert.ok(rows.some((row) => row.id === '!menu'));
  assert.ok(listButton.sections.length >= 3);
  assert.ok(listButton.sections.every((section) => section.rows.length <= 20));
});

test('listas nativeFlow recebem o tema Aiko e não repetem o cabeçalho COMANDOS', () => {
  const result = normalizeInteractiveTheme({
    nativeFlow: [{
      text: 'Ver comandos',
      sections: [{
        title: 'Economia',
        rows: [
          { header: 'COMANDOS', title: '!apostar', description: 'Aposta Pétalas.', id: '!aj apostar' },
          { header: 'COMANDOS', title: '!bico', description: 'Faz um bico.', id: '!aj bico' }
        ]
      }]
    }]
  });

  const section = result.nativeFlow[0].sections[0];
  assert.ok(PINK_SIGILS.some((sigil) => section.title.startsWith(sigil)));
  assert.deepEqual(section.rows.map((row) => row.title), ['!apostar', '!bico']);
  for (const row of section.rows) {
    assert.equal('header' in row, false);
  }
});

test('avisos AFK usam a moldura da Aiko no celular', () => {
  const now = Date.now();
  const returned = buildAfkReturnText('558199434137@s.whatsapp.net', now - 5_400_000, { device: 'android' });
  const active = buildAfkActiveText('558199434137@s.whatsapp.net', 'Almoço', { device: 'android' });
  const notice = buildAfkNoticeText([
    { jid: '558199434137@s.whatsapp.net', since: now - 3_600_000, reason: 'Almoço' }
  ], { device: 'android' });

  for (const text of [returned, active, notice]) {
    assert.match(text, /╭━━⪩ 🌸 \*𝐀𝐅𝐊\* ⪨━━/u);
    assert.match(text, /┃ 🌸⃞⵿፝֟͡░͡ /u);
    assert.match(text, /╰━━⪩ 🎀 ⪨━━/u);
    assert.doesNotMatch(text, /✅|💤/u);
  }
  assert.match(returned, /voltou[\s\S]*após/u);
  assert.match(active, /agora está[\s\S]*AFK/u);
  assert.match(notice, /está AFK[\s\S]*há/u);
});
