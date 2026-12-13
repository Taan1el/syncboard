import { useRef, useState } from 'react';
import { LIMITS } from '../../../shared/types';
import type { Board } from '../../../shared/types';
import { Dialog } from './Dialog';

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
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Enter a board name.');
      titleRef.current?.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave(title, description);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The board could not be saved.');
      setBusy(false);
    }
  };

  return (
    <Dialog title={board ? 'Rename board' : 'New board'} onClose={onClose} initialFocusRef={titleRef}>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="board-title">Board name</label>
          <input
            id="board-title"
            ref={titleRef}
            value={title}
            maxLength={LIMITS.boardTitleMax}
            onChange={(e) => setTitle(e.target.value)}
          />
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
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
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
