import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { LIMITS } from '../../../shared/types';
import type { BoardColumn } from '../../../shared/types';
import { formatCount } from '../lib/format';
import { Dialog } from './Dialog';
import { FieldError, FormErrors } from './FormErrors';
import type { FormProblem } from './FormErrors';

interface ColumnDialogProps {
  /** The column being edited, or null when adding one. */
  column: BoardColumn | null;
  /** Place of the column on the board, from 0. */
  index: number;
  total: number;
  cardCount: number;
  onSave: (title: string) => Promise<void>;
  onMove: (delta: -1 | 1) => Promise<void>;
  onDelete: () => Promise<void>;
  onClose: () => void;
}

export function ColumnDialog({ column, index, total, cardCount, onSave, onMove, onDelete, onClose }: ColumnDialogProps) {
  const [title, setTitle] = useState(column?.title ?? '');
  const [problems, setProblems] = useState<FormProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const run = async (action: () => Promise<void>, keepOpen = false, field?: string) => {
    setBusy(true);
    setProblems([]);
    try {
      await action();
      if (keepOpen) setBusy(false);
    } catch (reason) {
      setProblems([{ field, message: reason instanceof Error ? reason.message : 'The column could not be changed. Try again.' }]);
      setBusy(false);
    }
  };

  const nameProblem = problems.find((p) => p.field === 'column-title')?.message;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setProblems([{ field: 'column-title', message: `Column name is empty. Type a name for the column, up to ${LIMITS.columnTitleMax} characters.` }]);
      return;
    }
    void run(() => onSave(title), false, 'column-title');
  };

  return (
    <Dialog title={column ? 'Edit column' : 'New column'} onClose={onClose} initialFocusRef={titleRef}>
      <form onSubmit={submit} noValidate>
        <FormErrors problems={problems} />
        <div className="field">
          <label htmlFor="column-title">Column name</label>
          <input
            id="column-title"
            ref={titleRef}
            value={title}
            maxLength={LIMITS.columnTitleMax}
            aria-invalid={nameProblem ? true : undefined}
            aria-describedby={nameProblem ? 'column-title-error' : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
          <FieldError id="column-title-error" message={nameProblem} />
        </div>
        <div className="dialog-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {column ? 'Save column' : 'Add column'}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
        {column && (
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              disabled={busy || index === 0}
              onClick={() => void run(() => onMove(-1), true)}
            >
              <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
              Move left
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || index >= total - 1}
              onClick={() => void run(() => onMove(1), true)}
            >
              Move right
              <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
            {!confirming && (
              <button
                type="button"
                className="btn btn-text btn-danger"
                disabled={busy || total <= 1}
                onClick={() => setConfirming(true)}
              >
                Delete column
              </button>
            )}
          </div>
        )}
        {column && total <= 1 && <p className="hint">A board needs at least one column.</p>}
        {column && confirming && (
          <div className="confirm-box">
            <p>
              {cardCount > 0
                ? `Deleting "${column.title}" also deletes its ${formatCount(cardCount, 'card')}. This cannot be undone.`
                : `Delete the empty column "${column.title}"?`}
            </p>
            <div className="dialog-actions">
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void run(onDelete)}>
                {cardCount > 0 ? `Delete column and ${formatCount(cardCount, 'card')}` : 'Delete column'}
              </button>
              <button type="button" className="btn btn-text" onClick={() => setConfirming(false)}>
                Keep column
              </button>
            </div>
          </div>
        )}
      </form>
    </Dialog>
  );
}
