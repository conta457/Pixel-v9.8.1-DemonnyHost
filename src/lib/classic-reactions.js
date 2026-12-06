import path from 'node:path';

// Estes áudios só podem ser usados por seus comandos próprios.
export const COMMAND_ONLY_AUDIO_NAMES = new Set([
  'menu', 'ban', 'banido', 'vip', 'sovip', 'apenasadm', 'block', 'promovido', 'marcar', 'casal', 'shipo', 'inseto', 'exaltei', 'qsaco'
]);

export function isCommandOnlyAudio(name) {
  return COMMAND_ONLY_AUDIO_NAMES.has(
    String(name || '').toLocaleLowerCase('pt-BR')
  );
}

function canUseAutomaticAudio(name) {
  return Boolean(name) && !isCommandOnlyAudio(name);
}



export function normalizeClassicText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isLaughText(value) {
  const compacted = normalizeClassicText(value).replace(/\s+/g, '');
  if (!compacted) return false;
  return /^k{3,}$/i.test(compacted)
    || /^(?:ha){2,}$/i.test(compacted)
    || /^(?:hua|uha|ahu){2,}$/i.test(compacted)
    || /^(?:rs){2,}$/i.test(compacted)
    || /^h+e{2,}h*e*$/i.test(compacted)
    || /^(?:kk|ka){3,}$/i.test(compacted);
}

export function isSakuraCutePraise(value) {
  const text = normalizeClassicText(value);
  if (!text) return false;
  const mentionsSakura = /\b(?:aiko|aiko bot|sakura|sakura bot|a bot|essa bot|esta bot|botzinha|robozinha|assistente)\b/.test(text);
  const praisesCute = /\b(?:fofa|fofo|fofinha|fofinho|linda|lindo|bonitinha|bonitinho|adoravel|cute)\b/.test(text);
  return mentionsSakura && praisesCute;
}

const DEFAULT_AUDIO_ALIASES = {
  bomdia: ['bom dia', 'bom dia aiko', 'bom dia sakura', 'bom dia grupo', 'bom dia gente', 'bom dia pessoal', 'bom dia galera', 'bom dia familia', 'bom dia todos', 'bom dia todo mundo', 'bom dia meus amores'],
  bumdia: ['bum dia', 'buuum dia'],
  boatarde: ['boa tarde', 'boa tarde aiko', 'boa tarde sakura', 'boa tarde grupo', 'boa tarde gente', 'boa tarde pessoal', 'boa tarde galera'],
  boanoite: ['boa noite', 'boa noite aiko', 'boa noite sakura', 'boa noite grupo', 'boa noite gente', 'boa noite pessoal', 'boa noite galera'],
  risada: ['kkkk', 'kkkkk', 'kkkkkk', 'kkkkkkk', 'hahaha', 'hahahaha', 'rachei de rir'],
  rsrsrs: ['rsrs', 'rsrsrs', 'rsrsrsrs'],
  auau: ['au au', 'auau', 'cachorro'],
  dog: ['dog', 'doguinho', 'cachorrinho', 'cachorra', 'cachorros', 'cao', 'caes'],
  miau: ['miau', 'gato', 'gatinho'],
  emesmo: ['e mesmo', 'eh mesmo'],
  engracado: ['engracado', 'muito engracado', 'que engracado'],
  bafo: ['bafo', 'bafome', 'que bafo'],
  bah: ['bah'],
  bugada: ['a bot ta bugada', 'a bot esta bugada', 'bot ta bugada', 'bot bugou', 'aiko bugou', 'sakura bugou'],
  freefire: ['free fire', 'freefire'],
  glub: ['glub', 'glub glub'],
  jovenstitans: ['jovenstitans', 'jovens titans', 'teen titans', 'titans'],
  loli: ['loli'],
  mineiro: ['mineiro', 'sou mineiro', 'de minas'],
  pegaopato: ['pega o pato', 'pegaopato'],
  pinto: ['pinto'],
  pomba: ['pomba'],
  xandao: ['xandao', 'xandão'],
  queporra: ['q porra', 'que porra'],
  vaimorrer: ['vai morrer', 'morre'],
  tuegay: ['tu e gay', 'voce e gay', 'vc e gay'],
  naogosto: ['nao gosto', 'eu nao gosto'],
  fidobil: ['fi do bil', 'filho do bil', 'fidobil'],
  mulherdobil: ['mulher do bil', 'mulherdobil'],
  onechan: ['one chan', 'onechan'],
  yamete: ['yamete', 'yamete kudasai', 'yamete yamete'],
  foda: ['e foda', 'eh foda', 'foda'],
  acorda: ['acorda', 'acorda ai', 'acordaaa'],
  beijo: ['beijo', 'beijinho', 'manda beijo'],
  parceiro: ['parceiro', 'meu parceiro'],
  amigo: ['amigo', 'meu amigo'],
  amizade: ['amizade', 'nossa amizade'],
  apaixonado: ['apaixonado', 'to apaixonado', 'estou apaixonado'],
  casal: ['casal', 'shippo', 'shipo'],
  receba: ['receba', 'recebaaa'],
  rachei: ['rachei', 'to rachando'],
  tenso: ['tenso', 'ta tenso', 'esta tenso'],
  interessante: ['interessante', 'hmm interessante'],
  queporra: ['porra', 'que porra', 'q porra'],
  ridiculo: ['ridiculo', 'que ridiculo'],
  doido: ['doido', 'ta doido', 'esta doido'],
  corno: ['corno', 'seu corno'],
  gado: ['gado', 'muito gado']
};

