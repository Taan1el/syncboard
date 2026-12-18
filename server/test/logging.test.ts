import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { Writable } from 'node:stream';
import { createApp } from '../src/app.js';
import { clean, createLogger } from '../src/logger.js';
import { ConfigError, loadConfig } from '../src/config.js';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, done) {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      done();
    },
  });
  return { stream, lines, records: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
}

describe('logger', () => {
  it('writes one JSON object per line with a level name', () => {
    const out = capture();
    createLogger(out.stream, { LOG_LEVEL: 'info' }).info({ event: 'startup' }, 'hello');
    expect(out.records()[0]).toMatchObject({ level: 'info', service: 'syncboard', event: 'startup', msg: 'hello' });
  });

  it('is silent under test and honours LOG_LEVEL', () => {
    const quiet = capture();
    createLogger(quiet.stream, { VITEST: 'true' }).error('nothing');
    expect(quiet.lines).toEqual([]);
    const loud = capture();
    createLogger(loud.stream, { VITEST: 'true', LOG_LEVEL: 'warn' }).info('skipped');
    createLogger(loud.stream, { VITEST: 'true', LOG_LEVEL: 'warn' }).warn('kept');
    expect(loud.records().map((r) => r.msg)).toEqual(['kept']);
    const odd = capture();
    createLogger(odd.stream, { LOG_LEVEL: 'chatty' }).info('falls back to info');
    expect(odd.lines).toHaveLength(1);
  });

  it('redacts credentials wherever they are logged', () => {
    const out = capture();
    createLogger(out.stream, { LOG_LEVEL: 'info' }).info(
      {
        req: { headers: { authorization: 'Bearer abc', cookie: 'sid=1', 'x-api-key': 'k' } },
        res: { headers: { 'set-cookie': 'sid=2' } },
        body: { password: 'hunter2', token: 't', secret: 's', connectionString: 'postgres://u:p@h/db' },
        password: 'top',
      },
      'sample'
    );
    const line = out.lines[0];
    for (const secret of ['Bearer abc', 'sid=1', 'sid=2', 'hunter2', 'postgres://', '"top"']) expect(line).not.toContain(secret);
    expect(line).toContain('[Redacted]');
  });

  it('puts user input on one line and caps it', () => {
    expect(clean('a\r\nb\u2028c')).toBe('a b c');
    expect(clean('x'.repeat(500))).toHaveLength(200);
    expect(clean(undefined)).toBe('');
  });
});

describe('request logs', () => {
  it('log each request with its id and never the credentials sent with it', async () => {
    const out = capture();
    const ctx = createApp({ dbPath: ':memory:', logger: createLogger(out.stream, { LOG_LEVEL: 'info' }) });
    const res = await request(ctx.app)
      .get('/api/boards')
      .set('X-Request-Id', 'trace-1234')
      .set('Authorization', 'Bearer super-secret-token')
      .set('Cookie', 'sid=super-secret-cookie');
    ctx.db.close();
    expect(res.headers['x-request-id']).toBe('trace-1234');
    const record = out.records().find((r) => (r.req as { url?: string } | undefined)?.url === '/api/boards');
    expect(record).toMatchObject({ level: 'info', req: { id: 'trace-1234', method: 'GET' }, res: { statusCode: 200 } });
    expect(out.lines.join('\n')).not.toMatch(/super-secret/);
  });

  it('record rejected input, refused requests and server errors with a level that fits', async () => {
    const out = capture();
    const ctx = createApp({
      dbPath: ':memory:',
      logger: createLogger(out.stream, { LOG_LEVEL: 'info' }),
      config: { writeLimit: 2, rateWindowMs: 30_000 },
    });
    await request(ctx.app).post('/api/boards').send({ title: '' });
    await request(ctx.app).post('/api/boards').set('Content-Type', 'text/plain').send('x');
    await request(ctx.app).post('/api/boards').send({ title: 'ok' });
    ctx.boardService.listBoards = () => {
      throw new Error('disk exploded at /srv/data');
    };
    await request(ctx.app).get('/api/boards');
    ctx.db.close();
    const events = out.records();
    expect(events.some((r) => r.event === 'request_rejected' && r.level === 'warn' && r.status === 400)).toBe(true);
    expect(events.some((r) => r.event === 'request_rejected' && r.status === 415)).toBe(true);
    expect(events.some((r) => r.event === 'rate_limited' && r.level === 'warn' && r.status === 429)).toBe(true);
    const failure = events.find((r) => r.msg === 'unhandled error');
    expect(failure).toMatchObject({ level: 'error' });
    expect(JSON.stringify(failure)).toContain('disk exploded');
  });

  it('keep the probes out of the log', async () => {
    const out = capture();
    const ctx = createApp({ dbPath: ':memory:', logger: createLogger(out.stream, { LOG_LEVEL: 'info' }) });
    await request(ctx.app).get('/livez');
    await request(ctx.app).get('/readyz');
    await request(ctx.app).get('/api/health');
    ctx.db.close();
    expect(out.lines).toEqual([]);
  });
});

describe('configuration', () => {
  it('has safe defaults', () => {
    expect(loadConfig({})).toEqual({
      port: 4000,
      trustProxy: false,
      corsOrigins: [],
      rateWindowMs: 60_000,
      readLimit: 600,
      writeLimit: 60,
    });
  });

  it('reads the proxy hop count, origins and limits', () => {
    const config = loadConfig({
      PORT: '8080',
      SYNCBOARD_TRUST_PROXY: '2',
      SYNCBOARD_CORS_ORIGINS: 'https://a.example.com, http://localhost:5173',
      SYNCBOARD_RATE_WINDOW_SECONDS: '10',
      SYNCBOARD_RATE_READS: '5',
      SYNCBOARD_RATE_WRITES: '3',
    });
    expect(config).toEqual({
      port: 8080,
      trustProxy: 2,
      corsOrigins: ['https://a.example.com', 'http://localhost:5173'],
      rateWindowMs: 10_000,
      readLimit: 5,
      writeLimit: 3,
    });
    expect(loadConfig({ SYNCBOARD_TRUST_PROXY: '0' }).trustProxy).toBe(false);
  });

  it.each([
    ['SYNCBOARD_TRUST_PROXY', 'true'],
    ['SYNCBOARD_TRUST_PROXY', '-1'],
    ['SYNCBOARD_TRUST_PROXY', '99'],
    ['PORT', '0'],
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['SYNCBOARD_RATE_READS', '0'],
    ['SYNCBOARD_CORS_ORIGINS', '*'],
    ['SYNCBOARD_CORS_ORIGINS', 'null'],
    ['SYNCBOARD_CORS_ORIGINS', 'https://a.example.com/'],
    ['SYNCBOARD_CORS_ORIGINS', 'https://a.example.com,'],
    ['SYNCBOARD_CORS_ORIGINS', 'ftp://a.example.com'],
  ])('refuses %s=%s at start', (key, value) => {
    expect(() => loadConfig({ [key]: value })).toThrow(ConfigError);
  });
});
