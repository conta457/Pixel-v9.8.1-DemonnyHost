import { canonicalJid } from '../lib/permissions.js';

const ANSWERS = Object.freeze({
  sim: 0,
  s: 0,
  yes: 0,
  nao: 1,
  não: 1,
  n: 1,
  no: 1,
  'nao sei': 2,
  'não sei': 2,
  ns: 2,
  talvez: 2,
  'provavelmente sim': 3,
  provavelmente: 3,
  ps: 3,
  'provavelmente nao': 4,
  'provavelmente não': 4,
  pn: 4
});

function clean(value, max = 700) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([a-f0-9]+);/gi, (_match, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function normalizeAnswer(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[.!?*_~`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function match(html, regex, label) {
  const captures = String(html || '').match(regex)?.slice(1) || [];
  const found = captures.find(Boolean);
  if (!found) throw new Error(`Akinator não retornou ${label}.`);
  return clean(found, 2_000);
}

function asJson(text) {
  try { return JSON.parse(text); }
  catch { throw new Error('Akinator respondeu em um formato inesperado.'); }
}

function form(fields) {
  return new URLSearchParams(Object.entries(fields).map(([key, value]) => [key, String(value ?? '')])).toString();
}

function extractCookies(headers) {
  const getSetCookie = headers?.getSetCookie?.bind(headers);
  if (getSetCookie) return getSetCookie();
  const single = headers?.get?.('set-cookie');
  return single ? [single] : [];
}

class AkinatorWebClient {
  constructor({ region = 'pt', childMode = true, timeoutMs = 15_000 } = {}) {
    this.region = region;
    this.baseUrls = [...new Set([`https://${region}.akinator.com`, 'https://en.akinator.com'])];
    this.activeBaseUrl = this.baseUrls[0];
    this.childMode = childMode === true;
    this.timeoutMs = timeoutMs;
    this.currentStep = 0;
    this.progress = 0;
    this.question = '';
    this.answers = [];
    this.session = '';
    this.signature = '';
    this.cookies = new Map();
  }

  #cookieHeader() {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  }

  #storeCookies(response) {
    for (const line of extractCookies(response.headers)) {
      const pair = String(line).split(';', 1)[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (name) this.cookies.set(name, value);
    }
  }

  async #rawRequest(baseUrl, path, fields, { json = false, method = 'POST' } = {}) {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 Chrome/124 Safari/537.36 SakuraBot/4.4',
      Accept: json ? 'application/json, text/plain, */*' : 'text/html,application/xhtml+xml,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5'
    };
    const cookie = this.#cookieHeader();
    if (cookie) headers.Cookie = cookie;

    let url = `${baseUrl}${path}`;
    const init = { method, headers, signal: AbortSignal.timeout(this.timeoutMs), redirect: 'follow' };
    if (method === 'GET') {
      const query = form(fields);
      if (query) url += `${url.includes('?') ? '&' : '?'}${query}`;
    } else {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['X-Requested-With'] = 'XMLHttpRequest';
      init.body = form(fields);
    }

    const response = await fetch(url, init);
    this.#storeCookies(response);
    if (!response.ok) {
      const error = new Error(`Akinator HTTP ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    if (!text.trim()) throw new Error('Akinator respondeu sem conteúdo.');
    return json ? asJson(text) : text;
  }

  async #request(path, fields, options = {}) {
    return this.#rawRequest(this.activeBaseUrl, path, fields, options);
  }

  async start() {
    let lastError = null;
    for (const baseUrl of this.baseUrls) {
      this.activeBaseUrl = baseUrl;
      this.cookies.clear();
      try {
        let html;
        try {
          html = await this.#rawRequest(baseUrl, '/game', { sid: 1, cm: this.childMode ? 1 : 0 }, { method: 'POST' });
        } catch (error) {
          if (![403, 405, 500].includes(Number(error?.status))) throw error;
          html = await this.#rawRequest(baseUrl, '/game', { sid: 1, cm: this.childMode ? 1 : 0 }, { method: 'GET' });
        }
        this.question = match(html, /<p class="question-text" id="question-label">([\s\S]+?)<\/p>/i, 'a primeira pergunta');
        this.session = match(html, /(?:id=["']session["'][^>]*value=["']([^"']+)|session:\s*["']([^"']+))/i, 'a sessão');
        this.signature = match(html, /(?:id=["']signature["'][^>]*value=["']([^"']+)|signature:\s*["']([^"']+))/i, 'a assinatura');
        const answerPatterns = [
          /id="a_yes"[^>]*>([\s\S]+?)<\/a>/i,
          /id="a_no"[^>]*>([\s\S]+?)<\/a>/i,
          /id="a_dont_know"[^>]*>([\s\S]+?)<\/a>/i,
          /id="a_probably"[^>]*>([\s\S]+?)<\/a>/i,
          /id="a_probaly_not"[^>]*>([\s\S]+?)<\/a>/i
        ];
        this.answers = answerPatterns.map((pattern, index) => {
          try { return match(html, pattern, `a resposta ${index + 1}`); }
          catch { return ['Sim', 'Não', 'Não sei', 'Provavelmente', 'Provavelmente não'][index]; }
        });
        return this;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error('Akinator não respondeu.');
  }

  async step(answer) {
    const result = await this.#request('/answer', {
      step: this.currentStep,
      progression: this.progress,
      sid: 1,
      cm: this.childMode ? 1 : 0,
      answer,
      step_last_proposition: '',
      session: this.session,
      signature: this.signature
    }, { json: true });

    if (result?.completion && result.completion !== 'OK') throw new Error(`Akinator recusou a resposta (${result.completion}).`);
    if (result?.id_proposition || result?.id_base_proposition || result?.name_proposition) return { type: 'guess', value: result };
    this.currentStep = Number.parseInt(result?.step, 10) || (this.currentStep + 1);
    this.progress = Number.parseFloat(result?.progression) || this.progress;
    this.question = clean(result?.question, 1_000);
    if (!this.question) throw new Error('Akinator não enviou a próxima pergunta.');
    return { type: 'question', value: result };
  }
}

function sessionKey(chat, sender) {
  return `${String(chat || '')}:${canonicalJid(sender) || String(sender || '')}`;
}

function questionText(client) {
  const percent = Math.max(0, Math.min(100, Math.round(Number(client.progress) || 0)));
  return [
    '🧞 *AKINATOR*',
    '',
    `Pergunta *${Number(client.currentStep) + 1}*: ${client.question}`,
    `Progresso: *${percent}%*`,
    '',
    'Responda esta mensagem com:',
    '*sim* • *não* • *não sei* • *provavelmente* • *provavelmente não*',
    '',
    '_Para encerrar: responda “cancelar” ou use !aki cancelar._'
  ].join('\n');
}

function guessContent(guess = {}) {
  const name = clean(guess.name_proposition || guess.name || guess.pseudo || 'esse personagem', 180);
  const description = clean(guess.description_proposition || guess.description || '', 500);
  const photo = String(guess.photo || guess.absolute_picture_path || '').trim();
  const caption = [
    '🧞 *MEU PALPITE*',
    '',
    `Eu acho que é *${name}*!`,
    description || '',
    '',
    'Acertei? 🌸'
  ].filter(Boolean).join('\n');
  return photo && /^https?:\/\//i.test(photo)
    ? { image: { url: photo }, caption, skipCommandImage: true }
    : { text: caption, skipCommandImage: true };
}

export class AkinatorService {
  #sessions = new Map();
  #logger;
  #timeoutMs;
  #ttlMs;

  constructor({ logger = null, timeoutMs = 15_000, ttlMs = 30 * 60_000 } = {}) {
    this.#logger = logger;
    this.#timeoutMs = Math.max(5_000, Number(timeoutMs) || 15_000);
    this.#ttlMs = Math.max(5 * 60_000, Number(ttlMs) || 30 * 60_000);
  }

  get size() { this.#prune(); return this.#sessions.size; }

  async start(ctx) {
    const key = sessionKey(ctx.chat, ctx.sender);
    const existing = this.#sessions.get(key);
    if (existing?.busy) throw new Error('Seu Akinator ainda está processando a resposta anterior.');

    const client = new AkinatorWebClient({ region: 'pt', childMode: true, timeoutMs: this.#timeoutMs });
    await client.start();
    const entry = { client, lastMessageId: '', expiresAt: Date.now() + this.#ttlMs, busy: false };
    this.#sessions.set(key, entry);
    const sent = await ctx.send({ text: questionText(client), skipCommandImage: true });
    entry.lastMessageId = String(sent?.key?.id || '');
    return sent;
  }

  async cancel({ chat, sender, send = null } = {}) {
    const deleted = this.#sessions.delete(sessionKey(chat, sender));
    if (send) await send({ text: deleted ? '🎐 Partida do Akinator cancelada.' : 'Não existe uma partida sua ativa.', skipCommandImage: true });
    return deleted;
  }

  async handleReply({ chat, sender, text, quotedMessageId, send } = {}) {
    this.#prune();
    const key = sessionKey(chat, sender);
    const entry = this.#sessions.get(key);
    if (!entry || !quotedMessageId || quotedMessageId !== entry.lastMessageId) return false;

    const normalized = normalizeAnswer(text);
    if (['cancelar', 'parar', 'sair', 'fim'].includes(normalized)) {
      this.#sessions.delete(key);
      await send({ text: '🎐 Partida do Akinator cancelada.', skipCommandImage: true });
      return true;
    }

    const answer = ANSWERS[normalized];
    if (answer == null) {
      await send({
        text: '🧞 Responda somente com *sim*, *não*, *não sei*, *provavelmente*, *provavelmente não* ou *cancelar*.',
        skipCommandImage: true
      });
      return true;
    }

    if (entry.busy) return true;
    entry.busy = true;
    try {
      const result = await entry.client.step(answer);
      entry.expiresAt = Date.now() + this.#ttlMs;
      if (result.type === 'guess') {
        this.#sessions.delete(key);
        await send(guessContent(result.value));
        return true;
      }
      const sent = await send({ text: questionText(entry.client), skipCommandImage: true });
      entry.lastMessageId = String(sent?.key?.id || '');
      return true;
    } catch (error) {
      this.#sessions.delete(key);
      this.#logger?.warn?.({ err: error, chat, sender }, 'Akinator falhou durante a partida');
      await send({
        text: `🥺 O Akinator perdeu a conexão: ${clean(error?.message || error, 180)}\nUse *!aki* para começar novamente.`,
        skipCommandImage: true
      });
      return true;
    } finally {
      entry.busy = false;
    }
  }

  #prune() {
    const now = Date.now();
    for (const [key, entry] of this.#sessions) {
      if (entry.expiresAt <= now) this.#sessions.delete(key);
    }
  }
}

export { AkinatorWebClient, normalizeAnswer, questionText, guessContent };
