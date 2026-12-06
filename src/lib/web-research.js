const DEFAULTS = Object.freeze({
  enabled: true,
  autoSearch: true,
  timeoutMs: 9_000,
  cacheTtlMs: 3 * 60_000,
  sportsCacheTtlMs: 45_000,
  maxResults: 5,
  defaultTimezone: 'America/Recife'
});

const TIMEZONE_ALIASES = Object.freeze({
  recife: 'America/Recife',
  pernambuco: 'America/Recife',
  'sao jose da coroa grande': 'America/Recife',
  'são josé da coroa grande': 'America/Recife',
  maceio: 'America/Maceio',
  'maceió': 'America/Maceio',
  fortaleza: 'America/Fortaleza',
  natal: 'America/Fortaleza',
  'joao pessoa': 'America/Fortaleza',
  'joão pessoa': 'America/Fortaleza',
  salvador: 'America/Bahia',
  brasilia: 'America/Sao_Paulo',
  'brasília': 'America/Sao_Paulo',
  'sao paulo': 'America/Sao_Paulo',
  'são paulo': 'America/Sao_Paulo',
  rio: 'America/Sao_Paulo',
  'rio de janeiro': 'America/Sao_Paulo',
  manaus: 'America/Manaus',
  acre: 'America/Rio_Branco',
  'rio branco': 'America/Rio_Branco',
  lisboa: 'Europe/Lisbon',
  londres: 'Europe/London',
  paris: 'Europe/Paris',
  madrid: 'Europe/Madrid',
  roma: 'Europe/Rome',
  berlim: 'Europe/Berlin',
  toquio: 'Asia/Tokyo',
  'tóquio': 'Asia/Tokyo',
  tokyo: 'Asia/Tokyo',
  seul: 'Asia/Seoul',
  pequim: 'Asia/Shanghai',
  xangai: 'Asia/Shanghai',
  'nova york': 'America/New_York',
  'new york': 'America/New_York',
  miami: 'America/New_York',
  'los angeles': 'America/Los_Angeles',
  mexico: 'America/Mexico_City',
  'cidade do mexico': 'America/Mexico_City',
  'buenos aires': 'America/Argentina/Buenos_Aires'
});

const LEAGUES = Object.freeze({
  'soccer/bra.1': 'Brasileirão Série A',
  'soccer/bra.2': 'Brasileirão Série B',
  'soccer/conmebol.libertadores': 'Libertadores',
  'soccer/fifa.world': 'Copa do Mundo',
  'soccer/uefa.champions': 'Champions League',
  'soccer/eng.1': 'Premier League',
  'soccer/esp.1': 'La Liga',
  'soccer/ita.1': 'Serie A Italiana',
  'soccer/ger.1': 'Bundesliga',
  'soccer/fra.1': 'Ligue 1',
  'basketball/nba': 'NBA',
  'football/nfl': 'NFL'
});

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/\s+/g, ' ')
    .trim();
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([a-f0-9]+);/gi, (_match, code) => String.fromCodePoint(Number.parseInt(code, 16)));
}

