import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { CogLoader } from '../src/core/cog-loader.js';
import { loadLegacyCommands } from '../src/lib/legacy.js';

const config = loadConfig();
const registry = new CommandRegistry();
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const services = {
  config, registry, logger,
  legacyCommands: loadLegacyCommands(config.rootDir),
  store: { snapshot: () => ({ global: {} }) },
  assets: null,
  ai: { async addApiKey() {}, maskedKeys: () => [], async removeApiKey() {}, async flush() {} },
  groupPlugins: { status: { available: false, plugins: 0, groups: 0 }, list: () => [], async install() {}, async remove() {} },
  safetyLimits: { assertAddAllowed() {}, async waitBulkStep() {}, assertReviverAllowed() {} },
  clearCaches: () => 0
};
const loader = new CogLoader({ rootDir: config.rootDir, registry, services, logger });
services.cogLoader = loader;
await loader.loadAll();

const commands = registry.list();
const categories = new Map();
for (const command of commands) {
  if (!command.description || typeof command.execute !== 'function') {
    throw new Error(`Comando incompleto: ${command.name}`);
  }
  const current = categories.get(command.category) || [];
  current.push(command);
  categories.set(command.category, current);
}

const access = (command) => [
  command.ownerOnly && 'dono',
  command.adminOnly && 'admin',
  command.botAdminOnly && 'bot admin',
  command.vipOnly && 'VIP',
  command.groupOnly && 'grupo',
  command.privateOnly && 'privado'
].filter(Boolean).join(', ') || 'público';

const lines = [
  `# Catálogo completo — ${config.name} v${config.version}`,
  '',
  `${commands.length} comandos registrados, ${commands.reduce((count, command) => count + command.aliases.length, 0)} aliases e ${categories.size} categorias.`,
  '',
  `Prefixo atual: \`${config.prefix}\`. Para procurar um comando, use \`${config.prefix}ajuda NOME\`.`,
  '',
  'Este catálogo é gerado diretamente dos módulos executáveis; comandos de dono são identificados para evitar confusão.',
  ''
];

for (const [category, entries] of [...categories.entries()].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))) {
  lines.push(`## ${category}`, '');
  for (const command of entries) {
    const model = `${config.prefix}${command.name}${command.usage ? ` ${command.usage}` : ''}`;
    lines.push(`- **\`${model}\`** — ${command.description.replace(/\s+/g, ' ')}`);
    lines.push(`  - Acesso: ${access(command)}${command.aliases.length ? ` · Atalhos: ${command.aliases.map((alias) => `\`${config.prefix}${alias}\``).join(', ')}` : ''}`);
  }
  lines.push('');
}

const output = path.join(config.rootDir, 'docs', 'CATALOGO-COMANDOS.md');
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, `${lines.join('\n')}\n`, 'utf8');
console.log(`Catálogo reconstruído: ${commands.length} comandos em ${output}`);
