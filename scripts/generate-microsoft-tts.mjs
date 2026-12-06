import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
const out=path.resolve('assets/audios/tts'); await fs.mkdir(out,{recursive:true});
const lines={bemvinda:'Olá! Seja bem-vinda ao grupo.',menu:'Menu aberto com sucesso.',erro:'Desculpe, ocorreu um erro ao executar o comando.',apenasadm:'Este comando pode ser usado apenas por administradores.'};
for (const [name,text] of Object.entries(lines)) await new Promise((ok,fail)=>{const p=spawn('npx',['--yes','edge-tts','--voice','pt-BR-FranciscaNeural','--text',text,'--write-media',path.join(out,name+'.mp3')],{stdio:'inherit'});p.on('exit',c=>c===0?ok():fail(new Error('edge-tts '+c)));});
console.log('Áudios Microsoft TTS gerados em',out);
