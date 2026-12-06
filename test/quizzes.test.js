import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandRegistry } from '../src/lib/command-registry.js';
import { registerQuizCommands } from '../src/commands/quizzes.js';

test('quiz abre categorias, inicia uma pergunta e soma ponto ao acertar', async () => {
  const registry = new CommandRegistry();
  registerQuizCommands(registry);
  const sent = [];
  const groupState = { games: {}, quizScores: {} };
  const ctx = {
    config: { prefix: '!', name: 'Aiko', version: '7.1.5' },
    registry,
    chat: 'grupo@g.us',
    sender: '558199999999@s.whatsapp.net',
    groupState,
    command: 'quiz',
    argText: '',
    args: [],
    store: {
      updateGroup: async (_chat, patch) => Object.assign(groupState, patch)
    },
    send: async (content) => { sent.push(content); return content; },
    reply: async (text) => { sent.push({ text }); return { text }; }
  };

  await registry.resolve('quiz').execute(ctx);
  assert.equal(sent[0].buttons.length, 1);
  assert.ok(sent[0].buttons[0].sections[0].rows.some((row) => row.id === '!quiz series'));

  ctx.command = 'quizseries';
  ctx.argText = '';
  await registry.resolve('quizseries').execute(ctx);
  const active = groupState.games.sakurajimaQuiz;
  assert.equal(active.category, 'series');
  assert.ok(active.question);

  ctx.command = 'quiz';
  ctx.argText = active.answers[0];
  await registry.resolve('quiz').execute(ctx);
  assert.equal(groupState.games.sakurajimaQuiz, undefined);
  assert.equal(groupState.quizScores['558199999999'], 1);
});
