import sqliteModule from 'node-sqlite3-wasm';

const { Database: WasmDatabase } = sqliteModule;

function valuesFrom(args) {
  if (args.length === 0) return undefined;
  if (args.length === 1) return args[0];
  return args;
}

/**
 * Camada pequena que reproduz a parte síncrona usada pelo node:sqlite.
 * O backend é SQLite WebAssembly com acesso direto a arquivo, sem addon nativo.
 */
export class DatabaseSyncCompat {
  #db;

  constructor(file, options = {}) {
    this.#db = new WasmDatabase(file, {
      fileMustExist: options.fileMustExist === true,
      readOnly: options.readOnly === true || options.readonly === true
    });
  }

  exec(sql) {
    return this.#db.exec(sql);
  }

  prepare(sql) {
    const db = this.#db;
    return Object.freeze({
      run(...args) { return db.run(sql, valuesFrom(args)); },
      get(...args) { return db.get(sql, valuesFrom(args)); },
      all(...args) { return db.all(sql, valuesFrom(args)); }
    });
  }

  close() {
    return this.#db.close();
  }
}

export { WasmDatabase };
