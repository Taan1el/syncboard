import { useEffect, useRef, useState } from 'react';
import { FieldError, FormErrors } from './FormErrors';
import type { FormProblem } from './FormErrors';
import { LIMITS } from '../../../shared/types';
import type { BoardColumn, CanvasCard, ColumnId } from '../../../shared/types';

export interface CardDraft {
  title: string;
  content: string;
  column: ColumnId;
  /** Only set when the board keeps labels and due dates. */
  labels?: string[];
  due?: string | null;
}

interface CardDialogProps {
  /** The card being edited, or null when creating one. */
  card: CanvasCard | null;
  column: ColumnId;
  columns: readonly BoardColumn[];
  /** Show the label and due date fields. */
  rich?: boolean;
  onSave: (draft: CardDraft) => void;
  onDelete: () => void;
  onClose: () => void;
}

/** "bug, urgent" to ["bug", "urgent"]: trimmed, without empty entries or repeats. */
export function parseLabels(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(',')) {
    const label = part.trim();
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

export function CardDialog({ card, column, columns, rich = false, onSave, onDelete, onClose }: CardDialogProps) {
  const [title, setTitle] = useState(card?.title ?? '');
  const [content, setContent] = useState(card?.content ?? '');
  const [col, setCol] = useState<ColumnId>(card?.column ?? column);
  const [labels, setLabels] = useState((card?.labels ?? []).join(', '));
  const [due, setDue] = useState(card?.due ?? '');
  const [confirming, setConfirming] = useState(false);
  const [problems, setProblems] = useState<FormProblem[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const askRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);

  // The button that was pressed is replaced by the next step, so focus follows to the new button.
  useEffect(() => {
    if (confirming) {
      asked.current = true;
      confirmRef.current?.focus();
    } else if (asked.current) {
      askRef.current?.focus();
    }
  }, [confirming]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    titleRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  const keyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !panel.current) return;
    const items = panel.current.querySelectorAll<HTMLElement>('input, select, textarea, button:not([disabled])');
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setProblems([{ field: 'card-title', message: `Card title is empty. Type a title for the card, up to ${LIMITS.titleMax} characters.` }]);
      return;
    }
    setProblems([]);
    const draft: CardDraft = { title: title.trim(), content: content.trim(), column: col };
    if (rich) {
      draft.labels = parseLabels(labels);
      draft.due = due || null;
    }
    onSave(draft);
  };

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={panel}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        onKeyDown={keyDown}
      >
        <h2 id="dialog-title">{card ? 'Edit card' : 'New card'}</h2>
        <form onSubmit={submit} noValidate>
          <FormErrors problems={problems} />
          <div className="field">
            <label htmlFor="card-title">Title</label>
            <input
              id="card-title"
              ref={titleRef}
              value={title}
              maxLength={LIMITS.titleMax}
              aria-invalid={problems.length ? true : undefined}
              aria-describedby={problems.length ? 'card-title-error' : undefined}
              onChange={(e) => setTitle(e.target.value)}
            />
            <FieldError id="card-title-error" message={problems[0]?.message} />
          </div>
          <div className="field">
            <label htmlFor="card-content">{rich ? 'Description' : 'Details'}</label>
            <textarea
              id="card-content"
              rows={4}
              value={content}
              maxLength={LIMITS.contentMax}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="card-column">Column</label>
            <select id="card-column" value={col} onChange={(e) => setCol(e.target.value as ColumnId)}>
              {columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>
          {rich && (
            <>
              <div className="field">
                <label htmlFor="card-labels">Labels</label>
                <input
                  id="card-labels"
                  value={labels}
                  aria-describedby="card-labels-hint"
                  onChange={(e) => setLabels(e.target.value)}
                />
                <p id="card-labels-hint" className="hint">
                  Separate labels with commas. Up to {LIMITS.labelsMax} labels of {LIMITS.labelMax} characters.
                </p>
              </div>
              <div className="field">
                <label htmlFor="card-due">Due date</label>
                <input id="card-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
              </div>
            </>
          )}
          <div className="dialog-actions">
            <button type="submit" className="btn btn-primary">
              {card ? 'Save card' : 'Add card'}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            {card && !confirming && (
              <button type="button" className="btn btn-text btn-danger" ref={askRef} onClick={() => setConfirming(true)}>
                Delete card
              </button>
            )}
            {card && confirming && (
              <>
                <button type="button" className="btn btn-danger" ref={confirmRef} onClick={onDelete}>
                  {rich ? 'Delete card for good' : 'Delete for everyone'}
                </button>
                <button type="button" className="btn btn-text" onClick={() => setConfirming(false)}>
                  Keep card
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
