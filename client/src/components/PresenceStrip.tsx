import { useState } from 'react';
import type { UserPresence } from '../../../shared/types';
import type { ConnectionStatus } from '../services/types';
import { formatCount, initials, pluralize } from '../lib/format';
import { FieldError } from './FormErrors';

interface PresenceStripProps {
  presences: UserPresence[];
  clientId: string | null;
  status: ConnectionStatus;
  retryInMs?: number;
  name: string;
  onRename: (name: string) => void;
  /** Each entry is a tab of this browser rather than another person. */
  tabs?: boolean;
}

function statusText(status: ConnectionStatus, retryInMs?: number, tabs?: boolean): string {
  if (status === 'open') return tabs ? 'Saved in this browser' : 'Connected';
  if (status === 'connecting') return 'Connecting';
  const secs = Math.max(1, Math.round((retryInMs ?? 0) / 1000));
  return `Reconnecting in ${secs} ${pluralize(secs, 'second')}`;
}

export function PresenceStrip({ presences, clientId, status, retryInMs, name, onRename, tabs = false }: PresenceStripProps) {
  const [draft, setDraft] = useState(name);
  const [problem, setProblem] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next = draft.trim();
    if (!next) {
      setProblem('Name is empty. Type your name, up to 40 characters.');
      return;
    }
    setProblem('');
    if (next !== name) onRename(next);
  };

  // Leaving the field empty is not an error: the name that was in use comes back.
  const leave = (e: React.FormEvent) => {
    if (draft.trim()) {
      submit(e);
      return;
    }
    setDraft(name);
    setProblem('');
  };

  return (
    <section className="presence" aria-label={tabs ? 'Tabs on this board' : 'People on this board'}>
      <div className="presence-people">
        <span className="presence-count">
          {tabs ? formatCount(presences.length, 'tab') : formatCount(presences.length, 'person', 'people')} here
        </span>
        <ul className="presence-list">
          {presences.map((p) => {
            const me = p.client_id === clientId;
            return (
              <li key={p.client_id} className="person">
                <span className="avatar" aria-hidden="true">
                  {initials(p.user_name)}
                  <span className={p.editing ? 'dot dot-warn' : 'dot dot-ok'} />
                </span>
                <span className="person-name">
                  {p.user_name}
                  {me ? (tabs ? ' (this tab)' : ' (you)') : ''}
                </span>
                {p.editing && <span className="person-note">editing</span>}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="presence-side">
        <span className="conn">
          <span className={status === 'open' ? 'dot dot-ok' : 'dot dot-warn'} aria-hidden="true" />
          {statusText(status, retryInMs, tabs)}
        </span>
        <form className="name-form" onSubmit={submit}>
          <div className="field">
            <label htmlFor="your-name">Your name</label>
            <input
              id="your-name"
              value={draft}
              maxLength={40}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'your-name-error' : undefined}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={leave}
            />
            <FieldError id="your-name-error" message={problem || undefined} />
          </div>
        </form>
      </div>
    </section>
  );
}
