import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { LocalApp } from '../Root';
import { createDemoServices } from '../services/demo';
import { WorkspaceDb } from '../local/db';
import type { LocalWorkspace } from '../local/engine';
import { serializeWorkspace } from '../local/boardFile';
import { newStoredBoard } from '../local/model';
import { check } from './axe';
import { createBus, freshFactory, openTab } from './helpers/tabs';

const downloads = vi.hoisted(() => [] as Array<{ name: string; content: string; type: string }>);
vi.mock('../local/files', () => ({
  downloadFile: (name: string, content: string, type: string) => {
    downloads.push({ name, content: String(content), type });
  },
  REVOKE_DELAY_MS: 10_000,
}));

const open: LocalWorkspace[] = [];
type User = ReturnType<typeof userEvent.setup>;

function tab(factory = freshFactory(), bus = createBus()) {
  const workspace = openTab(factory, bus.factory);
  open.push(workspace);
  return { workspace, factory, bus };
}

function mount(workspace: LocalWorkspace) {
  const user = userEvent.setup();
  const view = render(<App services={workspace.services('You')} local={{ mode: 'workspace', onMode: vi.fn(), workspace }} />);
  return { user, ...view };
}

async function createBoard(user: User, name = 'Launch plan', scope: HTMLElement = document.body) {
  await user.click(await within(scope).findByRole('button', { name: 'New board' }));
  const dialog = within(screen.getByRole('dialog', { name: 'New board' }));
  await user.type(dialog.getByLabelText('Board name'), name);
  await user.click(dialog.getByRole('button', { name: 'Create board' }));
  await screen.findByRole('heading', { name });
}

async function addCard(user: User, columnName: string, title: string, extra: { labels?: string; due?: string } = {}) {
  await user.click(screen.getByRole('button', { name: `Add card to ${columnName}` }));
  const dialog = within(screen.getByRole('dialog', { name: 'New card' }));
  await user.type(dialog.getByLabelText('Title'), title);
  if (extra.labels) await user.type(dialog.getByLabelText('Labels'), extra.labels);
  if (extra.due) await user.type(dialog.getByLabelText('Due date'), extra.due);
  await user.click(dialog.getByRole('button', { name: 'Add card' }));
  await within(screen.getByRole('region', { name: columnName })).findByText(title);
}

const column = (name: string) => within(screen.getByRole('region', { name }));

beforeEach(() => {
  window.localStorage.clear();
  downloads.length = 0;
});

afterEach(() => {
  cleanup();
  while (open.length) open.pop()?.dispose();
});

