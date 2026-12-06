import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatPairingCode,
  normalizePairingNumber,
  pairingNumberFromArgs,
  resolvePairingTarget,
  validatePairingNumber
} from '../src/lib/pairing-code.js';

const config = { creator: { number: '558120117088' }, owners: ['558120117088'], pairingNumber: '' };

test('pareamento desativado mantém inicialização normal com QR', async () => {
  const result = await resolvePairingTarget(config, { args: [] });
  assert.deepEqual(result, { enabled: false, number: null });
});

test('npm run pair pergunta o telefone e permite aceitar o padrão do criador', async () => {
  let suggested;
  const result = await resolvePairingTarget(config, {
    args: ['--pair'],
    prompt: async (defaultNumber) => { suggested = defaultNumber; return ''; }
  });
  assert.equal(suggested, '558120117088');
  assert.equal(result.enabled, true);
  assert.equal(result.number, '558120117088');
});

test('número digitado no prompt substitui o número do criador', async () => {
  const result = await resolvePairingTarget(config, {
    args: ['--pair'], prompt: async () => '+55 (81) 99999-9999'
  });
  assert.equal(result.number, '5581999999999');
});

test('número CLI substitui config sem precisar perguntar', async () => {
  const result = await resolvePairingTarget({ ...config, pairingNumber: '5581888888888' }, {
    args: ['--pair', '--number', '+55 (81) 99999-9999'],
    prompt: async () => { throw new Error('Não deve perguntar'); }
  });
  assert.equal(result.number, '5581999999999');
  assert.equal(pairingNumberFromArgs(['--pair', '--number=5581999999999']), '5581999999999');
  assert.equal(pairingNumberFromArgs(['--phone', '5581999999999']), '5581999999999');
  assert.equal(pairingNumberFromArgs(['--pairing-number=5581999999999']), '5581999999999');
});

test('configuração de telefone ativa código mesmo sem --pair', async () => {
  const result = await resolvePairingTarget({ ...config, pairingNumber: '5581777777777' }, { args: [] });
  assert.deepEqual(result, { enabled: true, number: '5581777777777' });
});

test('sem terminal, --pair usa telefone do criador sem travar', async () => {
  let output = '';
  const result = await resolvePairingTarget(config, {
    args: ['--pair'], input: { isTTY: false }, output: { isTTY: false, write: (line) => { output += line; } }
  });
  assert.equal(result.number, '558120117088');
  assert.match(output, /sem terminal interativo/);
});

test('números inválidos são rejeitados antes de chamar WhatsApp', async () => {
  assert.equal(normalizePairingNumber(' +55 (81) 20117-088 '), '558120117088');
  assert.equal(validatePairingNumber('558120117088'), '558120117088');
  assert.throws(() => validatePairingNumber('55'), /Número inválido/);
  assert.throws(() => pairingNumberFromArgs(['--pair', '--number']), /Faltou informar/);
  await assert.rejects(
    resolvePairingTarget(config, { args: ['--pair'], prompt: async () => 'qualquer coisa' }),
    /Número inválido/
  );
});

test('código exibido em grupos de quatro caracteres', () => {
  assert.equal(formatPairingCode('a1b2c3d4'), 'A1B2-C3D4');
  assert.equal(formatPairingCode('ABCD-EFGH'), 'ABCD-EFGH');
});

test('launcher encaminha argumentos e runtime aguarda evento de conexão', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const launcher = await fs.readFile(path.join(root, 'scripts/start-bot.cjs'), 'utf8');
  const runtime = await fs.readFile(path.join(root, 'src/lib/dual-runtime.js'), 'utf8');
  assert.match(launcher, /childArgs=.*\.\.\.process\.argv\.slice\(2\)/);
  assert.match(runtime, /connection === 'connecting'\) requestPairingWhenReady\(\)/);
  assert.match(runtime, /if \(!state\.creds\.registered && !runtime\.pairingTarget\)/);
  assert.match(runtime, /clearPairingTimer\(\)/);
});
