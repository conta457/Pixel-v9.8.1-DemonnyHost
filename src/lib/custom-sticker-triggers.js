import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

function normalizeTrigger(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[*_~`]/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function slug(value) {
  return normalizeTrigger(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42) || 'reacao';
}

async function atomicWriteJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temp, file);
}

export class CustomStickerTriggerStore {
  #rootDir;
  #directory;
  #manifest;
  #logger;
  #loaded = false;
  #items = new Map();
  #phraseCandidates = null;

  constructor({ rootDir, logger = null } = {}) {
    this.#rootDir = path.resolve(rootDir || process.cwd());
    this.#directory = path.join(this.#rootDir, 'data', 'figurinhas-palavras');
    this.#manifest = path.join(this.#rootDir, 'data', 'figurinhas-palavras.json');
    this.#logger = logger;
  }

  get directory() { return this.#directory; }
  get manifestPath() { return this.#manifest; }

  async load() {
    if (this.#loaded) return this;
    this.#loaded = true;
    let parsed = {};
    try { parsed = JSON.parse(await fs.readFile(this.#manifest, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') this.#logger?.warn?.({ err: error }, 'Não foi possível ler as figurinhas por palavra');
    }
    const source = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    for (const [key, value] of Object.entries(source)) {
      const trigger = normalizeTrigger(value?.trigger || key);
      const filename = path.basename(String(value?.file || ''));
      if (!trigger || !filename) continue;
      this.#items.set(trigger, {
        trigger,
        file: filename,
        createdAt: value?.createdAt || null,
        updatedAt: value?.updatedAt || null
      });
    }
    return this;
  }

  #orderedCandidates() {
    if (this.#phraseCandidates) return this.#phraseCandidates;
    this.#phraseCandidates = [...this.#items.values()]
      .filter((entry) => entry?.trigger)
      .sort((a, b) => {
        const aw = a.trigger.split(/\s+/).length;
        const bw = b.trigger.split(/\s+/).length;
        return (bw - aw) || (b.trigger.length - a.trigger.length) || a.trigger.localeCompare(b.trigger, 'pt-BR');
      });
    return this.#phraseCandidates;
  }

  #invalidateIndex() {
    this.#phraseCandidates = null;
  }

  async #save() {
    const output = {};
    for (const [trigger, entry] of [...this.#items.entries()].sort(([a], [b]) => a.localeCompare(b, 'pt-BR'))) {
      output[trigger] = { ...entry };
    }
    await atomicWriteJson(this.#manifest, output);
  }

  async list() {
    await this.load();
    return [...this.#items.values()]
      .map((entry) => ({ ...entry, absolutePath: path.join(this.#directory, entry.file) }))
      .sort((a, b) => a.trigger.localeCompare(b.trigger, 'pt-BR'));
  }

  async get(triggerValue) {
    await this.load();
    const trigger = normalizeTrigger(triggerValue);
    const entry = this.#items.get(trigger);
    return entry ? { ...entry, absolutePath: path.join(this.#directory, entry.file) } : null;
  }

  async resolve(text, { allowPhrase = true } = {}) {
    await this.load();
    const normalized = normalizeTrigger(text);
    if (!normalized) return null;

    const exact = this.#items.get(normalized);
    if (exact) {
      return {
        ...exact,
        absolutePath: path.join(this.#directory, exact.file),
        matchType: 'exact',
        matchedTrigger: normalized
      };
    }
    if (!allowPhrase) return null;

    // Gatilhos personalizados sempre têm prioridade sobre os padrões do código.
    // Frases maiores vencem frases menores, evitando que "boa" roube o lugar de
    // "boa noite". Palavras únicas só entram em mensagens curtas para não reagir
    // a qualquer conversa longa que contenha uma palavra comum.
    const words = normalized.split(/\s+/).filter(Boolean);
    const surrounded = ` ${normalized} `;
    const candidates = this.#orderedCandidates();

    for (const entry of candidates) {
      const triggerWords = entry.trigger.split(/\s+/).filter(Boolean);
      if (triggerWords.length === 1 && words.length > 3) continue;
      if (!surrounded.includes(` ${entry.trigger} `)) continue;
      return {
        ...entry,
        absolutePath: path.join(this.#directory, entry.file),
        matchType: 'phrase',
        matchedTrigger: entry.trigger
      };
    }
    return null;
  }

  async read(triggerValue) {
    const entry = await this.get(triggerValue);
    if (!entry) return null;
    try { return await fs.readFile(entry.absolutePath); }
    catch (error) {
      this.#logger?.warn?.({ err: error, trigger: entry.trigger }, 'Figurinha por palavra não encontrada no disco');
      return null;
    }
  }

  async set(triggerValue, buffer) {
    await this.load();
    const trigger = normalizeTrigger(triggerValue);
    if (!trigger) throw new Error('Informe uma palavra ou frase válida.');
    if (!Buffer.isBuffer(buffer) || buffer.length < 64) throw new Error('A figurinha recebida está vazia ou inválida.');
    if (buffer.length > 12 * 1024 * 1024) throw new Error('A figurinha precisa ter no máximo 12 MB.');

    await fs.mkdir(this.#directory, { recursive: true });
    const previous = this.#items.get(trigger);
    const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 10);
    const filename = `${slug(trigger)}-${hash}.webp`;
    const destination = path.join(this.#directory, filename);
    const temp = `${destination}.tmp-${process.pid}`;
    await fs.writeFile(temp, buffer);
    await fs.rename(temp, destination);

    const now = new Date().toISOString();
    this.#items.set(trigger, {
      trigger,
      file: filename,
      createdAt: previous?.createdAt || now,
      updatedAt: now
    });
    this.#invalidateIndex();
    await this.#save();

    if (previous?.file && previous.file !== filename) {
      await fs.rm(path.join(this.#directory, path.basename(previous.file)), { force: true }).catch(() => {});
    }
    return { replaced: Boolean(previous), ...(await this.get(trigger)) };
  }

  async remove(triggerValue) {
    await this.load();
    const trigger = normalizeTrigger(triggerValue);
    const previous = this.#items.get(trigger);
    if (!previous) return false;
    this.#items.delete(trigger);
    this.#invalidateIndex();
    await this.#save();
    await fs.rm(path.join(this.#directory, path.basename(previous.file)), { force: true }).catch(() => {});
    return true;
  }

  async rename(fromValue, toValue) {
    await this.load();
    const from = normalizeTrigger(fromValue);
    const to = normalizeTrigger(toValue);
    if (!from || !to) throw new Error('Informe a palavra atual e a nova palavra.');
    const entry = this.#items.get(from);
    if (!entry) throw new Error(`Não existe figurinha configurada para “${from}”.`);
    if (from !== to && this.#items.has(to)) throw new Error(`Já existe uma figurinha configurada para “${to}”.`);
    this.#items.delete(from);
    this.#items.set(to, { ...entry, trigger: to, updatedAt: new Date().toISOString() });
    this.#invalidateIndex();
    await this.#save();
    return this.get(to);
  }
}

export { normalizeTrigger as normalizeCustomStickerTrigger };
