import fs from 'node:fs/promises';
import path from 'node:path';
import { getTargetJids } from '../lib/permissions.js';
import { displayTag, digitsFromJid } from '../lib/message.js';

export function requireText(ctx, message = 'Digite um texto depois do comando.') {
  if (!ctx.argText) throw new Error(message);
  return ctx.argText;
}

export function requireTargets(ctx, message = 'Marque, responda ou informe o número da pessoa.') {
  const targets = getTargetJids(ctx);
  if (!targets.length) throw new Error(message);
  return targets;
}

export function onOff(value) {
  const normalized = String(value || '').toLocaleLowerCase('pt-BR');
  if (['on', '1', 'sim', 'ativar', 'ligar'].includes(normalized)) return true;
  if (['off', '0', 'nao', 'não', 'desativar', 'desligar'].includes(normalized)) return false;
  return null;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

export function mentionText(jids) {
  return jids.map(displayTag).join(' ');
}

export function pick(array) {
  return array[Math.floor(Math.random() * array.length)];
}

export function percent() {
  return Math.floor(Math.random() * 101);
}

export async function listFilesRecursive(dir) {
  const output = [];
  async function walk(current) {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else output.push(full);
    }
  }
  try { await walk(dir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return output;
}

export function jidLabel(jid) {
  return digitsFromJid(jid) || jid;
}
