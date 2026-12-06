import { loadConfig } from '../src/config.js';
import { JsonStore } from '../src/lib/json-store.js';

const config = loadConfig();
const store = new JsonStore(config.statePath, { flushDelayMs: 500 });
await store.load();
const status = store.databaseStatus();
const integrity = store.databaseIntegrityCheck();
console.log(JSON.stringify({ integrity, status }, null, 2));
await store.close();
if (!integrity.ok) process.exitCode = 1;
