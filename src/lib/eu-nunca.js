export function normalizeEuNuncaAnswer(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isEuNuncaAnswer(value) {
  return new Set(['nunca', 'eu nunca', 'eu ja', 'ja', 'ja fiz', 'eu ja fiz'])
    .has(normalizeEuNuncaAnswer(value));
}

export function normalizeEuNuncaQuestion(value) {
  let text = String(value || '').replace(/^\s*["'`]+|["'`]+\s*$/g, '')
    .replace(/^\s*(?:pergunta\s*:\s*)/i, '').replace(/^\s*eu\s+nunca\s*/i, '')
    .replace(/\s+/g, ' ').trim().replace(/[.?!]+$/g, '').trim();
  if (!text) throw new Error('A Groq não gerou uma pergunta válida de Eu Nunca.');
  return `Eu nunca ${text}.`;
}

export function appendRecentQuestion(list, question, limit = 50) {
  const normalized = String(question || '').trim();
  const values = [...(Array.isArray(list) ? list : []), normalized].filter(Boolean);
  return [...new Set(values)].slice(-Math.max(1, Number(limit) || 50));
}
