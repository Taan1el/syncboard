import { useRef, useState } from 'react';
import { LIMITS } from '../../../shared/types';
import type { Board } from '../../../shared/types';
import { Dialog } from './Dialog';
import { FieldError, FormErrors } from './FormErrors';
import type { FormProblem } from './FormErrors';

const NAME_EMPTY = `Board name is empty. Type a name for the board, up to ${LIMITS.boardTitleMax} characters.`;

interface BoardDialogProps {
  /** The board being renamed, or null when creating one. */
  board: Board | null;
  onSave: (title: string, description: string) => Promise<void>;
  onDelete?: () => void;
  onClose: () => void;
}

export function BoardDialog({ board, onSave, onDelete, onClose }: BoardDialogProps) {
  const [title, setTitle] = useState(board?.title ?? '');
  const [description, setDescription] = useState(board?.description ?? '');
  const [problems, setProblems] = useState<FormProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setProblems([{ field: 'board-title', message: NAME_EMPTY }]);
      return;
    }
    setBusy(true);
    setProblems([]);
    try {
      await onSave(title, description);
    } catch (reason) {
      setProblems([{ message: reason instanceof Error ? reason.message : 'The board could not be saved. Try again.' }]);
      setBusy(false);
    }
  };

  const nameProblem = problems.find((p) => p.field === 'board-title')?.message;

  return (
    <Dialog title={board ? 'Rename board' : 'New board'} onClose={onClose} initialFocusRef={titleRef}>
      <form onSubmit={submit} noValidate>
        <FormErrors problems={problems} />
        <div className="field">
          <label htmlFor="board-title">Board name</label>
          <input
            id="board-title"
            ref={titleRef}
            value={title}
            maxLength={LIMITS.boardTitleMax}
            aria-invalid={nameProblem ? true : undefined}
            aria-describedby={nameProblem ? 'board-title-error' : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
          <FieldError id="board-title-error" message={nameProblem} />
        </div>
        <div className="field">
          <label htmlFor="board-description">Description</label>
          <input
            id="board-description"
            value={description}
            maxLength={LIMITS.boardDescriptionMax}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="dialog-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {board ? 'Save board' : 'Create board'}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          {board && onDelete && (
            <button type="button" className="btn btn-text btn-danger" onClick={onDelete}>
              Delete board
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
