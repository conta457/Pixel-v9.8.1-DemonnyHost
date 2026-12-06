import pino from 'pino';

export function createLogger(level = process.env.SAKURA_LOG_LEVEL || 'silent') {
  return pino({
    level,
    base: { app: 'aiko-bot-v8' },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: ['auth', '*.auth', 'creds', '*.creds', 'registrationId', '*.registrationId'],
      censor: '[oculto]'
    }
  });
}
