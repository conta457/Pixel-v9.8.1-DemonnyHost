#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function cleanPhone(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function validateName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > 60 || /[\r\n\x00-\x1f]/.test(name)) {
    throw new Error('O nome precisa ter entre 1 e 60 caracteres, sem quebra de linha.');
  }
  return name;
}

function validatePrefix(value) {
  const prefix = String(value ?? '').trim();
  if (prefix.length < 1 || prefix.length > 4 || /[\p{L}\p{N}\s\x00-\x1f]/u.test(prefix)) {
    throw new Error('Use um prefixo de 1 a 4 símbolos, como ?, !, . ou #.');
  }
  return prefix;
}

function validatePhone(value) {
  const number = cleanPhone(value);
  if (!/^[1-9]\d{9,14}$/.test(number)) {
    throw new Error('Informe um número internacional válido: DDI + DDD + número, de 10 a 15 dígitos.');
  }
  return number;
}

async function firstRunSetup({
  root = PROJECT_ROOT,
  env = process.env,
  input = process.stdin,
  output = process.stdout,
  force = false,
  ask = null
} = {}) {
  const destination = path.join(root, 'config', 'bot.json');
  const templateFile = path.join(root, 'config', 'bot.example.json');
  const alreadyExists = fs.existsSync(destination);
  if (alreadyExists && !force) return { status: 'existing', file: destination };

  const defaults = JSON.parse(fs.readFileSync(templateFile, 'utf8'));
  const config = alreadyExists ? JSON.parse(fs.readFileSync(destination, 'utf8')) : defaults;
  const interactive = Boolean(input?.isTTY && output?.isTTY);
  const requiredEnv = ['AIKO_BOT_NAME', 'AIKO_PREFIX', 'AIKO_OWNER_NUMBER'];
  if (!interactive && !ask && requiredEnv.some((key) => !String(env[key] || '').trim())) {
    throw new Error('Primeiro início sem terminal interativo. Configure AIKO_BOT_NAME, AIKO_PREFIX e AIKO_OWNER_NUMBER no painel, ou execute npm run setup em um terminal.');
  }

  output.write('\n💜 PIXEL • CONFIGURAÇÃO INICIAL\n');
  output.write('Defina a identidade do seu bot. Pressione Enter para aceitar o valor sugerido.\n\n');

  const rl = !ask && interactive ? readline.createInterface({ input, output, terminal: true }) : null;
  const askValue = async (title, fallback, validator, envValue) => {
    if (envValue !== undefined && String(envValue).trim()) return validator(envValue);
    if (!ask && !rl) return validator(fallback);
    while (true) {
      const response = ask ? await ask(title, fallback) : await rl.question(`${title} [${fallback}]: `);
      try { return validator(String(response ?? '').trim() || fallback); }
      catch (error) { output.write(`⚠️ ${error.message}\n`); }
    }
  };

  try {
    const name = await askValue('1. Nome do bot', config.name || 'Pixel', validateName, env.AIKO_BOT_NAME);
    const prefix = await askValue('2. Prefixo dos comandos', config.prefix || '?', validatePrefix, env.AIKO_PREFIX);
    const owner = await askValue('3. Número do dono (DDI+DDD)', config.owners?.[0] || config.creator?.number || '558120117088', validatePhone, env.AIKO_OWNER_NUMBER);
    const suggestedCreatorName = config.creator?.number === owner
      ? (config.creator?.name || 'Criador') : 'Criador';
    const creatorName = await askValue('4. Nome do criador', suggestedCreatorName, validateName, env.AIKO_CREATOR_NAME);
    const creator = await askValue('5. Número do criador (DDI+DDD)', owner, validatePhone, env.AIKO_CREATOR_NUMBER);

    const next = {
      ...config,
      name,
      prefix,
      setupComplete: true,
      owners: [...new Set([owner, creator])],
      creator: { ...config.creator, name: creatorName, number: creator }
    };
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    if (alreadyExists) {
      const backupFile = `${destination}.setup-backup-${Date.now()}`;
      fs.copyFileSync(destination, backupFile, fs.constants.COPYFILE_EXCL);
      output.write('🛡️ Cópia de segurança da configuração anterior criada.\n');
    }
    const temporary = `${destination}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, destination);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch {}
      throw error;
    }
    output.write(`✅ Bot configurado: ${name} | prefixo ${prefix}.\n`);
    output.write('📱 Próximo passo: conectar o WhatsApp pelo código de pareamento.\n\n');
    return { status: alreadyExists ? 'updated' : 'created', file: destination, name, prefix };
  } finally {
    rl?.close();
  }
}

if (require.main === module) {
  firstRunSetup({ force: process.argv.includes('--reconfigure') }).catch((error) => {
    console.error(`[CONFIGURAÇÃO] ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { firstRunSetup, validateName, validatePrefix, validatePhone };
