import { COLUMNS, LIMITS } from '../../../shared/types';
import type { ActivityEntry, Board, BoardColumn, CanvasCard } from '../../../shared/types';
import { SyncError } from '../../../shared/validate';
import { cardsInColumn } from '../../../shared/board';

/** Activity entries kept per board. */
export const ACTIVITY_KEEP = 30;

export const WORKSPACE_LIMITS = {
  boards: 50,
  columns: 20,
  cardsPerBoard: 2000,
  fileBytes: 5 * 1024 * 1024,
} as const;

/**
 * One board as it is saved in the browser. A board is the unit of every
 * write: its columns, cards and recent activity are saved together in one
 * IndexedDB transaction, so a reader never sees half of a change.
 */
export interface StoredBoard {
  id: string;
  title: string;
  description: string;
  created_at: string;
  updated_at: string;
  /** Position in the workspace's write sequence at the last write. Never reused, so an older value always means a stale tab. */
  rev: number;
  columns: BoardColumn[];
  /** Cards of every column. `locked_by` is always null here: locks live in the open tabs, not in storage. */
  cards: CanvasCard[];
  /** Newest first. */
  activity: ActivityEntry[];
}

export interface WorkspaceCounts {
  boards: number;
  columns: number;
  cards: number;
}

export function defaultColumns(): BoardColumn[] {
  return COLUMNS.map((c) => ({ id: c.id, title: c.title }));
}

export function countWorkspace(boards: readonly Pick<StoredBoard, 'columns' | 'cards'>[]): WorkspaceCounts {
  return {
    boards: boards.length,
    columns: boards.reduce((n, b) => n + b.columns.length, 0),
    cards: boards.reduce((n, b) => n + b.cards.length, 0),
  };
}

export function toBoard(stored: StoredBoard): Board {
  return {
    id: stored.id,
    title: stored.title,
    description: stored.description,
    created_at: stored.created_at,
    updated_at: stored.updated_at,
    columns: stored.columns.map((c) => ({ ...c })),
  };
}

export function newStoredBoard(id: string, title: string, description: string, now: string): StoredBoard {
  return {
    id,
    title: boardTitle(title),
    description: boardDescription(description),
    created_at: now,
    updated_at: now,
    rev: 0,
    columns: defaultColumns(),
    cards: [],
    activity: [],
  };
}

function plain(value: unknown, field: string, max: number, required: boolean): string {
  if (typeof value !== 'string') throw new SyncError(`${field} must be text`);
  const trimmed = value.trim();
  if (required && trimmed.length === 0) throw new SyncError(`${field} is required`);
  if (trimmed.length > max) throw new SyncError(`${field} must be at most ${max} characters`);
  return trimmed;
}

export function boardTitle(value: unknown): string {
  return plain(value, 'The board name', LIMITS.boardTitleMax, true);
}

export function boardDescription(value: unknown): string {
  return plain(value ?? '', 'The board description', LIMITS.boardDescriptionMax, false);
}

export function columnTitle(value: unknown): string {
  return plain(value, 'The column name', LIMITS.columnTitleMax, true);
}

function assertFreeTitle(columns: readonly BoardColumn[], title: string, exceptId?: string): void {
  const taken = columns.some((c) => c.id !== exceptId && c.title.toLowerCase() === title.toLowerCase());
  if (taken) throw new SyncError(`A column named "${title}" already exists`);
}

export function addColumn(board: StoredBoard, id: string, title: string): StoredBoard {
  const name = columnTitle(title);
  if (board.columns.length >= WORKSPACE_LIMITS.columns) {
    throw new SyncError(`A board can have at most ${WORKSPACE_LIMITS.columns} columns`);
  }
  assertFreeTitle(board.columns, name);
  return { ...board, columns: [...board.columns, { id, title: name }] };
}

function indexOfColumn(board: StoredBoard, id: string): number {
  const at = board.columns.findIndex((c) => c.id === id);
  if (at < 0) throw new SyncError('That column no longer exists');
  return at;
}

export function renameColumn(board: StoredBoard, id: string, title: string): StoredBoard {
  const at = indexOfColumn(board, id);
  const name = columnTitle(title);
  assertFreeTitle(board.columns, name, id);
  return { ...board, columns: board.columns.map((c, i) => (i === at ? { ...c, title: name } : c)) };
}

/** Moves a column one place to the left (-1) or right (1). At an edge the board is returned unchanged. */
export function moveColumn(board: StoredBoard, id: string, delta: -1 | 1): StoredBoard {
  const at = indexOfColumn(board, id);
  const to = at + delta;
  if (to < 0 || to >= board.columns.length) return board;
  const columns = board.columns.slice();
  [columns[at], columns[to]] = [columns[to], columns[at]];
  return { ...board, columns };
}

/** Removes a column and the cards in it. A board always keeps at least one column. */
export function deleteColumn(board: StoredBoard, id: string): StoredBoard {
  indexOfColumn(board, id);
  if (board.columns.length <= 1) throw new SyncError('A board needs at least one column');
  return {
    ...board,
    columns: board.columns.filter((c) => c.id !== id),
    cards: board.cards.filter((c) => c.column !== id),
  };
}

/** Cards of a board in display order: column order first, then position. */
export function orderedCards(board: Pick<StoredBoard, 'columns' | 'cards'>): CanvasCard[] {
  return board.columns.flatMap((col) => cardsInColumn(board.cards, col.id));
}

/** Today as YYYY-MM-DD in the local time zone, which is how due dates are compared. */
export function localToday(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

export function isOverdue(due: string | null | undefined, today: string = localToday()): boolean {
  return Boolean(due) && (due as string) < today;
}