const STICKER_RULES = [
  { files: ['figu52.webp'], triggers: ['bom dia', 'bum dia'], patterns: [/^(?:bo+m+|bum) dia\b/] },
  { files: ['figu16.webp'], triggers: ['boa noite'], patterns: [/^boa noite\b/] },
  { files: ['oi.webp', 'figu37.webp', 'figu3.webp'], triggers: ['oi', 'oie', 'ola', 'opa', 'oi gente', 'oi pessoal', 'oi galera', 'oi aiko', 'oi sakura'], patterns: [/^(?:oi+|oie+|ola+|opa)(?: gente| pessoal| galera| aiko| sakura)?$/] },
  { files: ['figu2.webp'], triggers: ['hum', 'hmm'], patterns: [/^(?:hum+|hmm+)$/] },
  { files: ['figu5.webp'], triggers: ['fds', 'foda se', 'fodase'], patterns: [/^(?:fds|foda se|fodase)$/] },
  { files: ['figu6.webp'], triggers: ['e foda', 'eh foda', 'foda'], patterns: [/^(?:e foda|eh foda|foda)$/] },
  { files: ['figu26.webp'], triggers: ['q saco', 'que saco', 'saco'], patterns: [/^(?:q saco|que saco|saco)$/] },
  { files: ['figu30.webp'], triggers: ['wtf', 'que'], patterns: [/^(?:wtf|que)$/] },
  { files: ['figu31.webp'], triggers: ['tedio', 'to no tedio', 'estou no tedio'], patterns: [/^(?:tedio|to no tedio|estou no tedio)$/] },
  { files: ['figu32.webp'], triggers: ['karai', 'carai', 'caralho'], patterns: [/^(?:karai|carai|caralho)$/] },
  { files: ['figu33.webp'], triggers: ['secsu', 'sexy'], patterns: [/^(?:secsu|sexy)$/] },
  { files: ['figu34.webp'], triggers: ['pfv', 'por favor'], patterns: [/^(?:pfv+|por favor)$/] },
  { files: ['figu35.webp'], triggers: ['ain', 'ainn'], patterns: [/^(?:ain+|ainn+)$/] },
  { files: ['figu36.webp'], triggers: ['q foi', 'que foi', 'oque foi', 'o que foi'], patterns: [/^(?:q foi|que foi|oque foi|o que foi)$/] },
  { files: ['figu38.webp'], triggers: ['ban', 'banido'], patterns: [/^(?:ban|banido)$/] },
  { files: ['figu39.webp'], triggers: ['raiva', 'odio', 'to com raiva'], patterns: [/^(?:raiva+|odio|to com raiva)$/] },
  { files: ['figu41.webp'], triggers: ['como vai', 'como voce ta', 'como vc ta', 'tudo bem'], patterns: [/^(?:como vai|como voce ta|como vc ta|tudo bem)$/] },
  { files: ['figu42.webp'], triggers: ['sim', 'xim'], patterns: [/^(?:sim+|xim+)$/] },
  { files: ['figu44.webp'], triggers: ['e real', 'eh real', 'real'], patterns: [/^(?:e real|eh real|real)$/] },
  { files: ['figu46.webp'], triggers: ['papai', 'meu pai'], patterns: [/^(?:papai|meu pai)$/] },
  { files: ['figu48.webp'], triggers: ['quero presente', 'cade meu presente', 'presente'], patterns: [/^(?:quero presente|cade meu presente|presente)$/] },
  { files: ['figu49.webp'], triggers: ['trampar', 'trabalhar', 'vou trabalhar'], patterns: [/^(?:trampar|trabalhar|vou trabalhar)$/] },
  { files: ['figu50.webp'], triggers: ['fome', 'to com fome', 'estou com fome'], patterns: [/^(?:fome|to com fome|estou com fome)$/] },
  { files: ['figu51.webp'], triggers: ['nossa', 'meu deus'], patterns: [/^(?:nossa+|meu deus)$/] },
  { files: ['figu53.webp'], triggers: ['jura', 'serio', 'e serio', 'eh serio'], patterns: [/^(?:jura|serio|e serio|eh serio)$/] },
  { files: ['figu54.webp'], triggers: ['sono', 'soninho', 'to com sono'], patterns: [/^(?:sono|soninho|to com sono)$/] },
  { files: ['figu55.webp'], triggers: ['preguica', 'to com preguica'], patterns: [/^(?:preguica|to com preguica)$/] },
  { files: ['figu56.webp'], triggers: ['alo', 'aloo', 'ta me ouvindo'], patterns: [/^(?:alo|aloo|ta me ouvindo)$/] }
];

