import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';

/** Observa RAM, carga e atraso do event loop sem encerrar a sessão do WhatsApp. */
export class HealthMonitor {
  constructor({ logger, maxRssMB = 620, intervalMs = 10_000, onPressure = null } = {}) {
    this.logger = logger;
    this.maxRssMB = Math.max(128, Number(maxRssMB) || 620);
    this.intervalMs = Math.max(5_000, Number(intervalMs) || 10_000);
    this.onPressure = onPressure;
    this.histogram = monitorEventLoopDelay({ resolution: 20 });
    this.timer = null;
    this.lastPressureAt = 0;
    this.last = {
      rssMB: 0,
      heapMB: 0,
      eventLoopDelayMs: 0,
      eventLoopP95Ms: 0,
      load1: 0,
      mode: 'normal',
      pressureEvents: 0
    };
  }

  start() {
    if (this.timer) return this;
    this.histogram.enable();
    this.timer = setInterval(() => this.sample(), this.intervalMs);
    this.timer.unref?.();
    return this;
  }

  sample() {
    const memory = process.memoryUsage();
    const cpuCount = Math.max(1, os.cpus()?.length || 1);
    const load1 = Number(os.loadavg()?.[0] || 0);
    const eventLoopDelayMs = Number(this.histogram.mean || 0) / 1e6;
    const eventLoopP95Ms = Number(this.histogram.percentile?.(95) || 0) / 1e6;
    const rssMB = memory.rss / 1024 / 1024;
    const memoryRatio = rssMB / this.maxRssMB;

    let mode = 'normal';
    if (memoryRatio >= 1 || eventLoopP95Ms >= 500 || load1 >= cpuCount * 2) mode = 'critical';
    else if (memoryRatio >= 0.82 || eventLoopP95Ms >= 180 || load1 >= cpuCount * 1.25) mode = 'busy';

    this.last = {
      ...this.last,
      rssMB,
      heapMB: memory.heapUsed / 1024 / 1024,
      eventLoopDelayMs: Number.isFinite(eventLoopDelayMs) ? eventLoopDelayMs : 0,
      eventLoopP95Ms: Number.isFinite(eventLoopP95Ms) ? eventLoopP95Ms : 0,
      load1,
      cpuCount,
      mode,
      sampledAt: new Date().toISOString()
    };
    this.histogram.reset();

    const pressure = mode !== 'normal';
    const now = Date.now();
    if (pressure && now - this.lastPressureAt >= 60_000) {
      this.lastPressureAt = now;
      this.last.pressureEvents += 1;
      this.logger?.warn?.({
        mode,
        rssMB: this.last.rssMB,
        maxRssMB: this.maxRssMB,
        eventLoopP95Ms: this.last.eventLoopP95Ms,
        load1
      }, 'Pressão de recursos detectada; reduzindo tarefas opcionais e limpando caches');
      try { void Promise.resolve(this.onPressure?.(this.last)).catch(() => {}); } catch {}
      if (global.gc && mode === 'critical') global.gc();
    }
    return this.last;
  }

  status() { return { ...this.last }; }
  isBusy() { return this.last.mode === 'busy' || this.last.mode === 'critical'; }
  isCritical() { return this.last.mode === 'critical'; }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.histogram.disable();
  }
}
