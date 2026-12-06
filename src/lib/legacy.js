/**
 * A V8 não cria comandos falsos para nomes antigos. O menu contém apenas
 * comandos registrados e executáveis.
 */
export function loadLegacyCommands() {
  return new Set();
}
