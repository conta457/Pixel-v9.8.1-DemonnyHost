const os = require('node:os');

const totalMemoryMB = Math.round(os.totalmem() / 1024 / 1024);
const lowMemory = totalMemoryMB < 1500;
const arm32 = process.arch === 'arm';
const cpuCount = Math.max(1, os.cpus()?.length || 1);
const ffmpegThreads = arm32 ? Math.max(1, cpuCount - 1) : Math.min(4, cpuCount);
const commandConcurrency = arm32 ? Math.min(3, cpuCount) : Math.min(8, cpuCount * 2);
const botMemoryMB = arm32 && lowMemory ? 460 : (lowMemory ? 560 : (process.arch === 'arm64' ? 800 : 950));
const panelMemoryMB = arm32 && lowMemory ? 96 : (lowMemory ? 130 : 220);
const nodeHeapMB = arm32 && lowMemory ? 352 : (lowMemory ? 448 : 700);

module.exports = {
  apps: [
    {
      name: 'aiko-md-bot',
      script: 'scripts/start-bot.cjs',
      cwd: __dirname,
      interpreter: 'node',
      autorestart: true,
      restart_delay: arm32 ? 4500 : 2500,
      exp_backoff_restart_delay: 200,
      max_restarts: 12,
      min_uptime: '20s',
      max_memory_restart: `${botMemoryMB}M`,
      env: {
        NODE_ENV: 'production',
        NODE_OPTIONS: `--max-old-space-size=${nodeHeapMB} --disable-warning=ExperimentalWarning`,
        UV_THREADPOOL_SIZE: String(Math.max(4, Math.min(8, cpuCount * 2))),
        SAKURA_CACHE_PROFILE: arm32 && lowMemory ? 'lean' : (totalMemoryMB >= 1536 ? 'heavy' : 'balanced'),
        SAKURA_MEDIA_CONCURRENCY: lowMemory || arm32 ? '1' : '2',
        SAKURA_FFMPEG_THREADS: String(ffmpegThreads),
        SAKURA_COMMAND_CONCURRENCY: String(commandConcurrency)
      }
    },
    {
      name: 'aiko-md-painel',
      script: 'panel/server.js',
      cwd: __dirname,
      interpreter: 'node',
      autorestart: true,
      restart_delay: 3500,
      exp_backoff_restart_delay: 200,
      max_restarts: 12,
      min_uptime: '20s',
      max_memory_restart: `${panelMemoryMB}M`,
      env: { NODE_ENV: 'production', NODE_OPTIONS: '--max-old-space-size=96' }
    }
  ]
};
