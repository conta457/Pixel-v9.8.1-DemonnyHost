import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const readJson = async (relative) => {
  try { return JSON.parse(await fs.readFile(path.join(root, relative), 'utf8')); }
  catch (error) { failures.push(`${relative} inválido: ${error.message}`); return {}; }
};
const pkg = await readJson('package.json');
const bot = await readJson('config/bot.json');
if (!/^[a-z0-9][a-z0-9._-]*-md$/.test(String(pkg.name || ''))) failures.push('O pacote precisa usar o padrão exemplo-md.');
// O usuário pode personalizar o nome e manter configurações antigas após um patch.
if (bot.version !== pkg.version) console.warn(`[AVISO] bot.json ainda indica v${bot.version || '?'}; o código instalado é v${pkg.version}. Os dados foram preservados.`);
if (pkg.dependencies?.['@itsliaaa/baileys'] !== '0.5.6') failures.push('@itsliaaa/baileys precisa estar fixado em 0.5.6.');
if (pkg.scripts?.start !== 'node scripts/start-bot.cjs') failures.push('O npm start não aponta para scripts/start-bot.cjs.');
for (const relative of ['src/index.js','src/config.js','src/events/message-handler.js','src/commands/core.js','src/lib/terminal-ui.js','src/lib/sakura-style.js','scripts/start-bot.cjs','scripts/preflight-update.cjs','assets/menu.jpg','assets/audios-ready/menu.mp3','assets/FIGURINHAS/identidade/1.webp','data/audio-triggers.json','data/figurinhas-palavras.json']) {
  try { const stat = await fs.stat(path.join(root, relative)); if (!stat.isFile() || stat.size < 1) failures.push(`Arquivo vazio: ${relative}`); }
  catch { failures.push(`Arquivo obrigatório ausente: ${relative}`); }
}
for (const relative of ['package.json','package-lock.json','config/bot.json','config/ai.json','config/commands.json','config/media.json','data/audio-triggers.json','data/figurinhas-palavras.json','data/fun-images.json']) await readJson(relative);
const launcher = await fs.readFile(path.join(root,'scripts/start-bot.cjs'),'utf8').catch(()=> '');
for (const forbidden of ['Acervo de áudio restaurado','FFmpeg npm pronto','Inicialização protegida','start-blackout.cjs']) if (launcher.includes(forbidden)) failures.push(`Mensagem ou launcher antigo encontrado: ${forbidden}`);
for (const relative of ['scripts/start-bot.cjs','scripts/preflight-update.cjs','src/index.js','src/lib/terminal-ui.js','src/lib/sakura-style.js','src/commands/core.js','src/events/message-handler.js']) {
  const result = spawnSync(process.execPath, ['--check', path.join(root, relative)], { encoding: 'utf8' });
  if (result.status !== 0) failures.push(`Erro de sintaxe em ${relative}: ${String(result.stderr || result.stdout).trim()}`);
}
const lock = await fs.readFile(path.join(root,'package-lock.json'),'utf8').catch(()=> '');
if (/packages\.applied-caas|internal\.api\.openai\.org/.test(lock)) failures.push('package-lock.json aponta para um registro interno.');
if (failures.length) { console.error(failures.map(item => `[ERRO] ${item}`).join('\n')); process.exit(1); }
console.log(`${bot.name || pkg.name} íntegro | mídia individual | launcher validado.`);
