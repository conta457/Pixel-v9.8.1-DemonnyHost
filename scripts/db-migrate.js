import { loadConfig } from '../src/config.js';
import { JsonStore } from '../src/lib/json-store.js';

const config = loadConfig();
const store = new JsonStore(config.statePath, { flushDelayMs: 500 });
await store.load();
const status = store.rebuildCriticalDatabase();
await store.close();

console.log('Migração crítica concluída.');
console.log(JSON.stringify(status, null, 2));