function cleanText(value, max = 900) {
  return decodeHtml(value)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanUrl(value) {
  const raw = decodeHtml(value).trim();
  if (!raw) return '';
  try {
    const url = new URL(raw, 'https://duckduckgo.com');
    const redirected = url.searchParams.get('uddg');
    const candidate = redirected ? decodeURIComponent(redirected) : url.href;
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    return parsed.href;
  } catch {
    return '';
  }
}

function formatDateForEspn(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

function dateRange(daysBefore = 2, daysAfter = 2) {
  const now = new Date();
  const start = new Date(now.getTime() - daysBefore * 86_400_000);
  const end = new Date(now.getTime() + daysAfter * 86_400_000);
  return `${formatDateForEspn(start)}-${formatDateForEspn(end)}`;
}

function parseRss(xml, limit = 5) {
  const items = [];
  const blocks = String(xml || '').match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const block of blocks) {
    const field = (name) => {
      const match = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
      return match ? match[1] : '';
    };
    const title = cleanText(field('title'), 240);
    const url = cleanUrl(field('link'));
    const snippet = cleanText(field('description'), 700);
    const publishedAt = cleanText(field('pubDate'), 100);
    const source = cleanText(field('source'), 100);
    if (!title || !url) continue;
    items.push({ title, url, snippet, publishedAt, source });
    if (items.length >= limit) break;
  }
  return items;
}

function parseDuckDuckGo(html, limit = 5) {
  const source = String(html || '');
  const links = [...source.matchAll(/<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  const snippets = [...source.matchAll(/<(?:a|div)\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi)]
    .map((match) => cleanText(match[1], 700));
  const output = [];
  for (let index = 0; index < links.length; index += 1) {
    const url = cleanUrl(links[index][1]);
    const title = cleanText(links[index][2], 240);
    if (!url || !title) continue;
    output.push({ title, url, snippet: snippets[index] || '', publishedAt: '', source: '' });
    if (output.length >= limit) break;
  }
  return output;
}


function parseWikipedia(data, limit = 5) {
  const rows = Array.isArray(data?.query?.search) ? data.query.search : [];
  return rows.slice(0, limit).map((row) => ({
    title: cleanText(row.title, 240),
    url: Number.isFinite(Number(row.pageid)) ? `https://pt.wikipedia.org/?curid=${Number(row.pageid)}` : '',
    snippet: cleanText(row.snippet, 700),
    publishedAt: cleanText(row.timestamp, 100),
    source: 'Wikipédia'
  })).filter((item) => item.title && item.url);
}

function parseDuckDuckGoApi(data, limit = 5) {
  const output = [];
  if (data?.AbstractText && data?.AbstractURL) {
    output.push({
      title: cleanText(data.Heading || 'Resposta direta', 240),
      url: cleanUrl(data.AbstractURL),
      snippet: cleanText(data.AbstractText, 700),
      publishedAt: '',
      source: cleanText(data.AbstractSource || 'DuckDuckGo', 120)
    });
  }
  const walk = (rows) => {
    for (const row of Array.isArray(rows) ? rows : []) {
      if (output.length >= limit) break;
      if (Array.isArray(row?.Topics)) walk(row.Topics);
      else if (row?.Text && row?.FirstURL) output.push({
        title: cleanText(String(row.Text).split(' - ')[0], 240),
        url: cleanUrl(row.FirstURL),
        snippet: cleanText(row.Text, 700),
        publishedAt: '',
        source: 'DuckDuckGo'
      });
    }
  };
  walk(data?.RelatedTopics);
  return output.filter((item) => item.title && item.url).slice(0, limit);
}

function parseGdelt(data, limit = 10) {
  const rows = Array.isArray(data?.articles) ? data.articles : [];
  return rows.map((row) => ({
    title: cleanText(row?.title, 240),
    url: cleanUrl(row?.url),
    snippet: cleanText([row?.domain, row?.sourcecountry, row?.language].filter(Boolean).join(' • '), 500),
    publishedAt: cleanText(row?.seendate || row?.date || '', 100),
    source: cleanText(row?.domain || 'GDELT', 120)
  })).filter((item) => item.title && item.url).slice(0, limit);
}

function itemSource(item) {
  if (item?.source) return cleanText(item.source, 120);
  try {
    return new URL(item?.url || '').hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function timestampOf(value) {
  const timestamp = Date.parse(String(value || ''));
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function mergeUniqueItems(groups, limit = 5) {
  const seen = new Set();
  return groups
    .flat()
    .map((item) => ({ ...item, source: itemSource(item) }))
    .filter((item) => {
      const key = normalizeText(item.url || item.title);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => timestampOf(b.publishedAt) - timestampOf(a.publishedAt))
    .slice(0, limit);
}

function newsTopicFromQuery(query) {
  const topic = cleanText(query, 300)
    .replace(/^(?:(?:me\s+)?(?:mostre|traga|procure|pesquise|busque)\s+)?/i, '')
    .replace(/^(?:not[ií]cias?|manchetes|novidades|atualiza(?:c[aã]o|ções))\s*/i, '')
    .replace(/^(?:de\s+)?(?:[uú]ltima\s+hora|agora|hoje|recentes?|mais\s+recentes?)\s*/i, '')
    .replace(/^(?:sobre|de|da|do|das|dos)\s+/i, '')
    .replace(/^(?:a|o|as|os|um|uma)\s+/i, '')
    .trim();
  return topic || 'Brasil';
}

function isBreakingNewsQuery(query) {
  return /\b(?:ultima hora|urgente|agora|hoje|ao vivo|mais recente)\b/.test(normalizeText(query));
}

function queryTokens(value) {
  return normalizeText(value)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !['jogo', 'placar', 'resultado', 'hoje', 'ontem', 'amanha'].includes(token));
}

function scoreMatch(item, query) {
  const haystack = normalizeText(`${item.title} ${item.snippet}`);
  return queryTokens(query).reduce((score, token) => score + (haystack.includes(token) ? 1 : 0), 0);
}

function isContextDependentQuery(value) {
  const normalized = normalizeText(value);
  if (!normalized) return false;
  const words = normalized.split(/\s+/).filter(Boolean);
  return (
    /^(?:verifique|confira|pesquise|procure|busque)(?:\s+(?:isso|isto|aquilo|pra mim|para mim))?[.!?]*$/.test(normalized)
    || /^(?:e|mas)?\s*(?:isso|isto|aquilo|ela|ele|essa|esse|a copa|o jogo|acabou|quando termina|quem ganhou|qual foi)[?!.,\s]*$/.test(normalized)
    || (words.length <= 7 && /\b(?:isso|isto|aquilo|ela|ele|esse|essa|acabou|continua|termina|ganhou)\b/.test(normalized))
  );
}

function lastUsefulContext(context = []) {
  const entries = Array.isArray(context) ? context : [];
  const candidates = [
    ...entries.filter((entry) => entry?.role === 'user').reverse(),
    ...entries.filter((entry) => entry?.role !== 'user').reverse()
  ];
  for (const entry of candidates) {
    const text = cleanText(entry?.text || '', 700);
    if (!text) continue;
    if (/^(?:sim|não|ok|blz|beleza|entendi|obrigad[oa])\b/i.test(text) && text.length < 80) continue;
    return text;
  }
  return '';
}

function appendCurrentDateHint(query, now = new Date()) {
  const normalized = normalizeText(query);
  if (!/\b(?:hoje|agora|este ano|esse ano|deste ano|desse ano|atual|atualmente|ultima|ultimo|recentes?)\b/.test(normalized)) {
    return query;
  }
  const year = now.getFullYear();
  const date = new Intl.DateTimeFormat('pt-BR', {
    timeZone: DEFAULTS.defaultTimezone,
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }).format(now);
  return `${query} (data atual: ${date}; ano atual: ${year})`;
}

export function resolveResearchQuery({
  text = '',
  quotedText = '',
  context = [],
  now = new Date()
} = {}) {
  const input = cleanText(text, 700);
  const quote = cleanText(quotedText, 900);
  const recent = lastUsefulContext(context);

  let resolved = input;
  if (isContextDependentQuery(input)) {
    const reference = quote || recent;
    if (reference) resolved = `${input}. Contexto que deve ser verificado: ${reference}`;
  } else if (/^(?:e|mas)\b/i.test(input) && (quote || recent)) {
    resolved = `${input}. Contexto anterior: ${quote || recent}`;
  }

  return appendCurrentDateHint(resolved || quote || recent, now);
}

function researchEvidenceCount(result) {
  return (result?.items || []).length + (result?.competitions || []).length;
}

function searchQueryVariants(query, now = new Date()) {
  const variants = [cleanText(query, 500)];
  const normalized = normalizeText(query);
  const year = now.getFullYear();

  if (/\b(?:esse ano|este ano|desse ano|deste ano|atual|hoje|agora)\b/.test(normalized)) {
    variants.push(`${query} ${year}`);
  }

  if (/\b(?:erem|escola|ferias escolares|calendario escolar)\b/.test(normalized) && /\bpernambuco\b/.test(normalized)) {
    variants.push(`${query} ${year} site:educacao.pe.gov.br`);
    variants.push(`${query} ${year} site:portal.educacao.pe.gov.br`);
  }

  return [...new Set(variants.map((item) => cleanText(item, 500)).filter(Boolean))].slice(0, 4);
}

function rankWebItems(items, query, limit) {
  return [...items]
    .map((item) => {
      const host = itemSource(item);
      const official = /(?:^|\.)gov\.br$|(?:^|\.)pe\.gov\.br$/i.test(host) ? 6 : 0;
      return { item, score: official + scoreMatch(item, query) };
    })
    .sort((a, b) => b.score - a.score || timestampOf(b.item.publishedAt) - timestampOf(a.item.publishedAt))
    .map((entry) => entry.item)
    .slice(0, limit);
}

function formatDatePt(value, timezone = DEFAULTS.defaultTimezone) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

export function detectWebIntent(text) {
  const normalized = normalizeText(text);
  if (!normalized) return null;

  if (/\b(que horas|qual a hora|hora agora|horario agora|horas em|data de hoje)\b/.test(normalized)) {
    return 'time';
  }
  if (/\b(placar|resultado do jogo|resultado da partida|quem ganhou|quanto foi|jogos? de hoje|tabela do campeonato|copa do mundo|mundial|copa desse ano|copa deste ano|a copa acabou|final da copa|campeonato acabou|classificado|eliminado)\b/.test(normalized)) {
    return 'sports';
  }
  if (/\b(noticias?|manchetes|ultima hora|ultimas noticias|urgente|o que aconteceu hoje|novidades de hoje)\b/.test(normalized)) {
    return 'news';
  }
  if (/\b(pesquise|pesquisar|busque|buscar|procure|verifique|confira|pesquisa na internet|veja na internet)\b/.test(normalized)) {
    return 'web';
  }

  const currentCue = /\b(hoje|agora|atualmente|mais recente|ultimo|ultima|preco atual|lancou|lancamento|versao atual)\b/.test(normalized);
  const factualQuestion = /\?|^(quem|qual|quando|onde|quanto|como|o que|tem|vai)/.test(normalized);
  return currentCue && factualQuestion ? 'web' : null;
}

export function formatResearchForPrompt(result) {
  if (!result) return '';
  if (result.type === 'time') {
    return [
      'INFORMAÇÃO ATUAL OBTIDA LOCALMENTE:',
      result.answer,
      `Fuso usado: ${result.timezone}.`,
      'Use esse horário como fonte de verdade para a resposta atual.'
    ].join('\n');
  }

  const competitions = (result.competitions || []).map((competition) => [
    `Competição: ${competition.name || competition.league || 'desconhecida'}`,
    competition.season ? `Temporada: ${competition.season}` : '',
    competition.stage ? `Fase atual: ${competition.stage}` : '',
    competition.finalDate ? `Final prevista: ${competition.finalDate}` : '',
    competition.endDate ? `Fim do calendário: ${competition.endDate}` : ''
  ].filter(Boolean).join(' • '));

  const lines = (result.items || []).map((item, index) => [
    `${index + 1}. ${item.title}`,
    item.snippet ? `Resumo: ${item.snippet}` : '',
    item.publishedAt ? `Data: ${item.publishedAt}` : '',
    item.source ? `Fonte: ${item.source}` : '',
    item.url ? `Link: ${item.url}` : ''
  ].filter(Boolean).join('\n'));

  return [
    `PESQUISA ATUAL NA INTERNET (${result.type.toUpperCase()}):`,
    `Consulta: ${result.query}`,
    `Coletada em: ${result.fetchedAt}`,
    competitions.length ? `ESTADO DA COMPETIÇÃO:\n${competitions.join('\n')}` : '',
    lines.length ? lines.join('\n\n') : (competitions.length ? 'Nenhuma partida específica foi retornada, mas o estado da competição está disponível acima.' : 'Nenhum resultado confiável foi encontrado.'),
    '',
    `Fontes consultadas: ${(result.providers || []).join(', ') || 'fontes públicas'}.`,
    `Resultados verificáveis recebidos: ${researchEvidenceCount(result)}.`,
    'REGRAS OBRIGATÓRIAS PARA USAR A PESQUISA:',
    '- Use somente informações sustentadas pelos resultados acima.',
    '- Se existirem resultados, apresente fatos concretos deles; não diga que não encontrou notícias.',
    '- Em notícias, mencione fonte e data de pelo menos dois itens quando disponíveis.',
    '- Nunca responda que não acessa a internet e nunca mande o usuário procurar no G1, UOL ou outro site por conta própria.',
    '- Não invente placares, datas, nomes, números ou acontecimentos ausentes.',
    '- Se os resultados forem insuficientes ou divergentes, explique exatamente o que faltou.',
    '- Responda naturalmente; envie links somente quando forem úteis.'
  ].join('\n');
}

export function formatResearchForChat(result, { maxItems = 5 } = {}) {
  if (!result) return 'Não consegui pesquisar isso agora.';
  if (result.type === 'time') return `🕒 ${result.answer}\nFuso: ${result.timezone}`;

  const emoji = result.type === 'sports' ? '⚽' : result.type === 'news' ? '📰' : '🔎';
  const heading = result.type === 'sports'
    ? 'PLACARES E JOGOS'
    : result.type === 'news'
      ? 'NOTÍCIAS'
      : 'PESQUISA NA INTERNET';
  const items = (result.items || []).slice(0, maxItems);
  const competitionLines = (result.competitions || []).map((competition) => [
    `*${competition.name || competition.league || 'Competição'}*`,
    competition.stage ? `Fase atual: ${competition.stage}` : '',
    competition.finalDate ? `Final prevista: ${competition.finalDate}` : '',
    competition.season ? `Temporada: ${competition.season}` : ''
  ].filter(Boolean).join(' • '));
  if (!items.length && !competitionLines.length) return `${emoji} Não encontrei resultados atuais para *${result.query}*.`;

  const lines = items.map((item, index) => [
    `*${index + 1}. ${item.title}*`,
    item.snippet || '',
    [item.source ? `Fonte: ${item.source}` : '', item.publishedAt ? `Data: ${item.publishedAt}` : ''].filter(Boolean).join(' • '),
    item.url || ''
  ].filter(Boolean).join('\n'));
  return `${emoji} *${heading}*\n\n${[...competitionLines, ...lines].filter(Boolean).join('\n\n')}`;
}

export class WebResearch {
  #config;
  #logger;
  #cache = new Map();
  #inFlight = new Map();

  constructor({ config = {}, logger = null, timezone = '' } = {}) {
    this.#logger = logger;
    this.#config = {
      ...DEFAULTS,
      ...(config || {}),
      enabled: config?.enabled !== false,
      autoSearch: config?.autoSearch !== false,
      timeoutMs: clamp(config?.timeoutMs, 2_000, 30_000, DEFAULTS.timeoutMs),
      cacheTtlMs: clamp(config?.cacheTtlMs, 10_000, 3_600_000, DEFAULTS.cacheTtlMs),
      sportsCacheTtlMs: clamp(config?.sportsCacheTtlMs, 10_000, 600_000, DEFAULTS.sportsCacheTtlMs),
      maxResults: clamp(config?.maxResults, 1, 10, DEFAULTS.maxResults),
      defaultTimezone: String(config?.defaultTimezone || timezone || DEFAULTS.defaultTimezone)
    };
  }

  get status() {
    return {
      enabled: this.#config.enabled,
      autoSearch: this.#config.autoSearch,
      cacheEntries: this.#cache.size,
      maxResults: this.#config.maxResults,
      defaultTimezone: this.#config.defaultTimezone
    };
  }

  clearCache() {
    const count = this.#cache.size;
    this.#cache.clear();
    return count;
  }

  async auto(query) {
    if (!this.#config.enabled || !this.#config.autoSearch) return null;
    const mode = detectWebIntent(query);
    if (!mode) return null;
    return this.research(query, { mode });
  }

  async research(query, { mode = 'web', limit = this.#config.maxResults } = {}) {
    const cleanQuery = cleanText(query, 500);
    if (!cleanQuery) throw new Error('Digite o que deseja pesquisar.');
    if (!this.#config.enabled) throw new Error('A pesquisa na internet está desativada.');

    if (mode === 'time') return this.time(cleanQuery);
    if (mode === 'news') return this.news(cleanQuery, { limit });
    if (mode === 'sports') return this.sports(cleanQuery, { limit });
    return this.search(cleanQuery, { limit });
  }

  time(place = '') {
    const requested = normalizeText(place)
      .replace(/^(?:que horas (?:sao|são)?(?: em)?|qual (?:e|é) a hora(?: em)?|hora agora(?: em)?|horas? em)\s*/i, '')
      .replace(/[?!.]+$/g, '')
      .trim();
    const timezone = TIMEZONE_ALIASES[requested] || this.#config.defaultTimezone;
    let formatter;
    try {
      formatter = new Intl.DateTimeFormat('pt-BR', {
        timeZone: timezone,
        dateStyle: 'full',
        timeStyle: 'medium'
      });
    } catch {
      formatter = new Intl.DateTimeFormat('pt-BR', {
        timeZone: this.#config.defaultTimezone,
        dateStyle: 'full',
        timeStyle: 'medium'
      });
    }
    const resolvedTimezone = formatter.resolvedOptions().timeZone;
    const label = requested || resolvedTimezone;
    return {
      type: 'time',
      query: place,
      timezone: resolvedTimezone,
      answer: `Em ${label}, agora é ${formatter.format(new Date())}.`,
      fetchedAt: new Date().toISOString(),
      items: []
    };
  }

  async search(query, { limit = this.#config.maxResults } = {}) {
    const max = clamp(limit, 1, 10, this.#config.maxResults);
    return this.#cached(`web:${normalizeText(query)}:${max}`, this.#config.cacheTtlMs, async () => {
      const providers = [];
      const errors = [];
      const groups = [];
      const variants = searchQueryVariants(query);

      const wikiUrl = new URL('https://pt.wikipedia.org/w/api.php');
      wikiUrl.searchParams.set('action', 'query');
      wikiUrl.searchParams.set('list', 'search');
      wikiUrl.searchParams.set('srsearch', variants[0]);
      wikiUrl.searchParams.set('srlimit', String(max));
      wikiUrl.searchParams.set('utf8', '1');
      wikiUrl.searchParams.set('format', 'json');
      wikiUrl.searchParams.set('origin', '*');

      const instantUrl = new URL('https://api.duckduckgo.com/');
      instantUrl.searchParams.set('q', variants[0]);
      instantUrl.searchParams.set('format', 'json');
      instantUrl.searchParams.set('no_html', '1');
      instantUrl.searchParams.set('skip_disambig', '1');
      instantUrl.searchParams.set('kl', 'br-pt');

      const requests = [
        this.#fetchText(wikiUrl).then((text) => ({ provider: 'MediaWiki API', items: parseWikipedia(JSON.parse(text), max) })),
        this.#fetchText(instantUrl).then((text) => ({ provider: 'DuckDuckGo Instant Answer', items: parseDuckDuckGoApi(JSON.parse(text), max) })),
        ...variants.map(async (variant) => {
          const url = new URL('https://www.bing.com/search');
          url.searchParams.set('q', variant);
          url.searchParams.set('format', 'rss');
          url.searchParams.set('setlang', 'pt-BR');
          const items = parseRss(await this.#fetchText(url), max);
          return { provider: 'Bing RSS', items };
        })
      ];
      const settled = await Promise.allSettled(requests);

      for (const entry of settled) {
        if (entry.status === 'fulfilled') {
          providers.push(entry.value.provider);
          groups.push(entry.value.items);
        } else {
          errors.push(cleanText(entry.reason?.message || entry.reason, 200));
        }
      }

      let items = rankWebItems(mergeUniqueItems(groups, max * 2), query, max);

      if (!items.length) {
        for (const variant of variants.slice(0, 2)) {
          try {
            const body = new URLSearchParams({ q: variant, kl: 'br-pt' });
            const html = await this.#fetchText('https://html.duckduckgo.com/html/', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body
            });
            providers.push('DuckDuckGo');
            items = rankWebItems(
              mergeUniqueItems([items, parseDuckDuckGo(html, max)], max * 2),
              query,
              max
            );
            if (items.length) break;
          } catch (error) {
            errors.push(cleanText(error?.message || error, 200));
          }
        }
      }

      return {
        type: 'web',
        query,
        items,
        providers: [...new Set(providers)],
        errors: [...new Set(errors)],
        fetchedAt: new Date().toISOString()
      };
    });
  }

  async news(query = 'Brasil', { limit = this.#config.maxResults } = {}) {
    const topic = newsTopicFromQuery(query);
    const max = clamp(limit, 1, 10, this.#config.maxResults);
    const breaking = isBreakingNewsQuery(query);
    const freshnessQuery = breaking ? `${topic} when:1d` : topic;

    return this.#cached(`news:${normalizeText(freshnessQuery)}:${max}`, this.#config.cacheTtlMs, async () => {
      const providers = [];
      const errors = [];

      const googleUrl = new URL('https://news.google.com/rss/search');
      googleUrl.searchParams.set('q', freshnessQuery);
      googleUrl.searchParams.set('hl', 'pt-BR');
      googleUrl.searchParams.set('gl', 'BR');
      googleUrl.searchParams.set('ceid', 'BR:pt-419');

      const bingUrl = new URL('https://www.bing.com/news/search');
      bingUrl.searchParams.set('q', breaking ? `notícias de última hora ${topic}` : `notícias ${topic}`);
      bingUrl.searchParams.set('format', 'rss');
      bingUrl.searchParams.set('setlang', 'pt-BR');
      bingUrl.searchParams.set('cc', 'br');

      const gdeltUrl = new URL('https://api.gdeltproject.org/api/v2/doc/doc');
      gdeltUrl.searchParams.set('query', topic);
      gdeltUrl.searchParams.set('mode', 'artlist');
      gdeltUrl.searchParams.set('maxrecords', String(Math.min(50, max * 4)));
      gdeltUrl.searchParams.set('format', 'json');
      gdeltUrl.searchParams.set('sort', 'datedesc');
      gdeltUrl.searchParams.set('timespan', breaking ? '1d' : '7d');

      const settled = await Promise.allSettled([
        this.#fetchText(gdeltUrl).then((text) => ({ provider: 'GDELT DOC 2.0', items: parseGdelt(JSON.parse(text), max * 2) })),
        this.#fetchText(googleUrl).then((xml) => ({ provider: 'Google News', items: parseRss(xml, max) })),
        this.#fetchText(bingUrl).then((xml) => ({ provider: 'Bing News', items: parseRss(xml, max) }))
      ]);

      const groups = [];
      for (const entry of settled) {
        if (entry.status === 'fulfilled') {
          providers.push(entry.value.provider);
          groups.push(entry.value.items.map((item) => ({ ...item, source: item.source || entry.value.provider })));
        } else {
          errors.push(cleanText(entry.reason?.message || entry.reason || 'Falha desconhecida', 200));
        }
      }

      let items = mergeUniqueItems(groups, max);

      if (items.length < Math.min(2, max)) {
        try {
          const fallback = await this.search(`notícias ${breaking ? 'de hoje ' : ''}${topic}`, { limit: max });
          providers.push('Busca web');
          items = mergeUniqueItems([items, fallback.items], max);
        } catch (error) {
          errors.push(cleanText(error?.message || error, 200));
        }
      }

      this.#logger?.info?.({
        topic,
        breaking,
        providers,
        resultCount: items.length,
        errors
      }, 'Pesquisa de notícias concluída');

      return {
        type: 'news',
        query: topic,
        items,
        providers: [...new Set(providers)],
        errors: [...new Set(errors)],
        fetchedAt: new Date().toISOString()
      };
    });
  }

  async sports(query = 'jogos de hoje', { limit = this.#config.maxResults } = {}) {
    const max = clamp(limit, 1, 10, this.#config.maxResults);
    const normalized = normalizeText(query);
    const leagues = this.#leaguesForQuery(normalized);
    const key = `sports:${leagues.join(',')}:${formatDateForEspn(new Date())}:${normalized}:${max}`;

    return this.#cached(key, this.#config.sportsCacheTtlMs, async () => {
      const wideRange = /\b(?:quem ganhou|campeao|campeã|acabou|final|copa do mundo|mundial)\b/.test(normalized);
      const range = wideRange ? dateRange(30, 14) : dateRange(4, 7);
      const settled = await Promise.allSettled(leagues.map(async (league) => {
        const [sport, competition] = league.split('/');
        const url = new URL(`https://site.api.espn.com/apis/site/v2/sports/${sport}/${competition}/scoreboard`);
        url.searchParams.set('dates', range);
        url.searchParams.set('limit', '100');
        const data = JSON.parse(await this.#fetchText(url));
        return this.#parseScoreboard(data, league);
      }));

      const fulfilled = settled
        .filter((entry) => entry.status === 'fulfilled')
        .map((entry) => entry.value);
      const competitions = fulfilled.map((entry) => entry.competition).filter(Boolean);
      let items = fulfilled.flatMap((entry) => entry.items);

      const tokens = queryTokens(query);
      const genericTokens = new Set(['copa', 'mundo', 'mundial', 'acabou', 'final', 'campeao', 'campea', 'ganhou', 'ano']);
      const teamTokens = tokens.filter((token) => !genericTokens.has(token));
      if (teamTokens.length) {
        const matched = items
          .map((item) => ({
            item,
            score: teamTokens.reduce((score, token) => score + (
              normalizeText(`${item.title} ${item.snippet}`).includes(token) ? 1 : 0
            ), 0)
          }))
          .filter((entry) => entry.score > 0)
          .sort((a, b) => b.score - a.score)
          .map((entry) => entry.item);
        items = matched;
      }

      items = items
        .sort((a, b) => String(b.live).localeCompare(String(a.live)) || String(b.publishedAt).localeCompare(String(a.publishedAt)))
        .slice(0, max);

      const providers = fulfilled.length ? ['ESPN'] : [];
      const errors = settled
        .filter((entry) => entry.status === 'rejected')
        .map((entry) => cleanText(entry.reason?.message || entry.reason, 200));

      if (!items.length && !competitions.length) {
        const fallback = await this.search(`placar resultado ${query}`, { limit: max });
        items = fallback.items;
        providers.push(...(fallback.providers || ['Busca web']));
      }

      return {
        type: 'sports',
        query,
        items,
        competitions,
        providers: [...new Set(providers)],
        errors: [...new Set(errors)],
        fetchedAt: new Date().toISOString()
      };
    });
  }

  #leaguesForQuery(query) {
    if (/\b(?:copa do mundo|mundial|world cup|copa desse ano|copa deste ano)\b/.test(query)) {
      return ['soccer/fifa.world'];
    }
    if (/\bnba|basquete\b/.test(query)) return ['basketball/nba'];
    if (/\bnfl|futebol americano\b/.test(query)) return ['football/nfl'];
    if (/champions|liga dos campeoes/.test(query)) return ['soccer/uefa.champions'];
    if (/libertadores/.test(query)) return ['soccer/conmebol.libertadores'];
    if (/premier|ingles|inglaterra/.test(query)) return ['soccer/eng.1'];
    if (/la liga|espanhol|espanha/.test(query)) return ['soccer/esp.1'];
    if (/bundesliga|alemao|alemanha/.test(query)) return ['soccer/ger.1'];
    if (/italiano|serie a italiana/.test(query)) return ['soccer/ita.1'];
    if (/frances|ligue 1|franca/.test(query)) return ['soccer/fra.1'];
    if (/serie b|série b/.test(query)) return ['soccer/bra.2'];
    return ['soccer/bra.1', 'soccer/bra.2', 'soccer/conmebol.libertadores'];
  }

  #parseScoreboard(data, league) {
    const leagueData = Array.isArray(data?.leagues) ? data.leagues[0] : null;
    const calendarEntries = (leagueData?.calendar || [])
      .flatMap((calendar) => Array.isArray(calendar?.entries) ? calendar.entries : []);
    const finalEntry = calendarEntries.find((entry) => /^(?:final|finals)$/i.test(String(entry?.label || '').trim()));
    const competition = leagueData ? {
      league,
      name: cleanText(leagueData.name || LEAGUES[league] || league, 120),
      season: cleanText(leagueData.season?.displayName || String(leagueData.season?.year || ''), 120),
      stage: cleanText(leagueData.season?.type?.name || data?.season?.type?.name || '', 120),
      finalDate: formatDatePt(finalEntry?.startDate || ''),
      endDate: formatDatePt(leagueData.calendarEndDate || leagueData.season?.endDate || '')
    } : null;

    const leagueLabel = LEAGUES[league] || competition?.name || league;
    const items = (Array.isArray(data?.events) ? data.events : []).map((event) => {
      const eventCompetition = event?.competitions?.[0] || {};
      const competitors = Array.isArray(eventCompetition.competitors) ? eventCompetition.competitors : [];
      const home = competitors.find((entry) => entry.homeAway === 'home') || competitors[0] || {};
      const away = competitors.find((entry) => entry.homeAway === 'away') || competitors[1] || {};
      const homeName = home?.team?.displayName || home?.team?.shortDisplayName || 'Casa';
      const awayName = away?.team?.displayName || away?.team?.shortDisplayName || 'Visitante';
      const state = event?.status?.type?.state || '';
      const completed = Boolean(event?.status?.type?.completed);
      const live = state === 'in';
      const hasScore = home?.score != null && away?.score != null;
      const score = hasScore ? `${home.score} x ${away.score}` : 'x';
      const status = cleanText(
        event?.status?.type?.shortDetail
        || event?.status?.type?.detail
        || event?.status?.type?.description
        || (completed ? 'Encerrado' : 'Agendado'),
        160
      );
      const venue = cleanText(eventCompetition?.venue?.fullName || '', 120);
      const title = `${homeName} ${score} ${awayName}`;
      const snippet = [leagueLabel, status, venue].filter(Boolean).join(' • ');
      return {
        title,
        snippet,
        url: cleanUrl(event?.links?.[0]?.href || eventCompetition?.links?.[0]?.href || ''),
        publishedAt: String(event?.date || ''),
        source: 'ESPN',
        live,
        completed
      };
    }).filter((item) => item.title);

    return { items, competition };
  }

  async #cached(key, ttlMs, producer) {
    const cached = this.#cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    if (this.#inFlight.has(key)) return this.#inFlight.get(key);

    const task = Promise.resolve()
      .then(producer)
      .then((value) => {
        this.#cache.set(key, { value, expiresAt: Date.now() + ttlMs });
        if (this.#cache.size > 120) {
          const oldest = this.#cache.keys().next().value;
          this.#cache.delete(oldest);
        }
        return value;
      })
      .finally(() => this.#inFlight.delete(key));
    this.#inFlight.set(key, task);
    return task;
  }

  async #fetchText(url, options = {}) {
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const response = await fetch(url, {
          ...options,
          headers: {
            'User-Agent': 'Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 Chrome/124 Safari/537.36 SakuraBot/4.4.0',
            Accept: 'application/json, application/rss+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5',
            'Cache-Control': 'no-cache',
            ...(options.headers || {})
          },
          signal: AbortSignal.timeout(this.#config.timeoutMs)
        });
        if (!response.ok) throw new Error(`Pesquisa HTTP ${response.status}`);
        const text = await response.text();
        if (!text.trim()) throw new Error('A fonte respondeu sem conteúdo.');
        return text;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    throw lastError || new Error('A pesquisa falhou.');
  }
}
