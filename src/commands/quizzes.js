import { displayTag, digitsFromJid } from '../lib/message.js';
import { pick } from './helpers.js';

const QUIZ_CATEGORIES = Object.freeze({
  series: {
    emoji: '📺',
    title: 'Séries',
    questions: [
      { question: 'Em *Stranger Things*, qual é o nome da cidade onde a história começa?', answers: ['hawkins'], hint: 'Começa com H.' },
      { question: 'Em *Breaking Bad*, qual matéria Walter White ensinava?', answers: ['quimica', 'química'], hint: 'É uma ciência estudada no laboratório.' },
      { question: 'Em *La Casa de Papel*, como é chamado o líder do plano?', answers: ['professor', 'o professor'], hint: 'É um título escolar.' },
      { question: 'Em *Wandinha*, qual é o nome da escola frequentada pela protagonista?', answers: ['nunca mais', 'nevermore', 'academia nunca mais', 'nevermore academy'], hint: 'Em inglês, começa com Never.' },
      { question: 'Em *The Last of Us*, qual é o nome da garota protegida por Joel?', answers: ['ellie'], hint: 'Começa com E.' }
    ]
  },
  filmes: {
    emoji: '🎬',
    title: 'Filmes',
    questions: [
      { question: 'Quem dirigiu o filme *Titanic*?', answers: ['james cameron', 'cameron'], hint: 'Também dirigiu Avatar.' },
      { question: 'Qual é o nome do cowboy de *Toy Story*?', answers: ['woody'], hint: 'Começa com W.' },
      { question: 'Em *Harry Potter*, qual é o nome da escola de magia?', answers: ['hogwarts'], hint: 'Começa com H.' },
      { question: 'Em *O Rei Leão*, quem é o pai de Simba?', answers: ['mufasa'], hint: 'Começa com M.' },
      { question: 'Em *Matrix*, qual pílula Neo escolhe?', answers: ['vermelha', 'pilula vermelha', 'pílula vermelha'], hint: 'É uma das cores do menu da Aiko antiga.' }
    ]
  },
  futebol: {
    emoji: '⚽',
    title: 'Futebol',
    questions: [
      { question: 'Qual país venceu a Copa do Mundo masculina de 2002?', answers: ['brasil'], hint: 'É pentacampeão.' },
      { question: 'Quantos jogadores cada time inicia em campo numa partida oficial?', answers: ['11', 'onze'], hint: 'É um número de dois algarismos.' },
      { question: 'Qual posição pode usar as mãos dentro da própria área?', answers: ['goleiro', 'guarda redes', 'guarda-redes'], hint: 'Defende o gol.' },
      { question: 'Qual clube brasileiro é conhecido como *Timão*?', answers: ['corinthians', 'sport club corinthians paulista'], hint: 'É um clube de São Paulo.' },
      { question: 'Em qual cidade fica o estádio do Maracanã?', answers: ['rio de janeiro', 'rio'], hint: 'É uma capital do Sudeste.' }
    ]
  },
  anime: {
    emoji: '🌸',
    title: 'Anime',
    questions: [
      { question: 'Qual é o nome do protagonista de *Naruto*?', answers: ['naruto', 'naruto uzumaki'], hint: 'O nome está no título.' },
      { question: 'Em *Dragon Ball*, de qual raça Goku é?', answers: ['saiyajin', 'saiyan'], hint: 'Começa com S.' },
      { question: 'Qual é o nome do caderno em *Death Note*?', answers: ['death note'], hint: 'É o próprio título da obra.' },
      { question: 'Em *One Piece*, qual é o sonho de Luffy?', answers: ['ser rei dos piratas', 'rei dos piratas', 'virar rei dos piratas'], hint: 'Envolve piratas e uma coroa.' },
      { question: 'Qual personagem de cabelo rosa integra o Time 7 em *Naruto*?', answers: ['sakura', 'sakura haruno'], hint: 'O nome lembra a antiga identidade da bot.' }
    ]
  },
  geral: {
    emoji: '🧠',
    title: 'Conhecimentos gerais',
    questions: [
      { question: 'Qual planeta é conhecido como Planeta Vermelho?', answers: ['marte'], hint: 'Começa com M.' },
      { question: 'Qual é a capital do Japão?', answers: ['toquio', 'tóquio', 'tokyo'], hint: 'É uma das cidades mais populosas do mundo.' },
      { question: 'Quantos lados tem um hexágono?', answers: ['6', 'seis'], hint: 'O prefixo hexa ajuda.' },
      { question: 'Qual oceano banha a costa leste do Brasil?', answers: ['atlantico', 'atlântico', 'oceano atlantico', 'oceano atlântico'], hint: 'Começa com A.' },
      { question: 'Que gás as plantas absorvem principalmente na fotossíntese?', answers: ['dioxido de carbono', 'dióxido de carbono', 'gas carbonico', 'gás carbônico', 'co2'], hint: 'Sua fórmula é CO₂.' }
    ]
  }
});

