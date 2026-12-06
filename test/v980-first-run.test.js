import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { firstRunSetup, validateName, validatePrefix, validatePhone } = require('../scripts/first-run-setup.cjs');
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiko-first-run-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'config'));
  fs.copyFileSync(path.join(projectRoot, 'config/bot.example.json'), path.join(root, 'config/bot.example.json'));
  const output = { isTTY: false, write() {} };
  return { root, output, destination: path.join(root, 'config/bot.json') };
}

test('primeiro início pergunta nome, prefixo, número do dono e nome/número do criador', async (t) => {
  const { root, output, destination } = fixture(t);
  const answers = ['Estrela-MD', '!', '5581999999999', 'Lucas mods (vini)', '558120117088'];
  const labels = [];
  const result = await firstRunSetup({ root, output, input: {}, env: {}, ask: async (label) => {
    labels.push(label);
    return answers.shift();
  } });
  const config = JSON.parse(fs.readFileSync(destination, 'utf8'));
  assert.equal(result.status, 'created');
  assert.equal(labels.length, 5);
  assert.equal(config.name, 'Estrela-MD');
  assert.equal(config.prefix, '!');
  assert.equal(config.setupComplete, true);
  assert.deepEqual(config.owners, ['5581999999999', '558120117088']);
  assert.deepEqual(config.creator, { name: 'Lucas mods (vini)', number: '558120117088' });
  assert.equal(fs.statSync(destination).mode & 0o777, 0o600);
});

test('primeira execução sem terminal pede variáveis da host e não salva valores sem escolha', async (t) => {
  const { root, output, destination } = fixture(t);
  await assert.rejects(firstRunSetup({ root, output, input: {}, env: {} }), /AIKO_BOT_NAME/);
  assert.equal(fs.existsSync(destination), false);
});

test('configuração nova sugere Pixel e Vinício sem alterar o número do dono', async (t) => {
  const { root, output, destination } = fixture(t);
  await firstRunSetup({ root, output, input: {}, env: {}, ask: async () => '' });
  const config = JSON.parse(fs.readFileSync(destination, 'utf8'));
  assert.equal(config.name, 'Pixel');
  assert.equal(config.prefix, '?');
  assert.deepEqual(config.creator, { name: 'Vinício', number: '558120117088' });
  assert.deepEqual(config.owners, ['558120117088']);
});

test('DemonnyHost aceita configuração automática por variáveis, sem prender o console', async (t) => {
  const { root, output, destination } = fixture(t);
  const env = {
    AIKO_BOT_NAME: 'Luna-MD', AIKO_PREFIX: '#', AIKO_OWNER_NUMBER: '+55 (81) 99999-9999',
    AIKO_CREATOR_NAME: 'Lucas mods', AIKO_CREATOR_NUMBER: '558120117088'
  };
  await firstRunSetup({ root, output, input: {}, env });
  const config = JSON.parse(fs.readFileSync(destination, 'utf8'));
  assert.equal(config.name, 'Luna-MD');
  assert.equal(config.prefix, '#');
  assert.deepEqual(config.owners, ['5581999999999', '558120117088']);
  assert.equal(config.creator.name, 'Lucas mods');
});

test('bot já configurado não é alterado em reinícios nem na atualização', async (t) => {
  const { root, output, destination } = fixture(t);
  const original = JSON.parse(fs.readFileSync(path.join(root, 'config/bot.example.json'), 'utf8'));
  original.name = 'Meu bot antigo';
  original.prefix = '$';
  original.pairingNumber = '5581999999999';
  fs.writeFileSync(destination, JSON.stringify(original));
  const before = fs.readFileSync(destination, 'utf8');
  const result = await firstRunSetup({ root, output, input: {}, env: {} });
  assert.equal(result.status, 'existing');
  assert.equal(fs.readFileSync(destination, 'utf8'), before);
});

test('reconfiguração explícita preserva outras opções e cria backup', async (t) => {
  const { root, output, destination } = fixture(t);
  const initial = JSON.parse(fs.readFileSync(path.join(root, 'config/bot.example.json'), 'utf8'));
  initial.customField = { untouched: true };
  fs.writeFileSync(destination, JSON.stringify(initial));
  await firstRunSetup({ root, output, input: {}, force: true, env: {
    AIKO_BOT_NAME: 'Aiko Nova', AIKO_PREFIX: '.', AIKO_OWNER_NUMBER: '5581999999999',
    AIKO_CREATOR_NAME: 'Outro criador', AIKO_CREATOR_NUMBER: '5581888888888'
  } });
  const next = JSON.parse(fs.readFileSync(destination, 'utf8'));
  assert.equal(next.name, 'Aiko Nova');
  assert.equal(next.prefix, '.');
  assert.equal(next.setupComplete, true);
  assert.deepEqual(next.owners, ['5581999999999', '5581888888888']);
  assert.deepEqual(next.customField, { untouched: true });
  assert.ok(fs.readdirSync(path.join(root, 'config')).some((name) => name.startsWith('bot.json.setup-backup-')));
});

test('validação impede números e prefixos errados antes de criar a configuração', () => {
  assert.equal(validatePhone('+55 (81) 2011-7088'), '558120117088');
  assert.equal(validatePrefix('?'), '?');
  assert.equal(validateName('Vini-MD'), 'Vini-MD');
  assert.throws(() => validatePhone('123'), /10 a 15/);
  assert.throws(() => validatePrefix('abc'), /símbolos/);
  assert.throws(() => validateName(' '), /nome/);
});