describe('your workspace', () => {
  it('starts empty, says plainly what it is, and creates a board with the four default columns', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    expect(await screen.findByRole('heading', { name: 'Your workspace has no boards yet' })).toBeInTheDocument();
    expect(screen.getByText(/Your boards stay in this browser: nothing is uploaded\./)).toBeInTheDocument();
    expect(screen.getByText(/working with other people needs the server version/)).toBeInTheDocument();

    await createBoard(user);
    for (const name of ['Backlog', 'In progress', 'In review', 'Done']) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('combobox', { name: 'Board' })).toHaveDisplayValue('Launch plan');
  });

  it('saves cards with labels and a due date, flags a date in the past, and keeps them after a reload', async () => {
    const { workspace, factory, bus } = tab();
    const { user, unmount } = mount(workspace);
    await createBoard(user);
    await addCard(user, 'Backlog', 'Write the notes', { labels: 'docs, urgent, docs', due: '2020-01-15' });

    const item = (await column('Backlog').findByText('Write the notes')).closest('li') as HTMLElement;
    expect(within(item).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['docs', 'urgent']);
    expect(item).toHaveTextContent('Due 2020-01-15, overdue');

    unmount();
    workspace.dispose();
    const reopened = openTab(factory, bus.factory);
    open.push(reopened);
    mount(reopened);
    expect(await screen.findByText('Write the notes')).toBeInTheDocument();
    expect(screen.getByText('docs')).toBeInTheDocument();
  });

  it('edits a card and clears its label and due date', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user);
    await addCard(user, 'Backlog', 'Plan', { labels: 'one', due: '2099-05-01' });
    await user.click(await screen.findByRole('button', { name: 'Plan' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Edit card' }));
    expect(dialog.getByLabelText('Labels')).toHaveValue('one');
    expect(dialog.getByLabelText('Due date')).toHaveValue('2099-05-01');
    await user.clear(dialog.getByLabelText('Labels'));
    await user.clear(dialog.getByLabelText('Due date'));
    await user.click(dialog.getByRole('button', { name: 'Save card' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('one')).not.toBeInTheDocument());
    expect(screen.queryByText(/Due 2099/)).not.toBeInTheDocument();
  });

  it('renames a board and deletes it only after a confirmation that counts its cards', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user, 'Old name');
    await addCard(user, 'Done', 'Finished');

    await user.click(screen.getByRole('button', { name: 'Rename board' }));
    const rename = within(screen.getByRole('dialog', { name: 'Rename board' }));
    await user.clear(rename.getByLabelText('Board name'));
    await user.type(rename.getByLabelText('Board name'), 'New name');
    await user.click(rename.getByRole('button', { name: 'Save board' }));
    await screen.findByRole('heading', { name: 'New name' });

    await user.click(screen.getByRole('button', { name: 'Rename board' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete board' }));
    const confirm = within(screen.getByRole('dialog', { name: 'Delete board' }));
    expect(confirm.getByText('This deletes "New name" and its 1 card from this browser. It cannot be undone.')).toBeInTheDocument();
    expect(confirm.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(confirm.getByRole('button', { name: 'Delete board' }));
    await screen.findByRole('heading', { name: 'Your workspace has no boards yet' });
  });

  it('adds, renames, moves and deletes a column, and says how many cards a delete takes with it', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user);

    await user.click(screen.getByRole('button', { name: 'Add column' }));
    let dialog = within(screen.getByRole('dialog', { name: 'New column' }));
    await user.type(dialog.getByLabelText('Column name'), 'Blocked');
    await user.click(dialog.getByRole('button', { name: 'Add column' }));
    await screen.findByRole('region', { name: 'Blocked' });
    await addCard(user, 'Blocked', 'Waiting on legal');

    await user.click(screen.getByRole('button', { name: 'Edit column Blocked' }));
    dialog = within(screen.getByRole('dialog', { name: 'Edit column' }));
    await user.clear(dialog.getByLabelText('Column name'));
    await user.type(dialog.getByLabelText('Column name'), 'On hold');
    await user.click(dialog.getByRole('button', { name: 'Save column' }));
    await screen.findByRole('region', { name: 'On hold' });

    await user.click(screen.getByRole('button', { name: 'Edit column On hold' }));
    dialog = within(screen.getByRole('dialog', { name: 'Edit column' }));
    await user.click(dialog.getByRole('button', { name: 'Move left' }));
    await waitFor(() => {
      const names = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
      expect(names).toEqual(['Backlog', 'In progress', 'In review', 'On hold', 'Done']);
    });
    await user.click(dialog.getByRole('button', { name: 'Delete column' }));
    expect(dialog.getByText('Deleting "On hold" also deletes its 1 card. This cannot be undone.')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Delete column and 1 card' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'On hold' })).not.toBeInTheDocument());
    expect(screen.queryByText('Waiting on legal')).not.toBeInTheDocument();
  });

  it('shows the reason when a column change is refused', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user);
    await user.click(screen.getByRole('button', { name: 'Add column' }));
    const dialog = within(screen.getByRole('dialog', { name: 'New column' }));
    await user.type(dialog.getByLabelText('Column name'), 'done');
    await user.click(dialog.getByRole('button', { name: 'Add column' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('A column named "done" already exists');
    expect(screen.getByRole('dialog', { name: 'New column' })).toBeInTheDocument();
  });

  it('lists what is wrong with a column name, takes focus, and links to the field', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user);
    await user.click(screen.getByRole('button', { name: 'Add column' }));
    const dialog = within(screen.getByRole('dialog', { name: 'New column' }));
    await user.click(dialog.getByRole('button', { name: 'Add column' }));
    const summary = dialog.getByRole('alert');
    expect(summary).toHaveFocus();
    const message = 'Column name is empty. Type a name for the column, up to 60 characters.';
    expect(dialog.getByLabelText('Column name')).toHaveAccessibleDescription(`Error: ${message}`);
    await user.click(within(summary).getByRole('link', { name: message }));
    expect(dialog.getByLabelText('Column name')).toHaveFocus();
  });

  it('keeps the board dialog open with the typed description when the name is empty', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    expect(await screen.findByRole('heading', { name: 'Your workspace has no boards yet' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New board' }));
    const dialog = within(screen.getByRole('dialog', { name: 'New board' }));
    await user.type(dialog.getByLabelText('Description'), 'Q1 goals');
    await user.click(dialog.getByRole('button', { name: 'Create board' }));
    const summary = dialog.getByRole('alert');
    expect(summary).toHaveFocus();
    expect(summary).toHaveTextContent('Board name is empty. Type a name for the board, up to 80 characters.');
    expect(dialog.getByLabelText('Board name')).toHaveAttribute('aria-invalid', 'true');
    expect(dialog.getByLabelText('Description')).toHaveValue('Q1 goals');
  });

  it("moves a card with the arrow keys within a column and across the board's columns", async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user);
    await addCard(user, 'Backlog', 'First');
    await addCard(user, 'Backlog', 'Second');

    screen.getByRole('button', { name: /Move "First"/ }).focus();
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByText('Moved "First" to Backlog, position 2.')).toBeInTheDocument();
    await waitFor(() => {
      const titles = within(screen.getByRole('region', { name: 'Backlog' }))
        .getAllByRole('button')
        .filter((b) => b.className === 'row-title')
        .map((b) => b.textContent);
      expect(titles).toEqual(['Second', 'First']);
    });

    screen.getByRole('button', { name: /Move "First"/ }).focus();
    await user.keyboard('{ArrowRight}');
    await column('In progress').findByText('First');
    await user.keyboard('{ArrowRight}{ArrowRight}');
    await column('Done').findByText('First');
    expect(screen.getByText('Moved "First" to Done, position 1.')).toBeInTheDocument();
    await user.keyboard('{ArrowRight}');
    expect(column('Done').getByText('First')).toBeInTheDocument();
  });
});

