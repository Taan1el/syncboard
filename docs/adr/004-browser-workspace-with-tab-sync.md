# ADR 004: A browser workspace that syncs between tabs

## Status
Accepted

## Context
The Pages build only ran sample data with scripted collaborators, so nobody could use it for their own boards, and boards could not be created from the interface. A person who wants a private board does not want a server, an account or an upload. Their own tabs should still agree with each other, including who is editing which card.

The hub on the server works because one process sees every write. Browser tabs have no such process.

## Decision
- Boards live in IndexedDB, one record per board with its columns, cards and recent activity, so one transaction is one consistent change.
- Every write names the revision it was based on and is refused if the saved revision differs. Revisions come from one counter for the whole workspace and are never reused, so a delete, a replace or a clear also makes older tabs stale.
- Tabs tell each other about changes over a BroadcastChannel. The notice carries the board and its new revision, and the receiving tab reloads that board. Presence and card locks use the hub's own frames over the same channel and are not saved.
- Card operations reuse `applyOp`, `parseClientMessage` and the `Services` contract. A workspace board defines its own columns, so `ColumnId` is a string, and cards may carry labels and a due date. The server keeps the four fixed columns and ignores both.
- Import checks the whole file before anything is saved and states counts before it replaces anything. Trello lists become columns, and archived lists and cards are skipped and counted.

## Consequences
- A tab that missed an update gets an error and the newer board instead of silently overwriting it. The cost is that the person repeats the change.
- Locks have no single owner. Two tabs taking one lock in the same instant is settled by the earlier lock time, and the loser is told. A tab that goes silent loses its locks after 20 seconds.
- Sync is between tabs of one browser on one device. Sharing with other people needs the server version.
- Clearing site data deletes the workspace. The page reminds the person to export a backup after changes.
