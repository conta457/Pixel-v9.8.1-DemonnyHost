import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createDatabasePackage,
  databaseBackupFileName,
  inspectDatabasePackage,
  restoreDatabasePackage
} from '../src/lib/database-package.js';

const root = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..'));
const importDir = path.join(root, '.sakura-import');
const pending = path.join(importDir, 'pending.sakuradb.gz');

try {
  await fs.access(pending);
} catch {
  process.exit(0);
}

const incoming = await fs.readFile(pending);
const inspected = await inspectDatabasePackage(incoming);
const backupDir = path.join(root, '.sakura-backups');
await fs.mkdir(backupDir, { recursive: true });
const recoveryName = `antes-importacao-${databaseBackupFileName()}`;
const current = await createDatabasePackage(root, { botVersion: 'pre-import' });
await fs.writeFile(path.join(backupDir, recoveryName), current, { mode: 0o600 });

await restoreDatabasePackage(root, incoming);
await fs.rm(pending, { force: true });
await fs.writeFile(path.join(importDir, 'last-import.json'), `${JSON.stringify({
  importedAt: new Date().toISOString(),
  files: inspected.files.length,
  bytes: inspected.totalBytes,
  recovery: `.sakura-backups/${recoveryName}`
}, null, 2)}\n`, 'utf8');

console.log(`${inspected.files.length} banco(s) importado(s); backup anterior preservado.`);
