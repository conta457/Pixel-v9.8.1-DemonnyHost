# Plugins da Aiko V4

Envie o arquivo no privado do dono e use `!instalarcomando`.

Exemplo seguro:

```js
/** Cog carregado dinamicamente pela Aiko V4. */
export default async function setup({ registry }) {
  registry.register({
    name: 'ola',
    aliases: ['oi'],
    category: 'info',
    description: 'Responde uma saudação.',
    execute: async (ctx) => {
      await ctx.reply(`Olá, ${ctx.aiSenderName || 'docinho'}!`);
    }
  });
}
```

O instalador pelo WhatsApp aceita módulos autocontidos e bloqueia acesso direto a shell, filesystem, `eval`, variáveis de ambiente e caminhos superiores. Recursos que precisem do núcleo devem ser adicionados ao repositório e revisados antes da atualização.

Arquivos que falham durante a carga são movidos para `plugins/quarantine/` e não impedem a Aiko de iniciar.
