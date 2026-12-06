function clone(value) {
  return value == null ? value : structuredClone(value);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base, patch) {
  if (!isPlainObject(base)) return clone(patch);
  if (!isPlainObject(patch)) return clone(patch);
  const output = clone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(output[key])) output[key] = deepMerge(output[key], value);
    else output[key] = clone(value);
  }
  return output;
}

/**
 * Recupera somente registros de grupos. Backups mais novos podem complementar
 * backups antigos, e o estado atual sempre tem prioridade sobre qualquer backup.
 */
export function mergeGroupStates(currentState = {}, backupStates = []) {
  const current = isPlainObject(currentState) ? clone(currentState) : {};
  const recoveredGroups = {};

  for (const candidate of backupStates) {
    const groups = candidate?.groups;
    if (!isPlainObject(groups)) continue;
    for (const [groupId, group] of Object.entries(groups)) {
      if (!isPlainObject(group)) continue;
      recoveredGroups[groupId] = deepMerge(recoveredGroups[groupId] || {}, group);
    }
  }

  current.groups ||= {};
  let restoredGroups = 0;
  let complementedGroups = 0;
  for (const [groupId, recovered] of Object.entries(recoveredGroups)) {
    const existing = current.groups[groupId];
    if (!isPlainObject(existing)) {
      current.groups[groupId] = clone(recovered);
      restoredGroups += 1;
      continue;
    }
    const merged = deepMerge(recovered, existing);
    if (JSON.stringify(merged) !== JSON.stringify(existing)) complementedGroups += 1;
    current.groups[groupId] = merged;
  }

  current.global ||= {};
  current.global.lastGroupRecoveryAt = new Date().toISOString();
  current.global.groupRecovery = {
    restoredGroups,
    complementedGroups,
    backupStates: backupStates.length
  };

  return { state: current, restoredGroups, complementedGroups };
}
