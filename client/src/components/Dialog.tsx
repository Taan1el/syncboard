import { useId, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { useDialog } from '../lib/useDialog';

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Gets focus when the dialog opens. Defaults to the first control. */
  initialFocusRef?: RefObject<HTMLElement | null>;
}

/** The modal used by the board, column and import screens: same look as the card dialog, with focus kept inside and restored on close. */
export function Dialog({ title, onClose, children, initialFocusRef }: DialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialog(panel, onClose, initialFocusRef);
  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

interface ConfirmDialogProps {
  title: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}

/** A question with a destructive answer. The safe button is first and has focus. */
export function ConfirmDialog({ title, confirmLabel, busy, onConfirm, onClose, children }: ConfirmDialogProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog title={title} onClose={onClose} initialFocusRef={cancel}>
      <div className="dialog-body">{children}</div>
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={busy}>
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
