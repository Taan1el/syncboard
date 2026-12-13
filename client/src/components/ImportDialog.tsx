import { useEffect, useRef, useState } from 'react';
import { detectFile, formatIssue, parseWorkspaceText } from '../local/boardFile';
import type { FileIssue } from '../local/boardFile';
import type { LocalWorkspace } from '../local/engine';
import { countWorkspace, WORKSPACE_LIMITS } from '../local/model';
import type { StoredBoard, WorkspaceCounts } from '../local/model';
import { importTrelloText, summarizeTrello } from '../local/trello';
import { formatCount } from '../lib/format';
import { Dialog } from './Dialog';

export interface ImportResult {
  message: string;
  boardIds: string[];
}

interface ImportDialogProps {
  workspace: LocalWorkspace;
  onClose: () => void;
  onImported: (result: ImportResult) => void;
}

type Loaded =
  | { kind: 'syncboard'; boards: StoredBoard[] }
  | { kind: 'trello'; board: StoredBoard; lines: string[] };

type Mode = 'add' | 'replace';

function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsText(file);
  });
}

function describeCounts(c: WorkspaceCounts): string {
  return `${formatCount(c.boards, 'board')} and ${formatCount(c.cards, 'card')}`;
}

/** Reads a board file or a Trello export, checks all of it, and says what will happen before anything is saved. */
export function ImportDialog({ workspace, onClose, onImported }: ImportDialogProps) {
  const [fileName, setFileName] = useState('');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [issues, setIssues] = useState<FileIssue[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [saved, setSaved] = useState<WorkspaceCounts | null>(null);
  const [mode, setMode] = useState<Mode>('add');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    workspace.summary().then((counts) => live && setSaved(counts)).catch(() => live && setSaved(null));
    return () => {
      live = false;
    };
  }, [workspace]);

  const choose = async (file: File | undefined) => {
    setLoaded(null);
    setIssues([]);
    setTruncated(false);
    setError('');
    setFileName(file?.name ?? '');
    if (!file) return;
    if (file.size > WORKSPACE_LIMITS.fileBytes) {
      setIssues([{ path: 'file', message: `expected a file of at most ${WORKSPACE_LIMITS.fileBytes / (1024 * 1024)} MB, got ${(file.size / (1024 * 1024)).toFixed(1)} MB` }]);
      return;
    }
    let content: string;
    try {
      content = await readFileText(file);
    } catch {
      setIssues([{ path: 'file', message: 'expected a readable text file, but it could not be read' }]);
      return;
    }
    const kind = detectFile(content);
    const now = new Date().toISOString();
    if (kind === 'trello') {
      const result = importTrelloText(content, now);
      if (result.ok) setLoaded({ kind: 'trello', board: result.board, lines: summarizeTrello(result.summary) });
      else setIssues(result.issues);
    } else if (kind === 'syncboard') {
      const result = parseWorkspaceText(content, now);
      if (result.ok) setLoaded({ kind: 'syncboard', boards: result.boards });
      else {
        setIssues(result.issues);
        setTruncated(result.truncated);
      }
    } else {
      setIssues([{ path: 'file', message: 'expected a SyncBoard board file (JSON with "format": "syncboard.workspace") or a Trello board export (JSON with lists and cards)' }]);
    }
  };

  const hasSaved = Boolean(saved && saved.boards > 0);
  const incoming = loaded
    ? countWorkspace(loaded.kind === 'syncboard' ? loaded.boards : [loaded.board])
    : null;
  const replacing = loaded?.kind === 'syncboard' && hasSaved && mode === 'replace';

  const confirmLabel = !loaded
    ? 'Import'
    : loaded.kind === 'trello'
      ? 'Import board'
      : replacing
        ? 'Replace workspace'
        : 'Add boards';

  const confirm = async () => {
    if (!loaded) return;
    setBusy(true);
    setError('');
    try {
      const boards = loaded.kind === 'syncboard' ? loaded.boards : [loaded.board];
      const result = await workspace.importBoards(boards, replacing ? 'replace' : 'add');
      const message = loaded.kind === 'trello'
        ? `Imported "${loaded.board.title}" from Trello. ${loaded.lines.join(', ')}.`
        : `${replacing ? 'Replaced the workspace with' : 'Imported'} ${describeCounts(result.counts)} from ${fileName}.`;
      onImported({ message, boardIds: result.boardIds });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The file could not be imported. Your workspace was kept as it was.');
      setBusy(false);
    }
  };

  return (
    <Dialog title="Import a file" onClose={onClose} initialFocusRef={fileRef}>
      <div className="dialog-body">
        <p>
          Choose a SyncBoard board file or a Trello board export (JSON), up to {WORKSPACE_LIMITS.fileBytes / (1024 * 1024)} MB.
          The whole file is checked before anything is saved.
        </p>
        <div className="field">
          <label htmlFor="import-file">Board file</label>
          <input
            id="import-file"
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            disabled={busy}
            onChange={(e) => void choose(e.target.files?.[0])}
          />
        </div>
        <div role="status" className="import-summary">
          {loaded?.kind === 'syncboard' && incoming && (
            <p>
              <strong>{fileName}</strong> is valid: {formatCount(incoming.boards, 'board')}, {formatCount(incoming.columns, 'column')} and{' '}
              {formatCount(incoming.cards, 'card')}.
            </p>
          )}
          {loaded?.kind === 'trello' && (
            <>
              <p>
                <strong>{fileName}</strong> is a Trello board. It will be added as a new board named "{loaded.board.title}":
              </p>
              <ul className="plain-list">
                {loaded.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
        </div>
        {loaded?.kind === 'syncboard' && hasSaved && saved && incoming && (
          <fieldset className="choice">
            <legend>Your workspace has {describeCounts(saved)}</legend>
            <label className="choice-row">
              <input type="radio" name="import-mode" checked={mode === 'add'} onChange={() => setMode('add')} />
              <span>Add these boards next to the ones you have</span>
            </label>
            <label className="choice-row">
              <input type="radio" name="import-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} />
              <span>Replace everything in your workspace</span>
            </label>
            <p className="hint" role="status">
              {replacing
                ? `Replacing removes your ${describeCounts(saved)} and puts ${describeCounts(incoming)} in their place. This cannot be undone. Export a backup first if you need the old boards.`
                : `Adding keeps your ${describeCounts(saved)} and adds ${describeCounts(incoming)}.`}
            </p>
          </fieldset>
        )}
        {issues.length > 0 && (
          <div role="alert" className="problem-box">
            <p>
              <strong>{fileName} cannot be imported.</strong> Nothing was changed.
            </p>
            <ul className="plain-list">
              {issues.map((issue) => (
                <li key={formatIssue(issue)}>{formatIssue(issue)}</li>
              ))}
            </ul>
            {truncated && <p className="hint">More problems follow. Fix these first.</p>}
          </div>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={replacing ? 'btn btn-danger' : 'btn btn-primary'}
          onClick={() => void confirm()}
          disabled={!loaded || busy}
        >
          {busy ? 'Saving' : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
