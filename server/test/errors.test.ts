import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/app.js';
import type { AppContext } from '../src/app.js';
import { DEFAULT_BOARD_ID } from '../../shared/sample.js';

let ctx: AppContext;
beforeEach(() => {
  ctx = createApp({ dbPath: ':memory:' });
});
afterEach(() => ctx.db.close());

const PROBLEM = /^application\/problem\+json/;

describe('problem responses', () => {
  it('describe a missing route and keep the old fields', async () => {
    const res = await request(ctx.app).get('/api/nothing');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(PROBLEM);
    expect(res.body).toMatchObject({ type: 'about:blank', title: 'Not Found', status: 404, detail: 'Not found', success: false, error: 'Not found' });
  });

  it('point at the request through its id', async () => {
    const res = await request(ctx.app).get('/api/boards/nope').set('X-Request-Id', 'trace-0001');
    expect(res.status).toBe(404);
    expect(res.headers['x-request-id']).toBe('trace-0001');
    expect(res.body.instance).toBe('urn:syncboard:request:trace-0001');
    expect(res.body.error).toBe('Board not found');
  });

  it('generate an id when the caller sends none or a bad one', async () => {
    const none = await request(ctx.app).get('/api/boards');
    expect(none.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const bad = await request(ctx.app).get('/api/boards').set('X-Request-Id', 'has spaces and <tags>');
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const long = await request(ctx.app).get('/api/boards').set('X-Request-Id', 'a'.repeat(65));
    expect(long.headers['x-request-id']).not.toBe('a'.repeat(65));
  });

  it('report a validation failure as 400', async () => {
    const res = await request(ctx.app).post('/api/boards').send({ title: '   ' });
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(PROBLEM);
    expect(res.body).toMatchObject({ title: 'Bad Request', status: 400, success: false });
    expect(res.body.error).toBe(res.body.detail);
  });

  it('hide the cause of an unexpected failure', async () => {
    ctx.boardService.listBoards = () => {
      throw new Error("SELECT * FROM boards WHERE secret = 'x' failed at C:\\srv\\syncboard\\db.ts:12");
    };
    const res = await request(ctx.app).get('/api/boards');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(PROBLEM);
    expect(res.body).toMatchObject({ title: 'Internal Server Error', status: 500, success: false, error: 'Internal Server Error' });
    const text = JSON.stringify(res.body);
    for (const leak of ['SELECT', 'secret', 'C:', 'db.ts', 'stack', 'at ']) expect(text).not.toContain(leak);
  });

  it('answer a failure inside a card write the same way', async () => {
    ctx.hub.run = () => {
      throw new TypeError('cannot read properties of undefined (reading "id") at /app/shared/hub.js');
    };
    const res = await request(ctx.app).post(`/api/boards/${DEFAULT_BOARD_ID}/cards`).send({ title: 'x' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('/app');
  });
});

describe('body limits and content types', () => {
  it('refuses a body over the limit with 413', async () => {
    const res = await request(ctx.app).post('/api/boards').send({ title: 'ok', description: 'x'.repeat(20_000) });
    expect(res.status).toBe(413);
    expect(res.headers['content-type']).toMatch(PROBLEM);
    expect(res.body).toMatchObject({ status: 413, success: false });
  });

  it('accepts the largest real card', async () => {
    const res = await request(ctx.app)
      .post(`/api/boards/${DEFAULT_BOARD_ID}/cards`)
      .send({ title: 't'.repeat(120), content: 'é'.repeat(2000), column: 'done', updated_by: 'n'.repeat(40) });
    expect(res.status).toBe(201);
  });

  it.each([
    ['text/plain', 'title=x'],
    ['application/x-www-form-urlencoded', 'title=x'],
    ['text/html', '<b>x</b>'],
  ])('refuses %s with 415', async (type, body) => {
    const res = await request(ctx.app).post('/api/boards').set('Content-Type', type).send(body);
    expect(res.status).toBe(415);
    expect(res.headers['content-type']).toMatch(PROBLEM);
    expect(res.headers['accept-post']).toBe('application/json');
  });

  it('does not ask for a content type when there is no body', async () => {
    const res = await request(ctx.app).post('/api/boards');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('title must be a string');
  });

  it('still answers malformed JSON with 400', async () => {
    const res = await request(ctx.app).post('/api/boards').set('Content-Type', 'application/json').send('{"title":');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(PROBLEM);
    expect(res.body.error).toBe('Invalid request body');
  });
});

describe('input checks', () => {
  it('rejects fields a route does not take, in the body', async () => {
    const board = await request(ctx.app).post('/api/boards').send({ title: 'ok', owner: 'me' });
    expect(board.status).toBe(400);
    const card = await request(ctx.app).post(`/api/boards/${DEFAULT_BOARD_ID}/cards`).send({ title: 'ok', version: 9 });
    expect(card.status).toBe(400);
    expect((await request(ctx.app).get('/api/boards')).body.data).toHaveLength(2);
  });

  it.each([['an array', []], ['a list of objects', [{ title: 'x' }]]])('rejects %s as a body', async (_label, body) => {
    const res = await request(ctx.app).post('/api/boards').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Request body must be a JSON object');
  });

  it('rejects query parameters a route does not take', async () => {
    for (const url of ['/api/boards?x=1', '/api/metrics?debug=1', '/api/health?a=b', `/api/boards/${DEFAULT_BOARD_ID}?x=1`, `/api/boards/${DEFAULT_BOARD_ID}/cards?page=2`, `/api/boards/${DEFAULT_BOARD_ID}/activity?offset=1`]) {
      const res = await request(ctx.app).get(url);
      expect(res.status, url).toBe(400);
    }
    expect((await request(ctx.app).get(`/api/boards/${DEFAULT_BOARD_ID}/activity?limit=2`)).status).toBe(200);
  });

  it.each(['a.b', 'a b', 'x'.repeat(65), '..%2F..', "x'--", '%00'])('rejects the board id %j', async (id) => {
    const res = await request(ctx.app).get(`/api/boards/${id}`);
    expect(res.status).toBe(400);
  });

  it('keeps every SQL statement parameterized', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) files.push(full);
      }
    };
    walk(path.resolve(__dirname, '../src'));
    walk(path.resolve(__dirname, '../../shared'));
    const interpolated = /\.(prepare|query)\(\s*`[^`]*\$\{/;
    expect(files.filter((file) => interpolated.test(fs.readFileSync(file, 'utf8')))).toEqual([]);
  });
});
