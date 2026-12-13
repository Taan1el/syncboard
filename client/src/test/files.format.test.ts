import { describe, expect, it } from 'vitest';
import { FILE_FORMAT, MAX_ISSUES, detectFile, formatIssue, parseWorkspaceText, parseWorkspaceValue, serializeWorkspace } from '../local/boardFile';
import type { StoredBoard } from '../local/model';
import { importTrello, importTrelloText, summarizeTrello } from '../local/trello';
import { cardsToCsv } from '../local/csv';

const NOW = '2026-12-01T09:00:00.000Z';

function ids() {
  let n = 0;
  return () => `gen-${++n}`;
}

function sampleBoard(): StoredBoard {
  const card = (id: string, title: string, column: string, position: number, extra: Partial<StoredBoard['cards'][number]> = {}) => ({
    id, board_id: 'b1', title, content: '', column, position, version: 1, locked_by: null, updated_by: 'You', updated_at: NOW, labels: [], due: null, ...extra,
  });
  return {
    id: 'b1',
    title: 'Release',
    description: 'What is left',
    created_at: NOW,
    updated_at: NOW,
    rev: 9,
    columns: [{ id: 'todo', title: 'To do' }, { id: 'later', title: 'Later, maybe' }, { id: 'done', title: 'Done' }],
    cards: [
      card('c2', 'Second', 'todo', 1, { labels: ['b'] }),
      card('c1', 'First, with "quotes"', 'todo', 0, { content: 'Line one\nLine two', labels: ['a', 'b'], due: '2026-12-24' }),
      card('c3', '=SUM(A1)', 'done', 0, { due: '2026-01-02' }),
    ],
    activity: [],
  };
}

const shape = (board: StoredBoard) => ({
  id: board.id,
  title: board.title,
  description: board.description,
  columns: board.columns,
  cards: [...board.cards].sort((a, b) => a.id.localeCompare(b.id)).map((c) => ({ id: c.id, title: c.title, content: c.content, column: c.column, position: c.position, labels: c.labels, due: c.due })),
});

