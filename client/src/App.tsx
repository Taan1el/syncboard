import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import { COLUMNS } from '../../shared/types';
import type { Board as BoardInfo, BoardColumn, CanvasCard, ColumnId, ServerWsMessage } from '../../shared/types';
import { defaultServices } from './services';
import type { Connection, ConnectionStatus, Services } from './services/types';
import { boardReducer, emptyState } from './lib/state';
import { planKeyMove } from './lib/move';
import type { MoveKey } from './lib/move';
import { formatCount } from './lib/format';
import { DemoBar } from './components/DemoBar';
import { Header } from './components/Header';
import { PresenceStrip } from './components/PresenceStrip';
import { Board } from './components/Board';
import { ActivityRail } from './components/ActivityRail';
import { CardDialog } from './components/CardDialog';
import type { CardDraft } from './components/CardDialog';
import { BoardDialog } from './components/BoardDialog';
import { ColumnDialog } from './components/ColumnDialog';
import { ConfirmDialog } from './components/Dialog';
import { WorkspaceBar } from './components/WorkspaceBar';
import type { LocalControls } from './components/WorkspaceBar';
import type { ImportResult } from './components/ImportDialog';

const NAME_KEY = 'syncboard.name';
const TOAST_MS = 5000;
const COLORS = ['#0b6bcb', '#1a7346', '#9a5700', '#6b4bc4', '#b3261e'];

function readName(fallback: string): string {
  try {
    return window.localStorage.getItem(NAME_KEY) || fallback;
  } catch {
    return fallback;
  }
}

function colorFor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

type Dialog = { card: CanvasCard | null; column: ColumnId } | null;
type BoardDialogState = 'new' | 'rename' | 'delete' | null;

interface AppProps {
  services?: Services;
  /** Present in the Pages build: the data source switch, import and export. */
  local?: LocalControls;
  /** Board to open first, for example one that was just imported. */
  initialBoardId?: string;
}

const WORKSPACE_TAGLINE = 'A private kanban board in this browser. Your own tabs see each other\'s moves, edits and locks as they happen.';

