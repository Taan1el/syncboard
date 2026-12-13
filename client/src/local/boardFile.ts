import { LIMITS } from '../../../shared/types';
import type { ActivityAction, ActivityEntry, BoardColumn, CanvasCard } from '../../../shared/types';
import { isDueDate } from '../../../shared/validate';
import { cardsInColumn } from '../../../shared/board';
import { WORKSPACE_LIMITS } from './model';
import type { StoredBoard } from './model';

export const FILE_FORMAT = 'syncboard.workspace';
export const FILE_VERSION = 1;
/** Problems listed for one file. A file with more is cut off so the list stays readable. */
export const MAX_ISSUES = 20;

export interface FileIssue {
  path: string;
  message: string;
}

export type ParsedFile =
  | { ok: true; boards: StoredBoard[] }
  | { ok: false; issues: FileIssue[]; truncated: boolean };

export function formatIssue(issue: FileIssue): string {
  return `${issue.path}: ${issue.message}`;
}

/** What a value is, in words, for a message that says what was expected. */
export function describe(value: unknown): string {
  if (value === undefined) return 'nothing';
  if (value === null) return 'null';
  if (typeof value === 'string') return `"${value.length > 40 ? `${value.slice(0, 40)}...` : value}"`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return Array.isArray(value) ? 'a list' : 'an object';
}

class Collector {
  readonly issues: FileIssue[] = [];
  truncated = false;
  add(path: string, message: string): void {
    if (this.issues.length >= MAX_ISSUES) {
      this.truncated = true;
      return;
    }
    this.issues.push({ path, message });
  }
}

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function object(c: Collector, value: unknown, path: string, allowed: readonly string[]): Obj | null {
  if (!isObject(value)) {
    c.add(path, `expected an object, got ${describe(value)}`);
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) c.add(`${path}.${key}`, `unexpected property (expected only ${allowed.join(', ')})`);
  }
  return value;
}

function text(c: Collector, obj: Obj, key: string, path: string, max: number, required: boolean): string {
  const value = obj[key];
  const at = `${path}.${key}`;
  if (value === undefined) {
    if (required) c.add(at, 'required, but missing');
    return '';
  }
  if (typeof value !== 'string') {
    c.add(at, `expected text, got ${describe(value)}`);
    return '';
  }
  const trimmed = value.trim();
  if (required && trimmed.length === 0) c.add(at, 'expected text that is not empty');
  if (trimmed.length > max) c.add(at, `expected at most ${max} characters, got ${trimmed.length}`);
  return trimmed;
}

function stamp(c: Collector, obj: Obj, key: string, path: string, fallback: string): string {
  const value = obj[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    c.add(`${path}.${key}`, `expected a timestamp such as 2026-12-01T09:00:00Z, got ${describe(value)}`);
    return fallback;
  }
  return value;
}

function array(c: Collector, value: unknown, path: string, max: number): unknown[] | null {
  if (!Array.isArray(value)) {
    c.add(path, `expected a list, got ${describe(value)}`);
    return null;
  }
  if (value.length > max) {
    c.add(path, `expected at most ${max} entries, got ${value.length}`);
    return null;
  }
  return value;
}

function labels(c: Collector, value: unknown, path: string): string[] {
  if (value === undefined) return [];
  const list = array(c, value, path, LIMITS.labelsMax);
  if (!list) return [];
  const out: string[] = [];
  list.forEach((entry, i) => {
    if (typeof entry !== 'string') {
      c.add(`${path}[${i}]`, `expected text, got ${describe(entry)}`);
      return;
    }
    const label = entry.trim();
    if (label.length > LIMITS.labelMax) c.add(`${path}[${i}]`, `expected at most ${LIMITS.labelMax} characters, got ${label.length}`);
    else if (label && !out.includes(label)) out.push(label);
  });
  return out;
}

function due(c: Collector, value: unknown, path: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !isDueDate(value)) {
    c.add(path, `expected a date written as YYYY-MM-DD or null, got ${describe(value)}`);
    return null;
  }
  return value;
}

const COLUMN_KEYS = ['id', 'title'];
const CARD_KEYS = ['id', 'title', 'description', 'column', 'labels', 'due', 'updated_at'];
const BOARD_KEYS = ['id', 'title', 'description', 'created_at', 'updated_at', 'columns', 'cards'];
const TOP_KEYS = ['format', 'version', 'exported_at', 'boards'];

function idOf(c: Collector, obj: Obj, path: string, required: boolean, seen: Set<string>, makeId: () => string): string {
  const value = obj.id;
  if (value === undefined && !required) return makeId();
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMITS.idMax) {
    c.add(`${path}.id`, `expected text of 1 to ${LIMITS.idMax} characters, got ${describe(value)}`);
    return makeId();
  }
  if (seen.has(value)) c.add(`${path}.id`, `expected an id used once, but ${describe(value)} appears twice`);
  seen.add(value);
  return value;
}

