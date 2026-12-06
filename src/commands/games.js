import { displayTag } from '../lib/message.js';
import { getTargetJids, sameUser } from '../lib/permissions.js';
import { pick } from './helpers.js';
import { renderTicTacToeImage } from '../lib/tic-tac-toe-image.js';

const WORDS = [
  'sakura', 'whatsapp', 'figurinhas', 'amizade', 'borboleta', 'chocolate',
  'computador', 'internet', 'minecraft', 'gatinho', 'estrelas', 'aventura'
];

const ANIMALS = [
  { answer: 'gato', clue: 'Tenho bigodes, ronrono e gosto de caixas.' },
  { answer: 'cachorro', clue: 'Sou conhecido como o melhor amigo do ser humano.' },
  { answer: 'girafa', clue: 'Tenho o pescoço muito comprido.' },
  { answer: 'pinguim', clue: 'Sou uma ave que não voa e vivo em lugares frios.' },
  { answer: 'elefante', clue: 'Tenho tromba e sou um dos maiores animais terrestres.' },
  { answer: 'coruja', clue: 'Sou uma ave noturna associada à sabedoria.' }
];

const CHARACTERS = [
  { answer: 'naruto', clues: ['É de anime.', 'É ninja.', 'Usa roupa laranja.'] },
  { answer: 'sakura', clues: ['É de anime.', 'Tem cabelo rosa.', 'É uma kunoichi médica.'] },
  { answer: 'goku', clues: ['É de anime.', 'É um saiyajin.', 'Adora lutar.'] },
  { answer: 'mario', clues: ['É de videogame.', 'Usa boné vermelho.', 'É encanador.'] },
  { answer: 'sonic', clues: ['É de videogame.', 'É azul.', 'Corre muito rápido.'] }
];

function normalize(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
}

function gameState(ctx) {
  return ctx.groupState.games || {};
}

async function saveGame(ctx, key, value) {
  const games = { ...gameState(ctx) };
  if (value === null) delete games[key];
  else games[key] = value;
  await ctx.store.updateGroup(ctx.chat, { games });
  ctx.groupState.games = games;
}

function maskedWord(word, guesses) {
  return [...word].map((letter) => (guesses.includes(letter) ? letter : '_')).join(' ');
}

function renderBoard(board) {
  return [0, 3, 6].map((start) => board.slice(start, start + 3).map((cell, index) => cell || String(start + index + 1)).join(' │ ')).join('\n──┼───┼──\n');
}

function winner(board) {
  const lines = [
    [0,1,2],[3,4,5],[6,7,8],
    [0,3,6],[1,4,7],[2,5,8],
    [0,4,8],[2,4,6]
  ];
  for (const [a,b,c] of lines) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  return null;
}

