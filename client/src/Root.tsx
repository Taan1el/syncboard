import { useEffect, useMemo, useState } from 'react';
import { App } from './App';
import { ConfirmDialog } from './components/Dialog';
import type { WorkspaceMode } from './components/WorkspaceBar';
import { SavedWorkspaceError, WorkspaceDb } from './local/db';
import { LocalWorkspace } from './local/engine';
import { defaultServices, isDemoMode } from './services';
import type { Services } from './services';

export const MODE_KEY = 'syncboard.mode';

export function readMode(): WorkspaceMode {
  try {
    return window.localStorage.getItem(MODE_KEY) === 'workspace' ? 'workspace' : 'sample';
  } catch {
    return 'sample';
  }
}

/** False when the browser refused the write: the choice then lasts for this tab only. */
function saveMode(mode: WorkspaceMode): boolean {
  try {
    window.localStorage.setItem(MODE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}

let shared: LocalWorkspace | undefined;

/** One workspace per page, opened the first time it is needed. Throws when the browser has no IndexedDB. */
export function sharedWorkspace(): LocalWorkspace {
  if (typeof indexedDB === 'undefined') throw new Error('Browser storage is unavailable in this window.');
  shared ??= new LocalWorkspace({ db: new WorkspaceDb() });
  return shared;
}

type Load =
  | { state: 'loading' }
  | { state: 'ready' }
  | { state: 'error'; message: string; clearable: boolean };

function Unreadable({ message, clearable, onClear, onSample }: { message: string; clearable: boolean; onClear: () => Promise<void>; onSample: () => void }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="container page">
      <section className="empty-state" aria-labelledby="unreadable-title">
        <h1 id="unreadable-title">Your workspace cannot be opened</h1>
        <p>{message}</p>
        <div className="dialog-actions">
          {clearable && (
            <button type="button" className="btn btn-danger" onClick={() => setAsking(true)}>
              Clear workspace
            </button>
          )}
          <button type="button" className="btn" onClick={onSample}>
            Use sample data
          </button>
        </div>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
      </section>
      {asking && (
        <ConfirmDialog
          title="Clear workspace"
          confirmLabel="Clear workspace"
          onClose={() => setAsking(false)}
          onConfirm={() => {
            onClear().catch((reason: unknown) => {
              setAsking(false);
              setError(reason instanceof Error ? reason.message : 'The workspace could not be cleared.');
            });
          }}
        >
          <p>This deletes everything SyncBoard saved in this browser, including data that cannot be read. It cannot be undone.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/** The Pages build: sample data or your own workspace. Everything runs in this browser. */
export function LocalApp({ injected, sample = defaultServices }: { injected?: LocalWorkspace; sample?: Services } = {}) {
  const [mode, setMode] = useState<WorkspaceMode>(readMode);
  const [first, setFirst] = useState<string | undefined>();
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [notice, setNotice] = useState('');
  const opened = useMemo(() => {
    try {
      return { workspace: injected ?? sharedWorkspace(), failure: '' };
    } catch (error) {
      return { workspace: null, failure: error instanceof Error ? error.message : 'Browser storage is unavailable.' };
    }
  }, [injected]);
  const workspace = opened.workspace;
  const services = useMemo(() => workspace?.services('You'), [workspace]);

  useEffect(() => {
    if (mode !== 'workspace') return;
    if (!workspace) {
      setLoad({ state: 'error', message: `${opened.failure} Use the sample data, or allow this site to store data and reload.`, clearable: false });
      return;
    }
    let live = true;
    setLoad({ state: 'loading' });
    workspace
      .listBoards()
      .then(() => live && setLoad({ state: 'ready' }))
      .catch((error: unknown) => {
        if (!live) return;
        const message = error instanceof Error ? error.message : 'Browser storage could not be read.';
        setLoad({ state: 'error', message, clearable: error instanceof SavedWorkspaceError });
      });
    return () => {
      live = false;
    };
  }, [mode, workspace, opened.failure, attempt]);

  const switchMode = (next: WorkspaceMode, boardId?: string) => {
    setNotice(saveMode(next) ? '' : 'This browser could not save your choice of data source, so it lasts for this tab only. Free some space in browser storage to keep it.');
    setFirst(boardId);
    setMode(next);
  };

  if (mode === 'sample' || !workspace || !services) {
    if (mode === 'workspace') {
      return load.state === 'error' ? (
        <Unreadable message={load.message} clearable={false} onClear={async () => undefined} onSample={() => switchMode('sample')} />
      ) : null;
    }
    return (
      <App
        key="sample"
        services={sample}
        local={workspace ? { mode, onMode: switchMode, workspace, notice } : undefined}
      />
    );
  }
  if (load.state === 'loading') {
    return (
      <div className="container page" role="status">
        Opening your workspace
      </div>
    );
  }
  if (load.state === 'error') {
    return (
      <Unreadable
        message={load.message}
        clearable={load.clearable}
        onClear={async () => {
          await workspace.clearAll();
          setAttempt((n) => n + 1);
        }}
        onSample={() => switchMode('sample')}
      />
    );
  }
  return <App key="workspace" services={services} local={{ mode, onMode: switchMode, workspace, notice }} initialBoardId={first} />;
}

export function Root() {
  return isDemoMode ? <LocalApp /> : <App />;
}