function normalize(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function quizState(ctx) {
  return ctx.groupState?.games?.sakurajimaQuiz || null;
}

function allGames(ctx) {
  return { ...(ctx.groupState?.games || {}) };
}

async function saveQuiz(ctx, value) {
  const games = allGames(ctx);
  if (value === null) delete games.sakurajimaQuiz;
  else games.sakurajimaQuiz = value;
  await ctx.store.updateGroup(ctx.chat, { games });
  ctx.groupState.games = games;
}

async function updateScore(ctx, amount = 1) {
  const scores = { ...(ctx.groupState?.quizScores || {}) };
  const key = digitsFromJid(ctx.sender) || ctx.sender;
  scores[key] = Math.max(0, Number(scores[key] || 0) + amount);
  await ctx.store.updateGroup(ctx.chat, { quizScores: scores });
  ctx.groupState.quizScores = scores;
  return scores[key];
}

function categoryFromCommand(ctx) {
  const aliases = {
    quizseries: 'series',
    quizfilmes: 'filmes',
    quizfutebol: 'futebol',
    quizanime: 'anime',
    quizgeral: 'geral'
  };
  return aliases[ctx.command] || '';
}

function categoryRows(ctx) {
  return Object.entries(QUIZ_CATEGORIES).map(([key, category]) => ({
    header: '🎀 Quiz da Aiko',
    title: `${category.emoji} ${category.title}`.slice(0, 24),
    description: `${category.questions.length} perguntas disponíveis`.slice(0, 72),
    id: `${ctx.config.prefix}quiz ${key}`
  }));
}

async function sendQuizMenu(ctx) {
  return ctx.send({
    text: [
      '💗 *Quiz da Aiko*',
      'Escolha uma categoria e responda usando o mesmo comando.',
      `Exemplo: ${ctx.config.prefix}quiz hawkins`
    ].join('\n'),
    footer: '🌸 Séries • filmes • futebol • anime • geral',
    buttons: [{
      text: '🎀 Escolher categoria',
      sections: [{ title: '🌸 Categorias do quiz', rows: categoryRows(ctx) }]
    }]
  });
}

function questionText(ctx, state, { repeated = false } = {}) {
  const category = QUIZ_CATEGORIES[state.category];
  return [
    `${category.emoji} *Quiz de ${category.title}*`,
    repeated ? 'A pergunta atual continua valendo:' : `Pergunta para ${displayTag(ctx.sender)}:`,
    '',
    state.question,
    '',
    `🎀 Responda com *${ctx.config.prefix}quiz sua resposta*`,
    `🫧 Dica: *${ctx.config.prefix}quiz dica*`,
    `🥺 Encerrar: *${ctx.config.prefix}quiz parar*`
  ].join('\n');
}

async function startQuiz(ctx, categoryKey) {
  const category = QUIZ_CATEGORIES[categoryKey];
  if (!category) return sendQuizMenu(ctx);
  const selected = pick(category.questions);
  const state = {
    category: categoryKey,
    question: selected.question,
    answers: selected.answers,
    hint: selected.hint,
    attempts: 0,
    startedBy: ctx.sender,
    startedAt: new Date().toISOString()
  };
  await saveQuiz(ctx, state);
  return ctx.send({ text: questionText(ctx, state), mentions: [ctx.sender] });
}

async function quizRanking(ctx) {
  const scores = Object.entries(ctx.groupState?.quizScores || {})
    .map(([id, score]) => ({ jid: `${String(id).replace(/\D/g, '')}@s.whatsapp.net`, score: Number(score || 0) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
  if (!scores.length) return ctx.reply('💗 Ainda não há pontos no quiz.');
  return ctx.send({
    text: [
      '🏆 *Ranking do Quiz*',
      '',
      ...scores.map((row, index) => `${index + 1}. ${displayTag(row.jid)} — *${row.score} ponto(s)*`)
    ].join('\n'),
    mentions: scores.map((row) => row.jid)
  });
}

export function registerQuizCommands(registry) {
  registry.register({
    name: 'quiz',
    aliases: ['quizseries', 'quizfilmes', 'quizfutebol', 'quizanime', 'quizgeral'],
    category: 'quiz',
    usage: '[categoria|resposta|dica|parar]',
    description: 'Quiz de séries, filmes, futebol, anime e conhecimentos gerais.',
    execute: async (ctx) => {
      const aliasCategory = categoryFromCommand(ctx);
      const argument = normalize(ctx.argText);
      const directCategory = QUIZ_CATEGORIES[argument] ? argument : aliasCategory;
      const current = quizState(ctx);

      if (directCategory) return startQuiz(ctx, directCategory);
      if (!current && !argument) return sendQuizMenu(ctx);
      if (!current) {
        throw new Error(`Nenhum quiz está ativo. Use ${ctx.config.prefix}quiz para escolher uma categoria.`);
      }
      if (!argument) return ctx.send({ text: questionText(ctx, current, { repeated: true }), mentions: [ctx.sender] });
      if (['parar', 'cancelar', 'encerrar'].includes(argument)) {
        await saveQuiz(ctx, null);
        return ctx.reply('🥺 Quiz encerrado. Quando quiser voltar, use *!quiz*.');
      }
      if (['dica', 'hint', 'ajuda'].includes(argument)) {
        return ctx.reply(`🫧 *Dica:* ${current.hint || 'Pense com calma e tente novamente.'}`);
      }

      const accepted = (current.answers || []).map(normalize);
      if (accepted.includes(argument)) {
        const total = await updateScore(ctx, 1);
        await saveQuiz(ctx, null);
        return ctx.send({
          text: `🌸 ${displayTag(ctx.sender)} acertou!\n🎀 *Resposta:* ${current.answers[0]}\n💗 *Pontuação:* ${total}`,
          mentions: [ctx.sender]
        });
      }

      current.attempts = Number(current.attempts || 0) + 1;
      await saveQuiz(ctx, current);
      return ctx.reply([
        '🥺 Resposta errada, mas você ainda pode tentar.',
        current.attempts >= 2 ? `🫧 *Dica:* ${current.hint}` : `🎀 Tentativa ${current.attempts}.`,
        `🌸 Use *${ctx.config.prefix}quiz parar* para encerrar.`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'quizranking', aliases: ['rankquiz', 'quizrank'], category: 'quiz',
    description: 'Mostra quem mais acertou perguntas no quiz.', execute: quizRanking
  });

  registry.register({
    name: 'quizzerar', category: 'dono', ownerOnly: true,
    description: 'Zera o ranking de quizzes do chat atual.',
    execute: async (ctx) => {
      await ctx.store.updateGroup(ctx.chat, { quizScores: {} });
      ctx.groupState.quizScores = {};
      await ctx.reply('🌸 Ranking de quizzes zerado.');
    }
  });
}
