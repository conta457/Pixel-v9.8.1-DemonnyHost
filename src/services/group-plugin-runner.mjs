const MAX_TEXT = 4_000;

function clean(value, max = MAX_TEXT) {
  return String(value || '').replace(/\u0000/g, '').trim().slice(0, max);
}

function fail(message) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: clean(message, 500) })}\n`);
  process.exitCode = 1;
}

let raw = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) {
  raw += chunk;
  if (raw.length > 64_000) throw new Error('Entrada grande demais.');
}

try {
  const request = JSON.parse(raw || '{}');
  const imported = await import('file:///sandbox/plugin.mjs');
  const plugin = imported?.default;
  if (!plugin || typeof plugin !== 'object') throw new Error('O plugin precisa exportar um objeto default.');

  const name = clean(plugin.name, 40).toLocaleLowerCase('pt-BR');
  const aliases = [...new Set((Array.isArray(plugin.aliases) ? plugin.aliases : [])
    .map((value) => clean(value, 40).toLocaleLowerCase('pt-BR')).filter(Boolean))].slice(0, 8);
  const description = clean(plugin.description || 'Plugin de grupo.', 180);

  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/i.test(name)) throw new Error('Nome inválido. Use 2 a 32 letras, números, _ ou -.');
  if (aliases.some((alias) => !/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(alias))) throw new Error('Um alias do plugin é inválido.');
  if (typeof plugin.run !== 'function') throw new Error('O plugin precisa possuir async run(ctx).');

  if (request.action === 'inspect') {
    process.stdout.write(`${JSON.stringify({ ok: true, metadata: { name, aliases, description } })}\n`);
  } else if (request.action === 'run') {
    const input = Object.freeze({
      command: clean(request.input?.command, 40),
      args: Object.freeze((Array.isArray(request.input?.args) ? request.input.args : []).map((value) => clean(value, 300)).slice(0, 20)),
      argText: clean(request.input?.argText, 1_500),
      senderName: clean(request.input?.senderName || 'pessoa', 80),
      groupName: clean(request.input?.groupName || 'grupo', 120),
      isAdmin: Boolean(request.input?.isAdmin),
      now: clean(request.input?.now || new Date().toISOString(), 60)
    });
    const result = await plugin.run(input);
    const output = typeof result === 'string' ? { text: result } : result;
    if (!output || typeof output !== 'object') throw new Error('run(ctx) precisa retornar texto ou { text }.');
    const text = clean(output.text, MAX_TEXT);
    if (!text) throw new Error('O plugin retornou uma mensagem vazia.');
    process.stdout.write(`${JSON.stringify({ ok: true, output: { text } })}\n`);
  } else {
    throw new Error('Ação desconhecida.');
  }
} catch (error) {
  fail(error?.message || error);
}
