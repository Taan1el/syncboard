import { rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import type { ServerConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { sendProblem } from './problem.js';

/** GET routes and routes that write get separate budgets per client address. */
export function createLimiters(config: Pick<ServerConfig, 'rateWindowMs' | 'readLimit' | 'writeLimit'>, logger: Logger): RequestHandler {
  const make = (limit: number, scope: 'read' | 'write') =>
    rateLimit({
      windowMs: config.rateWindowMs,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (req, res) => {
        const wait = Math.max(1, Math.ceil(config.rateWindowMs / 1000));
        const header = res.getHeader('Retry-After');
        res.setHeader('Retry-After', String(header ?? wait));
        const log = (req as typeof req & { log?: Logger }).log ?? logger;
        log.warn({ event: 'rate_limited', scope, status: 429 }, 'request refused: rate limit');
        sendProblem(req, res, 429, 'Too many requests. Wait before trying again.');
      },
    });
  const reads = make(config.readLimit, 'read');
  const writes = make(config.writeLimit, 'write');
  return (req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? reads(req, res, next) : writes(req, res, next));
}