function parseBoard(c: Collector, value: unknown, path: string, boardIds: Set<string>, now: string, makeId: () => string): StoredBoard | null {
  const obj = object(c, value, path, BOARD_KEYS);
  if (!obj) return null;
  const id = idOf(c, obj, path, false, boardIds, makeId);
  const title = text(c, obj, 'title', path, LIMITS.boardTitleMax, true);
  const description = text(c, obj, 'description', path, LIMITS.boardDescriptionMax, false);
  const created = stamp(c, obj, 'created_at', path, now);
  const updated = stamp(c, obj, 'updated_at', path, created);

  const columns: BoardColumn[] = [];
  const columnIds = new Set<string>();
  const rawColumns = array(c, obj.columns, `${path}.columns`, WORKSPACE_LIMITS.columns);
  if (rawColumns && rawColumns.length === 0) c.add(`${path}.columns`, 'expected at least one column');
  rawColumns?.forEach((raw, i) => {
    const at = `${path}.columns[${i}]`;
    const col = object(c, raw, at, COLUMN_KEYS);
    if (!col) return;
    const colId = idOf(c, col, at, true, columnIds, makeId);
    columns.push({ id: colId, title: text(c, col, 'title', at, LIMITS.columnTitleMax, true) });
  });

  const cards: CanvasCard[] = [];
  const cardIds = new Set<string>();
  const rawCards = array(c, obj.cards, `${path}.cards`, WORKSPACE_LIMITS.cardsPerBoard);
  rawCards?.forEach((raw, i) => {
    const at = `${path}.cards[${i}]`;
    const card = object(c, raw, at, CARD_KEYS);
    if (!card) return;
    const cardId = idOf(c, card, at, true, cardIds, makeId);
    const column = card.column;
    if (typeof column !== 'string' || !columnIds.has(column)) {
      c.add(`${at}.column`, `expected one of this board's column ids (${[...columnIds].join(', ') || 'none'}), got ${describe(column)}`);
    }
    cards.push({
      id: cardId,
      board_id: id,
      title: text(c, card, 'title', at, LIMITS.titleMax, true),
      content: text(c, card, 'description', at, LIMITS.contentMax, false),
      column: typeof column === 'string' ? column : '',
      position: 0,
      version: 1,
      locked_by: null,
      updated_by: 'Import',
      updated_at: stamp(c, card, 'updated_at', at, updated),
      labels: labels(c, card.labels, `${at}.labels`),
      due: due(c, card.due, `${at}.due`),
    });
  });

  const positions = new Map<string, number>();
  for (const card of cards) {
    const next = positions.get(card.column) ?? 0;
    card.position = next;
    positions.set(card.column, next + 1);
  }

  return { id, title, description, created_at: created, updated_at: updated, rev: 0, columns, cards, activity: [] };
}

/** Checks a decoded file completely. Nothing is returned for use unless every part is valid. */
export function parseWorkspaceValue(value: unknown, now: string, makeId: () => string = () => globalThis.crypto.randomUUID()): ParsedFile {
  const c = new Collector();
  const top = object(c, value, 'file', TOP_KEYS);
  const boards: StoredBoard[] = [];
  if (top) {
    if (top.format !== FILE_FORMAT) c.add('format', `expected "${FILE_FORMAT}", got ${describe(top.format)}`);
    else if (top.version !== FILE_VERSION) {
      const newer = typeof top.version === 'number' && top.version > FILE_VERSION;
      c.add('version', newer
        ? `expected ${FILE_VERSION}; this file was saved by a newer version of SyncBoard (version ${top.version})`
        : `expected ${FILE_VERSION}, got ${describe(top.version)}`);
    }
    if (top.exported_at !== undefined && (typeof top.exported_at !== 'string' || Number.isNaN(Date.parse(top.exported_at)))) {
      c.add('exported_at', `expected a timestamp such as 2026-12-01T09:00:00Z, got ${describe(top.exported_at)}`);
    }
    const raw = array(c, top.boards, 'boards', WORKSPACE_LIMITS.boards);
    if (raw && raw.length === 0) c.add('boards', 'expected at least one board');
    const ids = new Set<string>();
    raw?.forEach((entry, i) => {
      const board = parseBoard(c, entry, `boards[${i}]`, ids, now, makeId);
      if (board) boards.push(board);
    });
  }
  if (c.issues.length > 0) return { ok: false, issues: c.issues, truncated: c.truncated };
  return { ok: true, boards };
}

export function parseWorkspaceText(content: string, now: string, makeId?: () => string): ParsedFile {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unreadable';
    return { ok: false, issues: [{ path: 'file', message: `expected JSON, but it could not be read (${reason})` }], truncated: false };
  }
  return parseWorkspaceValue(value, now, makeId);
}