export function listClassicStickerTriggers() {
  const rows = [];
  for (const rule of STICKER_RULES) {
    for (const trigger of rule.triggers || []) {
      rows.push({
        trigger: normalizeClassicText(trigger),
        files: [...rule.files],
        source: 'classic'
      });
    }
  }
  return rows;
}


function compact(value) {
  return normalizeClassicText(value).replace(/\s+/g, '');
}

export function buildAudioTriggerIndex(manifest = {}, audioNames = []) {
  const merged = new Map();
  for (const [name, aliases] of Object.entries(DEFAULT_AUDIO_ALIASES)) {
    merged.set(name, [...aliases]);
  }
  for (const [name, aliases] of Object.entries(manifest || {})) {
    const list = merged.get(name) || [];
    for (const alias of Array.isArray(aliases) ? aliases : [aliases]) {
      if (alias && !list.includes(alias)) list.push(alias);
    }
    merged.set(name, list);
  }

  // Todo arquivo de áudio vira ao menos um gatilho literal, mesmo que o
  // manifesto ainda não tenha uma lista manual para ele.
  for (const rawName of audioNames || []) {
    const name = normalizeClassicText(rawName).replace(/\s+/g, '');
    if (name && !merged.has(name)) merged.set(name, [rawName]);
  }

  const exact = new Map();
  const phrases = [];

  for (const [name, aliases] of merged) {
    // Os aliases entram primeiro; o nome canônico entra por último para vencer
    // colisões como "rsrsrs" (que também era alias de "risada").
    for (const alias of [...aliases, name]) {
      const normalized = normalizeClassicText(alias);
      const canonical = normalizeClassicText(alias) === normalizeClassicText(name);

      if (normalized) {
        exact.set(normalized, name);
        phrases.push([normalized, name, canonical ? 1 : 0]);
      }

      const compacted = compact(alias);
      if (compacted) exact.set(compacted, name);
    }
  }

  // Frases maiores possuem prioridade; em empate, o nome do próprio áudio
  // vence aliases emprestados por outro áudio.
  exact.phrases = phrases
    .sort((a, b) => (b[0].length - a[0].length) || (b[2] - a[2]))
    .map(([phrase, name]) => [phrase, name]);
  exact.phraseBuckets = new Map();
  exact.phraseRanks = new Map();
  exact.phrases.forEach(([phrase, name], rank) => {
    const firstWord = phrase.split(/\s+/)[0];
    if (!firstWord) return;
    const rows = exact.phraseBuckets.get(firstWord) || [];
    rows.push([phrase, name]);
    exact.phraseBuckets.set(firstWord, rows);
    exact.phraseRanks.set(`${phrase}\u0000${name}`, rank);
  });

  return exact;
}

const DEFAULT_AUDIO_TRIGGER_INDEX = buildAudioTriggerIndex();

