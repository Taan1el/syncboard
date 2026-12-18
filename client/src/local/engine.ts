import { applyOp } from '../../../shared/board';
import type { CardOp, OpResult } from '../../../shared/board';
import type {
  ActivityEntry,
  Board,
  CanvasCard,
  ClientWsMessage,
  ServerWsMessage,
  UserPresence,
} from '../../../shared/types';
import { LIMITS } from '../../../shared/types';
import { SyncError, parseClientMessage } from '../../../shared/validate';
import type { ConnectHandlers, Connection, Services, WorkspaceApi } from '../services/types';
import { BoardMissingError, StaleWriteError, WorkspaceDb } from './db';
import {
  ACTIVITY_KEEP,
  addColumn,
  boardDescription,
  boardTitle,
  countWorkspace,
  deleteColumn,
  moveColumn,
  newStoredBoard,
  renameColumn,
  toBoard,
  WORKSPACE_LIMITS,
} from './model';
import type { StoredBoard, WorkspaceCounts } from './model';

/** The slice of BroadcastChannel the workspace uses, so tests can supply a pair of linked fakes. */
export interface ChannelLike {
  postMessage: (message: unknown) => void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close: () => void;
}

export type ChannelFactory = (name: string) => ChannelLike;

export const CHANNEL_NAME = 'syncboard-workspace';
export const HEARTBEAT_MS = 5000;
export const PEER_TTL_MS = 20_000;
export const HELLO_WAIT_MS = 150;

export interface LocalOptions {
  db: WorkspaceDb;
  /** Null turns tab sync off. The default is BroadcastChannel when the browser has it. */
  channel?: ChannelFactory | null;
  now?: () => number;
  newId?: () => string;
  /** Id of this tab, used to tell tabs apart. */
  tabId?: string;
  helloWaitMs?: number;
  heartbeatMs?: number;
  peerTtlMs?: number;
  /** Browser storage manager, asked once after the first save to keep the data. Null for a browser without one. */
  storage?: Pick<StorageManager, 'persist' | 'persisted'> | null;
}

/** Whether the browser agreed to keep the saved data when it runs low on space. */
export type Persistence = 'unknown' | 'granted' | 'denied' | 'unsupported';

interface Peer {
  id: string;
  name: string;
  color: string;
  board: string;
  /** Card id and the time the lock was taken. */
  locks: Array<[string, number]>;
  joined: number;
}

interface Remote extends Peer {
  seen: number;
}

type Wire =
  | { k: 'state'; peer: Peer }
  | { k: 'bye'; id: string }
  | { k: 'hello' }
  | { k: 'changed'; board: string; rev: number }
  | { k: 'boards' }
  | { k: 'meta' };

interface Local {
  id: string;
  handlers: ConnectHandlers;
  name?: string;
  color: string;
  boardId?: string;
  joined: number;
  locks: Map<string, number>;
  /** Lock owners this client has been told about, so only changes are sent. */
  shown: Map<string, string>;
  lastPresence: string;
}

const randomId = () => globalThis.crypto.randomUUID();

function defaultChannel(): ChannelFactory | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  return (name) => new BroadcastChannel(name) as unknown as ChannelLike;
}

function wireOf(data: unknown): Wire | null {
  if (typeof data !== 'object' || data === null) return null;
  const k = (data as { k?: unknown }).k;
  return typeof k === 'string' ? (data as Wire) : null;
}

/**
 * A kanban workspace saved in this browser, with live sync between its tabs.
 *
 * There is no server and no single owner of the room. IndexedDB holds the
 * boards and settles every write: a write names the revision it was based
 * on and is refused if another tab saved first. A BroadcastChannel carries
 * three kinds of notice between tabs: "this board changed" (the other tab
 * reloads it), presence, and card locks. Locks and presence use the same
 * frames as the server hub (card_locked, presence_update), so the board view
 * is the same code for the sample room, the server and this workspace.
 */
export class LocalWorkspace {
  readonly tabId: string;
  /** False when the browser has no BroadcastChannel: the workspace still works but tabs do not update each other. */
  readonly syncAvailable: boolean;

