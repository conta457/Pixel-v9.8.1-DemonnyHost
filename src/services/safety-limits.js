function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

class SlidingWindow {
  constructor(windowMs) {
    this.windowMs = windowMs;
    this.events = new Map();
  }
  count(key, now = Date.now()) {
    const values = (this.events.get(key) || []).filter((value) => now - value < this.windowMs);
    if (values.length) this.events.set(key, values); else this.events.delete(key);
    return values.length;
  }
  add(key, now = Date.now()) {
    const values = (this.events.get(key) || []).filter((value) => now - value < this.windowMs);
    values.push(now);
    this.events.set(key, values);
    return values.length;
  }
}

/** Limites conservadores para evitar rajadas e ações em massa acidentais. */
export class SafetyLimits {
  constructor({ config }) {
    this.config = config;
    this.commandCooldowns = new Map();
    this.addWindow = new SlidingWindow(24 * 60 * 60_000);
    this.reviverCooldowns = new Map();
    this.chatSends = new SlidingWindow(60_000);
    this.globalSends = new SlidingWindow(60_000);
    this.sendQueues = new Map();
  }

  assertCommandCooldown({ chat, sender, command, owner = false, heavy = false, cooldownMs = null }) {
    if (owner && this.config.security?.commands?.ownerBypass !== false) return;
    const configured = cooldownMs ?? (heavy
      ? this.config.security?.commands?.heavyCooldownMs
      : this.config.security?.commands?.defaultCooldownMs);
    const duration = Math.max(0, Number(configured) || 0);
    if (!duration) return;
    const key = `${chat}:${sender}:${command}`;
    const last = this.commandCooldowns.get(key) || 0;
    const remaining = duration - (Date.now() - last);
    if (remaining > 0) throw new Error(`Aguarde ${Math.ceil(remaining / 1000)} segundo(s) antes de usar esse comando novamente.`);
    this.commandCooldowns.set(key, Date.now());
    if (this.commandCooldowns.size > 10_000) {
      const cutoff = Date.now() - 60 * 60_000;
      for (const [entry, at] of this.commandCooldowns) if (at < cutoff) this.commandCooldowns.delete(entry);
    }
  }

  assertAddAllowed(group, amount) {
    const settings = this.config.security?.add || {};
    const maxPerCommand = Math.max(1, Number(settings.maxPerCommand) || 3);
    if (amount > maxPerCommand) throw new Error(`Por segurança, adicione no máximo ${maxPerCommand} pessoa(s) por comando.`);
    const dailyLimit = Math.max(maxPerCommand, Number(settings.dailyPerGroup) || 8);
    const current = this.addWindow.count(group);
    if (current + amount > dailyLimit) throw new Error(`Limite diário de ${dailyLimit} adições atingido neste grupo.`);
    for (let i = 0; i < amount; i += 1) this.addWindow.add(group);
  }

  assertReviverAllowed(group) {
    const hours = Math.max(1, Number(this.config.security?.reviver?.cooldownHours) || 6);
    const next = (this.reviverCooldowns.get(group) || 0) + hours * 60 * 60_000;
    if (Date.now() < next) throw new Error(`O !reviver só pode ser usado a cada ${hours} hora(s).`);
    this.reviverCooldowns.set(group, Date.now());
  }

  bulkDelay() {
    const min = Math.max(500, Number(this.config.security?.outbound?.bulkJitterMinMs) || 2_500);
    const max = Math.max(min, Number(this.config.security?.outbound?.bulkJitterMaxMs) || 5_500);
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  async waitBulkStep() {
    await sleep(this.bulkDelay());
  }

  /** Serializa saídas por chat e espera quando o limite conservador é atingido. */
  scheduleSend(chat, task, { count = true } = {}) {
    const previous = this.sendQueues.get(chat) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      if (count) await this.#waitSendAllowance(chat);
      return task();
    }).finally(() => {
      if (this.sendQueues.get(chat) === operation) this.sendQueues.delete(chat);
    });
    this.sendQueues.set(chat, operation);
    return operation;
  }

  async #waitSendAllowance(chat) {
    const chatLimit = Math.max(5, Number(this.config.security?.outbound?.perChatPerMinute) || 18);
    const globalLimit = Math.max(chatLimit, Number(this.config.security?.outbound?.globalPerMinute) || 120);
    for (let attempts = 0; attempts < 12; attempts += 1) {
      if (this.chatSends.count(chat) < chatLimit && this.globalSends.count('global') < globalLimit) {
        this.chatSends.add(chat);
        this.globalSends.add('global');
        return;
      }
      await sleep(1_000 + Math.floor(Math.random() * 500));
    }
    throw new Error('Muitas mensagens foram enviadas em pouco tempo. Tente novamente em alguns segundos.');
  }
}
