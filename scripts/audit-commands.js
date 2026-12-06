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
  groupPlugins: { status: { available: false, plugins: 0, groups: 0, timeoutMs: 0 }, list: () => [], async install() {}, async remove() {} },
  safetyLimits: { assertAddAllowed() {}, async waitBulkStep() {}, assertReviverAllowed() {} },
  clearCaches: () => 0
};
const loader = new CogLoader({ rootDir: config.rootDir, registry, services, logger });
services.cogLoader = loader;
const loaded = await loader.loadAll();
const commands = registry.list();
const aliases = commands.reduce((total, command) => total + (command.aliases?.length || 0), 0);
const missingDescriptions = [];
const invalidPermissions = [];
const malformedNames = [];
for (const command of commands) {
  if (typeof command.execute !== 'function') throw new Error(`Comando sem execute: ${command.name}`);
  if (registry.resolve(command.name) !== command) throw new Error(`Resolução quebrada: ${command.name}`);
  for (const alias of command.aliases || []) if (registry.resolve(alias) !== command) throw new Error(`Alias quebrado: ${alias}`);
  if (!String(command.description || '').trim()) missingDescriptions.push(command.name);
  if (command.groupOnly && command.privateOnly) invalidPermissions.push(command.name);
  if ([command.name, ...(command.aliases || [])].some((name) => /\s/.test(String(name)))) malformedNames.push(command.name);
}
if (invalidPermissions.length) throw new Error(`Comandos com permissões contraditórias: ${invalidPermissions.join(', ')}`);
if (malformedNames.length) throw new Error(`Comandos com espaços nos nomes: ${malformedNames.join(', ')}`);
const requiredCommands = ['brat', 'brat2', 'figefeito', 'statusauto', 'baixarbancos', 'importarbancos', 'play'];
for (const name of requiredCommands) {
  if (!registry.resolve(name)) throw new Error(`Comando obrigatório ausente: ${name}`);
}
const removedPlaceholders = ['matrix', 'glitch', 'wasted', 'procurado', 'hitler', 'borrar', 'trigger', 'neon3d'];
for (const name of removedPlaceholders) {
  if (registry.resolve(name)) throw new Error(`Placeholder de imagem ainda registrado: ${name}`);
}
console.log(`${loaded.files} módulos carregados.`);
console.log(`${commands.length} comandos e ${aliases} aliases auditados.`);
console.log(`${missingDescriptions.length} comandos sem descrição: ${missingDescriptions.slice(0, 25).join(', ') || 'nenhum'}`);