export function registerGameCommands(registry) {
  registry.register({
    name: 'forca', category: 'diversão', groupOnly: true, usage: '[letra|palavra|parar]', description: 'Jogo da forca clássico.',
    execute: async (ctx) => {
      let state = gameState(ctx).hangman;
      const guess = normalize(ctx.argText);
      if (!state || !guess) {
        const word = pick(WORDS);
        state = { word, guesses: [], errors: 0, startedBy: ctx.sender };
        await saveGame(ctx, 'hangman', state);
        return ctx.reply(`🎀 *Jogo da forca iniciado!*\n\n${maskedWord(word, [])}\n\nErros: 0/6\nUse *${ctx.config.prefix}forca letra*.`);
      }
      if (guess === 'parar') {
        await saveGame(ctx, 'hangman', null);
        return ctx.reply('🌙 Jogo da forca encerrado.');
      }
      if (guess.length > 1 && guess !== state.word) state.errors += 1;
      else if (guess.length === 1 && !state.guesses.includes(guess)) {
        state.guesses.push(guess);
        if (!state.word.includes(guess)) state.errors += 1;
      }
      const won = guess === state.word || [...state.word].every((letter) => state.guesses.includes(letter));
      const lost = state.errors >= 6;
      if (won || lost) await saveGame(ctx, 'hangman', null);
      else await saveGame(ctx, 'hangman', state);
      return ctx.reply(won
        ? `🌸 Você acertou! A palavra era *${state.word}*.`
        : lost
          ? `🥺 Você perdeu. A palavra era *${state.word}*.`
          : `${maskedWord(state.word, state.guesses)}\n\nErros: ${state.errors}/6\nLetras: ${state.guesses.join(', ') || 'nenhuma'}`);
    }
  });

  registry.register({
    name: 'anagrama', category: 'diversão', groupOnly: true, usage: '[resposta|parar]', description: 'Desembaralhe a palavra.',
    execute: async (ctx) => {
      let state = gameState(ctx).anagram;
      const answer = normalize(ctx.argText);
      if (!state || !answer) {
        const word = pick(WORDS.filter((item) => item.length >= 5));
        const scrambled = [...word].sort(() => Math.random() - 0.5).join('');
        state = { word, scrambled, attempts: 0 };
        await saveGame(ctx, 'anagram', state);
        return ctx.reply(`🧩 Desembaralhe: *${scrambled.toUpperCase()}*\nResponda com *${ctx.config.prefix}anagrama palavra*.`);
      }
      if (answer === 'parar') {
        await saveGame(ctx, 'anagram', null);
        return ctx.reply('🌙 Anagrama encerrado.');
      }
      if (answer === state.word) {
        await saveGame(ctx, 'anagram', null);
        return ctx.reply(`🌸 Acertou! A palavra era *${state.word}*.`);
      }
      state.attempts += 1;
      await saveGame(ctx, 'anagram', state);
      return ctx.reply(`🥺 Não foi dessa vez. Tentativa ${state.attempts}.\nPalavra: *${state.scrambled.toUpperCase()}*`);
    }
  });

  registry.register({
    name: 'quizanimais', category: 'diversão', groupOnly: true, usage: '[resposta|parar]', description: 'Adivinhe o animal pela pista.',
    execute: async (ctx) => {
      let state = gameState(ctx).animalQuiz;
      const answer = normalize(ctx.argText);
      if (!state || !answer) {
        const question = pick(ANIMALS);
        state = { ...question };
        await saveGame(ctx, 'animalQuiz', state);
        return ctx.reply(`🐾 *Qual é o animal?*\n\n${question.clue}\n\nUse *${ctx.config.prefix}quizanimais resposta*.`);
      }
      if (answer === 'parar') {
        await saveGame(ctx, 'animalQuiz', null);
        return ctx.reply('🌙 Quiz encerrado.');
      }
      if (answer === state.answer) {
        await saveGame(ctx, 'animalQuiz', null);
        return ctx.reply(`🌸 Acertou! Era *${state.answer}*.`);
      }
      return ctx.reply('🥺 Resposta errada. Tente outra vez!');
    }
  });



  registry.register({
    name: 'jogar', aliases: ['roleta'], category: 'diversão', description: 'Gira uma roleta simples.',
    execute: async (ctx) => ctx.reply(`🎡 A roleta parou no número *${1 + Math.floor(Math.random() * 100)}*.`)
  });

  registry.register({
    name: 'jogodavelha', aliases: ['ttt'], category: 'diversão', groupOnly: true, usage: '<@pessoa|1-9|parar>', description: 'Jogo da velha desenhado diretamente na foto; escolha as casas pelos números.',
    execute: async (ctx) => {
      let state = gameState(ctx).ticTacToe;
      const argument = normalize(ctx.argText);
      if (argument === 'parar') {
        await saveGame(ctx, 'ticTacToe', null);
        return ctx.reply('🌙 Jogo da velha encerrado.');
      }

      const sendBoard = async (currentState, caption) => {
        const baseImage = ctx.assets?.resolveAssignedImage?.('jogodavelha')
          || ctx.assets?.defaultFunImage
          || ctx.assets?.menuImage;
        const image = await renderTicTacToeImage({
          baseImage,
          board: currentState.board,
          footer: `Marque com ${ctx.config.prefix}ttt 1-9`
        });
        return ctx.send({
          image,
          caption,
          mentions: currentState.players,
          skipCommandImage: true
        });
      };

      if (!state) {
        const target = getTargetJids(ctx)[0];
        if (!target || sameUser(target, ctx.sender)) throw new Error(`Marque outra pessoa para iniciar: ${ctx.config.prefix}ttt @pessoa`);
        state = { players: [ctx.sender, target], turn: 0, board: Array(9).fill('') };
        await saveGame(ctx, 'ticTacToe', state);
        return sendBoard(state, [
          '🎮 *Jogo da velha*',
          `${displayTag(ctx.sender)} é ❌`,
          `${displayTag(target)} é ⭕`,
          '',
          `Vez de ${displayTag(ctx.sender)}. Escolha pelo número: *${ctx.config.prefix}ttt 1-9*`
        ].join('\n'));
      }

      const playerIndex = state.players.findIndex((player) =>
        sameUser(player, ctx.sender) || (ctx.senderAliases || []).some((alias) => sameUser(player, alias))
      );
      if (playerIndex < 0) throw new Error('Você não participa deste jogo.');
      if (playerIndex !== state.turn) throw new Error('Ainda não é sua vez.');
      const position = Number(ctx.args[0]);
      if (!Number.isInteger(position) || position < 1 || position > 9) {
        throw new Error(`Escolha uma posição usando ${ctx.config.prefix}ttt 1 até ${ctx.config.prefix}ttt 9.`);
      }
      if (state.board[position - 1]) throw new Error('Essa posição já foi usada.');
      state.board[position - 1] = playerIndex === 0 ? '❌' : '⭕';
      const won = winner(state.board);
      const draw = !won && state.board.every(Boolean);
      if (won || draw) await saveGame(ctx, 'ticTacToe', null);
      else {
        state.turn = state.turn === 0 ? 1 : 0;
        await saveGame(ctx, 'ticTacToe', state);
      }
      const caption = won
        ? `🎮 *Jogo da velha*\n\n🌸 ${displayTag(ctx.sender)} venceu!`
        : draw
          ? '🎮 *Jogo da velha*\n\n🤝 Empate!'
          : `🎮 *Jogo da velha*\n\nVez de ${displayTag(state.players[state.turn])}. Use *${ctx.config.prefix}ttt número*.`;
      return sendBoard(state, caption);
    }
  });
}
