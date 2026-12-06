import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import pkg from '../package.json' with { type: 'json' };
import { compactPetalValues, SAKURA_MOBILE_BODY_WIDTH, SAKURA_WEB_BODY_WIDTH } from '../src/lib/sakura-style.js';

const core = fs.readFileSync(new URL('../src/commands/core.js', import.meta.url), 'utf8');
const economy = fs.readFileSync(new URL('../src/cogs/economy-v5.js', import.meta.url), 'utf8');
const ranks = fs.readFileSync(new URL('../src/cogs/ranks-v451.js', import.meta.url), 'utf8');

test('V8.10.0 usa layout compacto e símbolo de Pétalas', () => {
  assert.equal(pkg.version, '8.10.0');
  assert.equal(compactPetalValues('Saldo: *3.656 Pétalas*'), 'Saldo: *₱3.656*');
  assert.ok(SAKURA_MOBILE_BODY_WIDTH >= 90);
  assert.ok(SAKURA_WEB_BODY_WIDTH >= 110);
});

test('menu principal mostra somente informações essenciais e dono sem mention wrapper', () => {
  const menuBlock = core.slice(core.indexOf('function menuCaption'), core.indexOf('async function sendCategorySelector'));
  assert.match(menuBlock, /\*Nome:\*/);
  assert.match(menuBlock, /\*Versão:\*/);
  assert.match(menuBlock, /\*Prefixo:\*/);
  assert.match(menuBlock, /\*Donos:\*/);
  assert.match(menuBlock, /\*Registro:\*/);
  assert.doesNotMatch(menuBlock, /\*Device:\*/);
  assert.doesNotMatch(menuBlock, /mentions: owners/);
});

test('ranking usa ₱, oito posições e largura protegida', () => {
  assert.match(economy, /RANKING ₱/u);
  assert.match(economy, /slice\(0, 8\)/);
  assert.match(economy, /sakuraWidth: 60/);
  assert.match(ranks, /RANKING ₱/u);
  assert.match(ranks, /₱\$\{row\.value/);
});
