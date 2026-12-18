// @vitest-environment node
import { IDBObjectStore } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeActivity } from '../../../shared/board';
import { WorkspaceDb, SavedWorkspaceError, StaleWriteError, StorageFullError, StorageWriteError, writeFailure } from '../local/db';
import type { LocalWorkspace } from '../local/engine';
import { newStoredBoard } from '../local/model';
import { connectClient, createBus, freshFactory, join, openTab, settle } from './helpers/tabs';

const open: LocalWorkspace[] = [];
const tab = (...args: Parameters<typeof openTab>) => {
  const ws = openTab(...args);
  open.push(ws);
  return ws;
};

afterEach(() => {
  while (open.length) open.pop()?.dispose();
});

const stamp = '2026-12-01T09:00:00.000Z';

describe('workspace storage', () => {
  it('refuses a write made from an older revision and keeps what is saved', async () => {
    const db = new WorkspaceDb(freshFactory(), 'db');
    const [board] = await db.add([newStoredBoard('b1', 'Plan', '', stamp)]);
    const first = await db.mutate('b1', board.rev, (b) => ({ ...b, title: 'From tab one' }));
    await expect(db.mutate('b1', board.rev, (b) => ({ ...b, title: 'From a stale tab' }))).rejects.toBeInstanceOf(StaleWriteError);
    await expect(db.remove('b1', board.rev)).rejects.toBeInstanceOf(StaleWriteError);
    expect((await db.getBoard('b1'))?.title).toBe('From tab one');
    const second = await db.mutate('b1', first.rev, (b) => ({ ...b, title: 'From the current tab' }));
    expect(second.rev).toBeGreaterThan(first.rev);
  });

  it('never reuses a revision, even after a board is removed, replaced or cleared', async () => {
    const db = new WorkspaceDb(freshFactory(), 'db');
    const [one] = await db.add([newStoredBoard('b1', 'One', '', stamp)]);
    await db.remove('b1', one.rev);
    const [again] = await db.add([newStoredBoard('b1', 'One again', '', stamp)]);
    expect(again.rev).toBeGreaterThan(one.rev);
    await expect(db.mutate('b1', one.rev, (b) => b)).rejects.toBeInstanceOf(StaleWriteError);
    const [replaced] = await db.replaceAll([newStoredBoard('b1', 'Replaced', '', stamp)]);
    expect(replaced.rev).toBeGreaterThan(again.rev);
    await expect(db.mutate('b1', again.rev, (b) => b)).rejects.toBeInstanceOf(StaleWriteError);
    await db.clear();
    const [fresh] = await db.add([newStoredBoard('b1', 'Fresh', '', stamp)]);
    expect(fresh.rev).toBeGreaterThan(replaced.rev);
  });

  it('writes nothing when the change itself is rejected', async () => {
    const db = new WorkspaceDb(freshFactory(), 'db');
    const [board] = await db.add([newStoredBoard('b1', 'Plan', '', stamp)]);
    await expect(db.mutate('b1', board.rev, () => { throw new Error('No.'); })).rejects.toThrow('No.');
    expect(await db.getBoard('b1')).toEqual(board);
  });

  it('reports a damaged record by board and field, and clear still works', async () => {
    const factory = freshFactory();
    const db = new WorkspaceDb(factory, 'db');
    await db.add([newStoredBoard('b1', 'Plan', '', stamp)]);
    const raw = await new Promise<IDBDatabase>((resolve) => {
      const request = factory.open('db');
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise<void>((resolve) => {
      const tx = raw.transaction('boards', 'readwrite');
      tx.objectStore('boards').put({ id: 'broken', title: 7, rev: 3 });
      tx.oncomplete = () => resolve();
    });
    raw.close();
    await expect(db.listBoards()).rejects.toBeInstanceOf(SavedWorkspaceError);
    await expect(db.listBoards()).rejects.toThrow(/cannot be read.*Clear it to start again/);
    await db.clear();
    expect(await db.listBoards()).toEqual([]);
  });

  it('keeps boards, cards and labels across a restart of the page', async () => {
    const factory = freshFactory();
    const first = tab(factory, null);
    const board = await first.api.createBoard('Launch', 'Before the release');
    const client = connectClient(first);
    await client.send(join(board.id));
    await client.send({ type: 'card_create', title: 'Write notes', content: 'Short', column: board.columns![0].id, labels: ['docs', 'docs', ' urgent '], due: '2026-12-24' });
    first.dispose();

    const second = tab(factory, null);
    const [loaded] = await second.listBoards();
    expect(loaded.title).toBe('Launch');
    const stored = await second.readBoard(board.id);
    expect(stored?.cards).toHaveLength(1);
    expect(stored?.cards[0]).toMatchObject({ title: 'Write notes', labels: ['docs', 'urgent'], due: '2026-12-24', locked_by: null });
    expect(stored?.activity[0]).toMatchObject({ action: 'card.created', card_title: 'Write notes' });
  });
});

describe('board and column management', () => {
  it('creates, renames and deletes boards and tells other tabs the list changed', async () => {
    const bus = createBus();
    const factory = freshFactory();
    const a = tab(factory, bus.factory);
    const b = tab(factory, bus.factory);
    let changed = 0;
    b.onBoardsChanged(() => { changed += 1; });
    await b.listBoards();

    const board = await a.api.createBoard('  Roadmap ', '');
    await settle();
    expect((await b.listBoards()).map((x) => x.title)).toEqual(['Roadmap']);
    expect(changed).toBeGreaterThan(0);

    await a.api.renameBoard(board.id, 'Roadmap 2027', 'Next year');
    expect((await b.listBoards())[0]).toMatchObject({ title: 'Roadmap 2027', description: 'Next year' });
    await expect(a.api.renameBoard(board.id, '   ', '')).rejects.toThrow('The board name is required');

    await a.api.deleteBoard(board.id);
    await settle();
    expect(await b.listBoards()).toEqual([]);
  });

  it('adds, renames, reorders and deletes columns, and rejects duplicates and the last column', async () => {
    const ws = tab(freshFactory(), null);
    const board = await ws.api.createBoard('Plan', '');
    const titles = async () => (await ws.readBoard(board.id))!.columns.map((c) => c.title);
    expect(await titles()).toEqual(['Backlog', 'In progress', 'In review', 'Done']);

    await ws.api.addColumn(board.id, 'Blocked');
    await expect(ws.api.addColumn(board.id, 'blocked')).rejects.toThrow('already exists');
    const blocked = (await ws.readBoard(board.id))!.columns[4];
    await ws.api.renameColumn(board.id, blocked.id, 'Waiting');
    await ws.api.moveColumn(board.id, blocked.id, -1);
    expect(await titles()).toEqual(['Backlog', 'In progress', 'In review', 'Waiting', 'Done']);
    await ws.api.moveColumn(board.id, 'backlog', -1);
    expect((await titles())[0]).toBe('Backlog');

    const client = connectClient(ws);
    await client.send(join(board.id));
    await client.send({ type: 'card_create', title: 'Stuck', content: '', column: blocked.id });
    await ws.api.deleteColumn(board.id, blocked.id);
    const after = (await ws.readBoard(board.id))!;
    expect(after.cards).toHaveLength(0);
    expect(after.columns.map((c) => c.title)).toEqual(['Backlog', 'In progress', 'In review', 'Done']);
    for (const id of ['backlog', 'doing', 'review']) await ws.api.deleteColumn(board.id, id);
    await expect(ws.api.deleteColumn(board.id, 'done')).rejects.toThrow('at least one column');
  });
});

describe('cards in one tab', () => {
  it('creates, edits, moves and deletes cards with the same frames the server sends', async () => {
    const ws = tab(freshFactory(), null);
    const board = await ws.api.createBoard('Plan', '');
    const client = connectClient(ws);
    await client.send(join(board.id, 'Mari'));
    expect(client.last('board_sync')).toMatchObject({ user_name: 'Mari', board: { title: 'Plan' } });

    await client.send({ type: 'card_create', title: 'One', content: '', column: 'backlog' });
    await client.send({ type: 'card_create', title: 'Two', content: '', column: 'backlog' });
    const created = client.frames.filter((f) => f.type === 'card_created');
    expect(created).toHaveLength(2);
    const [one, two] = created.map((f) => (f as { card: { id: string } }).card.id);

    await client.send({ type: 'card_move', id: two, column: 'backlog', index: 0, version: 1 });
    await client.send({ type: 'card_move', id: one, column: 'done', index: 0, version: 1 });
    await client.send({ type: 'card_update', id: one, title: 'One, edited', content: 'Body', version: 2, due: '2026-12-31', labels: ['a'] });
    const saved = (await ws.readBoard(board.id))!;
    expect(saved.cards.find((c) => c.id === one)).toMatchObject({ title: 'One, edited', column: 'done', due: '2026-12-31', labels: ['a'], version: 3 });
    expect(saved.cards.find((c) => c.id === two)).toMatchObject({ column: 'backlog', position: 0 });
    expect(client.last('activity')?.entry.card_title).toBe('One, edited');

    await client.send({ type: 'card_delete', id: two });
    expect((await ws.readBoard(board.id))!.cards.map((c) => c.id)).toEqual([one]);
  });

  it('names a custom column by its title in the activity feed', async () => {
    const ws = tab(freshFactory(), null);
    const board = await ws.api.createBoard('Plan', '');
    await ws.api.addColumn(board.id, 'Ideas');
    const ideas = (await ws.readBoard(board.id))!.columns[4].id;
    const client = connectClient(ws);
    await client.send(join(board.id, 'Mari'));
    await client.send({ type: 'card_create', title: 'Spark', content: '', column: ideas });
    await client.send({ type: 'card_move', id: client.last('card_created')!.card.id, column: 'done', index: 0, version: 1 });
    const entries = (await ws.readBoard(board.id))!.activity.map((a) => describeActivity(a));
    expect(entries).toEqual(['Mari moved "Spark" to Done', 'Mari added "Spark" to Ideas']);
  });

  it('answers a bad frame with a readable error and saves nothing', async () => {
    const ws = tab(freshFactory(), null);
    const board = await ws.api.createBoard('Plan', '');
    const client = connectClient(ws);
    await client.send(join(board.id));
    await client.send({ type: 'card_create', title: 'Bad column', content: '', column: 'nowhere' });
    expect(client.last('error')?.message).toMatch(/column must be one of backlog, doing, review, done/);
    await client.send({ type: 'card_create', title: 'Bad date', content: '', column: 'backlog', due: '2026-02-30' });
    expect(client.last('error')?.message).toBe('due must be a date written as YYYY-MM-DD');
    await client.send(join('missing'));
    expect(client.last('error')?.message).toBe('Board not found: missing');
    expect((await ws.readBoard(board.id))!.cards).toHaveLength(0);
  });
});

describe('two tabs of one browser', () => {
  async function pair() {
    const bus = createBus();
    const factory = freshFactory();
    const a = tab(factory, bus.factory, { tabId: 'a' });
    const b = tab(factory, bus.factory, { tabId: 'b' });
    const board = await a.api.createBoard('Shared', '');
    await b.listBoards();
    const ca = connectClient(a);
    const cb = connectClient(b);
    await ca.send(join(board.id, 'You'));
    await cb.send(join(board.id, 'You'));
    return { a, b, ca, cb, board };
  }

  it('shows a change made in one tab in the other and gives each tab its own name', async () => {
    const { ca, cb } = await pair();
    expect(ca.last('board_sync')?.user_name).toBe('You');
    expect(cb.last('board_sync')?.user_name).toBe('You 2');
    expect(cb.last('board_sync')?.presences.map((p) => p.user_name)).toEqual(['You', 'You 2']);
    expect(ca.last('presence_update')?.presences.map((p) => p.user_name)).toEqual(['You', 'You 2']);

    cb.clear();
    await ca.send({ type: 'card_create', title: 'From tab A', content: '', column: 'backlog' });
    const sync = cb.last('board_sync');
    expect(sync?.cards.map((c) => c.title)).toEqual(['From tab A']);
    expect(sync?.activity[0].actor_name).toBe('You');
  });

  it('shows a card lock in the other tab and refuses a second lock until it is released', async () => {
    const { ca, cb } = await pair();
    await ca.send({ type: 'card_create', title: 'Shared card', content: '', column: 'backlog' });
    const id = (cb.last('board_sync')!.cards[0]).id;

    ca.clear();
    cb.clear();
    await ca.send({ type: 'card_lock', id });
    expect(cb.frames).toContainEqual({ type: 'card_locked', id, locked_by: 'You' });
    expect(cb.last('presence_update')?.presences.find((p) => p.user_name === 'You')?.editing).toBe(id);

    await cb.send({ type: 'card_lock', id });
    expect(cb.last('error')?.message).toBe('"Shared card" is already being edited by You');
    await cb.send({ type: 'card_update', id, title: 'Stolen edit', content: '', version: 1 });
    expect(cb.last('error')?.message).toMatch(/Cannot edit "Shared card": You is editing it/);

    await ca.send({ type: 'card_unlock', id });
    expect(cb.frames).toContainEqual({ type: 'card_unlocked', id });
    await cb.send({ type: 'card_lock', id });
    expect(cb.frames).toContainEqual({ type: 'card_locked', id, locked_by: 'You 2' });
  });

  it('releases the locks of a tab that closes', async () => {
    const { ca, cb, a } = await pair();
    await ca.send({ type: 'card_create', title: 'Held', content: '', column: 'backlog' });
    const id = cb.last('board_sync')!.cards[0].id;
    await ca.send({ type: 'card_lock', id });
    cb.clear();
    a.dispose();
    await settle();
    expect(cb.frames).toContainEqual({ type: 'card_unlocked', id });
    expect(cb.last('presence_update')?.presences.map((p) => p.user_name)).toEqual(['You 2']);
  });

  it('settles two locks taken at the same moment: one tab keeps it and the other is told', async () => {
    const bus = createBus();
    const factory = freshFactory();
    const a = tab(factory, bus.factory, { tabId: 'a', now: () => 1000 });
    const b = tab(factory, bus.factory, { tabId: 'b', now: () => 1000 });
    const board = await a.api.createBoard('Race', '');
    await b.listBoards();
    const ca = connectClient(a);
    const cb = connectClient(b);
    await ca.send(join(board.id, 'Ann'));
    await cb.send(join(board.id, 'Ben'));
    await ca.send({ type: 'card_create', title: 'Contested', content: '', column: 'backlog' });
    const id = cb.last('board_sync')!.cards[0].id;

    ca.conn.send({ type: 'card_lock', id });
    cb.conn.send({ type: 'card_lock', id });
    await settle();
    const owner = ca.last('presence_update')!.presences.find((p) => p.editing === id);
    expect(owner?.user_name).toBe('Ann');
    expect(cb.frames.some((f) => f.type === 'error' && f.message === '"Contested" is being edited by Ann')).toBe(true);
    expect(cb.last('card_locked')).toEqual({ type: 'card_locked', id, locked_by: 'Ann' });
  });

  it('rejects a write from a tab that missed another tab\'s change, and keeps the newer data', async () => {
    // No channel: tab B never hears that tab A saved, which is how a frozen background tab behaves.
    const factory = freshFactory();
    const a = tab(factory, null, { tabId: 'a' });
    const b = tab(factory, null, { tabId: 'b' });
    const board = await a.api.createBoard('Stale', '');
    await b.listBoards();
    const ca = connectClient(a);
    const cb = connectClient(b);
    await ca.send(join(board.id));
    await cb.send(join(board.id));

    await ca.send({ type: 'card_create', title: 'Newer data', content: '', column: 'backlog' });
    expect(cb.last('board_sync')!.cards).toHaveLength(0);

    await cb.send({ type: 'card_create', title: 'Overwrite attempt', content: '', column: 'backlog' });
    expect(cb.last('error')?.message).toMatch(/changed in another tab first/);
    const saved = (await b.readBoard(board.id))!;
    expect(saved.cards.map((c) => c.title)).toEqual(['Newer data']);
    expect(cb.last('board_sync')!.cards.map((c) => c.title)).toEqual(['Newer data']);

    await cb.send({ type: 'card_create', title: 'Second try', content: '', column: 'backlog' });
    expect((await b.readBoard(board.id))!.cards.map((c) => c.title)).toEqual(['Newer data', 'Second try']);
    await expect(b.api.renameBoard(board.id, 'Renamed', '')).resolves.toBeUndefined();
  });

  it('refuses a column change from a stale tab', async () => {
    const factory = freshFactory();
    const a = tab(factory, null);
    const b = tab(factory, null);
    const board = await a.api.createBoard('Stale columns', '');
    await b.listBoards();
    await a.api.addColumn(board.id, 'Ideas');
    await expect(b.api.addColumn(board.id, 'Too late')).rejects.toBeInstanceOf(StaleWriteError);
    expect((await a.readBoard(board.id))!.columns.map((c) => c.title)).toContain('Ideas');
    expect((await a.readBoard(board.id))!.columns.map((c) => c.title)).not.toContain('Too late');
  });

  it('moves the open board of a tab away when another tab deletes it', async () => {
    const { a, cb, board } = await pair();
    let listed = 0;
    const stop = a.onBoardsChanged(() => { listed += 1; });
    await a.api.deleteBoard(board.id);
    await settle();
    stop();
    expect(listed).toBeGreaterThan(0);
    cb.clear();
    await cb.send({ type: 'card_create', title: 'Nowhere', content: '', column: 'backlog' });
    expect(cb.last('error')?.message).toBe('Join a board first');
  });
});

describe('importing boards', () => {
  it('adds boards next to the saved ones and gives a taken id a new one', async () => {
    const ws = tab(freshFactory(), null);
    const board = await ws.api.createBoard('Existing', '');
    const incoming = { ...newStoredBoard(board.id, 'Imported', '', stamp) };
    const counts = await ws.importBoards([incoming], 'add');
    expect(counts.counts).toEqual({ boards: 1, columns: 4, cards: 0 });
    expect(counts.boardIds).toHaveLength(1);
    const all = await ws.readAll();
    expect(all.map((b) => b.title).sort()).toEqual(['Existing', 'Imported']);
    expect(new Set(all.map((b) => b.id)).size).toBe(2);
  });

  it('replaces every saved board and refuses tabs that still hold the old revision', async () => {
    const factory = freshFactory();
    const a = tab(factory, null);
    const b = tab(factory, null);
    const board = await a.api.createBoard('Old', '');
    await b.listBoards();
    await a.importBoards([newStoredBoard(board.id, 'New', '', stamp)], 'replace');
    expect((await a.readAll()).map((x) => x.title)).toEqual(['New']);
    await expect(b.api.renameBoard(board.id, 'Stale rename', '')).rejects.toBeInstanceOf(StaleWriteError);
    expect((await a.readAll())[0].title).toBe('New');
  });
});

describe('storage failures', () => {
  afterEach(() => vi.restoreAllMocks());

  const full = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');

  it('says what to do when storage is full and keeps what is saved', async () => {
    const db = new WorkspaceDb(freshFactory(), 'db');
    const [board] = await db.add([newStoredBoard('b1', 'Plan', '', stamp)]);
    const quota = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw full(); });
    const error = await db.mutate('b1', board.rev, (b) => ({ ...b, title: 'Changed' })).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(StorageFullError);
    expect((error as Error).message).toMatch(/storage is full/i);
    expect((error as Error).message).toMatch(/Export a backup file/);
    quota.mockRestore();
    expect(await db.getBoard('b1')).toEqual(board);
    expect((await db.mutate('b1', board.rev, (b) => ({ ...b, title: 'Changed' }))).title).toBe('Changed');
  });

  it('names a full store when it refuses new boards too', async () => {
    const db = new WorkspaceDb(freshFactory(), 'db');
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw full(); });
    await expect(db.add([newStoredBoard('b1', 'Plan', '', stamp)])).rejects.toBeInstanceOf(StorageFullError);
    await expect(db.replaceAll([newStoredBoard('b1', 'Plan', '', stamp)])).rejects.toBeInstanceOf(StorageFullError);
  });

  it('turns any other storage failure into a plain message and lets our own errors through', () => {
    expect(writeFailure(full())).toBeInstanceOf(StorageFullError);
    expect(writeFailure(new DOMException('x', 'AbortError'))).toBeInstanceOf(StorageWriteError);
    expect(writeFailure(new DOMException('x', 'UnknownError'))).toBeInstanceOf(StorageWriteError);
    expect(writeFailure(null)).toBeInstanceOf(StorageWriteError);
    expect(writeFailure(new StorageWriteError()).message).toMatch(/Export a backup file/);
    const stale = new StaleWriteError();
    expect(writeFailure(stale)).toBe(stale);
    const own = new Error('No.');
    expect(writeFailure(own)).toBe(own);
  });

  it('reports a failed save in the board and leaves the board as it was', async () => {
    const ws = tab(freshFactory(), null);
    const board = await ws.api.createBoard('Plan', '');
    const client = connectClient(ws);
    await client.send(join(board.id));
    const quota = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw full(); });
    await client.send({ type: 'card_create', title: 'Too big', content: '', column: 'backlog' });
    expect(client.last('error')?.message).toMatch(/storage is full.*Export a backup file/i);
    expect(client.frames.filter((f) => f.type === 'card_created')).toHaveLength(0);
    expect((await ws.readBoard(board.id))!.cards).toHaveLength(0);

    quota.mockRestore();
    await client.send({ type: 'card_create', title: 'Fits', content: '', column: 'backlog' });
    expect(client.frames.filter((f) => f.type === 'card_created')).toHaveLength(1);
    expect((await ws.readBoard(board.id))!.cards.map((c) => c.title)).toEqual(['Fits']);
  });

  it('shows a message when another tab blocks the database upgrade', async () => {
    const blocking = {
      open: () => {
        const request = {} as IDBOpenDBRequest;
        queueMicrotask(() => request.onblocked?.(new Event('blocked') as IDBVersionChangeEvent));
        return request;
      },
    } as unknown as IDBFactory;
    await expect(new WorkspaceDb(blocking, 'db').listBoards()).rejects.toThrow(/Close other SyncBoard tabs/);
  });

  it('closes its connection when another page upgrades the database, so the upgrade is not blocked', async () => {
    const factory = freshFactory();
    const db = new WorkspaceDb(factory, 'db');
    await db.add([newStoredBoard('b1', 'Plan', '', stamp)]);
    const outcome = await new Promise<string>((resolve) => {
      const request = factory.open('db', 2);
      request.onblocked = () => resolve('blocked');
      request.onsuccess = () => {
        request.result.close();
        resolve('upgraded');
      };
    });
    expect(outcome).toBe('upgraded');
  });
});

