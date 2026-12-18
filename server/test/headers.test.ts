import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import type { AppContext, AppOptions } from '../src/app.js';
import { APP_CSP_DIRECTIVES } from '../src/http/security.js';

const open: AppContext[] = [];
const make = (options: AppOptions = {}) => {
  const ctx = createApp({ dbPath: ':memory:', ...options });
  open.push(ctx);
  return ctx;
};
afterEach(() => {
  for (const ctx of open.splice(0)) ctx.db.close();
});

describe('response headers', () => {
  it('sets the security headers and hides the framework', async () => {
    const res = await request(make().app).get('/api/boards');
    expect(res.headers['strict-transport-security']).toBe('max-age=15552000');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('keeps API answers out of caches', async () => {
    const { app } = make();
    for (const url of ['/api/boards', '/api/health', '/api/metrics', '/api/nothing', '/livez', '/readyz']) {
      const res = await request(app).get(url);
      expect(res.headers['cache-control'], url).toBe('no-store');
    }
  });

  it('gives the client page the same policy as the Pages build', async () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'syncboard-dist-'));
    try {
      fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
      const res = await request(make({ clientDist: dist }).app).get('/some/page');
      expect(res.status).toBe(200);
      const csp = String(res.headers['content-security-policy']);
      const pages = /LOCAL_CSP = "([^"]+)"/.exec(fs.readFileSync(path.resolve(__dirname, '../../client/localBuild.ts'), 'utf8'));
      expect(pages).not.toBeNull();
      for (const directive of pages![1].split('; ')) expect(csp.split(';').map((d) => d.trim())).toContain(directive);
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("'unsafe-eval'");
      expect(res.headers['cache-control']).not.toBe('no-store');
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });

  it('lists the directives it sends', () => {
    expect(Object.keys(APP_CSP_DIRECTIVES)).toContain('script-src');
    expect(APP_CSP_DIRECTIVES['script-src']).toEqual(["'self'"]);
  });
});

describe('CORS and proxies', () => {
  it('answers no cross-origin request by default', async () => {
    const res = await request(make().app).get('/api/boards').set('Origin', 'https://evil.test');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows only the origins on the list and never reflects another one', async () => {
    const { app } = make({ config: { corsOrigins: ['https://app.example.com'] } });
    const allowed = await request(app).get('/api/boards').set('Origin', 'https://app.example.com');
    expect(allowed.headers['access-control-allow-origin']).toBe('https://app.example.com');
    for (const origin of ['https://evil.test', 'null', 'https://app.example.com.evil.test']) {
      const res = await request(app).get('/api/boards').set('Origin', origin);
      expect(res.headers['access-control-allow-origin'], origin).toBeUndefined();
    }
  });

  it('trusts no proxy unless a hop count is set', () => {
    expect(make().app.get('trust proxy')).toBe(false);
    expect(make({ config: { trustProxy: 2 } }).app.get('trust proxy')).toBe(2);
  });
});
