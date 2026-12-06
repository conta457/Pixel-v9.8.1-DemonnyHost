import { canonicalJid } from '../lib/permissions.js';

function formatDuration(days) {
  if (days == null) return 'sem vencimento';
  if (days === 1) return '1 dia';
  if (days % 30 === 0) return `${days / 30} ${days === 30 ? 'mês' : 'meses'}`;
  return `${days} dias`;
}

/** Comandos informativos pequenos, sem dependências pesadas. */
export default async function setup({ registry }) {
  registry.register({
    name: 'planos', aliases: ['contratos', 'planosgrupo'], category: 'info',
    description: 'Mostra as durações de contrato configuradas pelo dono.',
    execute: async (ctx) => {
      const rows = Object.entries(ctx.config.contracts?.plans || {}).map(([name, plan]) => {
        const free = plan.free === true ? ' — grátis' : '';
        return `• *${name}*: ${plan.label || formatDuration(plan.days)} (${formatDuration(plan.days)})${free}`;
      });
      await ctx.reply([
        '🌸 *PLANOS DE CONTRATO*',
        '',
        ...(rows.length ? rows : ['Nenhum plano configurado.']),
        '',
        `_A ativação é feita pelo dono com ${ctx.config.prefix}contrato <plano>._`
      ].join('\n'));
    }
  });

  registry.register({
    name: 'limiteprivado', aliases: ['meulimite', 'franquiapv'], category: 'info', privateOnly: true,
    description: 'Mostra a franquia gratuita de mensagens privadas.',
    execute: async (ctx) => {
      if (ctx.isVip) {
        await ctx.reply('💎 Você é VIP e possui mensagens privadas ilimitadas.');
        return;
      }
      const limit = Math.max(0, Number(ctx.config.privateFreeMessages ?? 20));
      const keys = [ctx.sender, ...(ctx.senderAliases || [])].map(canonicalJid).filter(Boolean);
      const user = keys.map((key) => ctx.store.getUser(key)).find((value) => value?.privateQuota) || {};
      const quota = user.privateQuota || {};
      const now = Date.now();
      const active = Number(quota.resetAt || 0) > now;
      const used = active ? Math.max(0, Number(quota.used || 0)) : 0;
      const remaining = Math.max(0, limit - used);
      const reset = active
        ? new Date(Number(quota.resetAt)).toLocaleString('pt-BR', { timeZone: ctx.config.timezone })
        : '24 horas após sua próxima mensagem';
      await ctx.reply([
        '🎀 *FRANQUIA DO PRIVADO*',
        `Usadas: *${Math.min(used, limit)}/${limit}*`,
        `Restantes: *${remaining}*`,
        `Renovação: *${reset}*`,
        '',
        '_VIP e dono não possuem limite._'
      ].join('\n'));
    }
  });

  registry.register({
    name: 'novidadesv4', aliases: ['v4', 'recursosv4'], category: 'info',
    description: 'Resume os principais recursos da Aiko V8.',
    execute: async (ctx) => ctx.reply([
      '🌸 *SAKURAJIMA V8*',
      '',
      '• comandos em cogs com carregamento dinâmico',
      '• uma única sessão limpa e estável',
      '• contratos, filas e cache reorganizados',
      '• respostas diretas, sem telas de carregamento',
      '• IA Groq com rotação de chaves',
      '• proteção local contra conteúdo adulto',
      '• figurinhas normais e 60 FPS para VIP',
      '',
      `_Use ${ctx.config.prefix}menu para ver os comandos disponíveis._`
    ].join('\n'))
  });
}
