import fs from 'node:fs';
import os from 'node:os';

export function normalizeArchitecture(arch = process.arch, armVersion = process.config?.variables?.arm_version) {
  const value = String(arch || '').toLocaleLowerCase('en-US');
  if (value === 'x64' || value === 'amd64' || value === 'x86_64') return 'x64';
  if (value === 'arm64' || value === 'aarch64') return 'arm64';
  if (value === 'arm' || value.startsWith('armv7') || Number(armVersion) === 7) return 'armv7';
  if (value.startsWith('armv6') || Number(armVersion) === 6) return 'armv6';
  if (value === 'ia32' || value === 'x86') return 'x86';
  return value || 'unknown';
}

export function detectPackageManager({ exists = fs.existsSync } = {}) {
  const candidates = [
    ['apt', '/usr/bin/apt-get'],
    ['dnf', '/usr/bin/dnf'],
    ['pacman', '/usr/bin/pacman'],
    ['apk', '/sbin/apk'],
    ['zypper', '/usr/bin/zypper']
  ];
  return candidates.find(([, file]) => exists(file))?.[0] || 'unknown';
}

export function platformInfo() {
  const arch = normalizeArchitecture();
  return {
    platform: process.platform,
    arch,
    rawArch: process.arch,
    bits: arch === 'x64' || arch === 'arm64' ? 64 : 32,
    cpuCount: Math.max(1, os.cpus()?.length || 1),
    totalMemoryMB: Math.round(os.totalmem() / 1024 / 1024),
    packageManager: process.platform === 'linux' ? detectPackageManager() : 'none',
    supported: process.platform === 'linux' && ['x64', 'arm64', 'armv7', 'armv6'].includes(arch)
  };
}

export function recommendedRuntimeLimits(info = platformInfo()) {
  const totalMemoryMB = Math.max(256, Number(info.totalMemoryMB) || 0);
  const lowMemory = totalMemoryMB < 1_500;
  const arm32 = ['armv6', 'armv7'].includes(info.arch);
  const verySmall = totalMemoryMB < 900;
  const reserveOneCore = Math.max(1, info.cpuCount - 1);
  const heavyCache = totalMemoryMB >= 2_500 && !arm32;
  const balancedCache = !lowMemory && !heavyCache;
  const cacheProfile = lowMemory ? 'lean' : (heavyCache ? 'heavy' : 'balanced');

  return {
    // Raspberry Pi 2/3 de 1 GB fica no perfil lean. A versão anterior tratava
    // 768 MB como cache pesado e podia manter dezenas de milhares de entradas,
    // pressionando RAM, swap e o event loop depois de algumas horas.
    mediaConcurrency: lowMemory || arm32 ? 1 : Math.min(2, info.cpuCount),
    ffmpegThreads: arm32 ? reserveOneCore : Math.min(4, Math.max(1, reserveOneCore)),
    commandConcurrency: arm32 && lowMemory
      ? Math.min(3, Math.max(1, info.cpuCount))
      : (arm32 ? Math.min(4, info.cpuCount) : Math.min(8, Math.max(2, info.cpuCount * 2))),
    interactiveConcurrency: arm32 && lowMemory
      ? Math.min(2, Math.max(1, info.cpuCount))
      : (arm32 ? Math.min(3, info.cpuCount) : Math.min(5, Math.max(2, info.cpuCount))),
    globalCommandConcurrency: arm32 && lowMemory
      ? Math.max(5, Math.min(6, info.cpuCount + 2))
      : (arm32 ? Math.max(8, info.cpuCount * 2) : Math.max(12, info.cpuCount * 3)),
    globalInteractiveConcurrency: arm32 && lowMemory
      ? Math.max(4, Math.min(5, info.cpuCount + 1))
      : (arm32 ? Math.max(6, info.cpuCount + 2) : Math.max(8, info.cpuCount * 2)),
    // Mensagens passivas (gatilhos, saudações e reações) não podem disputar
    // todas as vagas com comandos em hardware pequeno.
    globalPassiveConcurrency: arm32 && lowMemory
      ? 2
      : (arm32 ? Math.min(4, Math.max(2, info.cpuCount)) : Math.max(4, info.cpuCount)),
    passiveMaxPendingPerChat: lowMemory ? 36 : (heavyCache ? 120 : 72),
    interactiveMaxPendingPerChat: lowMemory ? 20 : (heavyCache ? 50 : 32),
    commandMaxPendingPerChat: lowMemory ? 18 : (heavyCache ? 40 : 28),
    maxBotMemoryMB: lowMemory ? (verySmall ? 340 : 420) : (info.arch === 'arm64' ? 800 : 950),
    maxPanelMemoryMB: lowMemory ? (verySmall ? 72 : 96) : 220,
    cacheProfile,
    metadataFreshTtlMs: heavyCache ? 2 * 60 * 60_000 : (balancedCache ? 60 * 60_000 : 20 * 60_000),
    metadataStaleTtlMs: heavyCache ? 7 * 24 * 60 * 60_000 : (balancedCache ? 2 * 24 * 60 * 60_000 : 12 * 60 * 60_000),
    metadataMaxItems: heavyCache ? 2_000 : (balancedCache ? 1_000 : 450),
    messageCacheTtlMs: heavyCache ? 6 * 60 * 60_000 : (balancedCache ? 2 * 60 * 60_000 : 35 * 60_000),
    messageCacheMaxItems: heavyCache ? 50_000 : (balancedCache ? 18_000 : 6_000),
    templateCacheTtlMs: heavyCache ? 2 * 60 * 60_000 : (balancedCache ? 45 * 60_000 : 12 * 60_000),
    templateCacheMaxItems: heavyCache ? 5_000 : (balancedCache ? 2_500 : 900),
    outgoingImageCacheBytes: heavyCache ? 96 * 1024 * 1024 : (balancedCache ? 48 * 1024 * 1024 : 20 * 1024 * 1024),
    outgoingImageCacheTtlMs: heavyCache ? 4 * 60 * 60_000 : (balancedCache ? 90 * 60_000 : 20 * 60_000),
    handlerSeenMaxItems: heavyCache ? 50_000 : (balancedCache ? 20_000 : 6_000),
    handlerSeenTtlMs: heavyCache ? 2 * 60 * 60_000 : (balancedCache ? 30 * 60_000 : 8 * 60_000),
    aiMessageCacheMaxItems: heavyCache ? 20_000 : (balancedCache ? 8_000 : 2_500),
    // Escritas menos frequentes reduzem I/O no cartão SD sem perder dados:
    // o JsonStore continua fazendo flush imediato nos pontos críticos.
    storeFlushDelayMs: heavyCache ? 1_000 : (balancedCache ? 1_250 : 1_800),
    activityFlushIntervalMs: heavyCache ? 60_000 : (balancedCache ? 45_000 : 90_000)
  };
}
