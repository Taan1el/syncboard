import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import type { AppContext } from '../src/app.js';
import { createServer } from '../src/server.js';
import { createLogger } from '../src/logger.js';
import { createShutdown } from '../src/shutdown.js';

describe('probes', () => {
  let ctx: AppContext;
  beforeEach(() => {
    ctx = createApp({ dbPath: ':memory:' });
  });
  afterEach(() => {
    try {
      ctx.db.close();
    } catch {
      // Already closed by the test.
    }
  });

  it('answers /livez without touching the database', async () => {
    ctx.db.close();
    const res = await request(ctx.app).get('/livez');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'live' });
  });

  it('answers /readyz after pinging the database', async () => {
    const res = await request(ctx.app).get('/readyz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready', ready: true });
  });

  it('answers 503 on /readyz when the database cannot be reached', async () => {
    ctx.db.close();
    const res = await request(ctx.app).get('/readyz');
    expect(res.status).toBe(503);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 503, ready: false, success: false });
    expect(JSON.stringify(res.body)).not.toMatch(/sqlite|database is not open|ERR_/i);
  });

  it('answers 503 on /readyz while shutting down and keeps /api/health', async () => {
    ctx.lifecycle.shuttingDown = true;
    expect((await request(ctx.app).get('/readyz')).status).toBe(503);
    expect((await request(ctx.app).get('/livez')).status).toBe(200);
    expect((await request(ctx.app).get('/api/health')).body.status).toBe('healthy');
  });
});

describe('closing the server', () => {
  it('fails readiness at once, drops idle keep-alive sockets and closes the database', async () => {
    const srv = createServer({ dbPath: ':memory:' });
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
    const { port } = srv.server.address() as AddressInfo;
    const agent = new http.Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/livez', agent }, (res) => {
        res.resume();
        res.on('end', resolve);
      }).on('error', reject);
    });

    const closing = srv.close();
    expect(srv.lifecycle.shuttingDown).toBe(true);
    expect(srv.close()).toBe(closing);
    await closing;
    agent.destroy();
    expect(srv.server.listening).toBe(false);
    expect(() => srv.db.prepare('SELECT 1;').get()).toThrow();
  });
});

describe('shutdown handler', () => {
  const logger = createLogger(undefined, { LOG_LEVEL: 'silent' });
  afterEach(() => vi.useRealTimers());

  it('closes once and exits 0, ignoring a second signal', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const exit = vi.fn();
    const handle = createShutdown({ close, logger, exit });
    await handle('SIGTERM');
    await handle('SIGINT');
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('exits 1 when closing fails', async () => {
    const exit = vi.fn();
    await createShutdown({ close: () => Promise.reject(new Error('boom')), logger, exit })('SIGTERM');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('forces an exit when closing takes too long', async () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const handle = createShutdown({ close: () => new Promise<void>(() => undefined), logger, exit, forceAfterMs: 10_000 });
    void handle('SIGTERM');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
