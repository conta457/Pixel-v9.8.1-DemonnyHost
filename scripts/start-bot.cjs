#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const { packageVersion, readMetadata, snapshotCurrent, restoreCurrent } = require('./update-safety.cjs');
const root = path.resolve(__dirname, '..');
const launcher = path.join(root, 'scripts', 'start-bot.cjs');
process.chdir(root);

function fail(message, code = 1) { console.error(`[ERRO] ${message}`); process.exit(code); }
function versionOk() { const [major, minor] = process.versions.node.split('.').map(Number); return major > 20 || (major === 20 && minor >= 20); }
if (!versionOk()) fail(`Node.js ${process.version} incompatível. Use Node.js 20.20 ou superior.`);
function copyIfMissing(source, destination) { if (fs.existsSync(destination) || !fs.existsSync(source)) return; fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.copyFileSync(source, destination); }
function writeJsonIfMissing(destination, value) { if (fs.existsSync(destination)) return; fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.writeFileSync(destination, `${JSON.stringify(value, null, 2)}
`, 'utf8'); }
function runNodeScript(file,args=[],options={}) { return spawnSync(process.execPath,[file,...args],{cwd:root,stdio:options.stdio||'inherit',env:{...process.env,...(options.env||{})}}); }
function reexecAfterRollback(reason) {
  if (process.env.BOT_ROLLBACK_ATTEMPT === '1') return false;
  try { restoreCurrent({ reason }); const result=spawnSync(process.execPath,[launcher,...process.argv.slice(2)],{cwd:root,stdio:'inherit',env:{...process.env,BOT_ROLLBACK_ATTEMPT:'1'}}); process.exit(result.status==null?1:result.status); }
  catch { return false; }
}
for (const dir of ['config','data','sessions']) fs.mkdirSync(path.join(root,dir),{recursive:true});
// Primeira instalação: a pessoa escolhe nome, prefixo, dono e criador antes
// de salvar config/bot.json. Atualizações nunca repetem este assistente.
if (!fs.existsSync(path.join(root,'config','bot.json'))
    && process.env.BOT_BOOTSTRAP_ONLY!=='1'
    && process.env.SAKURA_BOOTSTRAP_ONLY!=='1') {
  const setup = runNodeScript(path.join(root,'scripts','first-run-setup.cjs'));
  if (setup.error || setup.status !== 0) fail('Complete a configuração inicial para iniciar o bot. Confira a mensagem acima.',setup.status||1);
}
// Preserve user-installed yt-dlp environments across restarts and updates.
for (const n of ['bot','ai','commands','contracts','media','panel','security']) copyIfMissing(path.join(root,'config',`${n}.example.json`),path.join(root,'config',`${n}.json`));
// Migração única e limitada ao prefixo antigo da Aiko. Nenhum outro campo,
// sessão, credencial ou dado pessoal é alterado durante a atualização.
const botConfigPath=path.join(root,'config','bot.json');
try {
  const oldText=fs.readFileSync(botConfigPath,'utf8');
  const oldConfig=JSON.parse(oldText);
  if(oldConfig.prefix==='.' && oldConfig.setupComplete!==true) {
    const backupDir=path.join(root,'.sakura-backups');
    fs.mkdirSync(backupDir,{recursive:true});
    const backupFile=path.join(backupDir,'bot-antes-prefixo-interrogacao.json');
    if(!fs.existsSync(backupFile))fs.copyFileSync(botConfigPath,backupFile);
    const revised=oldText.replace(/("prefix"\s*:\s*)"\."/, '$1"?"');
    const temp=`${botConfigPath}.${process.pid}.tmp`;
    fs.writeFileSync(temp,revised,'utf8');
    fs.renameSync(temp,botConfigPath);
    console.log('[CONFIG] Prefixo atualizado de . para ?; backup criado.');
  }
} catch(error) { console.warn(`[CONFIG] Não foi possível migrar o prefixo: ${error.message}`); }
copyIfMissing(path.join(root,'config','groq-keys.example.json'),path.join(root,'config','groq-keys.json'));
copyIfMissing(path.join(root,'data','state.example.json'),path.join(root,'data','state.json'));
const defaults=path.join(root,'defaults');
for (const rel of ['data/audio-triggers.json','data/classic-menus.json','data/figurinhas-palavras.json','data/fun-images.json','data/group-plugins/index.json','assets/menu.jpg']) copyIfMissing(path.join(defaults,rel),path.join(root,rel));
writeJsonIfMissing(path.join(root,'data','ai-memory.json'),{version:7,directives:[],chats:{},members:{},feedback:{}});
const required=['pino/package.json','@ffmpeg-installer/ffmpeg/package.json','@itsliaaa/baileys/package.json','qrcode-terminal/package.json','@cacheable/node-cache/package.json','@hapi/boom/package.json','node-sqlite3-wasm/package.json'];
const dependenciesReady=()=>required.every(rel=>fs.existsSync(path.join(root,'node_modules',rel)));
if (!dependenciesReady()) {
  console.log('[DEPENDÊNCIAS] instalando pacotes necessários...');
  const npm=process.platform==='win32'?'npm.cmd':'npm';
  const result=spawnSync(npm,['install','--omit=dev','--no-audit','--no-fund'],{cwd:root,stdio:'inherit',env:{...process.env,npm_config_engine_strict:'false'}});
  if (result.error || result.status!==0 || !dependenciesReady()) fail('Não foi possível instalar as dependências.',result.status||1);
}
function prepareFfmpeg() {
  const installer=require('@ffmpeg-installer/ffmpeg'); const source=installer&&installer.path;
  if (!source || !fs.existsSync(source)) throw new Error('binário do FFmpeg npm não encontrado');
  const runtimeDir=path.join(os.tmpdir(),"aiko-md-runtime-bin");
  const runtimePath=path.join(runtimeDir,process.platform==='win32'?'ffmpeg.exe':'ffmpeg'); fs.mkdirSync(runtimeDir,{recursive:true});
  const sourceStat=fs.statSync(source); const runtimeStat=fs.existsSync(runtimePath)?fs.statSync(runtimePath):null;
  if (!runtimeStat || runtimeStat.size!==sourceStat.size || runtimeStat.mtimeMs<sourceStat.mtimeMs) { const temp=`${runtimePath}.${process.pid}.tmp`; fs.copyFileSync(source,temp); if(process.platform!=='win32')fs.chmodSync(temp,0o755); fs.renameSync(temp,runtimePath); }
  if(process.platform!=='win32')fs.chmodSync(runtimePath,0o755);
  const check=spawnSync(runtimePath,['-version'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:process.env});
  if(check.error||check.status!==0) throw check.error||new Error(String(check.stderr||'').trim()||`FFmpeg terminou com código ${check.status}`);
  return {path:runtimePath,source};
}
try { const ffmpeg=prepareFfmpeg(); process.env.SAKURA_FFMPEG_PATH=ffmpeg.path; process.env.FFMPEG_PATH=ffmpeg.path; process.env.SAKURA_FFMPEG_SOURCE=ffmpeg.source; } catch(error) { fail(`FFmpeg indisponível: ${error.message||error}`); }
try { require('node-sqlite3-wasm'); } catch(error) { fail(`SQLite WebAssembly indisponível: ${error.message||error}`); }
// The import command writes here; keep this path in sync with apply-database-import.mjs.
const pendingImport=path.join(root,'.sakura-import','pending.sakuradb.gz');
if(fs.existsSync(pendingImport)) { const result=runNodeScript(path.join(root,'scripts','apply-database-import.mjs'),[root]); if(result.error||result.status!==0) fail('A importação dos bancos falhou.',result.status||1); }
const preflight=runNodeScript(path.join(root,'scripts','preflight-update.cjs'),[],{stdio:'pipe'});
if(preflight.error||preflight.status!==0) { const details=[preflight.stdout,preflight.stderr].map(v=>String(v||'').trim()).filter(Boolean).join('\n'); if(details)console.error(details); if(readMetadata().current&&reexecAfterRollback('preflight-failed'))process.exit(1); fail('A inicialização não passou pela verificação de segurança.',preflight.status||1); }
if(process.env.BOT_BOOTSTRAP_ONLY==='1'||process.env.SAKURA_BOOTSTRAP_ONLY==='1') process.exit(0);
const installedVersion=packageVersion(); const metadata=readMetadata(); const previous=metadata.current?.version||null; const isCandidate=Boolean(previous&&previous!==installedVersion);
// Keep all connection flags (including --number) when launching and restarting the bot.
const childArgs=['--disable-warning=ExperimentalWarning',path.join(root,'src','index.js'),...process.argv.slice(2)];
const child=spawn(process.execPath,childArgs,{cwd:root,stdio:'inherit',env:process.env}); let shuttingDown=false,stable=false;
const stableTimer=setTimeout(()=>{ if(child.exitCode!=null||child.killed)return; try{snapshotCurrent({version:installedVersion,reason:'stable-boot-30s'});stable=true;}catch{} },30000); stableTimer.unref?.();
for(const signal of ['SIGINT','SIGTERM','SIGHUP']) process.on(signal,()=>{shuttingDown=true;clearTimeout(stableTimer);child.kill(signal);});
child.on('exit',(code,signal)=>{ clearTimeout(stableTimer); if(!shuttingDown&&code===76){const r=spawnSync(process.execPath,[launcher,...process.argv.slice(2)],{cwd:root,stdio:'inherit',env:{...process.env,BOT_CONTROLLED_RESTART:'1'}});process.exit(r.status==null?1:r.status);} if(!shuttingDown&&!stable&&isCandidate&&code!==0){if(reexecAfterRollback(`early-crash-${code??signal??'unknown'}`))return;} if(signal)process.kill(process.pid,signal);else process.exit(code==null?1:code); });
