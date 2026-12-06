import { activeVipContracts, removeVipContract, vipContractActive } from '../lib/vip-subscriptions.js';
import { formatContractDate } from './contracts.js';

const DAY = 86_400_000;

function parts(date, timezone) {
  const values = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  return Object.fromEntries(values.map((item) => [item.type, item.value]));
}

function dateSerial(value, timezone) {
  const p = parts(new Date(value), timezone);
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / DAY;
}

export function calendarDaysUntil(value, timezone, now = Date.now()) {
  if (!value) return Infinity;
  return Math.round(dateSerial(value, timezone) - dateSerial(now, timezone));
}

function nextMidnightDelay(timezone, now = Date.now()) {
  const current = parts(new Date(now), timezone);
  const targetDate = new Date(Date.UTC(Number(current.year), Number(current.month) - 1, Number(current.day) + 1));
  const target = {
    year: targetDate.getUTCFullYear(),
    month: targetDate.getUTCMonth() + 1,
    day: targetDate.getUTCDate()
  };
  let guess = Date.UTC(target.year, target.month - 1, target.day, 0, 0, 20);
  for (let index = 0; index < 4; index += 1) {
    const local = parts(new Date(guess), timezone);
    const localSerial = Date.UTC(
      Number(local.year), Number(local.month) - 1, Number(local.day),
      Number(local.hour), Number(local.minute), Number(local.second)
    );
    const desiredSerial = Date.UTC(target.year, target.month - 1, target.day, 0, 0, 20);
    guess += desiredSerial - localSerial;
  }
  return Math.max(1_000, guess - now);
}

function vipDestination(contract) {
  if (contract.jid) return contract.jid;
  if (contract.phone) return `${contract.phone}@s.whatsapp.net`;
  return (contract.aliases || []).find((jid) => String(jid).endsWith('@s.whatsapp.net')) || '';
}

function isLifetimeContract(contract = {}) {
  return ['vitalicio', 'vitalício'].includes(String(contract.tipo || contract.plan || '').toLocaleLowerCase('pt-BR'))
    || contract.vitalicio === true;
}

export class SubscriptionScheduler {
  #store;
  #config;
  #logger;
  #getSocket;
  #timer = null;
  #running = false;

  constructor({ store, config, logger = null, getSocket }) {
    this.#store = store;
    this.#config = config;
    this.#logger = logger;
    this.#getSocket = getSocket;
  }

