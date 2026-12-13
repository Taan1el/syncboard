import { LIMITS } from '../../../shared/types';
import type { CanvasCard } from '../../../shared/types';
import { isDueDate } from '../../../shared/validate';
import { formatCount } from '../lib/format';
import { describe } from './boardFile';
import type { FileIssue } from './boardFile';
import { WORKSPACE_LIMITS } from './model';
import type { StoredBoard } from './model';

export interface TrelloSummary {
  lists: { imported: number; archived: number };
  cards: { imported: number; closed: number; inArchivedList: number; withoutList: number; withoutName: number };
  /** Cards whose labels were cut to the first ten or whose label text was shortened. */
  labelsShortened: number;
  titlesShortened: number;
  descriptionsShortened: number;
  /** Cards with a due value that is not a date. They are imported without it. */
  unreadableDueDates: number;
}

export type TrelloResult =
  | { ok: true; board: StoredBoard; summary: TrelloSummary }
  | { ok: false; issues: FileIssue[] };

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const pos = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER);

/** Label text for a Trello label: its name, or its color when the name is empty. */
function labelText(label: unknown): string {
  if (!isObject(label)) return '';
  return str(label.name).trim() || str(label.color).trim();
}

/** The UTC calendar date of a Trello due timestamp, or null when it is not a date. */
function dueDate(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const direct = value.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}/.test(value) && isDueDate(direct)) return direct;
  return undefined;
}

/**
 * Turns a decoded Trello board export into a SyncBoard board. Lists become
 * columns, in the order Trello shows them. Archived lists, closed cards and
 * cards whose list was archived are skipped and counted.
 */
export function importTrello(value: unknown, now: string, makeId: () => string = () => globalThis.crypto.randomUUID()): TrelloResult {
  const issues: FileIssue[] = [];
  if (!isObject(value)) {
    return { ok: false, issues: [{ path: 'file', message: `expected a Trello board export (an object with lists and cards), got ${describe(value)}` }] };
  }
  if (!Array.isArray(value.lists)) issues.push({ path: 'lists', message: `expected a list of Trello lists, got ${describe(value.lists)}` });
  if (!Array.isArray(value.cards)) issues.push({ path: 'cards', message: `expected a list of Trello cards, got ${describe(value.cards)}` });
  if (issues.length > 0) return { ok: false, issues };

  const lists = (value.lists as unknown[]).filter(isObject);
  const cards = (value.cards as unknown[]).filter(isObject);
  const summary: TrelloSummary = {
    lists: { imported: 0, archived: 0 },
    cards: { imported: 0, closed: 0, inArchivedList: 0, withoutList: 0, withoutName: 0 },
    labelsShortened: 0,
    titlesShortened: 0,
    descriptionsShortened: 0,
    unreadableDueDates: 0,
  };

  const open = lists.filter((list) => list.closed !== true).sort((a, b) => pos(a.pos) - pos(b.pos));
  summary.lists.archived = lists.length - open.length;
  if (open.length === 0) {
    return { ok: false, issues: [{ path: 'lists', message: 'expected at least one list that is not archived, found none' }] };
  }
  if (open.length > WORKSPACE_LIMITS.columns) {
    return { ok: false, issues: [{ path: 'lists', message: `expected at most ${WORKSPACE_LIMITS.columns} lists that are not archived, got ${open.length}` }] };
  }

  const columns = open.map((list) => {
    const name = str(list.name).trim() || 'Untitled list';
    return { id: makeId(), title: name.slice(0, LIMITS.columnTitleMax), trello: str(list.id) };
  });
  summary.lists.imported = columns.length;
  const columnOf = new Map(columns.map((c) => [c.trello, c.id]));
  const archivedLists = new Set(lists.filter((l) => l.closed === true).map((l) => str(l.id)));

  const boardId = makeId();
  const stamp = typeof value.dateLastActivity === 'string' && !Number.isNaN(Date.parse(value.dateLastActivity)) ? value.dateLastActivity : now;
  const kept: CanvasCard[] = [];
  const ordered = cards.slice().sort((a, b) => pos(a.pos) - pos(b.pos));
  const counters = new Map<string, number>();

  for (const card of ordered) {
    if (card.closed === true) {
      summary.cards.closed += 1;
      continue;
    }
    const listId = str(card.idList);
    const column = columnOf.get(listId);
    if (!column) {
      if (archivedLists.has(listId)) summary.cards.inArchivedList += 1;
      else summary.cards.withoutList += 1;
      continue;
    }
    const name = str(card.name).trim();
    if (!name) {
      summary.cards.withoutName += 1;
      continue;
    }
    if (kept.length >= WORKSPACE_LIMITS.cardsPerBoard) {
      return { ok: false, issues: [{ path: 'cards', message: `expected at most ${WORKSPACE_LIMITS.cardsPerBoard} cards that are not archived, got more` }] };
    }
    if (name.length > LIMITS.titleMax) summary.titlesShortened += 1;
    const description = str(card.desc).trim();
    if (description.length > LIMITS.contentMax) summary.descriptionsShortened += 1;

    const labels: string[] = [];
    let shortened = false;
    const rawLabels = Array.isArray(card.labels) ? card.labels : [];
    for (const raw of rawLabels) {
      const text = labelText(raw);
      if (!text) continue;
      const label = text.slice(0, LIMITS.labelMax);
      if (label !== text) shortened = true;
      if (labels.includes(label)) continue;
      if (labels.length >= LIMITS.labelsMax) {
        shortened = true;
        continue;
      }
      labels.push(label);
    }
    if (shortened) summary.labelsShortened += 1;

    const due = dueDate(card.due);
    if (due === undefined) summary.unreadableDueDates += 1;

    const position = counters.get(column) ?? 0;
    counters.set(column, position + 1);
    summary.cards.imported += 1;
    kept.push({
      id: makeId(),
      board_id: boardId,
      title: name.slice(0, LIMITS.titleMax),
      content: description.slice(0, LIMITS.contentMax),
      column,
      position,
      version: 1,
      locked_by: null,
      updated_by: 'Trello import',
      updated_at: stamp,
      labels,
      due: due ?? null,
    });
  }

  const title = str(value.name).trim().slice(0, LIMITS.boardTitleMax) || 'Imported Trello board';
  const board: StoredBoard = {
    id: boardId,
    title,
    description: str(value.desc).trim().slice(0, LIMITS.boardDescriptionMax),
    created_at: now,
    updated_at: now,
    rev: 0,
    columns: columns.map(({ id, title: name }) => ({ id, title: name })),
    cards: kept,
    activity: [],
  };
  return { ok: true, board, summary };
}