export type FileKind = 'syncboard' | 'trello' | 'unknown';

/** Tells a SyncBoard file from a Trello export without validating either. */
export function detectFile(content: string): FileKind {
  try {
    const value: unknown = JSON.parse(content);
    if (!isObject(value)) return 'unknown';
    if ('format' in value || 'boards' in value) return 'syncboard';
    if (Array.isArray(value.lists) && Array.isArray(value.cards)) return 'trello';
  } catch {
    return 'unknown';
  }
  return 'unknown';
}

/** The file for a list of boards: columns in order and cards in column order, so reading it back gives the same board. */
export function serializeWorkspace(boards: readonly StoredBoard[], exportedAt: string): string {
  const file = {
    format: FILE_FORMAT,
    version: FILE_VERSION,
    exported_at: exportedAt,
    boards: boards.map((board) => ({
      id: board.id,
      title: board.title,
      description: board.description,
      created_at: board.created_at,
      updated_at: board.updated_at,
      columns: board.columns.map((c) => ({ id: c.id, title: c.title })),
      cards: board.columns.flatMap((col) =>
        cardsInColumn(board.cards, col.id).map((card) => ({
          id: card.id,
          title: card.title,
          description: card.content,
          column: card.column,
          labels: card.labels ?? [],
          due: card.due ?? null,
          updated_at: card.updated_at,
        }))
      ),
    })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

const ACTIONS: ActivityAction[] = ['card.created', 'card.moved', 'card.updated', 'card.deleted'];

function readActivity(value: unknown, path: string, boardId: string): ActivityEntry[] {
  if (!Array.isArray(value)) throw new Error(`${path}: expected a list, got ${describe(value)}`);
  return value.map((raw, i) => {
    const at = `${path}[${i}]`;
    if (!isObject(raw)) throw new Error(`${at}: expected an object, got ${describe(raw)}`);
    for (const key of ['id', 'actor_name', 'card_title', 'detail', 'created_at']) {
      if (typeof raw[key] !== 'string') throw new Error(`${at}.${key}: expected text, got ${describe(raw[key])}`);
    }
    if (!ACTIONS.includes(raw.action as ActivityAction)) throw new Error(`${at}.action: expected one of ${ACTIONS.join(', ')}, got ${describe(raw.action)}`);
    if (raw.card_id !== null && typeof raw.card_id !== 'string') throw new Error(`${at}.card_id: expected text or null, got ${describe(raw.card_id)}`);
    return { ...(raw as unknown as ActivityEntry), board_id: boardId };
  });
}

/**
 * Checks a board read back from browser storage. A record that does not
 * match is reported with its path instead of being used, so a damaged save
 * can never reach the board.
 */
export function readStoredBoard(value: unknown): StoredBoard {
  if (!isObject(value)) throw new Error(`board: expected an object, got ${describe(value)}`);
  const id = value.id;
  if (typeof id !== 'string' || id.length === 0) throw new Error(`board.id: expected text, got ${describe(id)}`);
  const at = `board ${id}`;
  if (typeof value.rev !== 'number' || !Number.isInteger(value.rev) || value.rev < 0) {
    throw new Error(`${at}.rev: expected a whole number, got ${describe(value.rev)}`);
  }
  const asFile = {
    format: FILE_FORMAT,
    version: FILE_VERSION,
    boards: [{
      id,
      title: value.title,
      description: value.description,
      created_at: value.created_at,
      updated_at: value.updated_at,
      columns: value.columns,
      cards: Array.isArray(value.cards)
        ? value.cards.map((card) => (isObject(card)
          ? { id: card.id, title: card.title, description: card.content, column: card.column, labels: card.labels, due: card.due, updated_at: card.updated_at }
          : card))
        : value.cards,
    }],
  };
  const parsed = parseWorkspaceValue(asFile, new Date(0).toISOString());
  if (!parsed.ok) {
    const first = parsed.issues[0];
    throw new Error(`${at}: ${formatIssue({ path: first.path.replace(/^boards\[0\]\.?/, ''), message: first.message })}`);
  }
  const board = parsed.boards[0];
  const raw = value.cards as Array<Obj>;
  // Keep each card's own history fields, which the file format leaves out.
  board.cards = board.cards.map((card, i) => ({
    ...card,
    position: typeof raw[i].position === 'number' ? (raw[i].position as number) : card.position,
    version: typeof raw[i].version === 'number' ? (raw[i].version as number) : 1,
    updated_by: typeof raw[i].updated_by === 'string' ? (raw[i].updated_by as string) : 'Import',
    locked_by: null,
  }));
  board.rev = value.rev;
  board.activity = readActivity(value.activity ?? [], `${at}.activity`, id);
  return board;
}