describe('board file', () => {
  it('reads back exactly what it wrote, for every board', () => {
    const second = { ...sampleBoard(), id: 'b2', title: 'Docs', cards: [], columns: [{ id: 'only', title: 'Only' }] };
    const text = serializeWorkspace([sampleBoard(), second], NOW);
    const parsed = parseWorkspaceText(text, NOW);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.boards.map(shape)).toEqual([shape(sampleBoard()), shape(second)]);
    // And once more, so a round trip is a fixed point.
    expect(serializeWorkspace(parsed.boards, NOW)).toBe(text);
  });

  it('writes a versioned file with columns in order and cards in column order', () => {
    const file = JSON.parse(serializeWorkspace([sampleBoard()], NOW));
    expect(file).toMatchObject({ format: FILE_FORMAT, version: 1, exported_at: NOW });
    expect(file.boards[0].cards.map((c: { id: string }) => c.id)).toEqual(['c1', 'c2', 'c3']);
  });

  const bad = (mutate: (file: Record<string, any>) => void) => {
    const file = JSON.parse(serializeWorkspace([sampleBoard()], NOW));
    mutate(file);
    const parsed = parseWorkspaceValue(file, NOW);
    return parsed.ok ? [] : parsed.issues.map(formatIssue);
  };

  it('names the path and what was expected for each problem', () => {
    expect(bad((f) => { f.boards[0].cards[1].due = 'tomorrow'; }))
      .toEqual(['boards[0].cards[1].due: expected a date written as YYYY-MM-DD or null, got "tomorrow"']);
    expect(bad((f) => { f.boards[0].cards[0].column = 'nowhere'; }))
      .toEqual(['boards[0].cards[0].column: expected one of this board\'s column ids (todo, later, done), got "nowhere"']);
    expect(bad((f) => { f.boards[0].cards[0].title = '   '; }))
      .toEqual(['boards[0].cards[0].title: expected text that is not empty']);
    expect(bad((f) => { f.boards[0].cards[0].title = 'x'.repeat(121); }))
      .toEqual(['boards[0].cards[0].title: expected at most 120 characters, got 121']);
    expect(bad((f) => { f.boards[0].cards[2].labels = ['ok', 4]; }))
      .toEqual(['boards[0].cards[2].labels[1]: expected text, got 4']);
    expect(bad((f) => { f.boards[0].columns[1].id = 'todo'; }))
      .toContain('boards[0].columns[1].id: expected an id used once, but "todo" appears twice');
    expect(bad((f) => { f.boards[0].cards[0].duedate = '2026-12-24'; }))
      .toEqual(['boards[0].cards[0].duedate: unexpected property (expected only id, title, description, column, labels, due, updated_at)']);
    expect(bad((f) => { f.boards[0].columns = []; })).toContain('boards[0].columns: expected at least one column');
    expect(bad((f) => { f.boards = []; })).toEqual(['boards: expected at least one board']);
    expect(bad((f) => { f.boards[0].cards[0].updated_at = 'yesterday'; })[0]).toMatch(/^boards\[0\]\.cards\[0\]\.updated_at: expected a timestamp/);
  });

  it('rejects another format, an unknown version and a newer one with a clear reason', () => {
    expect(bad((f) => { f.format = 'something.else'; })).toEqual([`format: expected "${FILE_FORMAT}", got "something.else"`]);
    expect(bad((f) => { f.version = 2; })).toEqual(['version: expected 1; this file was saved by a newer version of SyncBoard (version 2)']);
    expect(bad((f) => { f.version = '1'; })).toEqual(['version: expected 1, got "1"']);
  });

  it('rejects text that is not JSON, and values that are not an object', () => {
    const result = parseWorkspaceText('{ not json', NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]).toMatchObject({ path: 'file' });
    expect(parseWorkspaceValue([], NOW)).toMatchObject({ ok: false });
    expect(parseWorkspaceValue(null, NOW)).toMatchObject({ ok: false });
  });

  it('stops listing after twenty problems and says it did', () => {
    const file = JSON.parse(serializeWorkspace([sampleBoard()], NOW));
    file.boards[0].cards = Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, title: '', column: 'todo' }));
    const parsed = parseWorkspaceValue(file, NOW);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.issues).toHaveLength(MAX_ISSUES);
    expect(parsed.truncated).toBe(true);
  });

  it('tells a SyncBoard file from a Trello export', () => {
    expect(detectFile(serializeWorkspace([sampleBoard()], NOW))).toBe('syncboard');
    expect(detectFile(JSON.stringify({ name: 'x', lists: [], cards: [] }))).toBe('trello');
    expect(detectFile('[]')).toBe('unknown');
    expect(detectFile('nope')).toBe('unknown');
  });
});