  private db: WorkspaceDb;
  private now: () => number;
  private newId: () => string;
  private channel: ChannelLike | null = null;
  private helloWaitMs: number;
  private heartbeatMs: number;
  private peerTtlMs: number;
  private cache = new Map<string, StoredBoard>();
  private locals = new Map<string, Local>();
  private remotes = new Map<string, Remote>();
  private chain: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;
  private ready: Promise<void> | undefined;
  private boardListeners = new Set<() => void>();
  private statusListeners = new Set<() => void>();
  private counter = 0;
  private unbackedChanges = false;
  private disposed = false;
  private storage: LocalOptions['storage'];
  private persistAsked = false;
  private persistState: Persistence = 'unknown';

  constructor(options: LocalOptions) {
    this.db = options.db;
    this.storage = options.storage === undefined ? (typeof navigator === 'undefined' ? null : navigator.storage ?? null) : options.storage;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomId;
    this.tabId = options.tabId ?? randomId();
    this.helloWaitMs = options.helloWaitMs ?? HELLO_WAIT_MS;
    this.heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
    this.peerTtlMs = options.peerTtlMs ?? PEER_TTL_MS;
    const factory = options.channel === undefined ? defaultChannel() : options.channel;
    this.syncAvailable = factory !== null;
    if (factory) {
      this.channel = factory(CHANNEL_NAME);
      this.channel.onmessage = (event) => {
        const wire = wireOf(event.data);
        if (wire) this.enqueue(() => this.receive(wire));
      };
    }
  }

  // ---------------------------------------------------------------- plumbing

