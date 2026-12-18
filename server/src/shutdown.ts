import type { Logger } from './logger.js';

export const FORCE_EXIT_MS = 10_000;

export interface ShutdownDeps {
  close: () => Promise<void>;
  logger: Logger;
  exit: (code: number) => void;
  forceAfterMs?: number;
}

/**
 * Returns the handler for SIGTERM and SIGINT. The first signal starts a graceful close;
 * if that has not finished after `forceAfterMs` the process exits with code 1.
 * Later signals are ignored.
 */
export function createShutdown({ close, logger, exit, forceAfterMs = FORCE_EXIT_MS }: ShutdownDeps): (signal: string) => Promise<void> {
  let started = false;
  return async (signal: string) => {
    if (started) return;
    started = true;
    logger.info({ event: 'shutdown_started', signal }, 'shutting down');
    const timer = setTimeout(() => {
      logger.error({ event: 'shutdown_forced', afterMs: forceAfterMs }, 'shutdown took too long, exiting');
      exit(1);
    }, forceAfterMs);
    timer.unref();
    try {
      await close();
      clearTimeout(timer);
      logger.info({ event: 'shutdown_complete' }, 'shutdown complete');
      exit(0);
    } catch (err) {
      clearTimeout(timer);
      logger.error({ err, event: 'shutdown_failed' }, 'shutdown failed');
      exit(1);
    }
  };
}
