import { displayTag } from '../lib/message.js';
import { getTargetJids, sameUser } from '../lib/permissions.js';
import { onOff, pick } from './helpers.js';

const QUESTIONS = [
  'Se você pudesse inventar um feriado, qual seria?',
  'Qual superpoder você usaria para ajudar seus amigos?',
  'Qual jogo merece uma continuação?',
  'Que música combina com o seu dia?',
  'Qual lugar você gostaria de conhecer?',
  'Qual personagem de anime seria seu parceiro de equipe?'
];
const TRUTHS = [
  'Qual foi a coisa mais engraçada que aconteceu esta semana?',
  'Qual seu talento mais inesperado?',
  'Qual série você assistiria de novo?',
  'Qual o melhor presente que já recebeu?',
  'Qual foi a última coisa nova que você aprendeu?'
];
const CHALLENGES = [
  'Mande três emojis que resumem seu dia.',
  'Conte uma piada leve em uma frase.',
  'Escreva o nome do seu jogo favorito ao contrário.',
  'Mande um elogio sincero para alguém do grupo.',
  'Compartilhe um fato curioso que você sabe.'
];

export function matchJoinRequest(requests, argument, targets = []) {
  const entries = Array.isArray(requests) ? requests : [];
  const index = Number(argument);
  if (/^\d{1,2}$/.test(String(argument || '')) && index >= 1 && index <= entries.length) {
    return entries[index - 1];
  }
  const firstTarget = targets[0];
  if (!firstTarget) return null;
  return entries.find((item) => [item.jid, item.id, item.phoneNumber, item.lid]
    .filter(Boolean).some((id) => sameUser(id, firstTarget))) || null;
}

function joinRequestJid(entry) {
  return entry?.jid || entry?.id || entry?.phoneNumber || entry?.lid || null;
}

async function pendingRequests(ctx) {
  if (typeof ctx.sock.groupRequestParticipantsList !== 'function') {
    throw new Error('Sua versão do WhatsApp não oferece consulta a pedidos de entrada.');
  }
  return await ctx.sock.groupRequestParticipantsList(ctx.chat);
}

function randomMember(ctx) {
  const botIds = [ctx.sock.user?.id, ctx.sock.user?.lid].filter(Boolean);
  const people = (ctx.metadata?.participants || [])
    .map((entry) => entry.phoneNumber || entry.id || entry.lid)
    .filter((jid) => jid && !botIds.some((id) => sameUser(id, jid)));
  if (!people.length) throw new Error('Nenhum participante disponível para o sorteio.');
  return pick(people);
}

function randomInt(max) {
  return Math.floor(Math.random() * max);
}

