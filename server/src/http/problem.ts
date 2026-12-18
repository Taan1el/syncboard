import { STATUS_CODES } from 'node:http';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { NotFoundError } from '../services/board.service.js';
import { SyncError } from '../../../shared/validate.js';
import type { Logger } from '../logger.js';

/** Statuses with their own log event, or that need none. */
const QUIET_STATUSES = new Set([404, 429]);

export const PROBLEM_TYPE = 'application/problem+json';

/** The id set for this request by the logging middleware, if any. */
export function requestId(req: Request): string | undefined {
  const id = (req as Request & { id?: unknown }).id;
  return typeof id === 'string' ? id : undefined;
}

/**
 * Answers with an RFC 9457 problem document. `success` and `error` stay in the body
 * because existing clients read them.
 */
export function sendProblem(
  req: Request,
  res: Response,
  status: number,
  detail: string,
  extra: Record<string, unknown> = {}
): void {
  const id = requestId(req);
  const log = (req as Request & { log?: Logger }).log;
  if (status >= 400 && status < 500 && !QUIET_STATUSES.has(status)) {
    log?.warn({ event: 'request_rejected', status, reason: detail }, 'request rejected');
  }
  const body = {
    type: 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    detail,
    ...(id ? { instance: `urn:syncboard:request:${id}` } : {}),
    success: false,
    error: detail,
    ...extra,
  };
  res.status(status).type(PROBLEM_TYPE).send(JSON.stringify(body));
}

interface HttpError extends Error {
  status?: number;
  statusCode?: number;
  type?: string;
}

/** The one error handler. Nothing from an error object except the message of a known failure reaches the client. */
export function problemHandler(logger: Logger): ErrorRequestHandler {
  return (err: HttpError, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const log = (req as Request & { log?: Logger }).log ?? logger;
    if (err instanceof NotFoundError) {
      sendProblem(req, res, 404, err.message);
      return;
    }
    if (err instanceof SyncError) {
      sendProblem(req, res, 400, err.message);
      return;
    }
    const status = err.status ?? err.statusCode;
    if (status === 413) {
      sendProblem(req, res, 413, 'Request body is too large');
      return;
    }
    if (status === 415) {
      sendProblem(req, res, 415, 'Request body encoding is not supported');
      return;
    }
    if (status !== undefined && status >= 400 && status < 500) {
      sendProblem(req, res, status, 'Invalid request body');
      return;
    }
    log.error({ err }, 'unhandled error');
    sendProblem(req, res, 500, 'The server could not complete the request.', { error: 'Internal Server Error' });
  };
}
