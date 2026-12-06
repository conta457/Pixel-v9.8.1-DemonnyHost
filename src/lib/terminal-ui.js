const TITLE = "AIKO-MD";
let bootShown = false;

function line(value = '') { return String(value || '').trim(); }

export function showBootScreen({ name = "Aiko-MD", version = '', node = process.version, prefix = '!' } = {}) {
  if (bootShown) return;
  bootShown = true;
  console.log(`
╭━━━〔 💜 AIKO-MD 💜 〕━━━╮`);
  console.log(`┃  Autoria  Drux e Lucas`);
  console.log(`┃  Versão   ${version || 'desconhecida'}`);
  console.log(`┃  Node     ${node}`);
  console.log(`┃  Prefixo  ${prefix}`);
  console.log(`╰━━━〔 ✦ ${name} ✦ 〕━━━╯
`);
}

export function showQrNotice(name = "Aiko-MD") { console.log(`[QR] ${line(name)} pronto para leitura.`); }
export function showConnected({ name = "Aiko-MD", commands = 0, user = '' } = {}) {
  const number = String(user || '').split('@')[0].split(':')[0];
  console.log(`[ONLINE] ${line(name)} | ${commands} comandos${number ? ` | ${number}` : ''}`);
}
export function showDisconnected(reason = '') { console.log(`[CONEXÃO] desconectado${reason ? ` | código ${reason}` : ''}; reconectando.`); }
export function showPairingCode(code, name = "Aiko-MD") { console.log(`[PAREAMENTO] ${line(name)} | ${code}`); }
export function showFatal(error) { console.error(`[ERRO] ${error?.message || error}`); }