describe('two tabs of this browser', () => {
  it('shows a new card, a lock and a rename in the other tab', async () => {
    const { workspace: a, factory, bus } = tab();
    const b = openTab(factory, bus.factory);
    open.push(b);
    const first = mount(a);
    const second = render(<App services={b.services('You')} local={{ mode: 'workspace', onMode: vi.fn(), workspace: b }} />);
    const inB = within(second.container);

    await createBoard(first.user, 'Shared board', first.container);
    expect(await inB.findByRole('heading', { name: 'Shared board' })).toBeInTheDocument();
    expect(await inB.findByText('2 tabs here')).toBeInTheDocument();
    expect(inB.getByText('You 2 (this tab)')).toBeInTheDocument();

    await first.user.click(screen.getAllByRole('button', { name: 'Add card to Backlog' })[0]);
    await first.user.type(within(screen.getByRole('dialog')).getByLabelText('Title'), 'Made in the first tab');
    await first.user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add card' }));
    expect(await inB.findByText('Made in the first tab')).toBeInTheDocument();

    await first.user.click(screen.getAllByRole('button', { name: 'Made in the first tab' })[0]);
    expect(await inB.findByText('You is editing')).toBeInTheDocument();
    expect(inB.getByRole('button', { name: 'Made in the first tab' })).toBeDisabled();
    await first.user.click(within(screen.getByRole('dialog', { name: 'Edit card' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(inB.queryByText('You is editing')).not.toBeInTheDocument());
    expect(inB.getByRole('button', { name: 'Made in the first tab' })).toBeEnabled();

    await first.user.click(screen.getAllByRole('button', { name: 'Rename board' })[0]);
    const rename = within(screen.getByRole('dialog', { name: 'Rename board' }));
    await first.user.clear(rename.getByLabelText('Board name'));
    await first.user.type(rename.getByLabelText('Board name'), 'Renamed in tab one');
    await first.user.click(rename.getByRole('button', { name: 'Save board' }));
    expect(await inB.findByRole('heading', { name: 'Renamed in tab one' })).toBeInTheDocument();
  });

  it('refuses a change from a tab that missed an update, says so, and shows the newer board', async () => {
    const factory = freshFactory();
    const a = openTab(factory, null);
    const b = openTab(factory, null);
    open.push(a, b);
    const board = await a.api.createBoard('Stale', '');
    const first = mount(a);
    const second = render(<App services={b.services('You')} local={{ mode: 'workspace', onMode: vi.fn(), workspace: b }} />);
    const inB = within(second.container);
    await inB.findByRole('heading', { name: 'Stale' });
    await first.user.click(await screen.findAllByRole('button', { name: 'Add card to Backlog' }).then((list) => list[0]));
    await first.user.type(within(screen.getByRole('dialog')).getByLabelText('Title'), 'Newer card');
    await first.user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add card' }));
    await waitFor(async () => expect((await a.readBoard(board.id))!.cards).toHaveLength(1));

    const user = userEvent.setup();
    await user.click(inB.getByRole('button', { name: 'Add card to Backlog' }));
    await user.type(within(inB.getByRole('dialog')).getByLabelText('Title'), 'Stale card');
    await user.click(within(inB.getByRole('dialog')).getByRole('button', { name: 'Add card' }));
    await waitFor(() => expect(screen.getAllByText(/was changed in another tab first/).length).toBeGreaterThan(0));
    expect((await b.readBoard(board.id))!.cards.map((c) => c.title)).toEqual(['Newer card']);
    expect(await inB.findByText('Newer card')).toBeInTheDocument();
    expect(inB.queryByText('Stale card')).not.toBeInTheDocument();
  });
});

describe('import and export', () => {
  const stamp = '2026-12-01T09:00:00.000Z';
  const file = (name: string, text: string) => new File([text], name, { type: 'application/json' });

  function boardFile() {
    const board = newStoredBoard('imported-1', 'From a file', 'Two cards', stamp);
    board.cards = ['One', 'Two'].map((title, position) => ({
      id: `c${position}`, board_id: 'imported-1', title, content: '', column: 'backlog', position, version: 1, locked_by: null, updated_by: 'Import', updated_at: stamp, labels: ['x'], due: null,
    }));
    return serializeWorkspace([board], stamp);
  }

  it('shows counts for a valid board file, then adds it next to the existing boards', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user, 'Mine');
    await user.click(screen.getByRole('button', { name: 'Import file' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Import a file' }));
    await user.upload(dialog.getByLabelText('Board file'), file('board.json', boardFile()));
    expect(await dialog.findByText(/is valid: 1 board, 4 columns and 2 cards\./)).toBeInTheDocument();
    expect(dialog.getByText(/Adding keeps your 1 board and 0 cards and adds 1 board and 2 cards\./)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Add boards' }));
    await screen.findByRole('heading', { name: 'From a file' });
    expect(screen.getByText('Imported 1 board and 2 cards from board.json.')).toBeInTheDocument();
    expect(within(screen.getByRole('combobox', { name: 'Board' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['From a file', 'Mine']);
  });

  it('asks before replacing the workspace, stating what goes and what comes', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user, 'Mine');
    await user.click(screen.getByRole('button', { name: 'Import file' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Import a file' }));
    await user.upload(dialog.getByLabelText('Board file'), file('board.json', boardFile()));
    await dialog.findByText(/is valid/);
    await user.click(dialog.getByRole('radio', { name: 'Replace everything in your workspace' }));
    expect(
      dialog.getByText('Replacing removes your 1 board and 0 cards and puts 1 board and 2 cards in their place. This cannot be undone. Export a backup first if you need the old boards.')
    ).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Replace workspace' }));
    await screen.findByRole('heading', { name: 'From a file' });
    expect(within(screen.getByRole('combobox', { name: 'Board' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['From a file']);
  });

  it('refuses a damaged file with the path and the expected value, and changes nothing', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user, 'Mine');
    const broken = JSON.parse(boardFile());
    broken.boards[0].cards[1].due = 'tomorrow';
    await user.click(screen.getByRole('button', { name: 'Import file' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Import a file' }));
    await user.upload(dialog.getByLabelText('Board file'), file('broken.json', JSON.stringify(broken)));
    const alert = await dialog.findByRole('alert');
    expect(alert).toHaveTextContent('broken.json cannot be imported. Nothing was changed.');
    expect(alert).toHaveTextContent('boards[0].cards[1].due: expected a date written as YYYY-MM-DD or null, got "tomorrow"');
    expect(dialog.getByRole('button', { name: 'Import' })).toBeDisabled();
    await user.upload(dialog.getByLabelText('Board file'), file('notes.json', '{"hello": 1}'));
    expect(await dialog.findByText(/expected a SyncBoard board file/)).toBeInTheDocument();
    expect((await workspace.readAll()).map((b) => b.title)).toEqual(['Mine']);
  });

  it('imports a Trello export and lists what it imported and skipped', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user, 'Mine');
    const trello = {
      name: 'Trello sprint',
      lists: [{ id: 'a', name: 'To do', closed: false, pos: 1 }, { id: 'b', name: 'Old', closed: true, pos: 2 }],
      cards: [
        { id: '1', name: 'Open card', desc: 'Text', idList: 'a', closed: false, pos: 1, due: '2026-12-24T10:00:00.000Z', labels: [{ name: 'bug', color: 'red' }] },
        { id: '2', name: 'Archived card', idList: 'a', closed: true, pos: 2, labels: [] },
        { id: '3', name: 'In old list', idList: 'b', closed: false, pos: 1, labels: [] },
      ],
    };
    await user.click(screen.getByRole('button', { name: 'Import file' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Import a file' }));
    await user.upload(dialog.getByLabelText('Board file'), file('trello.json', JSON.stringify(trello)));
    expect(await dialog.findByText(/It will be added as a new board named "Trello sprint"/)).toBeInTheDocument();
    for (const line of ['1 list imported as columns', '1 card imported', '1 archived list skipped', '1 archived card skipped', '1 card in an archived list skipped']) {
      expect(dialog.getByText(line)).toBeInTheDocument();
    }
    await user.click(dialog.getByRole('button', { name: 'Import board' }));
    await screen.findByRole('heading', { name: 'Trello sprint' });
    expect(await column('To do').findByText('Open card')).toBeInTheDocument();
    expect(screen.getByText('bug')).toBeInTheDocument();
    expect(
      screen.getByText('Imported "Trello sprint" from Trello. 1 list imported as columns, 1 card imported, 1 archived list skipped, 1 archived card skipped, 1 card in an archived list skipped.')
    ).toBeInTheDocument();
  });

  it('exports the board and all boards as JSON that reads back, and the cards as CSV', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user, 'Export me');
    await addCard(user, 'Backlog', 'A, "quoted" card', { labels: 'one' });

    await user.click(screen.getByRole('button', { name: 'Export board' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toMatchObject({ name: 'export-me.json', type: 'application/json' });
    expect(JSON.parse(downloads[0].content).boards[0].cards[0]).toMatchObject({ title: 'A, "quoted" card', labels: ['one'] });

    await user.click(screen.getByRole('button', { name: 'Export cards as CSV' }));
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1]).toMatchObject({ name: 'export-me.csv', type: 'text/csv' });
    expect(downloads[1].content).toContain('Export me,Backlog,1,"A, ""quoted"" card",,one,,');

    expect(await screen.findByText(/Changes are saved in this browser only\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export all boards' }));
    await waitFor(() => expect(downloads).toHaveLength(3));
    expect(downloads[2].name).toBe('syncboard-workspace.json');
    await waitFor(() => expect(screen.queryByText(/Changes are saved in this browser only\./)).not.toBeInTheDocument());
  });

  it('clears the workspace only after a confirmation that counts what goes', async () => {
    const { workspace } = tab();
    const { user } = mount(workspace);
    await createBoard(user, 'Gone soon');
    await user.click(screen.getByRole('button', { name: 'Clear workspace' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Clear workspace' }));
    expect(dialog.getByText(/This removes 1 board and 0 cards from this browser\. It cannot be undone\./)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Clear workspace' }));
    await screen.findByRole('heading', { name: 'Your workspace has no boards yet' });
    expect(await workspace.readAll()).toEqual([]);
  });
});

describe('keeping the data', () => {
  const stub = (kept: boolean) => ({ persist: vi.fn().mockResolvedValue(kept), persisted: vi.fn().mockResolvedValue(false) });

  it('says plainly that the browser agreed to keep the boards', async () => {
    const workspace = openTab(freshFactory(), createBus().factory, { storage: stub(true) });
    open.push(workspace);
    const { user } = mount(workspace);
    await createBoard(user);
    expect(await screen.findByText('This browser agreed to keep your boards when it runs low on space.')).toBeInTheDocument();
  });

  it('says plainly that it did not, and points to the backup file', async () => {
    const workspace = openTab(freshFactory(), createBus().factory, { storage: stub(false) });
    open.push(workspace);
    const { user } = mount(workspace);
    await createBoard(user);
    expect(await screen.findByText(/did not agree to keep your boards.*A backup file is the safe copy\./)).toBeInTheDocument();
  });

  it('says nothing about it before the first save', async () => {
    const workspace = openTab(freshFactory(), createBus().factory, { storage: stub(true) });
    open.push(workspace);
    mount(workspace);
    await screen.findByRole('heading', { name: 'Your workspace has no boards yet' });
    expect(screen.queryByText(/keep your boards/)).not.toBeInTheDocument();
  });
});

describe('data source', () => {
  it('tells the user when the choice of data source cannot be saved', async () => {
    const { workspace } = tab();
    const user = userEvent.setup();
    render(<LocalApp injected={workspace} sample={createDemoServices()} />);
    await screen.findByText('Demo: everything runs in your browser with sample data.');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    await user.selectOptions(screen.getByLabelText('Data source'), 'workspace');
    expect(await screen.findByText(/could not save your choice of data source/)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Your workspace has no boards yet' })).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('opens the workspace from the sample data and remembers the choice', async () => {
    const { workspace } = tab();
    const user = userEvent.setup();
    render(<LocalApp injected={workspace} sample={createDemoServices()} />);
    expect(await screen.findByText('Demo: everything runs in your browser with sample data.')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Data source'), 'workspace');
    expect(await screen.findByRole('heading', { name: 'Your workspace has no boards yet' })).toBeInTheDocument();
    expect(window.localStorage.getItem('syncboard.mode')).toBe('workspace');
    expect(screen.queryByText('Demo: everything runs in your browser with sample data.')).not.toBeInTheDocument();
  });

  it('keeps the workspace when the sample data is reset', async () => {
    const { workspace } = tab();
    await workspace.api.createBoard('Keep me', '');
    const user = userEvent.setup();
    render(<LocalApp injected={workspace} sample={createDemoServices()} />);
    await user.click(await screen.findByRole('button', { name: 'Reset sample data' }));
    await user.selectOptions(screen.getByLabelText('Data source'), 'workspace');
    expect(await screen.findByRole('heading', { name: 'Keep me' })).toBeInTheDocument();
  });

  it('reports a damaged save in words and offers to clear it', async () => {
    const factory = freshFactory();
    const seeded = new WorkspaceDb(factory, 'syncboard-test');
    await seeded.add([newStoredBoard('b1', 'Fine', '', '2026-12-01T09:00:00.000Z')]);
    await new Promise<void>((resolve) => {
      const request = factory.open('syncboard-test');
      request.onsuccess = () => {
        const tx = request.result.transaction('boards', 'readwrite');
        tx.objectStore('boards').put({ id: 'b2', title: 5, rev: 9 });
        tx.oncomplete = () => {
          request.result.close();
          resolve();
        };
      };
    });
    window.localStorage.setItem('syncboard.mode', 'workspace');
    const workspace = openTab(factory, null);
    open.push(workspace);
    const user = userEvent.setup();
    const { container } = render(<LocalApp injected={workspace} />);
    expect(await screen.findByRole('heading', { name: 'Your workspace cannot be opened' })).toBeInTheDocument();
    expect(screen.getByText(/The saved workspace in this browser cannot be read \(board b2/)).toBeInTheDocument();
    expect(await check(container)).toHaveNoViolations();

    await user.click(screen.getByRole('button', { name: 'Clear workspace' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Clear workspace' })).getByRole('button', { name: 'Clear workspace' }));
    expect(await screen.findByRole('heading', { name: 'Your workspace has no boards yet' })).toBeInTheDocument();
  });
});

describe('accessibility of the workspace screens', () => {
  it('has no violations on the empty workspace, a board, and every workspace dialog', async () => {
    const { workspace } = tab();
    const { user, container } = mount(workspace);
    expect(await screen.findByRole('heading', { name: 'Your workspace has no boards yet' })).toBeInTheDocument();
    expect(await check(container)).toHaveNoViolations();

    await createBoard(user);
    await user.click(screen.getByRole('button', { name: 'Add card to Backlog' }));
    const card = within(screen.getByRole('dialog'));
    await user.type(card.getByLabelText('Title'), 'Checked card');
    await user.type(card.getByLabelText('Labels'), 'a11y');
    await user.type(card.getByLabelText('Due date'), '2020-02-02');
    expect(await check(container)).toHaveNoViolations();
    await user.click(card.getByRole('button', { name: 'Add card' }));
    await column('Backlog').findByText('Checked card');
    expect(await check(container)).toHaveNoViolations();

    const dialogs = [
      ['Rename board', 'Rename board'],
      ['Edit column Backlog', 'Edit column'],
      ['Add column', 'New column'],
      ['Import file', 'Import a file'],
      ['Clear workspace', 'Clear workspace'],
    ] as const;
    for (const [button, name] of dialogs) {
      await user.click(screen.getByRole('button', { name: button }));
      expect(await screen.findByRole('dialog', { name })).toBeInTheDocument();
      expect(await check(container)).toHaveNoViolations();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
  }, 30000);

  it('has no violations in the import dialog with a problem list and with a valid file', async () => {
    const { workspace } = tab();
    const { user, container } = mount(workspace);
    await createBoard(user);
    await user.click(screen.getByRole('button', { name: 'Import file' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Import a file' }));
    await user.upload(dialog.getByLabelText('Board file'), new File(['{"format":"nope"}'], 'bad.json'));
    await dialog.findByRole('alert');
    expect(await check(container)).toHaveNoViolations();
    const ok = serializeWorkspace([newStoredBoard('z', 'Zed', '', '2026-12-01T09:00:00.000Z')], '2026-12-01T09:00:00.000Z');
    await user.upload(dialog.getByLabelText('Board file'), new File([ok], 'ok.json'));
    await dialog.findByText(/is valid/);
    expect(await check(container)).toHaveNoViolations();
  });
});
