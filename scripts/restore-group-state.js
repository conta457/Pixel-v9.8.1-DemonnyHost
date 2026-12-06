import fs from 'node:fs/promises';
import path from 'node:path';
import { mergeGroupStates } from '../src/services/group-state-recovery.js';

const [stateFile, ...candidateFiles] = process.argv.slice(2);
if (!stateFile) {
  console.error('Uso: node scripts/restore-group-state.js data/state.json [backup1.json ...]');
  process.exit(2);
}

async function readJson(file, fallback = null) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    console.warn(`Ignorando backup inválido ${file}: ${error.message}`);
    return fallback;
  }
}

const current = await readJson(stateFile, {});
const backups = [];
for (const file of candidateFiles) {
  const parsed = await readJson(file, null);
  if (parsed?.groups && typeof parsed.groups === 'object') backups.push(parsed);
}

const result = mergeGroupStates(current, backups);
await fs.mkdir(path.dirname(stateFile), { recursive: true });
const temp = `${stateFile}.tmp-${process.pid}`;
await fs.writeFile(temp, `${JSON.stringify(result.state, null, 2)}\n`, 'utf8');
await fs.rename(temp, stateFile);
console.log(`GROUP_RECOVERY restored=${result.restoredGroups} complemented=${result.complementedGroups} backups=${backups.length}`);
