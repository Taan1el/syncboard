import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import type { AppContext, AppOptions } from '../src/app.js';

const open: AppContext[] = [];
const make = (config: AppOptions['config']) => {
  const ctx = createApp({ dbPath: ':memory:', config });
  open.push(ctx);
  return ctx;
};
afterEach(() => {
  for (const ctx of open.splice(0)) ctx.db.close();
});

describe('rate limits', () => {
  it('answers 429 with Retry-After once writes pass the budget', async () => {
    const { app } = make({ writeLimit: 2, readLimit: 50, rateWindowMs: 30_000 });
    expect((await request(app).post('/api/boards').send({ title: 'one' })).status).toBe(201);
    expect((await request(app).post('/api/boards').send({ title: 'two' })).status).toBe(201);
    const res = await request(app).post('/api/boards').send({ title: 'three' });
    expect(res.status).toBe(429);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(30);
    expect(res.body).toMatchObject({ title: 'Too Many Requests', status: 429, success: false });
    expect(typeof res.body.error).toBe('string');
  });

  it('keeps reads and writes on separate budgets', async () => {
    const { app } = make({ writeLimit: 1, readLimit: 3, rateWindowMs: 30_000 });
    await request(app).post('/api/boards').send({ title: 'one' });
    expect((await request(app).post('/api/boards').send({ title: 'two' })).status).toBe(429);
    for (let i = 0; i < 3; i += 1) expect((await request(app).get('/api/boards')).status).toBe(200);
    const blocked = await request(app).get('/api/boards');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });

  it('leaves the probes alone', async () => {
    const { app } = make({ writeLimit: 1, readLimit: 1, rateWindowMs: 30_000 });
    for (let i = 0; i < 5; i += 1) {
      expect((await request(app).get('/livez')).status).toBe(200);
      expect((await request(app).get('/readyz')).status).toBe(200);
    }
  });

  it('counts clients by their forwarded address only when a proxy is trusted', async () => {
    const trusted = make({ trustProxy: 1, readLimit: 1, rateWindowMs: 30_000 });
    expect((await request(trusted.app).get('/api/boards').set('X-Forwarded-For', '203.0.113.7')).status).toBe(200);
    expect((await request(trusted.app).get('/api/boards').set('X-Forwarded-For', '203.0.113.8')).status).toBe(200);
    expect((await request(trusted.app).get('/api/boards').set('X-Forwarded-For', '203.0.113.7')).status).toBe(429);
  });
});
