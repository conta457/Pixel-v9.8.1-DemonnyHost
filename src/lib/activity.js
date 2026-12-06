function emptyDelta() {
  return {
    messages: 0,
    commands: 0,
    stickers: 0,
    videos: 0,
    photos: 0,
    audios: 0,
    documents: 0,
    firstSeenAt: null,
    lastSeenAt: null,
    lastDevice: 'unknown'
  };
}

function mediaCounter(messageType) {
  switch (messageType) {
    case 'stickerMessage': return 'stickers';
    case 'videoMessage': return 'videos';
    case 'imageMessage': return 'photos';
    case 'audioMessage': return 'audios';
    case 'documentMessage': return 'documents';
    default: return null;
  }
}

function mergeDelta(target, delta) {
  const next = { ...target };
  for (const key of ['messages', 'commands', 'stickers', 'videos', 'photos', 'audios', 'documents']) {
    next[key] = Number(next[key] || 0) + Number(delta[key] || 0);
  }
  const existingFirst = next.firstSeenAt ? Date.parse(next.firstSeenAt) : Number.POSITIVE_INFINITY;
  const incomingFirst = delta.firstSeenAt ? Date.parse(delta.firstSeenAt) : Number.POSITIVE_INFINITY;
  if (incomingFirst < existingFirst) next.firstSeenAt = delta.firstSeenAt;
  if (!next.firstSeenAt && delta.firstSeenAt) next.firstSeenAt = delta.firstSeenAt;

  const existingLast = next.lastSeenAt ? Date.parse(next.lastSeenAt) : 0;
  const incomingLast = delta.lastSeenAt ? Date.parse(delta.lastSeenAt) : 0;
  if (incomingLast >= existingLast && delta.lastSeenAt) {
    next.lastSeenAt = delta.lastSeenAt;
    next.lastDevice = delta.lastDevice || next.lastDevice || 'unknown';
  }
  return next;
}

function accumulate(map, key, input) {
  const current = map.get(key) || emptyDelta();
  const now = input.timestamp || new Date().toISOString();
  current.messages += 1;
  if (input.command) current.commands += 1;
  const counter = mediaCounter(input.messageType);
  if (counter) current[counter] += 1;
  current.firstSeenAt ||= now;
  current.lastSeenAt = now;
  current.lastDevice = input.device || current.lastDevice || 'unknown';
  map.set(key, current);
}

export class ActivityTracker {
  #store;
  #pendingUsers = new Map();
  #pendingGroups = new Map();
  #timer = null;
  #flushIntervalMs;
  #flushing = null;

  constructor(store, { flushIntervalMs = 15_000 } = {}) {
    this.#store = store;
    this.#flushIntervalMs = Math.max(5_000, Number(flushIntervalMs) || 15_000);
  }

  add({ user, group, command = false, messageType = '', device = 'unknown', timestamp = null }) {
    const input = { command, messageType, device, timestamp: timestamp || new Date().toISOString() };
    if (user) accumulate(this.#pendingUsers, user, input);
    if (group && user) {
      const members = this.#pendingGroups.get(group) || new Map();
      accumulate(members, user, input);
      this.#pendingGroups.set(group, members);
    }
    this.#schedule();
  }

  async flush() {
    if (this.#flushing) return this.#flushing;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;

    const users = this.#pendingUsers;
    const groups = this.#pendingGroups;
    this.#pendingUsers = new Map();
    this.#pendingGroups = new Map();
    if (!users.size && !groups.size) return;

    const update = typeof this.#store.updateAtomic === 'function'
      ? (mutator) => this.#store.updateAtomic(mutator, { critical: false })
      : (mutator) => this.#store.update(mutator);
    this.#flushing = update((state) => {
      for (const [jid, delta] of users) {
        state.users[jid] = mergeDelta(state.users[jid] || {}, delta);
      }
      for (const [groupJid, members] of groups) {
        const group = state.groups[groupJid] || {};
        const activity = { ...(group.activity || {}) };
        const memberStats = { ...(group.memberStats || {}) };
        for (const [jid, delta] of members) {
          activity[jid] = Number(activity[jid] || 0) + Number(delta.messages || 0);
          memberStats[jid] = mergeDelta(memberStats[jid] || {}, delta);
        }
        state.groups[groupJid] = { ...group, activity, memberStats };
      }
    }).catch((error) => {
      for (const [jid, delta] of users) {
        const current = this.#pendingUsers.get(jid) || emptyDelta();
        this.#pendingUsers.set(jid, mergeDelta(current, delta));
      }
      for (const [groupJid, members] of groups) {
        const pending = this.#pendingGroups.get(groupJid) || new Map();
        for (const [jid, delta] of members) {
          pending.set(jid, mergeDelta(pending.get(jid) || emptyDelta(), delta));
        }
        this.#pendingGroups.set(groupJid, pending);
      }
      throw error;
    }).finally(() => {
      this.#flushing = null;
      if (this.#pendingUsers.size || this.#pendingGroups.size) this.#schedule();
    });
    return this.#flushing;
  }

  #schedule() {
    if (this.#timer) return;
    this.#timer = setTimeout(() => void this.flush().catch(() => {}), this.#flushIntervalMs);
    this.#timer.unref?.();
  }
}
