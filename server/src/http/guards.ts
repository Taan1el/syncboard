import type { Request, RequestHandler, RequestParamHandler } from 'express';
import { SyncError } from '../../../shared/validate.js';
import { sendProblem } from './problem.js';

/** Body size ceiling. The largest real request is a card of 2000 characters plus its title and author. */
export const JSON_LIMIT = '16kb';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Answers 415 for a request that carries a body in anything but JSON. Runs before the body parser. */
export const requireJson: RequestHandler = (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }
  const length = Number(req.headers['content-length'] ?? 0);
  const chunked = req.headers['transfer-encoding'] !== undefined;
  if ((length === 0 || Number.isNaN(length)) && !chunked) {
    next();
    return;
  }
  if (!req.is('application/json')) {
    res.setHeader('Accept-Post', 'application/json');
    sendProblem(req, res, 415, 'Send the request body as application/json');
    return;
  }
  next();
};

/** The body must be a JSON object with only the listed fields. Nothing is stripped. */
export function exactBody(req: Request, allowed: readonly string[]): Record<string, unknown> {
  const body: unknown = req.body ?? {};
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new SyncError('Request body must be a JSON object');
  }
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new SyncError(`Request body has a field that is not accepted. Accepted fields: ${allowed.join(', ')}`);
  }
  return body as Record<string, unknown>;
}

/** Rejects query parameters a route does not take. */
export function onlyQuery(...allowed: string[]): RequestHandler {
  return (req, _res, next) => {
    if (Object.keys(req.query).some((key) => !allowed.includes(key))) {
      next(new SyncError(allowed.length ? `Accepted query parameters: ${allowed.join(', ')}` : 'This route takes no query parameters'));
      return;
    }
    next();
  };
}

const BOARD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `:id` in a path is a board id: letters, digits, dash and underscore, 64 characters at most. */
export const checkBoardId: RequestParamHandler = (_req, _res, next, value) => {
  next(BOARD_ID.test(String(value)) ? undefined : new SyncError('Board id is not valid'));
};
