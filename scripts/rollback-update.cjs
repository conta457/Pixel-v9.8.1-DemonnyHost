#!/usr/bin/env node
'use strict';

const { restorePrevious, status } = require('./update-safety.cjs');

try {
  const before = status();
  console.log(`Versão instalada: ${before.installedVersion}`);
  const restored = restorePrevious({ reason: 'manual-npm-rollback' });
  console.log(`Rollback concluído para a versão ${restored.version}.`);
  console.log('Reinicie o servidor para usar a versão restaurada.');
} catch (error) {
  console.error(`[ERRO] Não foi possível fazer rollback: ${error.message}`);
  process.exit(1);
}
