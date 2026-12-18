import express, { Express } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pinoHttp } from 'pino-http';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from './db/database.js';
import { initializeSchema } from './db/schema.js';
import { seedDatabase } from './db/seed.js';
import { BoardRepository } from './repositories/board.repository.js';
import { SqliteStore } from './repositories/sqlite-store.js';
import { BoardService } from './services/board.service.js';
import { BoardController } from './controllers/board.controller.js';
import type { Publisher } from './controllers/board.controller.js';
import { createApiRouter } from './routes/api.routes.js';
import { loadConfig } from './config.js';
import type { ServerConfig } from './config.js';
import { clean, createLogger } from './logger.js';
import type { Logger } from './logger.js';
import { corsFor, noStore, securityHeaders } from './http/security.js';
import { JSON_LIMIT, requireJson } from './http/guards.js';
import { createLimiters } from './http/rate-limit.js';
import { problemHandler, sendProblem } from './http/problem.js';
import { Hub } from '../../shared/hub.js';
import type { Delivery } from '../../shared/hub.js';

export interface AppContext {
  app: Express;
  db: DatabaseSync;
  store: SqliteStore;
  hub: Hub;
  boardService: BoardService;
  /** The WebSocket layer sets `publish` so REST writes reach connected clients. */
  publisher: Publisher;
  logger: Logger;
  config: ServerConfig;
  /** `shuttingDown` turns /readyz to 503 while the server drains. */
  lifecycle: { shuttingDown: boolean };
}

export interface AppOptions {
  /** SQLite file, ':memory:' for a throwaway database. Defaults to SYNCBOARD_DB or data/syncboard.db. */
  dbPath?: string;
  seed?: boolean;
  /** Directory with the built client. Defaults to client/dist next to the working directory. */
  clientDist?: string;
  /** Defaults to the environment. */
  config?: Partial<ServerConfig>;
  logger?: Logger;
}

const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;
const QUIET_PATHS = new Set(['/livez', '/readyz', '/api/health']);

export function createApp(options: AppOptions = {}): AppContext {
  const { dbPath, seed = true } = options;
  const config: ServerConfig = { ...loadConfig(), ...options.config };
  const logger = options.logger ?? createLogger();
  const lifecycle = { shuttingDown: false };

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy !== false) app.set('trust proxy', config.trustProxy);

  // One id per request: a valid X-Request-Id from the caller, or a new one. It is echoed in the response and the logs.
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      autoLogging: { ignore: (req) => QUIET_PATHS.has((req.url ?? '').split('?')[0]) },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : 'info'),
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: clean(req.url), remoteAddress: req.remoteAddress }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    })
  );
  app.use(...securityHeaders());
  const crossOrigin = corsFor(config.corsOrigins);
  if (crossOrigin) app.use('/api', crossOrigin);

  const db = createDatabase(dbPath);
  initializeSchema(db);
  if (seed) seedDatabase(db);

  const boards = new BoardRepository(db);
  const store = new SqliteStore(db);
  const hub = new Hub(store);
  const boardService = new BoardService(boards, store, hub);
  const publisher: Publisher = { publish: (_d: Delivery[]) => {} };
  const controller = new BoardController(boardService, publisher);

  // Liveness costs nothing and has no dependencies. Readiness checks the database and fails while the server drains.
  app.get('/livez', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ status: 'live' });
  });
  app.get('/readyz', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (lifecycle.shuttingDown) {
      sendProblem(req, res, 503, 'The server is shutting down.', { ready: false });
      return;
    }
    try {
      db.prepare('SELECT 1;').get();
    } catch (err) {
      (req as typeof req & { log?: Logger }).log?.error({ err }, 'readiness check failed');
      sendProblem(req, res, 503, 'The database is not available.', { ready: false });
      return;
    }
    res.json({ status: 'ready', ready: true });
  });

  app.use('/api', noStore, createLimiters(config, logger), requireJson, express.json({ limit: JSON_LIMIT }), createApiRouter(controller));

  const candidates = [
    options.clientDist,
    process.env.CLIENT_DIST,
    path.resolve(process.cwd(), 'client/dist'),
    path.resolve(process.cwd(), '../client/dist'),
  ].filter((p): p is string => Boolean(p));
  const clientDist = candidates.find((p) => fs.existsSync(path.join(p, 'index.html')));
  if (clientDist) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Malformed JSON, oversized bodies, rejected input and anything unexpected end up here.
  app.use(problemHandler(logger));

  return { app, db, store, hub, boardService, publisher, logger, config, lifecycle };
}