  start() {
    if (this.#timer) return this;
    this.#schedule();
    return this;
  }

  stop() {
    clearTimeout(this.#timer);
    this.#timer = null;
  }

  #schedule() {
    clearTimeout(this.#timer);
    const delay = nextMidnightDelay(this.#config.timezone || 'America/Recife');
    this.#timer = setTimeout(async () => {
      try { await this.run(); }
      catch (error) { this.#logger?.error?.({ err: error }, 'Falha na verificação de contratos à meia-noite'); }
      finally { this.#schedule(); }
    }, delay);
    this.#timer.unref?.();
  }

  async run(now = Date.now()) {
    if (this.#running) return { skipped: true };
    this.#running = true;
    try {
      const sock = this.#getSocket?.();
      if (!sock?.sendMessage) {
        this.#logger?.warn?.(`Avisos de contratos adiados porque ${this.#config.name || 'Pixel'} está desconectado`);
        return { offline: true };
      }
      const timezone = this.#config.timezone || 'America/Recife';
      const state = this.#store.snapshot();
      const groupUpdates = [];
      const vipUpdates = [];
      let groupWarnings = 0;
      let vipWarnings = 0;
      let vipExpired = 0;

      for (const [groupId, group] of Object.entries(state.groups || {})) {
        const contract = group.contract;
        if (!contract || !contract.venceEm || isLifetimeContract(contract)) continue;
        const days = calendarDaysUntil(contract.venceEm, timezone, now);
        const warningKey = String(contract.venceEm);
        if (days === 2 && group.contractTwoDayWarningFor !== warningKey) {
          const text = [
            '╭━━⪩ 🌸 *AVISO DE CONTRATO* ⪨━━',
            '',
            '▢ • ⏳ Faltam *2 dias* para o contrato deste grupo expirar.',
            `▢ • 🎀 Vencimento: *${formatContractDate(contract.venceEm, timezone)}*`,
            `▢ • 💎 Para continuar usando ${this.#config.name || 'Pixel'}, fale com o dono antes do vencimento.`,
            '',
            '╰━━─「🎀」─━━'
          ].join('\n');
          try {
            await sock.sendMessage(groupId, { text });
            groupUpdates.push({ groupId, warningKey });
            groupWarnings += 1;
          } catch (error) {
            this.#logger?.warn?.({ err: error, groupId }, 'Não foi possível avisar o vencimento do grupo');
          }
        }
      }

      for (const contract of Object.entries(state.global?.vipContracts || {}).map(([key, value]) => ({ key, ...(value || {}) }))) {
        if (contract.lifetime || !contract.expiresAt) continue;
        const destination = vipDestination(contract);
        const days = calendarDaysUntil(contract.expiresAt, timezone, now);
        const warningKey = String(contract.expiresAt);
        if (days === 2 && contract.warningFor !== warningKey && destination) {
          try {
            await sock.sendMessage(destination, {
              text: [
                '╭━━⪩ 🌸 *AVISO VIP* ⪨━━',
                '',
                `▢ • 💎 Seu VIP do ${this.#config.name || 'Pixel'} expira em *2 dias*.`,
                `▢ • 🎀 Vencimento: *${new Date(contract.expiresAt).toLocaleString('pt-BR', { timeZone: timezone })}*`,
                '▢ • 🌸 Fale com o dono para renovar e não perder o acesso aos comandos no privado.',
                '',
                '╰━━─「🎀」─━━'
              ].join('\n')
            });
            vipUpdates.push({ key: contract.key, warningKey, expired: false });
            vipWarnings += 1;
          } catch (error) {
            this.#logger?.warn?.({ err: error, destination }, 'Não foi possível avisar o vencimento VIP');
          }
        }
        if (!vipContractActive(contract, now) && contract.expiredNoticeFor !== warningKey) {
          if (destination) {
            await sock.sendMessage(destination, {
              text: [
                '╭━━⪩ 🌸 *VIP EXPIRADO* ⪨━━',
                '',
                '▢ • 🫧 Seu período VIP terminou.',
                '▢ • 🎀 Os comandos no privado foram bloqueados até a renovação.',
                `▢ • 💎 Fale com o dono do ${this.#config.name || 'Pixel'} para renovar.`,
                '',
                '╰━━─「🎀」─━━'
              ].join('\n')
            }).catch(() => {});
          }
          vipUpdates.push({ key: contract.key, warningKey, expired: true, aliases: contract.aliases || [contract.jid, contract.phone] });
          vipExpired += 1;
        }
      }

      if (groupUpdates.length || vipUpdates.length) {
        await this.#store.update((draft) => {
          for (const item of groupUpdates) {
            if (!draft.groups[item.groupId]) continue;
            draft.groups[item.groupId].contractTwoDayWarningFor = item.warningKey;
          }
          for (const item of vipUpdates) {
            const contract = draft.global.vipContracts?.[item.key];
            if (!contract) continue;
            if (item.expired) {
              contract.active = false;
              contract.expiredNoticeFor = item.warningKey;
              removeVipContract(draft.global, item.aliases);
            } else {
              contract.warningFor = item.warningKey;
            }
          }
          draft.global.lastSubscriptionMidnightRun = new Date(now).toISOString();
        });
      }

      return { groupWarnings, vipWarnings, vipExpired, activeVips: activeVipContracts(state.global || {}, now).length };
    } finally {
      this.#running = false;
    }
  }
}