export function App({ services = defaultServices, local, initialBoardId }: AppProps) {
  const [boards, setBoards] = useState<BoardInfo[]>([]);
  const [boardId, setBoardId] = useState(initialBoardId ?? '');
  const [state, dispatch] = useReducer(boardReducer, emptyState);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [retryInMs, setRetryInMs] = useState<number | undefined>();
  const [name, setName] = useState(() => readName(services.defaultName));
  const [toast, setToast] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const [session, setSession] = useState(0);
  const [boardDialog, setBoardDialog] = useState<BoardDialogState>(null);
  const [columnDialog, setColumnDialog] = useState<{ column: BoardColumn | null } | null>(null);
  const [boardsLoaded, setBoardsLoaded] = useState(false);
  const [synced, setSynced] = useState(false);
  const workspace = services.workspace;
  // Only a WebSocket server can go stale across a reconnect. The sample data and the
  // browser workspace are local and already check revisions.
  const remote = !services.isDemo && !workspace;

  const conn = useRef<Connection | null>(null);
  const live = useRef({ boardId, name, dialog });
  live.current = { boardId, name, dialog };
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const toastBox = useRef<HTMLOutputElement>(null);

  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  // A toast that lands on the focused control would hide it: scroll the control back into view above the toast.
  useEffect(() => {
    const box = toastBox.current;
    const active = document.activeElement;
    if (!toast || !box || !(active instanceof HTMLElement) || active === document.body || active === box) return;
    const a = active.getBoundingClientRect();
    const t = box.getBoundingClientRect();
    if (a.bottom > t.top && a.top < t.bottom && a.right > t.left && a.left < t.right) active.scrollIntoView({ block: 'nearest' });
  }, [toast]);

  const join = useCallback(() => {
    const { boardId: id, name: who } = live.current;
    if (id) conn.current?.send({ type: 'join_board', board_id: id, user_name: who, color: colorFor(who) });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      services
        .loadBoards()
        .then((list) => {
          if (cancelled) return;
          setBoards(list);
          setBoardsLoaded(true);
          // Keep the open board, or take the first one when it is gone (deleted in another tab).
          setBoardId((current) => (current && list.some((b) => b.id === current) ? current : list[0]?.id || ''));
        })
        .catch(() => say('Could not load the board list.'));
    void load();
    const stop = services.onBoardsChanged?.(() => void load());
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [services, session, say]);

  useEffect(() => {
    const c = services.connect({
      onMessage: (msg: ServerWsMessage) => {
        if (msg.type === 'error') {
          say(msg.message);
          if (!msg.message.startsWith('Board not found')) join();
          return;
        }
        if (msg.type === 'board_sync' && msg.board.id === live.current.boardId && !services.isDemo && !services.workspace) {
          setSynced(true);
          if (live.current.dialog?.card) c.send({ type: 'card_lock', id: live.current.dialog.card.id });
        }
        dispatch({ kind: 'server', msg });
      },
      onStatus: (s, retry) => {
        setStatus(s);
        if (s !== 'open') setSynced(false);
        setRetryInMs(retry);
      },
    });
    conn.current = c;
    return () => {
      c.close();
      conn.current = null;
    };
  }, [services, session, say, join]);

  // Join on every (re)connect and whenever the board or the name changes.
  useEffect(() => {
    if (status === 'open' && boardId) join();
  }, [status, boardId, name, session, join]);

  const me = state.userName ?? name;
  const boardInfo = state.board ?? boards.find((b) => b.id === boardId) ?? null;
  const columns: readonly BoardColumn[] = boardInfo?.columns ?? COLUMNS;
  const canEdit = !remote || (status === 'open' && synced && state.board?.id === boardId);
  const requireConnection = () => {
    if (canEdit) return true;
    say('Waiting for the board to reconnect and sync. Your draft is still here.');
    return false;
  };

  const move = (id: string, column: ColumnId, index: number) => {
    if (!requireConnection()) return;
    const card = state.cards.find((c) => c.id === id);
    if (!card) return;
    dispatch({ kind: 'move', id, column, index });
    conn.current?.send({ type: 'card_move', id, column, index, version: card.version });
  };

  const keyMove = (id: string, key: MoveKey) => {
    const target = planKeyMove(state.cards, id, key, columns);
    const card = state.cards.find((c) => c.id === id);
    if (!target || !card) return;
    move(id, target.column, target.index);
    const title = columns.find((c) => c.id === target.column)?.title ?? target.column;
    say(`Moved "${card.title}" to ${title}, position ${target.index + 1}.`);
  };

  const openEdit = (card: CanvasCard) => {
    if (!requireConnection()) return;
    if (card.locked_by && card.locked_by !== me) {
      say(`${card.locked_by} is editing "${card.title}".`);
      return;
    }
    conn.current?.send({ type: 'card_lock', id: card.id });
    setDialog({ card, column: card.column });
  };

  const closeDialog = () => {
    if (dialog?.card) conn.current?.send({ type: 'card_unlock', id: dialog.card.id });
    setDialog(null);
  };

  const save = (draft: CardDraft) => {
    if (!requireConnection()) return;
    const card = dialog?.card;
    if (!card) {
      conn.current?.send({
        type: 'card_create',
        title: draft.title,
        content: draft.content,
        column: draft.column,
        ...(draft.labels === undefined ? {} : { labels: draft.labels, due: draft.due ?? null }),
      });
      setDialog(null);
      return;
    }
    let version = card.version;
    if (remote) {
      const current = state.cards.find((item) => item.id === card.id);
      if (!current) {
        say('This card is no longer on the board. Close the draft and refresh.');
        return;
      }
      if (current.locked_by !== me) {
        say('Waiting for the edit lock. Your draft is still here.');
        return;
      }
      version = current.version;
    }
    conn.current?.send({
      type: 'card_update',
      id: card.id,
      title: draft.title,
      content: draft.content,
      version,
      ...(draft.labels === undefined ? {} : { labels: draft.labels, due: draft.due ?? null }),
    });
    if (draft.column !== card.column) {
      const size = state.cards.filter((c) => c.column === draft.column).length;
      move(card.id, draft.column, size);
    }
    closeDialog();
  };

  const remove = () => {
    if (!requireConnection()) return;
    if (dialog?.card) conn.current?.send({ type: 'card_delete', id: dialog.card.id });
    setDialog(null);
  };

  const rename = (next: string) => {
    try {
      window.localStorage.setItem(NAME_KEY, next);
    } catch {
      say('Your name could not be saved in this browser, so it lasts for this tab only. Free some space in browser storage, then rename again.');
    }
    setName(next);
  };

  const reset = () => {
    services.reset?.();
    dispatch({ kind: 'clear' });
    setBoardId('');
    setDialog(null);
    setSynced(false);
    setSession((n) => n + 1);
  };

  /** Runs a board or column change and shows the reason when it is refused. */
  const manage = async (change: () => Promise<void>): Promise<boolean> => {
    try {
      await change();
      return true;
    } catch (reason) {
      say(reason instanceof Error ? reason.message : 'That change was not saved.');
      return false;
    }
  };

  const onImported = (result: ImportResult) => {
    const first = result.boardIds[0];
    if (local && local.mode === 'sample') {
      local.onMode('workspace', first);
      return;
    }
    if (first) setBoardId(first);
    setSession((n) => n + 1);
  };

  const removeBoard = async () => {
    if (!workspace || !boardId) return;
    const next = boards.find((b) => b.id !== boardId)?.id ?? '';
    if (await manage(() => workspace.deleteBoard(boardId))) {
      dispatch({ kind: 'clear' });
      setBoardId(next);
      setBoardDialog(null);
    }
  };

  const openColumn = columnDialog?.column ?? null;
  const columnAt = openColumn ? columns.findIndex((c) => c.id === openColumn.id) : -1;
  const empty = Boolean(workspace) && boardsLoaded && boards.length === 0;

  return (
    <>
      {services.isDemo && <DemoBar onReset={reset} />}
      <div className="container page">
        <Header
          boards={boards}
          boardId={boardId}
          tagline={workspace ? WORKSPACE_TAGLINE : undefined}
          onSelectBoard={setBoardId}
          onNewCard={() => setDialog({ card: null, column: columns[0]?.id ?? 'backlog' })}
          onNewBoard={workspace ? () => setBoardDialog('new') : undefined}
        />
        {local && (
          <WorkspaceBar
            local={local}
            boardId={boardId}
            boards={boards}
            onImported={onImported}
            onCleared={() => {
              dispatch({ kind: 'clear' });
              setBoardId('');
              setSession((n) => n + 1);
            }}
          />
        )}
        <PresenceStrip
          presences={state.presences}
          clientId={state.clientId}
          status={status}
          retryInMs={retryInMs}
          name={name}
          onRename={rename}
          tabs={Boolean(workspace)}
        />
        {empty ? (
          <main className="workspace">
            <section className="empty-state">
              <h2>Your workspace has no boards yet</h2>
              <p>Choose New board to start one, or use Import file for a SyncBoard board file or a Trello export.</p>
            </section>
          </main>
        ) : (
          <main className="workspace">
            <div className="board-head">
              <h2>{boardInfo?.title ?? 'Board'}</h2>
              <p>{boardInfo?.description}</p>
              <span className="mono muted">{formatCount(state.cards.length, 'card')}</span>
              {workspace && boardInfo && (
                <button type="button" className="btn btn-text" onClick={() => setBoardDialog('rename')}>
                  <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
                  Rename board
                </button>
              )}
            </div>
            <Board
              cards={state.cards}
              columns={columns}
              userName={me}
              onEdit={openEdit}
              onAdd={(column) => setDialog({ card: null, column })}
              onMove={move}
              onKeyMove={keyMove}
              onEditColumn={workspace && boardInfo ? (column) => setColumnDialog({ column }) : undefined}
              onAddColumn={workspace && boardInfo ? () => setColumnDialog({ column: null }) : undefined}
            />
            <ActivityRail entries={state.activity} open={activityOpen} onToggle={() => setActivityOpen((o) => !o)} />
          </main>
        )}
      </div>
      {dialog && (
        <CardDialog
          key={dialog.card?.id ?? 'new'}
          card={dialog.card}
          column={dialog.column}
          columns={columns}
          rich={Boolean(workspace)}
          onSave={save}
          onDelete={remove}
          onClose={closeDialog}
        />
      )}
      {workspace && (boardDialog === 'new' || (boardDialog === 'rename' && boardInfo)) && (
        <BoardDialog
          board={boardDialog === 'rename' ? boardInfo : null}
          onSave={async (title, description) => {
            if (boardDialog === 'rename' && boardInfo) {
              await workspace.renameBoard(boardInfo.id, title, description);
            } else {
              const created = await workspace.createBoard(title, description);
              dispatch({ kind: 'clear' });
              setBoardId(created.id);
            }
            setBoardDialog(null);
          }}
          onDelete={boardDialog === 'rename' ? () => setBoardDialog('delete') : undefined}
          onClose={() => setBoardDialog(null)}
        />
      )}
      {workspace && boardDialog === 'delete' && boardInfo && (
        <ConfirmDialog
          title="Delete board"
          confirmLabel="Delete board"
          onClose={() => setBoardDialog(null)}
          onConfirm={() => void removeBoard()}
        >
          <p>
            This deletes "{boardInfo.title}" and its {formatCount(state.cards.length, 'card')} from this browser. It cannot be undone.
          </p>
        </ConfirmDialog>
      )}
      {workspace && columnDialog && boardInfo && (
        <ColumnDialog
          key={openColumn?.id ?? 'new'}
          column={openColumn}
          index={columnAt}
          total={columns.length}
          cardCount={openColumn ? state.cards.filter((c) => c.column === openColumn.id).length : 0}
          onSave={async (title) => {
            if (openColumn) await workspace.renameColumn(boardInfo.id, openColumn.id, title);
            else await workspace.addColumn(boardInfo.id, title);
            setColumnDialog(null);
          }}
          onMove={(delta) => workspace.moveColumn(boardInfo.id, openColumn!.id, delta)}
          onDelete={async () => {
            await workspace.deleteColumn(boardInfo.id, openColumn!.id);
            setColumnDialog(null);
          }}
          onClose={() => setColumnDialog(null)}
        />
      )}
      <output ref={toastBox} className={toast ? 'toast toast-on' : 'toast'}>{toast}</output>
    </>
  );
}
