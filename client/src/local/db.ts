import { readStoredBoard } from './boardFile';
import type { StoredBoard } from './model';

const DATABASE_NAME = 'syncboard-local';
const DATABASE_VERSION = 1;
const BOARDS = 'boards';
const META = 'meta';
const SEQ_KEY = 'seq';
const UNBACKED_KEY = 'unbacked';

/** What is saved cannot be used, as opposed to browser storage failing to open. */
export class SavedWorkspaceError extends Error {}

/** The board was saved by another tab after this tab read it, so the write was refused. */
export class StaleWriteError extends Error {
  constructor() {
    super('This board was changed in another tab first, so your change was not saved. The latest version is shown; make the change again.');
  }
}

/** The board no longer exists, for example because another tab deleted it. */
export class BoardMissingError extends Error {
  constructor() {
    super('This board no longer exists. It may have been deleted in another tab.');
  }
}

const EXPORT_HINT = 'Export a backup file, free some space, then try again. What is on screen is unchanged.';

/** The browser refused a write because storage is full. */
export class StorageFullError extends Error {
  constructor() {
    super(`Browser storage is full, so this change was not saved. ${EXPORT_HINT}`);
  }
}

/** The browser could not write the change for another reason. */
export class StorageWriteError extends Error {
  constructor() {
    super(`Browser storage refused this change, so it was not saved. ${EXPORT_HINT}`);
  }
}

const DOM_FAILURES = new Set([
  'QuotaExceededError', 'AbortError', 'UnknownError', 'ConstraintError', 'DataError', 'DataCloneError',
  'InvalidStateError', 'ReadOnlyError', 'TransactionInactiveError', 'NotFoundError', 'NotAllowedError', 'SecurityError',
]);

/** Turns what a failed write threw into a message that says what to do. Errors of our own pass through. */
export function writeFailure(error: unknown): Error {
  const name = (error as { name?: unknown } | null | undefined)?.name;
  if (name === 'QuotaExceededError') return new StorageFullError();
  if (error == null || (typeof name === 'string' && DOM_FAILURES.has(name))) return new StorageWriteError();
  return error instanceof Error ? error : new StorageWriteError();
}

type Migration = (database: IDBDatabase, transaction: IDBTransaction) => void;

// One migration per database version. IndexedDB runs the whole upgrade in one
// transaction, so a failed upgrade leaves the saved data as it was.
const migrations: Record<number, Migration> = {
  1: (database) => {
    database.createObjectStore(BOARDS, { keyPath: 'id' });
    database.createObjectStore(META);
  },
};

const UNREADABLE_HINT = 'Clear it to start again, or import a board file to replace it.';

function unreadable(detail: string): SavedWorkspaceError {
  return new SavedWorkspaceError(`The saved workspace in this browser cannot be read (${detail}). ${UNREADABLE_HINT}`);
}

interface Stores {
  boards: IDBObjectStore;
  meta: IDBObjectStore;
}

type Work<T> = (stores: Stores, finish: (value: T) => void, fail: (error: Error) => void) => void;

/** What a handler threw inside a transaction, kept so the abort can report it. */
const thrown = new WeakMap<IDBTransaction, unknown>();

/** Runs `work` inside a request handler. If it throws, the transaction is aborted and the error is reported instead of being lost. */
function guarded(transaction: IDBTransaction, work: () => void): void {
  try {
    work();
  } catch (error) {
    thrown.set(transaction, error);
    try {
      transaction.abort();
    } catch {
      // Already finished.
    }
  }
}

function get<T>(store: IDBObjectStore, key: IDBValidKey, then: (value: T | undefined) => void): void {
  const request = store.get(key);
  request.onsuccess = () => guarded(store.transaction, () => then(request.result as T | undefined));
}

/**
 * The workspace in IndexedDB. Every board is one record and every write is
 * one transaction that checks the board's revision first, so two tabs cannot
 * both win and a stale tab cannot overwrite newer data.
 */
