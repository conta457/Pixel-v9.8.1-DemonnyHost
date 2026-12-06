const TOKEN = /\s*(\d+(?:\.\d+)?|[()+\-*/%^])\s*/gy;

function tokenize(input) {
  const tokens = [];
  let index = 0;
  while (index < input.length) {
    TOKEN.lastIndex = index;
    const match = TOKEN.exec(input);
    if (!match || match.index !== index) throw new Error('Expressão inválida.');
    tokens.push(match[1]);
    index = TOKEN.lastIndex;
  }
  return tokens;
}

export function calculate(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 200) throw new Error('Expressão inválida.');
  const tokens = tokenize(input);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];

  function primary() {
    const token = take();
    if (token === '(') {
      const value = expression();
      if (take() !== ')') throw new Error('Parênteses incompletos.');
      return value;
    }
    if (token === '+') return primary();
    if (token === '-') return -primary();
    const value = Number(token);
    if (!Number.isFinite(value)) throw new Error('Número inválido.');
    return value;
  }

  function power() {
    let value = primary();
    if (peek() === '^') {
      take();
      value **= power();
    }
    return value;
  }

  function term() {
    let value = power();
    while (['*', '/', '%'].includes(peek())) {
      const op = take();
      const right = power();
      if ((op === '/' || op === '%') && right === 0) throw new Error('Divisão por zero.');
      value = op === '*' ? value * right : op === '/' ? value / right : value % right;
    }
    return value;
  }

  function expression() {
    let value = term();
    while (['+', '-'].includes(peek())) {
      const op = take();
      const right = term();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }

  const result = expression();
  if (pos !== tokens.length || !Number.isFinite(result)) throw new Error('Expressão inválida.');
  return Number.isInteger(result) ? result : Number(result.toFixed(10));
}