export function importTrelloText(content: string, now: string, makeId?: () => string): TrelloResult {
  try {
    return importTrello(JSON.parse(content), now, makeId);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unreadable';
    return { ok: false, issues: [{ path: 'file', message: `expected JSON, but it could not be read (${reason})` }] };
  }
}

/** One line per fact, in the order a person reads them, for the confirmation and the result message. */
export function summarizeTrello(summary: TrelloSummary): string[] {
  const lines = [
    `${formatCount(summary.lists.imported, 'list')} imported as columns`,
    `${formatCount(summary.cards.imported, 'card')} imported`,
  ];
  const notes: Array<[number, string, string]> = [
    [summary.lists.archived, 'archived list skipped', 'archived lists skipped'],
    [summary.cards.closed, 'archived card skipped', 'archived cards skipped'],
    [summary.cards.inArchivedList, 'card in an archived list skipped', 'cards in archived lists skipped'],
    [summary.cards.withoutList, 'card without a list skipped', 'cards without a list skipped'],
    [summary.cards.withoutName, 'card without a name skipped', 'cards without a name skipped'],
    [summary.titlesShortened, 'title shortened to fit', 'titles shortened to fit'],
    [summary.descriptionsShortened, 'description shortened to fit', 'descriptions shortened to fit'],
    [summary.labelsShortened, 'card with labels shortened or dropped to fit', 'cards with labels shortened or dropped to fit'],
    [summary.unreadableDueDates, 'due date that could not be read', 'due dates that could not be read'],
  ];
  for (const [count, one, many] of notes) if (count > 0) lines.push(`${count} ${count === 1 ? one : many}`);
  return lines;
}