export function resolveAutomaticAudioTrigger(value, audioMap, triggerIndex = DEFAULT_AUDIO_TRIGGER_INDEX) {
  const text = normalizeClassicText(value);
  if (!text) return null;

  // "Parabéns" não significa necessariamente aniversário. O áudio de
  // aniversário só pode tocar quando a própria mensagem trouxer contexto
  // explícito de aniversário/niver/idade.
  const hasCongratulations = /\bparabens\b/.test(text);
  const hasBirthdayContext = /\b(?:aniversario|aniversariante|niver|birthday|completando|fazendo)\b/.test(text)
    || /\b\d{1,3} anos?\b/.test(text);
  if (hasCongratulations && !hasBirthdayContext) return null;

  // Evita colisões: escrever marcar deve tocar somente o áudio marcar.
  if (text === 'marcar' || text === 'marca todo mundo') {
    if (!audioMap || audioMap.has('marcar')) return 'marcar';
  }

  if (isLaughText(text)) return null;

  if (isSakuraCutePraise(text)) {
    const cute = ['fofa', 'fofomasn'].filter((name) => !audioMap || audioMap.has(name));
    if (cute.length) return cute[Math.floor(Math.random() * cute.length)];
  }

  // Regras específicas têm prioridade sobre nomes canônicos do acervo.
  if (/\b(?:a bot ta bugada|a bot esta bugada|bot ta bugada|bot esta bugada|bot bugou|aiko bugou|sakura bugou)\b/.test(text)) {
    if (!audioMap || audioMap.has('bugada')) return 'bugada';
  }
  if (/\b(?:teen titans|jovens titans|jovem titans|jovenstitans|titans)\b/.test(text)) {
    if (!audioMap || audioMap.has('jovenstitans')) return 'jovenstitans';
  }
  if (/\bfree fire\b/.test(text)) {
    if (!audioMap || audioMap.has('freefire')) return 'freefire';
  }
  if (/\bpega o pato\b/.test(text)) {
    if (!audioMap || audioMap.has('pegaopato')) return 'pegaopato';
  }
  if (/\b(?:beijo|beijar|beijando|beijou|beija|beijinho)\b/.test(text)) {
    if (!audioMap || audioMap.has('beijo')) return 'beijo';
  }
  if (/\bporra\b/.test(text)) {
    if (!audioMap || audioMap.has('queporra')) return 'queporra';
  }
  if (text === 'cachorro') {
    if (!audioMap || audioMap.has('auau')) return 'auau';
  }
  if (/\b(?:cachorro|dog|doguinho|cachorrinho|cachorra|cachorros|cao|caes)\b/.test(text)) {
    if (!audioMap || audioMap.has('dog')) return 'dog';
  }

  if (/\b(?:amor|love|te amo|fofa|fofo|fofinha|fofinho|linda|lindo|bonitinha|bonitinho|adoravel|cute)\b/.test(text)) return null;

  const candidates = [text, compact(text)];

  for (const candidate of candidates) {
    const name = triggerIndex?.get?.(candidate);
    if (
      canUseAutomaticAudio(name)
      && (!audioMap || audioMap.has(name))
    ) return name;
  }

  // Também reconhece o gatilho dentro de uma frase maior.
  // Os espaços evitam confundir "amigo" com "inimigo".
  const surroundedText = ` ${text} `;

  let phraseCandidates = triggerIndex?.phrases || [];
  if (triggerIndex?.phraseBuckets instanceof Map) {
    const collected = new Map();
    for (const token of new Set(text.split(/\s+/).filter(Boolean))) {
      for (const pair of triggerIndex.phraseBuckets.get(token) || []) {
        const key = `${pair[0]}\u0000${pair[1]}`;
        if (!collected.has(key)) collected.set(key, pair);
      }
    }
    phraseCandidates = [...collected.entries()]
      .sort(([left], [right]) => (triggerIndex.phraseRanks?.get(left) ?? 1e9) - (triggerIndex.phraseRanks?.get(right) ?? 1e9))
      .map(([, pair]) => pair);
  }

  for (const [phrase, name] of phraseCandidates) {
    if (
      surroundedText.includes(` ${phrase} `)
      && canUseAutomaticAudio(name)
      && (!audioMap || audioMap.has(name))
    ) {
      return name;
    }
  }

  // Garante que absolutamente todo nome de áudio seja um gatilho direto.
  const direct = compact(text);
  if (canUseAutomaticAudio(direct) && audioMap?.has(direct)) return direct;
  return null;
}

export function resolveContextSticker(value, logoMap) {
  const text = normalizeClassicText(value);
  if (!text) return null;

  for (const rule of STICKER_RULES) {
    if (!rule.patterns.some((pattern) => pattern.test(text))) continue;
    const available = rule.files.map((name) => logoMap?.get(name)).filter(Boolean);
    if (!available.length) continue;
    let hash = 0;
    for (const char of text) hash = ((hash << 5) - hash + char.codePointAt(0)) | 0;
    return available[Math.abs(hash) % available.length];
  }
  return null;
}

export function logoAssetMap(files) {
  return new Map(files.map((file) => [path.basename(file).toLocaleLowerCase('pt-BR'), file]));
}

export const CLASSIC_STICKER_RULE_COUNT = STICKER_RULES.length;
