import { useState, useSyncExternalStore } from 'react';
import { Download, FileSpreadsheet, Trash2, Upload } from 'lucide-react';
import type { Board } from '../../../shared/types';
import { cardsToCsv } from '../local/csv';
import type { LocalWorkspace } from '../local/engine';
import { serializeWorkspace } from '../local/boardFile';
import { downloadFile } from '../local/files';
import { countWorkspace } from '../local/model';
import { formatCount } from '../lib/format';
import { ConfirmDialog } from './Dialog';
import { ImportDialog } from './ImportDialog';
import type { ImportResult } from './ImportDialog';

export type WorkspaceMode = 'sample' | 'workspace';

export interface LocalControls {
  mode: WorkspaceMode;
  /** Switches the data source. `boardId` is the board to open first. */
  onMode: (mode: WorkspaceMode, boardId?: string) => void;
  workspace: LocalWorkspace;
  /** A standing message about this page's own settings, for example that a choice could not be saved. */
  notice?: string;
}

interface WorkspaceBarProps {
  local: LocalControls;
  boardId: string;
  boards: Board[];
  /** Shows a short message and moves to the board that was imported. */
  onImported: (result: ImportResult) => void;
  onCleared: () => void;
}

const PERSISTENCE_NOTE = {
  granted: 'This browser agreed to keep your boards when it runs low on space.',
  denied: 'This browser did not agree to keep your boards, so it may clear them when it runs low on space. A backup file is the safe copy.',
  unsupported: 'This browser cannot mark storage as kept, so it may clear your boards when it runs low on space. A backup file is the safe copy.',
} as const;

/** A file name from a board title: lowercase words joined by dashes. */
export function fileSlug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'board';
}

/** Where the data comes from, how to move it in and out, and what this tool is and is not. */
export function WorkspaceBar({ local, boardId, boards, onImported, onCleared }: WorkspaceBarProps) {
  const { workspace } = local;
  const inWorkspace = local.mode === 'workspace';
  const unbacked = useSyncExternalStore(
    (listener) => workspace.subscribeStatus(listener),
    () => workspace.unbacked,
    () => false
  );
  const persistence = useSyncExternalStore(
    (listener) => workspace.subscribeStatus(listener),
    () => workspace.persistence,
    () => 'unknown' as const
  );
  const [importing, setImporting] = useState(false);
  const [clearing, setClearing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');

  const run = async (action: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work. Your boards were kept.');
    } finally {
      setBusy(false);
    }
  };

  const current = boards.find((b) => b.id === boardId);

  const exportBoard = () =>
    run(async () => {
      const board = await workspace.readBoard(boardId);
      if (!board) throw new Error('This board no longer exists, so there is nothing to export.');
      downloadFile(`${fileSlug(board.title)}.json`, serializeWorkspace([board], new Date().toISOString()), 'application/json');
      setFlash(`Exported "${board.title}" with ${formatCount(board.cards.length, 'card')}.`);
    });

  const exportAll = () =>
    run(async () => {
      const all = await workspace.readAll();
      downloadFile('syncboard-workspace.json', serializeWorkspace(all, new Date().toISOString()), 'application/json');
      await workspace.markBackedUp();
      const counts = countWorkspace(all);
      setFlash(`Exported ${formatCount(counts.boards, 'board')} and ${formatCount(counts.cards, 'card')} to syncboard-workspace.json.`);
    });

  const exportCsv = () =>
    run(async () => {
      const board = await workspace.readBoard(boardId);
      if (!board) throw new Error('This board no longer exists, so there is nothing to export.');
      downloadFile(`${fileSlug(board.title)}.csv`, `\uFEFF${cardsToCsv(board)}`, 'text/csv');
      setFlash(`Exported ${formatCount(board.cards.length, 'card')} from "${board.title}" as CSV.`);
    });

  const askClear = () =>
    run(async () => {
      const counts = await workspace.summary().catch(() => null);
      setClearing(
        counts
          ? `This removes ${formatCount(counts.boards, 'board')} and ${formatCount(counts.cards, 'card')} from this browser. It cannot be undone.`
          : 'This removes everything saved in this browser for SyncBoard. It cannot be undone.'
      );
    });

  return (
    <section className="workspace-bar" aria-label="Workspace">
      <div className="workspace-controls">
        <div className="field mode-field">
          <label htmlFor="data-source">Data source</label>
          <select
            id="data-source"
            value={local.mode}
            disabled={busy}
            onChange={(e) => local.onMode(e.target.value as WorkspaceMode)}
          >
            <option value="sample">Sample data</option>
            <option value="workspace">Your workspace</option>
          </select>
        </div>
        <button type="button" className="btn" disabled={busy} onClick={() => { setFlash(''); setError(''); setImporting(true); }}>
          <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
          Import file
        </button>
        {inWorkspace && (
          <>
            <button type="button" className="btn" disabled={busy || !current} onClick={() => void exportBoard()}>
              <Download size={16} strokeWidth={1.75} aria-hidden="true" />
              Export board
            </button>
            <button type="button" className="btn" disabled={busy || boards.length === 0} onClick={() => void exportAll()}>
              <Download size={16} strokeWidth={1.75} aria-hidden="true" />
              Export all boards
            </button>
            <button type="button" className="btn" disabled={busy || !current} onClick={() => void exportCsv()}>
              <FileSpreadsheet size={16} strokeWidth={1.75} aria-hidden="true" />
              Export cards as CSV
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void askClear()}>
              <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
              Clear workspace
            </button>
          </>
        )}
      </div>

      <p className="workspace-note">
        {inWorkspace
          ? 'Your boards stay in this browser: nothing is uploaded. Tabs of this browser stay in sync with each other; working with other people needs the server version.'
          : 'Sample data runs in this browser with scripted collaborators and resets on request. Switch to Your workspace to keep boards of your own: they stay in this browser, and only your own tabs sync.'}
      </p>
      <div role="status" className="workspace-status">
        {flash && <p className="workspace-note">{flash}</p>}
        {local.notice && <p className="workspace-note">{local.notice}</p>}
        {inWorkspace && unbacked && (
          <p className="workspace-note">
            Changes are saved in this browser only.{' '}
            <button type="button" className="link-btn" disabled={busy} onClick={() => void exportAll()}>
              Export a backup file
            </button>
          </p>
        )}
        {inWorkspace && persistence !== 'unknown' && <p className="workspace-note">{PERSISTENCE_NOTE[persistence]}</p>}
        {inWorkspace && !workspace.syncAvailable && (
          <p className="workspace-note">This browser cannot sync tabs, so each tab shows its own copy until you reload it.</p>
        )}
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}

      {importing && (
        <ImportDialog
          workspace={workspace}
          onClose={() => setImporting(false)}
          onImported={(result) => {
            setImporting(false);
            setFlash(result.message);
            onImported(result);
          }}
        />
      )}
      {clearing && (
        <ConfirmDialog
          title="Clear workspace"
          confirmLabel="Clear workspace"
          busy={busy}
          onClose={() => setClearing(null)}
          onConfirm={() => {
            void run(async () => {
              await workspace.clearAll();
              setClearing(null);
              setFlash('Workspace cleared.');
              onCleared();
            });
          }}
        >
          <p>{clearing}{unbacked ? ' You have changes that were not exported.' : ''}</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