  private enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const result = this.chain.then(task);
    this.chain = result.then(() => undefined, () => undefined);
    return result;
  }

  private send(wire: Wire): void {
    if (this.disposed) return;
    try {
      this.channel?.postMessage(wire);
    } catch {
      // A tab that cannot be reached sees the change the next time it reads the workspace.
    }
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  private deliver(local: Local, msg: ServerWsMessage): void {
    try {
      local.handlers.onMessage(msg);
    } catch {
      // A handler that throws must not stop the others.
    }
  }

  private localsOn(boardId: string): Local[] {
    return [...this.locals.values()].filter((l) => l.boardId === boardId && l.name);
  }

  private peerOf(local: Local): Peer | null {
    if (!local.boardId || !local.name) return null;
    return { id: local.id, name: local.name, color: local.color, board: local.boardId, locks: [...local.locks], joined: local.joined };
  }

  private announce(local: Local): void {
    const peer = this.peerOf(local);
    if (peer) this.send({ k: 'state', peer });
  }

  private peersOn(boardId: string): Peer[] {
    const out: Peer[] = [];
    for (const local of this.localsOn(boardId)) {
      const peer = this.peerOf(local);
      if (peer) out.push(peer);
    }
    for (const remote of this.remotes.values()) if (remote.board === boardId) out.push(remote);
    return out.sort((a, b) => (a.joined === b.joined ? (a.id < b.id ? -1 : 1) : a.joined - b.joined));
  }

  /** The card locks in force on a board. When two tabs took the same lock at once, the earlier one wins. */
  private lockTable(boardId: string): Map<string, { peer: Peer; at: number }> {
    const table = new Map<string, { peer: Peer; at: number }>();
    for (const peer of this.peersOn(boardId)) {
      for (const [card, at] of peer.locks) {
        const held = table.get(card);
        if (!held || at < held.at || (at === held.at && peer.id < held.peer.id)) table.set(card, { peer, at });
      }
    }
    return table;
  }

  private withLocks(board: StoredBoard): CanvasCard[] {
    const table = this.lockTable(board.id);
    return board.cards.map((card) => {
      const held = table.get(card.id);
      return { ...card, locked_by: held ? held.peer.name : null };
    });
  }

  private presences(boardId: string): UserPresence[] {
    return this.peersOn(boardId).map((peer) => ({
      client_id: peer.id,
      user_name: peer.name,
      color: peer.color,
      editing: peer.locks[0]?.[0] ?? null,
      last_seen: this.iso(),
    }));
  }

  private uniqueName(boardId: string, requested: string, selfId: string): string {
    const taken = new Set(this.peersOn(boardId).filter((p) => p.id !== selfId).map((p) => p.name));
    if (!taken.has(requested)) return requested;
    for (let n = 2; ; n += 1) {
      const suffix = ` ${n}`;
      const candidate = requested.slice(0, LIMITS.nameMax - suffix.length) + suffix;
      if (!taken.has(candidate)) return candidate;
    }
  }

  /**
   * Brings every client on a board up to date with the lock table and the
   * people present. A client that lost a lock race is told and gives the lock up.
   */
  private recompute(boardId: string): void {
    const table = this.lockTable(boardId);
    const board = this.cache.get(boardId);
    for (const local of this.localsOn(boardId)) {
      let lost = false;
      for (const card of [...local.locks.keys()]) {
        const held = table.get(card);
        if (held && held.peer.id !== local.id) {
          local.locks.delete(card);
          lost = true;
          const title = board?.cards.find((c) => c.id === card)?.title ?? 'This card';
          this.deliver(local, { type: 'error', message: `"${title}" is being edited by ${held.peer.name}` });
        }
      }
      if (lost) this.announce(local);
    }
    const settled = this.lockTable(boardId);
    for (const local of this.localsOn(boardId)) {
      for (const [card, held] of settled) {
        if (local.shown.get(card) !== held.peer.name) {
          local.shown.set(card, held.peer.name);
          this.deliver(local, { type: 'card_locked', id: card, locked_by: held.peer.name });
        }
      }
      for (const card of [...local.shown.keys()]) {
        if (!settled.has(card)) {
          local.shown.delete(card);
          this.deliver(local, { type: 'card_unlocked', id: card });
        }
      }
      const presences = this.presences(boardId);
      const key = JSON.stringify(presences.map((p) => [p.client_id, p.user_name, p.editing]));
      if (key !== local.lastPresence) {
        local.lastPresence = key;
        this.deliver(local, { type: 'presence_update', presences });
      }
    }
  }

  private syncFrame(local: Local, board: StoredBoard): ServerWsMessage {
    local.shown = new Map();
    for (const [card, held] of this.lockTable(board.id)) local.shown.set(card, held.peer.name);
    const presences = this.presences(board.id);
    local.lastPresence = JSON.stringify(presences.map((p) => [p.client_id, p.user_name, p.editing]));
    return {
      type: 'board_sync',
      board: toBoard(board),
      cards: this.withLocks(board),
      presences,
      activity: board.activity,
      client_id: local.id,
      user_name: local.name ?? '',
    };
  }

  /** Sends the latest copy of a board to every client of this tab that has it open. */
  private resyncLocals(boardId: string): void {
    const board = this.cache.get(boardId);
    if (!board) return;
    for (const local of this.localsOn(boardId)) this.deliver(local, this.syncFrame(local, board));
  }

  private async load(boardId: string): Promise<StoredBoard | null> {
    const cached = this.cache.get(boardId);
    if (cached) return cached;
    return this.reload(boardId);
  }

  private async reload(boardId: string): Promise<StoredBoard | null> {
    const board = await this.db.getBoard(boardId);
    if (board) this.cache.set(boardId, board);
    else this.cache.delete(boardId);
    return board;
  }

  private emitStatus(): void {
    this.statusListeners.forEach((listener) => listener());
  }

  private emitBoards(): void {
    this.boardListeners.forEach((listener) => listener());
  }

  /** After the first save, asks the browser once to keep the data. The answer is shown with the workspace status. */
  private requestPersistence(): void {
    if (this.persistAsked) return;
    this.persistAsked = true;
    const storage = this.storage;
    if (!storage || typeof storage.persist !== 'function') {
      this.setPersistence('unsupported');
      return;
    }
    void (async () => {
      try {
        const kept = (typeof storage.persisted === 'function' && (await storage.persisted())) || (await storage.persist());
        this.setPersistence(kept ? 'granted' : 'denied');
      } catch {
        this.setPersistence('denied');
      }
    })();
  }

  private setPersistence(value: Persistence): void {
    if (this.persistState === value) return;
    this.persistState = value;
    this.emitStatus();
  }

  private setUnbacked(value: boolean): void {
    if (value) this.requestPersistence();
    if (this.unbackedChanges === value) return;
    this.unbackedChanges = value;
    this.emitStatus();
  }

  // ------------------------------------------------------------- other tabs

  private async receive(wire: Wire): Promise<void> {
    switch (wire.k) {
      case 'hello':
        for (const local of this.locals.values()) this.announce(local);
        return;
      case 'bye': {
        const gone = this.remotes.get(wire.id);
        if (gone) {
          this.remotes.delete(wire.id);
          this.recompute(gone.board);
        }
        return;
      }
      case 'state':
        this.receiveState(wire.peer);
        return;
      case 'changed': {
        const cached = this.cache.get(wire.board);
        if (!cached || cached.rev === wire.rev) return;
        await this.refreshBoard(wire.board);
        await this.refreshBackupFlag();
        return;
      }
      case 'boards':
        await this.refreshAll();
        await this.refreshBackupFlag();
        return;
      case 'meta':
        await this.refreshBackupFlag();
        return;
    }
  }

  private receiveState(peer: Peer): void {
    if (peer.id === this.tabId || this.locals.has(peer.id)) return;
    const before = this.remotes.get(peer.id);
    this.remotes.set(peer.id, { ...peer, seen: this.now() });
    // A newer client with the same name on the same board takes a numbered name instead.
    for (const local of this.localsOn(peer.board)) {
      if (local.name === peer.name && (peer.joined < local.joined || (peer.joined === local.joined && peer.id < local.id))) {
        local.name = this.uniqueName(peer.board, peer.name, local.id);
        this.announce(local);
        const board = this.cache.get(peer.board);
        if (board) this.deliver(local, this.syncFrame(local, board));
      }
    }
    if (before && before.board !== peer.board) this.recompute(before.board);
    this.recompute(peer.board);
  }

  private async refreshBoard(boardId: string): Promise<void> {
    const board = await this.reload(boardId);
    if (!board) {
      this.dropLocalsOf(boardId);
      this.emitBoards();
      return;
    }
    this.resyncLocals(boardId);
  }

  private async refreshAll(): Promise<void> {
    const open = new Set([...this.locals.values()].map((l) => l.boardId).filter((id): id is string => Boolean(id)));
    this.cache.clear();
    const boards = await this.db.listBoards();
    for (const board of boards) this.cache.set(board.id, board);
    for (const id of open) {
      if (this.cache.has(id)) this.resyncLocals(id);
      else this.dropLocalsOf(id);
    }
    this.emitBoards();
  }

  private async refreshBackupFlag(): Promise<void> {
    try {
      this.setUnbacked(await this.db.hasUnbackedChanges());
    } catch {
      // The flag only drives a reminder.
    }
  }

  /** The board these clients had open is gone. They are left on no board until the app picks another. */
  private dropLocalsOf(boardId: string): void {
    for (const local of this.localsOn(boardId)) {
      local.boardId = undefined;
      local.locks.clear();
      local.shown.clear();
    }
  }

  private heartbeat(): void {
    const cutoff = this.now() - this.peerTtlMs;
    const affected = new Set<string>();
    for (const [id, remote] of this.remotes) {
      if (remote.seen < cutoff) {
        this.remotes.delete(id);
        affected.add(remote.board);
      }
    }
    for (const board of affected) this.recompute(board);
    for (const local of this.locals.values()) this.announce(local);
  }

  // ------------------------------------------------------------------ start

  private start(): Promise<void> {
    this.ready ??= (async () => {
      if (this.channel) {
        this.send({ k: 'hello' });
        if (this.helloWaitMs > 0) await new Promise((resolve) => setTimeout(resolve, this.helloWaitMs));
        this.timer = setInterval(() => this.enqueue(() => this.heartbeat()), this.heartbeatMs);
        if (typeof window !== 'undefined') window.addEventListener('pagehide', this.leaveAll);
      }
      await this.refreshBackupFlag();
    })();
    return this.ready;
  }

  private leaveAll = (): void => {
    for (const local of this.locals.values()) this.send({ k: 'bye', id: local.id });
  };

  /** Stops timers and tells other tabs this one is gone. */
  dispose(): void {
    this.leaveAll();
    this.disposed = true;
    clearInterval(this.timer);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this.leaveAll);
    if (this.channel) this.channel.onmessage = null;
    this.channel?.close();
    this.channel = null;
    this.db.close();
  }

  // ------------------------------------------------------------ the services

  get unbacked(): boolean {
    return this.unbackedChanges;
  }

  get persistence(): Persistence {
    return this.persistState;
  }

  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => { this.statusListeners.delete(listener); };
  }

  onBoardsChanged(listener: () => void): () => void {
    this.boardListeners.add(listener);
    return () => { this.boardListeners.delete(listener); };
  }

  /** Reads every saved board. Throws SavedWorkspaceError when the saved data cannot be used. */
  listBoards(): Promise<Board[]> {
    return this.enqueue(async () => {
      await this.start();
      const boards = await this.db.listBoards();
      this.cache.clear();
      for (const board of boards) this.cache.set(board.id, board);
      await this.refreshBackupFlag();
      return boards.map(toBoard);
    });
  }

  /** Full copies of every board, as saved. */
  readAll(): Promise<StoredBoard[]> {
    return this.enqueue(() => this.db.listBoards());
  }

  readBoard(id: string): Promise<StoredBoard | null> {
    return this.enqueue(() => this.db.getBoard(id));
  }

  summary(): Promise<WorkspaceCounts> {
    return this.enqueue(async () => countWorkspace(await this.db.listBoards()));
  }

  connect(handlers: ConnectHandlers): Connection {
    const local: Local = {
      id: `${this.tabId}:${++this.counter}`,
      handlers,
      color: '#0b6bcb',
      joined: this.now(),
      locks: new Map(),
      shown: new Map(),
      lastPresence: '',
    };
    this.locals.set(local.id, local);
    void this.start().then(() => handlers.onStatus('open'), () => handlers.onStatus('reconnecting', 5000));

    return {
      send: (msg: ClientWsMessage) => {
        void this.enqueue(() => this.handle(local, msg)).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'The change could not be saved.';
          this.deliver(local, { type: 'error', message });
        });
      },
      close: () => {
        if (!this.locals.delete(local.id)) return;
        const board = local.boardId;
        this.send({ k: 'bye', id: local.id });
        if (board) this.recompute(board);
      },
    };
  }

  // ------------------------------------------------------------------ frames

  private async handle(local: Local, raw: ClientWsMessage): Promise<void> {
    let msg: ClientWsMessage;
    try {
      const type = (raw as { type?: unknown } | null)?.type;
      if (type !== 'join_board' && type !== 'heartbeat' && (!local.boardId || !local.name)) throw new SyncError('Join a board first');
      const open = local.boardId ? await this.load(local.boardId) : null;
      msg = parseClientMessage(raw, open ? open.columns.map((c) => c.id) : []);
      if (msg.type === 'heartbeat') return;
      if (msg.type === 'join_board') return await this.join(local, msg);
      if (!local.boardId || !local.name) throw new SyncError('Join a board first');
      const board = open;
      if (!board) throw new SyncError('This board no longer exists. It may have been deleted in another tab.');
      switch (msg.type) {
        case 'card_lock':
          return this.lock(local, board, msg.id);
        case 'card_unlock':
          return this.unlock(local, board, msg.id);
        case 'card_create':
          return await this.write(local, board, { type: 'create', title: msg.title, content: msg.content, column: msg.column, labels: msg.labels, due: msg.due });
        case 'card_move':
          return await this.write(local, board, { type: 'move', id: msg.id, column: msg.column, index: msg.index, version: msg.version });
        case 'card_update':
          return await this.write(local, board, { type: 'update', id: msg.id, title: msg.title, content: msg.content, version: msg.version, labels: msg.labels, due: msg.due });
        case 'card_delete':
          return await this.write(local, board, { type: 'delete', id: msg.id });
      }
    } catch (error) {
      if (error instanceof SyncError) {
        this.deliver(local, { type: 'error', message: error.message });
        return;
      }
      if (error instanceof StaleWriteError || error instanceof BoardMissingError) {
        if (local.boardId) await this.refreshBoard(local.boardId).catch(() => undefined);
        this.deliver(local, { type: 'error', message: error.message });
        return;
      }
      throw error;
    }
  }

  private async join(local: Local, msg: Extract<ClientWsMessage, { type: 'join_board' }>): Promise<void> {
    const board = await this.db.getBoard(msg.board_id);
    if (!board) {
      this.cache.delete(msg.board_id);
      throw new SyncError(`Board not found: ${msg.board_id}`);
    }
    this.cache.set(board.id, board);
    const previous = local.boardId;
    if (previous && previous !== board.id) {
      local.locks.clear();
      local.shown.clear();
      local.boardId = undefined;
      this.send({ k: 'bye', id: local.id });
      this.recompute(previous);
    }
    local.boardId = board.id;
    local.color = msg.color;
    local.name = this.uniqueName(board.id, msg.user_name, local.id);
    this.announce(local);
    this.deliver(local, this.syncFrame(local, board));
    this.recompute(board.id);
  }

  private lock(local: Local, board: StoredBoard, cardId: string): void {
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) throw new SyncError(`Card not found: ${cardId}`);
    const held = this.lockTable(board.id).get(cardId);
    if (held && held.peer.id !== local.id) {
      throw new SyncError(`"${card.title}" is already being edited by ${held.peer.name}`);
    }
    if (!local.locks.has(cardId)) local.locks.set(cardId, this.now());
    this.announce(local);
    this.recompute(board.id);
  }

  private unlock(local: Local, board: StoredBoard, cardId: string): void {
    const held = this.lockTable(board.id).get(cardId);
    if (held && held.peer.id !== local.id) {
      const title = board.cards.find((c) => c.id === cardId)?.title ?? 'this card';
      throw new SyncError(`Cannot unlock "${title}": ${held.peer.name} is editing it`);
    }
    if (local.locks.delete(cardId)) {
      this.announce(local);
      this.recompute(board.id);
    }
  }

  private auditEntry(result: OpResult, board: StoredBoard, actor: string, now: string): ActivityEntry | null {
    if (!result.audit) return null;
    // The feed prints this text as it is, so a column is named by its title at the time, not by its generated id.
    const named = result.audit.action === 'card.created' || result.audit.action === 'card.moved';
    const detail = named ? board.columns.find((c) => c.id === result.audit!.detail)?.title ?? result.audit.detail : result.audit.detail;
    return {
      id: `act-${this.newId()}`,
      board_id: board.id,
      card_id: result.audit.card_id,
      action: result.audit.action,
      actor_name: actor,
      card_title: result.audit.card_title,
      detail,
      created_at: now,
    };
  }

  /** Runs one card operation against the saved board. The save is refused if the board changed since this tab read it. */
  private async write(local: Local, shown: StoredBoard, op: CardOp): Promise<void> {
    const actor = local.name as string;
    let result: OpResult | undefined;
    let entry: ActivityEntry | null = null;
    const saved = await this.db.mutate(shown.id, shown.rev, (board) => {
      const now = this.iso();
      result = applyOp(this.withLocks(board), op, actor, now, this.newId, board.id);
      entry = this.auditEntry(result, board, actor, now);
      return {
        ...board,
        updated_at: now,
        cards: result.cards.map((c) => (c.locked_by ? { ...c, locked_by: null } : c)),
        activity: entry ? [entry, ...board.activity].slice(0, ACTIVITY_KEEP) : board.activity,
      };
    });
    this.cache.set(saved.id, saved);
    this.setUnbacked(true);

    if (op.type === 'delete') {
      for (const other of this.locals.values()) if (other.locks.delete(op.id)) this.announce(other);
    }
    this.send({ k: 'changed', board: saved.id, rev: saved.rev });
    const event = (result as OpResult).event;
    for (const other of this.localsOn(saved.id)) {
      this.deliver(other, event);
      if (entry) this.deliver(other, { type: 'activity', entry });
    }
    this.recompute(saved.id);
  }

  // ---------------------------------------------------- boards and columns

  private async afterBoardWrite(board: StoredBoard): Promise<void> {
    this.cache.set(board.id, board);
    this.setUnbacked(true);
    this.send({ k: 'changed', board: board.id, rev: board.rev });
    this.resyncLocals(board.id);
    this.emitBoards();
  }

  /** Runs a structure change on the board as this tab last saw it. A stale or invalid change leaves the board alone. */
  private async changeBoard(boardId: string, change: (board: StoredBoard) => StoredBoard): Promise<StoredBoard> {
    const shown = await this.load(boardId);
    if (!shown) throw new BoardMissingError();
    try {
      const saved = await this.db.mutate(boardId, shown.rev, (board) => ({ ...change(board), updated_at: this.iso() }));
      await this.afterBoardWrite(saved);
      return saved;
    } catch (error) {
      if (error instanceof StaleWriteError || error instanceof BoardMissingError) {
        await this.refreshBoard(boardId).catch(() => undefined);
        this.emitBoards();
      }
      throw error;
    }
  }

  readonly api: WorkspaceApi = {
    createBoard: (title, description) =>
      this.enqueue(async () => {
        const list = await this.db.listBoards();
        if (list.length >= WORKSPACE_LIMITS.boards) throw new SyncError(`A workspace can have at most ${WORKSPACE_LIMITS.boards} boards`);
        const board = newStoredBoard(this.newId(), title, description, this.iso());
        const [saved] = await this.db.add([board]);
        this.cache.set(saved.id, saved);
        this.setUnbacked(true);
        this.send({ k: 'boards' });
        this.emitBoards();
        return toBoard(saved);
      }),
    renameBoard: (id, title, description) =>
      this.enqueue(async () => {
        const name = boardTitle(title);
        const text = boardDescription(description);
        await this.changeBoard(id, (board) => ({ ...board, title: name, description: text }));
        this.send({ k: 'boards' });
      }),
    deleteBoard: (id) =>
      this.enqueue(async () => {
        const shown = await this.load(id);
        if (!shown) throw new BoardMissingError();
        try {
          await this.db.remove(id, shown.rev);
        } catch (error) {
          if (error instanceof StaleWriteError || error instanceof BoardMissingError) await this.refreshBoard(id).catch(() => undefined);
          throw error;
        }
        this.cache.delete(id);
        this.dropLocalsOf(id);
        this.setUnbacked(true);
        this.send({ k: 'boards' });
        this.emitBoards();
      }),
    addColumn: (boardId, title) =>
      this.enqueue(async () => {
        const id = `col-${this.newId().slice(0, 8)}`;
        await this.changeBoard(boardId, (board) => addColumn(board, id, title));
      }),
    renameColumn: (boardId, columnId, title) =>
      this.enqueue(async () => {
        await this.changeBoard(boardId, (board) => renameColumn(board, columnId, title));
      }),
    moveColumn: (boardId, columnId, delta) =>
      this.enqueue(async () => {
        await this.changeBoard(boardId, (board) => moveColumn(board, columnId, delta));
      }),
    deleteColumn: (boardId, columnId) =>
      this.enqueue(async () => {
        await this.changeBoard(boardId, (board) => deleteColumn(board, columnId));
      }),
  };

  // ------------------------------------------------------- import and export

  /**
   * Saves boards from a file. "add" keeps every existing board and gives an
   * imported board a new id when its id is taken. "replace" removes every
   * saved board first, in the same transaction.
   */
  importBoards(boards: readonly StoredBoard[], mode: 'add' | 'replace'): Promise<{ counts: WorkspaceCounts; boardIds: string[] }> {
    return this.enqueue(async () => {
      let incoming = boards.map((b) => structuredClone(b));
      if (mode === 'add') {
        const existing = await this.db.listBoards();
        if (existing.length + incoming.length > WORKSPACE_LIMITS.boards) {
          throw new SyncError(`A workspace can have at most ${WORKSPACE_LIMITS.boards} boards`);
        }
        const taken = new Set(existing.map((b) => b.id));
        incoming = incoming.map((board) => {
          if (!taken.has(board.id)) {
            taken.add(board.id);
            return board;
          }
          const id = this.newId();
          taken.add(id);
          return { ...board, id, cards: board.cards.map((c) => ({ ...c, board_id: id })) };
        });
        await this.db.add(incoming);
      } else {
        await this.db.replaceAll(incoming);
      }
      const boardIds = incoming.map((b) => b.id);
      this.requestPersistence();
      this.send({ k: 'boards' });
      await this.refreshAll();
      await this.refreshBackupFlag();
      return { counts: countWorkspace(incoming), boardIds };
    });
  }

  /** Records that every board was written to a file. */
  markBackedUp(): Promise<void> {
    return this.enqueue(async () => {
      await this.db.markBackedUp();
      this.setUnbacked(false);
      this.send({ k: 'meta' });
    });
  }

  /** Deletes everything saved, including data that could not be read. */
  clearAll(): Promise<void> {
    return this.enqueue(async () => {
      await this.db.clear();
      this.cache.clear();
      for (const board of new Set([...this.locals.values()].map((l) => l.boardId))) if (board) this.dropLocalsOf(board);
      this.setUnbacked(false);
      this.send({ k: 'boards' });
      this.emitBoards();
    });
  }

  // ---------------------------------------------------------------- services

  services(defaultName = 'You'): Services {
    return {
      isDemo: false,
      defaultName,
      loadBoards: () => this.listBoards(),
      connect: (handlers) => this.connect(handlers),
      workspace: this.api,
      onBoardsChanged: (listener) => this.onBoardsChanged(listener),
    };
  }
}