export class WorkspaceDb {
  private opening: Promise<IDBDatabase> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private factory: IDBFactory = indexedDB, private name: string = DATABASE_NAME) {}

  private open(): Promise<IDBDatabase> {
    if (this.opening) return this.opening;
    this.opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open(this.name, DATABASE_VERSION);
      request.onupgradeneeded = (event) => {
        const transaction = request.transaction;
        if (!transaction) return;
        for (let version = event.oldVersion + 1; version <= DATABASE_VERSION; version += 1) {
          migrations[version]?.(request.result, transaction);
        }
      };
      request.onerror = () => {
        const error = request.error;
        reject(error?.name === 'VersionError'
          ? new SavedWorkspaceError('The workspace in this browser was saved by a newer version of SyncBoard and cannot be opened by this one. Update this page, or clear the workspace to start again.')
          : error ?? new Error('Browser storage could not open.'));
      };
      request.onblocked = () => reject(new Error('Close other SyncBoard tabs so browser storage can update, then reload this page.'));
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          this.opening = undefined;
        };
        database.onclose = () => { this.opening = undefined; };
        resolve(database);
      };
    }).catch((error: unknown) => {
      this.opening = undefined;
      throw error;
    });
    return this.opening;
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private transact<T>(mode: IDBTransactionMode, work: Work<T>): Promise<T> {
    return this.serialize(async () => {
      const database = await this.open();
      return new Promise<T>((resolve, reject) => {
        const transaction = database.transaction([BOARDS, META], mode);
        let value: T | undefined;
        let failure: Error | undefined;
        transaction.oncomplete = () => resolve(value as T);
        transaction.onabort = () => {
          const cause = failure ?? thrown.get(transaction) ?? transaction.error;
          reject(mode === 'readwrite' ? writeFailure(cause) : cause ?? new Error('Browser storage failed.'));
        };
        transaction.onerror = () => { /* the abort handler reports it */ };
        const fail = (error: Error) => {
          failure = error;
          try {
            transaction.abort();
          } catch {
            // Already finished.
          }
        };
        try {
          work({ boards: transaction.objectStore(BOARDS), meta: transaction.objectStore(META) }, (v) => { value = v; }, fail);
        } catch (error) {
          fail(error instanceof Error ? error : new Error('Browser storage failed.'));
        }
      });
    });
  }

  private static decode(record: unknown): StoredBoard {
    try {
      return readStoredBoard(record);
    } catch (error) {
      throw unreadable(error instanceof Error ? error.message : 'unknown problem');
    }
  }

  /** Every saved board, oldest first. Throws SavedWorkspaceError when any record cannot be read. */
  async listBoards(): Promise<StoredBoard[]> {
    const records = await this.transact<unknown[]>('readonly', ({ boards }, finish) => {
      const request = boards.getAll();
      request.onsuccess = () => finish(request.result as unknown[]);
    });
    try {
      return records
        .map((record) => WorkspaceDb.decode(record))
        .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1));
    } catch (error) {
      throw error instanceof SavedWorkspaceError ? error : unreadable('unknown problem');
    }
  }

  async getBoard(id: string): Promise<StoredBoard | null> {
    const record = await this.transact<unknown>('readonly', ({ boards }, finish) => {
      get(boards, id, (value) => finish(value ?? null));
    });
    return record === null ? null : WorkspaceDb.decode(record);
  }

  /** True while the workspace has changes since the last full backup. */
  async hasUnbackedChanges(): Promise<boolean> {
    return this.transact<boolean>('readonly', ({ meta }, finish) => {
      get<boolean>(meta, UNBACKED_KEY, (value) => finish(value === true));
    });
  }

  /** Records that the whole workspace was written to a file. */
  async markBackedUp(): Promise<void> {
    await this.transact<void>('readwrite', ({ meta }) => {
      meta.put(false, UNBACKED_KEY);
    });
  }

  /**
   * Applies `change` to the saved board and saves the result, but only when
   * the saved board is still at `expectedRev`. Otherwise nothing is written
   * and StaleWriteError is thrown. An error thrown by `change` also writes nothing.
   */
  mutate(id: string, expectedRev: number, change: (board: StoredBoard) => StoredBoard): Promise<StoredBoard> {
    return this.transact<StoredBoard>('readwrite', ({ boards, meta }, finish, fail) => {
      get<number>(meta, SEQ_KEY, (seq) => {
        get(boards, id, (record) => {
          if (record === undefined) return fail(new BoardMissingError());
          let current: StoredBoard;
          try {
            current = WorkspaceDb.decode(record);
          } catch (error) {
            return fail(error as Error);
          }
          if (current.rev !== expectedRev) return fail(new StaleWriteError());
          let next: StoredBoard;
          try {
            next = change(structuredClone(current));
          } catch (error) {
            return fail(error instanceof Error ? error : new Error('The change failed.'));
          }
          const rev = (seq ?? 0) + 1;
          const saved: StoredBoard = { ...next, id: current.id, rev };
          boards.put(saved);
          meta.put(rev, SEQ_KEY);
          meta.put(true, UNBACKED_KEY);
          finish(saved);
        });
      });
    });
  }

  /** Saves new boards. A board whose id is already saved is refused. */
  add(newBoards: readonly StoredBoard[]): Promise<StoredBoard[]> {
    return this.transact<StoredBoard[]>('readwrite', ({ boards, meta }, finish, fail) => {
      get<number>(meta, SEQ_KEY, (seq) => {
        const request = boards.getAllKeys();
        request.onsuccess = () => guarded(boards.transaction, () => {
          const existing = new Set(request.result as string[]);
          const clash = newBoards.find((b) => existing.has(b.id));
          if (clash) return fail(new Error(`A board with the id ${clash.id} already exists.`));
          let next = seq ?? 0;
          const saved = newBoards.map((board) => ({ ...structuredClone(board), rev: (next += 1) }));
          for (const board of saved) boards.put(board);
          meta.put(next, SEQ_KEY);
          meta.put(true, UNBACKED_KEY);
          finish(saved);
        });
      });
    });
  }

  /** Removes a board, but only when it is still at `expectedRev`. */
  remove(id: string, expectedRev: number): Promise<void> {
    return this.transact<void>('readwrite', ({ boards, meta }, finish, fail) => {
      get<number>(meta, SEQ_KEY, (seq) => {
        get(boards, id, (record) => {
          if (record === undefined) return fail(new BoardMissingError());
          const rev = (record as { rev?: unknown }).rev;
          if (rev !== expectedRev) return fail(new StaleWriteError());
          boards.delete(id);
          meta.put((seq ?? 0) + 1, SEQ_KEY);
          meta.put(true, UNBACKED_KEY);
          finish(undefined);
        });
      });
    });
  }

  /** Replaces every saved board with `newBoards`. The write sequence keeps counting, so tabs holding an older revision are refused. */
  replaceAll(newBoards: readonly StoredBoard[]): Promise<StoredBoard[]> {
    return this.transact<StoredBoard[]>('readwrite', ({ boards, meta }, finish) => {
      get<number>(meta, SEQ_KEY, (seq) => {
        let next = seq ?? 0;
        boards.clear();
        const saved = newBoards.map((board) => ({ ...structuredClone(board), rev: (next += 1) }));
        for (const board of saved) boards.put(board);
        meta.put(next, SEQ_KEY);
        meta.put(false, UNBACKED_KEY);
        finish(saved);
      });
    });
  }

  /** Deletes everything, including records that could not be read. */
  clear(): Promise<void> {
    return this.transact<void>('readwrite', ({ boards, meta }, finish) => {
      get<number>(meta, SEQ_KEY, (seq) => {
        boards.clear();
        meta.put((seq ?? 0) + 1, SEQ_KEY);
        meta.put(false, UNBACKED_KEY);
        finish(undefined);
      });
    });
  }

  close(): void {
    void this.opening?.then((database) => database.close()).catch(() => undefined);
    this.opening = undefined;
  }
}