describe('asking the browser to keep the data', () => {
  const storage = (persisted: boolean, grant: boolean) => ({
    persist: vi.fn().mockResolvedValue(grant),
    persisted: vi.fn().mockResolvedValue(persisted),
  });

  it('asks once after the first save and reports that it was granted', async () => {
    const mine = storage(false, true);
    const ws = tab(freshFactory(), null, { storage: mine });
    const board = await ws.api.createBoard('Plan', '');
    const client = connectClient(ws);
    await client.send(join(board.id));
    await client.send({ type: 'card_create', title: 'One', content: '', column: 'backlog' });
    await client.send({ type: 'card_create', title: 'Two', content: '', column: 'backlog' });
    await settle();
    expect(mine.persist).toHaveBeenCalledTimes(1);
    expect(ws.persistence).toBe('granted');
  });

  it('reports a refusal', async () => {
    const ws = tab(freshFactory(), null, { storage: storage(false, false) });
    await ws.api.createBoard('Plan', '');
    await settle();
    expect(ws.persistence).toBe('denied');
  });

  it('does not ask again when the data is already kept', async () => {
    const mine = storage(true, true);
    const ws = tab(freshFactory(), null, { storage: mine });
    await ws.api.createBoard('Plan', '');
    await settle();
    expect(mine.persist).not.toHaveBeenCalled();
    expect(ws.persistence).toBe('granted');
  });

  it('says so when the browser cannot keep data', async () => {
    const ws = tab(freshFactory(), null, { storage: null });
    await ws.api.createBoard('Plan', '');
    expect(ws.persistence).toBe('unsupported');
  });

  it('does not ask before anything is saved', async () => {
    const mine = storage(false, true);
    const ws = tab(freshFactory(), null, { storage: mine });
    await ws.listBoards();
    await settle();
    expect(mine.persist).not.toHaveBeenCalled();
    expect(ws.persistence).toBe('unknown');
  });
});
