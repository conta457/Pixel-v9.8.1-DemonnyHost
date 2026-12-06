import { createInterface } from 'node:readline/promises';

export function normalizePairingNumber(value) {
  return String(value ?? '').replace(/\D/g, '');
}

export function validatePairingNumber(value) {
  const number = normalizePairingNumber(value);
  if (!/^\d{10,15}$/.test(number)) {
    throw new Error('Número inválido para pareamento. Informe DDI + DDD + número (ex.: 5581999999999).');
  }
  return number;
}

export function pairingNumberFromArgs(args = []) {
  const names = new Set(['--number', '--phone', '--pairing-number']);
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index]);
    if (names.has(arg)) {
      if (!args[index + 1] || String(args[index + 1]).startsWith('--')) {
        throw new Error(`Faltou informar o número após ${arg}.`);
      }
      return String(args[index + 1]);
    }
    for (const name of names) {
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    }
  }
  return '';
}

export function formatPairingCode(code) {
  const clean = String(code ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.match(/.{1,4}/g)?.join('-') || clean;
}

export async function resolvePairingTarget(config, {
  args = process.argv.slice(2),
  input = process.stdin,
  output = process.stdout,
  prompt = null
} = {}) {
  const cliNumber = pairingNumberFromArgs(args);
  const configuredNumber = config.pairingNumber || '';
  const enabled = args.includes('--pair') || Boolean(cliNumber || configuredNumber);
  if (!enabled) return { enabled: false, number: null };

  let number = cliNumber || configuredNumber;
  if (!number && args.includes('--pair')) {
    const suggested = normalizePairingNumber(config.creator?.number || config.owners?.[0] || '');
    if (prompt) {
      number = (await prompt(suggested)) || suggested;
    } else if (input.isTTY && output.isTTY) {
      const reader = createInterface({ input, output });
      try {
        const answer = await reader.question(
          `\n[PAREAMENTO] Número do WhatsApp do bot (DDI+DDD+número)${suggested ? ` [${suggested}]` : ''}: `
        );
        number = answer.trim() || suggested;
      } finally {
        reader.close();
      }
    } else {
      number = suggested;
      if (number) output.write(`[PAREAMENTO] Usando o número ${number} (sem terminal interativo).\n`);
    }
  }

  return { enabled: true, number: validatePairingNumber(number) };
}
