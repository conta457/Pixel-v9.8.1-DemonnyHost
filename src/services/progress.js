/**
 * Compatibilidade silenciosa. Os comandos podem reportar progresso internamente,
 * mas a V8 não envia telas, dicas nem barras de carregamento ao WhatsApp.
 */
export class ProgressMessage {
  constructor() { this.closed = false; }
  async start() { return this; }
  async update() { return this; }
  async finish() { this.closed = true; return this; }
  async fail() { this.closed = true; return this; }
}
export function createProgressFactory() {
  return () => new ProgressMessage();
}
