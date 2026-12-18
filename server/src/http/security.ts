import helmet from 'helmet';
import cors from 'cors';
import type { RequestHandler } from 'express';

/** Same directives as the policy in the Pages build, plus the two that only work as a header. */
export const APP_CSP_DIRECTIVES: Record<string, string[]> = {
  'default-src': ["'self'"],
  'connect-src': ["'self'"],
  'img-src': ["'self'", 'data:', 'blob:'],
  'style-src': ["'self'", "'unsafe-inline'"],
  'font-src': ["'self'"],
  'script-src': ["'self'"],
  'base-uri': ["'self'"],
  'form-action': ["'none'"],
  'object-src': ["'none'"],
  'frame-ancestors': ["'none'"],
};

export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=()';

/** Security headers for every response. */
export function securityHeaders(): RequestHandler[] {
  const permissions: RequestHandler = (_req, res, next) => {
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
    next();
  };
  return [
    helmet({
      contentSecurityPolicy: { useDefaults: false, directives: APP_CSP_DIRECTIVES },
      strictTransportSecurity: { maxAge: 15_552_000, includeSubDomains: false },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      crossOriginOpenerPolicy: { policy: 'same-origin' },
    }),
    permissions,
  ];
}

/** API answers are live data: caches and proxies keep none of it. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};

/** CORS stays off unless origins are listed. Only an exact match is answered; Origin is never reflected. */
export function corsFor(origins: string[]): RequestHandler | undefined {
  if (origins.length === 0) return undefined;
  return cors({ origin: origins, methods: ['GET', 'POST'], allowedHeaders: ['Content-Type', 'X-Request-Id'], maxAge: 600 });
}
