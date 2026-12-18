import pino from 'pino';
import type { DestinationStream, Logger } from 'pino';

export type { Logger };

/** Fields that must never reach a log line, wherever they sit one level down. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  'password',
  'token',
  'secret',
  'authorization',
  'cookie',
  'connectionString',
  '*.password',
  '*.token',
  '*.secret',
  '*.authorization',
  '*.cookie',
  '*.connectionString',
];

function levelFromEnv(env: NodeJS.ProcessEnv): string {
  const wanted = env.LOG_LEVEL;
  if (wanted && (wanted === 'silent' || Object.hasOwn(pino.levels.values, wanted))) return wanted;
  return env.NODE_ENV === 'test' || env.VITEST ? 'silent' : 'info';
}

/** JSON lines on stdout. Quiet under test unless LOG_LEVEL asks otherwise. */
export function createLogger(destination?: DestinationStream, env: NodeJS.ProcessEnv = process.env): Logger {
  return pino(
    {
      level: levelFromEnv(env),
      base: { service: 'syncboard' },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    },
    destination
  );
}

/** One line, no line breaks, at most `max` characters: safe to put user input in a log field. */
export function clean(value: unknown, max = 200): string {
  return String(value ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, max);
}
