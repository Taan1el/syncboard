import { createServer } from './server.js';
import { ConfigError, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createShutdown } from './shutdown.js';

const logger = createLogger();

let port: number;
try {
  port = loadConfig().port;
} catch (err) {
  if (err instanceof ConfigError) {
    logger.fatal({ event: 'config_invalid' }, err.message);
    process.exit(1);
  }
  throw err;
}

const running = createServer({ logger });

running.server.listen(port, () => {
  logger.info({ event: 'startup', port, node: process.version, websocket: '/ws' }, 'server listening');
});

const shutdown = createShutdown({ close: running.close, logger, exit: (code) => process.exit(code) });
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
