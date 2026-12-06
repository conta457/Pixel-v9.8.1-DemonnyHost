function editDistance(a, b) {
  const left = String(a || '').toLocaleLowerCase('pt-BR');
  const right = String(b || '').toLocaleLowerCase('pt-BR');
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const saved = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (left[i - 1] === right[j - 1] ? 0 : 1));
      previous = saved;
    }
  }
  return row[right.length];
}

/**
 * Registro dinâmico de comandos da Aiko V8.
 *
 * Cada cog/plugin ganha uma origem. Isso permite recarregar apenas um arquivo
 * sem reiniciar o WhatsApp e sem tocar nas pastas de sessão.
 */
export class CommandRegistry {
  #commands = new Map();
  #canonical = new Map();
  #sources = new Map();
  #activeSource = 'manual';
  #listCache = null;
  #shortAliasMap = null;
  #shortByCanonical = null;
  #revision = 0;

  register(definition) {
    const command = {
      category: 'geral',
      description: '',
      tip: '',
      usage: '',
      aliases: [],
      groupOnly: false,
      privateOnly: false,
      adminOnly: false,
      botAdminOnly: false,
      ownerOnly: false,
      vipOnly: false,
      cooldownMs: null,
      heavy: false,
      queueType: '',
      hidden: false,
      loadingHint: false,
      source: this.#activeSource,
      ...definition
    };

    if (!command.name || typeof command.execute !== 'function') {
      throw new TypeError('Comando inválido: name e execute são obrigatórios.');
    }

    command.name = String(command.name).trim().toLocaleLowerCase('pt-BR');
    command.aliases = [...new Set((command.aliases || [])
      .map((name) => String(name).trim().toLocaleLowerCase('pt-BR'))
      .filter((name) => name && name !== command.name))];
    command.category = String(command.category || 'geral').trim() || 'geral';
    command.description = String(command.description || '').trim();
    command.usage = String(command.usage || '').trim();
    command.source = String(command.source || this.#activeSource || 'manual');

    const names = [command.name, ...command.aliases];
    if (names.some((name) => !name || /\s/.test(name))) {
      throw new TypeError(`Comando com nome inválido: ${command.name}`);
    }
    if (command.groupOnly && command.privateOnly) {
      throw new TypeError(`Comando com permissões incompatíveis: ${command.name}`);
    }
    if (command.override === true) {
      const replacing = new Set(names.map((name) => this.#commands.get(name)).filter(Boolean));
      for (const existing of replacing) {
        for (const oldName of [existing.name, ...(existing.aliases || [])]) this.#commands.delete(oldName);
        this.#canonical.delete(existing.name);
        const sourceCommands = this.#sources.get(existing.source);
        sourceCommands?.delete(existing.name);
        if (sourceCommands && !sourceCommands.size) this.#sources.delete(existing.source);
      }
    }
    for (const name of names) {
      if (this.#commands.has(name)) {
        const existing = this.#commands.get(name);
        throw new Error(`Alias duplicado: ${name} (${existing.source} e ${command.source})`);
      }
    }

    for (const name of names) this.#commands.set(name, command);
    this.#canonical.set(command.name, command);
    const sourceCommands = this.#sources.get(command.source) || new Set();
    sourceCommands.add(command.name);
    this.#sources.set(command.source, sourceCommands);
    this.#touch();
    return this;
  }

  /** Executa o setup de um cog atribuindo automaticamente a origem. */
  async withSource(source, setup) {
    const previous = this.#activeSource;
    this.#activeSource = String(source || 'manual');
    try {
      return await setup();
    } finally {
      this.#activeSource = previous;
    }
  }

  unregisterSource(source) {
    const names = this.#sources.get(String(source)) || new Set();
    for (const canonicalName of names) {
      const command = this.#canonical.get(canonicalName);
      if (!command) continue;
      for (const name of [command.name, ...(command.aliases || [])]) this.#commands.delete(name);
      this.#canonical.delete(canonicalName);
    }
    this.#sources.delete(String(source));
    if (names.size) this.#touch();
    return names.size;
  }

  resolve(name) {
    const normalized = String(name || '').toLocaleLowerCase('pt-BR');
    const direct = this.#commands.get(normalized);
    if (direct) return direct;
    this.#ensureShortAliases();
    return this.#shortAliasMap.get(normalized);
  }

  /** Retorna o menor atalho disponível, inclusive o gerado automaticamente. */
  shortAliasFor(commandOrName) {
    const command = typeof commandOrName === 'object'
      ? commandOrName
      : (this.#canonical.get(String(commandOrName || '').toLocaleLowerCase('pt-BR')) || this.resolve(commandOrName));
    if (!command) return '';
    this.#ensureShortAliases();
    const options = [
      command.name,
      ...(command.aliases || []),
      this.#shortByCanonical.get(command.name)
    ].filter(Boolean);
    return options.sort((a, b) => a.length - b.length || a.localeCompare(b, 'pt-BR'))[0] || command.name;
  }

  list() {
    if (this.#listCache) return this.#listCache;
    this.#listCache = [...this.#canonical.values()]
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    return this.#listCache;
  }

  suggest(value, limit = 3) {
    const query = String(value || '').trim().toLocaleLowerCase('pt-BR');
    if (!query) return [];
    return this.list()
      .filter((command) => !command.hidden)
      .map((command) => {
        const names = [command.name, ...(command.aliases || [])];
        const score = Math.min(...names.map((name) => editDistance(query, name)));
        const prefixMatch = names.some((name) => name.startsWith(query) || query.startsWith(name));
        return { command, score: prefixMatch ? Math.max(0, score - 2) : score };
      })
      .filter(({ score }) => score <= Math.max(3, Math.ceil(query.length * 0.55)))
      .sort((a, b) => a.score - b.score || a.command.name.localeCompare(b.command.name, 'pt-BR'))
      .slice(0, Math.max(0, Number(limit) || 0))
      .map(({ command }) => command);
  }

  names({ includeGenerated = true } = {}) {
    if (!includeGenerated) return [...this.#commands.keys()];
    this.#ensureShortAliases();
    return [...new Set([...this.#commands.keys(), ...this.#shortAliasMap.keys()])];
  }

  sources() {
    return [...this.#sources.entries()].map(([source, names]) => ({ source, commands: [...names] }));
  }

  get revision() {
    return this.#revision;
  }

  /** Snapshot leve usado para restaurar o registro se um hot reload falhar. */
  snapshot() {
    return this.list().map((command) => ({ ...command, aliases: [...(command.aliases || [])] }));
  }

  restore(snapshot) {
    this.clear();
    for (const command of snapshot || []) {
      const source = command.source || 'restore';
      const previous = this.#activeSource;
      this.#activeSource = source;
      try { this.register(command); } finally { this.#activeSource = previous; }
    }
  }

  clear() {
    this.#commands.clear();
    this.#canonical.clear();
    this.#sources.clear();
    this.#touch();
  }

  #ensureShortAliases() {
    if (this.#shortAliasMap && this.#shortByCanonical) return;
    const generated = new Map();
    const byCanonical = new Map();
    const reserved = new Set(this.#commands.keys());
    const commands = [...this.#canonical.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

    const claim = (candidate, command) => {
      const alias = String(candidate || '').toLocaleLowerCase('pt-BR').replace(/[^a-z0-9_-]/g, '');
      if (!alias || alias === command.name || reserved.has(alias) || generated.has(alias)) return false;
      generated.set(alias, command);
      byCanonical.set(command.name, alias);
      reserved.add(alias);
      return true;
    };

    commands.forEach((command, index) => {
      // Um alias explícito mais curto já atende ao modo minimalista.
      const explicit = (command.aliases || [])
        .filter((alias) => alias.length < command.name.length)
        .sort((a, b) => a.length - b.length || a.localeCompare(b, 'pt-BR'))[0];
      if (explicit) {
        byCanonical.set(command.name, explicit);
        return;
      }
      if (command.name.length <= 2) {
        byCanonical.set(command.name, command.name);
        return;
      }

      const compact = command.name.replace(/[aeiou]/g, '');
      const candidates = [];
      candidates.push(command.name.slice(0, 2));
      if (compact.length >= 2) candidates.push(compact.slice(0, 2));
      candidates.push(
        `${command.name[0]}${command.name.at(-1)}`,
        `${command.name.slice(0, 2)}${command.name.at(-1)}`,
        `x${index.toString(36)}`,
        `q${index.toString(36)}`
      );
      if (!candidates.some((candidate) => claim(candidate, command))) {
        // Fallback determinístico e ainda curto para registros excepcionalmente grandes.
        let suffix = index;
        while (!claim(`z${suffix.toString(36)}`, command)) suffix += commands.length;
      }
    });

    this.#shortAliasMap = generated;
    this.#shortByCanonical = byCanonical;
  }

  #touch() {
    this.#revision += 1;
    this.#listCache = null;
    this.#shortAliasMap = null;
    this.#shortByCanonical = null;
  }
}