describe('Trello import', () => {
  const fixture = {
    name: 'Sprint 12',
    desc: 'Synthetic board for tests',
    dateLastActivity: '2026-11-30T10:00:00.000Z',
    lists: [
      { id: 'l-done', name: 'Done', closed: false, pos: 3000 },
      { id: 'l-todo', name: 'To do', closed: false, pos: 1000 },
      { id: 'l-old', name: 'Old ideas', closed: true, pos: 500 },
      { id: 'l-doing', name: 'Doing', closed: false, pos: 2000 },
    ],
    cards: [
      { id: 'k3', name: 'Ship it', desc: '', idList: 'l-done', closed: false, due: null, pos: 1, labels: [] },
      { id: 'k2', name: 'Second to do', desc: 'Details', idList: 'l-todo', closed: false, due: '2026-12-20T12:00:00.000Z', pos: 2048, labels: [{ id: 'x', name: '', color: 'green' }, { name: 'Urgent', color: 'red' }] },
      { id: 'k1', name: 'First to do', desc: '', idList: 'l-todo', closed: false, due: null, pos: 1024, labels: [{ name: 'Urgent', color: 'red' }] },
      { id: 'k4', name: 'Dropped', desc: '', idList: 'l-doing', closed: true, pos: 1, labels: [] },
      { id: 'k5', name: 'Was in an archived list', desc: '', idList: 'l-old', closed: false, pos: 1, labels: [] },
      { id: 'k6', name: 'No such list', desc: '', idList: 'l-ghost', closed: false, pos: 1, labels: [] },
      { id: 'k7', name: '   ', desc: '', idList: 'l-doing', closed: false, pos: 2, labels: [] },
      { id: 'k8', name: 'Odd date', desc: '', idList: 'l-doing', closed: false, due: 'not a date', pos: 3, labels: [] },
      { id: 'k9', name: 'N'.repeat(130), desc: 'D'.repeat(2100), idList: 'l-doing', closed: false, pos: 4, labels: [] },
    ],
  };

  it('turns lists into columns in Trello order and keeps card order, labels and due dates', () => {
    const result = importTrello(fixture, NOW, ids());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { board } = result;
    expect(board.title).toBe('Sprint 12');
    expect(board.description).toBe('Synthetic board for tests');
    expect(board.columns.map((c) => c.title)).toEqual(['To do', 'Doing', 'Done']);
    const inColumn = (title: string) => {
      const column = board.columns.find((c) => c.title === title)!;
      return board.cards.filter((c) => c.column === column.id).sort((a, b) => a.position - b.position);
    };
    expect(inColumn('To do').map((c) => c.title)).toEqual(['First to do', 'Second to do']);
    expect(inColumn('To do')[1]).toMatchObject({ content: 'Details', due: '2026-12-20', labels: ['green', 'Urgent'] });
    expect(inColumn('To do')[0].labels).toEqual(['Urgent']);
    expect(inColumn('Doing').map((c) => c.title)).toEqual(['Odd date', 'N'.repeat(120)]);
    expect(inColumn('Doing')[0].due).toBeNull();
    expect(inColumn('Doing')[1].content).toHaveLength(2000);
    expect(inColumn('Done').map((c) => c.title)).toEqual(['Ship it']);
  });

  it('skips archived lists and closed cards and says how many of each', () => {
    const result = importTrello(fixture, NOW, ids());
    if (!result.ok) throw new Error('expected an import');
    expect(result.summary).toEqual({
      lists: { imported: 3, archived: 1 },
      cards: { imported: 5, closed: 1, inArchivedList: 1, withoutList: 1, withoutName: 1 },
      labelsShortened: 0,
      titlesShortened: 1,
      descriptionsShortened: 1,
      unreadableDueDates: 1,
    });
    expect(summarizeTrello(result.summary)).toEqual([
      '3 lists imported as columns',
      '5 cards imported',
      '1 archived list skipped',
      '1 archived card skipped',
      '1 card in an archived list skipped',
      '1 card without a list skipped',
      '1 card without a name skipped',
      '1 title shortened to fit',
      '1 description shortened to fit',
      '1 due date that could not be read',
    ]);
    expect(result.board.cards.some((c) => ['Dropped', 'Was in an archived list', 'No such list'].includes(c.title))).toBe(false);
  });

  it('produces a board that passes the same checks as a board file', () => {
    const result = importTrello(fixture, NOW, ids());
    if (!result.ok) throw new Error('expected an import');
    const text = serializeWorkspace([result.board], NOW);
    expect(parseWorkspaceText(text, NOW).ok).toBe(true);
  });

  it('refuses a file that is not a Trello export, and a board with nothing left to import', () => {
    expect(importTrello({ cards: [] }, NOW)).toMatchObject({ ok: false, issues: [{ path: 'lists' }] });
    expect(importTrello([], NOW)).toMatchObject({ ok: false });
    expect(importTrello({ lists: [{ id: 'a', name: 'A', closed: true }], cards: [] }, NOW)).toMatchObject({ ok: false, issues: [{ message: expect.stringContaining('at least one list that is not archived') }] });
    expect(importTrelloText('{', NOW)).toMatchObject({ ok: false });
  });
});

describe('CSV export', () => {
  it('writes a header and one quoted row per card in column order', () => {
    const csv = cardsToCsv(sampleBoard());
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('board,column,position,title,description,labels,due,updated_at');
    expect(lines[1]).toBe(`Release,"To do",1,"First, with ""quotes""","Line one\nLine two",a; b,2026-12-24,${NOW}`.replace('"To do"', 'To do'));
    expect(lines[2].startsWith('Release,To do,2,Second,')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('keeps a spreadsheet from running a card title as a formula', () => {
    const csv = cardsToCsv(sampleBoard());
    expect(csv).toContain(",'=SUM(A1),");
  });
});