export function registerCommunityCommands(registry) {
  registry.register({
    name: 'pedidosentrada', aliases: ['solicitacoesgp'], category: 'admin', groupOnly: true, adminOnly: true,
    description: 'Lista os pedidos pendentes de entrada do grupo.',
    execute: async (ctx) => {
      const pending = await pendingRequests(ctx);
      if (!pending.length) return ctx.reply('📬 Não há solicitações de entrada pendentes.');
      const items = pending.slice(0, 30);
      await ctx.send({
        text: `📬 *PEDIDOS DE ENTRADA* (${pending.length})\n${items.map((item, index) =>
          `${index + 1}. ${displayTag(joinRequestJid(item) || 'desconhecido')}`).join('\n')}\n\n` +
          `Use ${ctx.config.prefix}aprovarentrada 1 ou ${ctx.config.prefix}recusarentrada 1.`,
        mentions: items.map(joinRequestJid).filter(Boolean)
      });
    }
  });

  for (const [name, operation, description] of [
    ['aprovarentrada', 'approve', 'Aprova uma solicitação específica de entrada.'],
    ['recusarentrada', 'reject', 'Recusa uma solicitação específica de entrada.']
  ]) {
    registry.register({
      name, category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true,
      usage: '<número da lista|@pessoa>', description,
      execute: async (ctx) => {
        const pending = await pendingRequests(ctx);
        const target = matchJoinRequest(pending, ctx.args[0], getTargetJids(ctx));
        const jid = joinRequestJid(target);
        if (!jid) throw new Error(`Pedido não encontrado. Veja ${ctx.config.prefix}pedidosentrada.`);
        const result = await ctx.sock.groupRequestParticipantsUpdate(ctx.chat, [jid], operation);
        if (result?.some((row) => Number(row.status || 200) >= 400)) {
          throw new Error('O WhatsApp não autorizou essa decisão. Confira se o pedido ainda está pendente.');
        }
        await ctx.send({
          text: `${operation === 'approve' ? '✅ Entrada aprovada' : '❌ Entrada recusada'}: ${displayTag(jid)}.`,
          mentions: [jid]
        });
      }
    });
  }

  registry.register({
    name: 'aprovacaoentrada', category: 'admin', groupOnly: true, adminOnly: true, botAdminOnly: true,
    usage: '<on|off>', description: 'Exige aprovação dos administradores para novos pedidos de entrada.',
    execute: async (ctx) => {
      const enabled = onOff(ctx.args[0]);
      if (enabled === null) return ctx.reply(`Use ${ctx.config.prefix}aprovacaoentrada on/off.`);
      await ctx.sock.groupJoinApprovalMode(ctx.chat, enabled ? 'on' : 'off');
      await ctx.reply(`🔐 Aprovação de entrada: *${enabled ? 'ATIVADA' : 'DESATIVADA'}*.`);
    }
  });

  for (const [name, field, label] of [
    ['auditoriagp', 'auditGroupChanges', 'Avisos de promoção, rebaixamento e remoção de administradores'],
    ['avisosentrada', 'entryRequestsNotify', 'Avisos de pedidos e recusas de entrada']
  ]) {
    registry.register({
      name, category: 'admin', groupOnly: true, adminOnly: true, usage: '<on|off>',
      description: `Controla ${label.toLocaleLowerCase('pt-BR')}.`,
      execute: async (ctx) => {
        const value = onOff(ctx.args[0]);
        if (value === null) return ctx.reply(`${label}: *${ctx.groupState[field] !== false ? 'ON' : 'OFF'}*.`);
        await ctx.store.updateGroup(ctx.chat, { [field]: value });
        await ctx.reply(`${value ? '✅' : '❌'} ${label}: *${value ? 'ON' : 'OFF'}*.`);
      }
    });
  }

  registry.register({
    name: 'segurancagrupo', aliases: ['painelseguranca'], category: 'admin', groupOnly: true, adminOnly: true,
    description: 'Mostra as proteções de segurança e o status da moderação.',
    execute: async (ctx) => {
      const state = ctx.store.getGroup(ctx.chat);
      const flag = (key) => state[key] === true ? '✅ ON' : '◻️ OFF';
      await ctx.reply([
        '🛡️ *SEGURANÇA DO GRUPO*',
        `Anti-link: ${flag('antilink')}`,
        `Anti-rajada (mensagens): ${flag('antiflood')}`,
        `Anti-raid (entradas): ${flag('antiraid')}`,
        `Anti-fake: ${flag('antifake')}`,
        `Auditoria de admins: ${state.auditGroupChanges !== false ? '✅ ON' : '◻️ OFF'}`,
        `Avisos de entrada: ${state.entryRequestsNotify !== false ? '✅ ON' : '◻️ OFF'}`,
        `Ação da rajada: ${state.antifloodAction === 'banir' ? 'remover (configuração explícita)' : 'apagar (seguro)'}`,
        `Use ${ctx.config.prefix}antirajada on, ${ctx.config.prefix}antilink on e ${ctx.config.prefix}antiraid on.`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'comunicadogp', category: 'admin', groupOnly: true, adminOnly: true, usage: '<texto>',
    description: 'Publica um comunicado de administrador em destaque.',
    execute: async (ctx) => {
      const text = String(ctx.argText || '').trim();
      if (text.length < 3 || text.length > 1800) throw new Error('Escreva um aviso de 3 a 1800 caracteres.');
      await ctx.send({ text: `📢 *COMUNICADO DA ADMINISTRAÇÃO*\n\n${text}`, sakuraStyle: false });
    }
  });

  registry.register({
    name: 'dueloamigavel', category: 'diversão', groupOnly: true, usage: '[@pessoa]',
    description: 'Faz um duelo de pontos amistoso entre participantes.',
    execute: async (ctx) => {
      const rival = getTargetJids(ctx)[0] || randomMember(ctx);
      const a = randomInt(101), b = randomInt(101);
      await ctx.send({
        text: `⚔️ *DUELO AMIGÁVEL*\n${displayTag(ctx.sender)}: ${a} pontos\n${displayTag(rival)}: ${b} pontos\n${a === b ? 'Empate!' : `Venceu: ${displayTag(a > b ? ctx.sender : rival)}!`}`,
        mentions: [ctx.sender, rival]
      });
    }
  });

  registry.register({
    name: 'parouimpar', category: 'diversão', usage: '<par|ímpar>', description: 'Joga par ou ímpar contra a Aiko.',
    execute: async (ctx) => {
      const choice = String(ctx.args[0] || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (!['par', 'impar'].includes(choice)) throw new Error(`Use ${ctx.config.prefix}parouimpar par ou impar.`);
      const a = randomInt(6), b = randomInt(6);
      await ctx.reply(`✋ Você: ${a} • Aiko: ${b}\nTotal: ${a + b} (${(a + b) % 2 ? 'ímpar' : 'par'})\n${((a + b) % 2 === 0) === (choice === 'par') ? '🎉 Você venceu!' : '🌸 Aiko venceu!'}`);
    }
  });

  for (const [name, description, texts, header] of [
    ['verdadeleve', 'Sorteia uma pergunta divertida e respeitosa.', TRUTHS, '💬 VERDADE'],
    ['desafioleve', 'Sorteia um desafio simples e seguro.', CHALLENGES, '🎯 DESAFIO'],
    ['perguntadodia', 'Mostra uma pergunta para conversar no grupo.', QUESTIONS, '❓ PERGUNTA DO DIA'],
    ['previsaododia', 'Sorteia uma previsão fictícia e divertida.', ['Um meme vai melhorar seu humor.', 'Uma música ficará na sua cabeça.', 'Uma boa ideia vai aparecer no momento certo.', 'Você vai descobrir um jogo interessante.', 'Alguém vai fazer você rir.'], '🔮 PREVISÃO DE BRINCADEIRA'],
    ['elogioaleatorio', 'Envia um elogio positivo.', ['Seu jeito torna as conversas mais legais!', 'Seu esforço é muito importante!', 'Seu bom humor faz diferença!', 'Continue desenvolvendo seus talentos!', 'Você tem ideias muito criativas!'], '🌟 ELOGIO'],
    ['desafiorelampago', 'Mostra uma missão rápida para o grupo.', ['Pense em três palavras que começam com A.', 'Faça uma conta de cabeça: 17 + 28.', 'Escolha um emoji que te representa.', 'Conte uma curiosidade em dez palavras.', 'Escreva uma frase só com palavras positivas.'], '⚡ MISSÃO RÁPIDA'],
    ['fraseincompleta', 'Cria uma frase para completar.', ['Se eu pudesse viajar agora, iria para...', 'O melhor jogo que conheci foi...', 'Se eu ganhasse um superpoder, seria...', 'Meu anime favorito me ensinou...', 'Um dia perfeito teria...'], '✍️ COMPLETE'],
    ['emojiadivinha', 'Sorteia emojis para criar uma história.', ['🚀🌙🐱', '🍕🎮🏆', '🌧️📚☕', '⚔️💫🐉', '🎸🌅🌊'], '🎨 HISTÓRIA COM EMOJIS']
  ]) {
    registry.register({ name, category: 'diversão', description, execute: async (ctx) => ctx.reply(`${header}\n${pick(texts)}`) });
  }

  registry.register({
    name: 'amigosorteado', category: 'diversão', groupOnly: true, description: 'Sorteia alguém do grupo para receber um elogio.',
    execute: async (ctx) => {
      const person = randomMember(ctx);
      await ctx.send({ text: `🎉 Hoje é dia de valorizar ${displayTag(person)}! Manda uma mensagem legal para essa pessoa.`, mentions: [person] });
    }
  });

  registry.register({
    name: 'numeroaleatorio', category: 'diversão', usage: '[máximo até 100000]', description: 'Sorteia um número no intervalo escolhido.',
    execute: async (ctx) => {
      const maximum = ctx.args[0] ? Number(ctx.args[0]) : 100;
      if (!Number.isInteger(maximum) || maximum < 2 || maximum > 100_000) throw new Error('Escolha um número máximo de 2 a 100000.');
      await ctx.reply(`🎲 Número sorteado de 1 a ${maximum}: *${1 + randomInt(maximum)}*.`);
    }
  });

  registry.register({
    name: 'bolaoito', category: 'diversão', usage: '<pergunta>', description: 'A bolinha mágica responde perguntas por diversão.',
    execute: async (ctx) => {
      if (String(ctx.argText || '').trim().length < 4) throw new Error('Faça uma pergunta para a bolinha mágica.');
      const answers = ['É bem possível!', 'Talvez, tente de novo.', 'Hoje os sinais dizem que sim.', 'Ainda é cedo para saber.', 'A brincadeira diz que não.', 'Quem sabe?'];
      await ctx.reply(`🎱 *BOLINHA MÁGICA*\n${pick(answers)} (É só uma brincadeira.)`);
    }
  });

  registry.register({
    name: 'textoinvertido', category: 'diversão', usage: '<texto>', description: 'Escreve o texto enviado ao contrário.',
    execute: async (ctx) => {
      const value = String(ctx.argText || '').trim();
      if (!value || value.length > 200) throw new Error('Envie um texto de até 200 caracteres.');
      await ctx.reply(`🔄 ${[...value].reverse().join('')}`);
    }
  });

  registry.register({
    name: 'embaralhapalavra', category: 'diversão', usage: '<palavra>', description: 'Embaralha as letras de uma palavra.',
    execute: async (ctx) => {
      const word = String(ctx.args[0] || '').trim();
      if (!/^\p{L}{3,30}$/u.test(word)) throw new Error('Envie uma palavra de 3 a 30 letras.');
      const letters = [...word];
      for (let i = letters.length - 1; i > 0; i -= 1) {
        const j = randomInt(i + 1);
        [letters[i], letters[j]] = [letters[j], letters[i]];
      }
      await ctx.reply(`🔤 *${letters.join('')}*\nPalavra original: ${word}`);
    }
  });

  registry.register({
    name: 'quizrelampago', category: 'diversão', description: 'Mostra uma pergunta com resposta para jogar em grupo.',
    execute: async (ctx) => {
      const items = [
        ['Qual é o maior planeta do Sistema Solar?', 'Júpiter'],
        ['Quantos lados tem um hexágono?', '6'],
        ['Qual é a capital do Brasil?', 'Brasília'],
        ['O que significa WWW?', 'World Wide Web'],
        ['Quantos minutos tem uma hora e meia?', '90']
      ];
      const [question, answer] = pick(items);
      await ctx.reply(`🧠 *QUIZ RELÂMPAGO*\n${question}\nResposta: *${answer}*`);
    }
  });
}
