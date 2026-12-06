import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { JsonStore } from '../src/lib/json-store.js';

const config = loadConfig();
const store = new JsonStore(config.statePath, { flushDelayMs: 500 });
await store.load();
await store.flush();
const directory = path.join(config.rootDir, 'data', 'backups');
await fs.mkdir(directory, { recursive: true });
const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d{3}Z$/, 'Z');
const destination = path.join(directory, `sakura-db-${stamp}.sqlite`);
console.log(store.backupDatabase(destination));
await store.close();
