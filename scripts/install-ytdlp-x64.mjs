#!/usr/bin/env node
import { loadConfig } from '../src/config.js';
import { diagnoseYtDlp, runtimeMediaInfo, updateYtDlp } from '../src/lib/downloader.js';

const runtime = runtimeMediaInfo();
if (!runtime.supported) {
  console.error(`[ERRO] Este instalador é exclusivo para Linux x64. Detectado: ${runtime.platform}/${runtime.arch}`);
  process.exit(1);
}

try {
  console.log('🌸 Baixando o yt-dlp oficial Linux x64...');
  const config = loadConfig();
  await updateYtDlp(config);
  const info = await diagnoseYtDlp(config);
  console.log(`yt-dlp ${info.version} pronto em ${info.command}`);
} catch (error) {
  console.error(`[ERRO] Não foi possível preparar o yt-dlp: ${error?.message || error}`);
  process.exit(1);
}
