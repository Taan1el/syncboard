# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.2.0] - 2026-12-18

### Added
- `GET /livez` (always 200 while the process runs) and `GET /readyz` (pings the database; 503 while the database is unreachable and while the server shuts down). `/api/health` stays.
- JSON logs on stdout with a request id per request. A valid `X-Request-Id` from the caller is used and echoed, otherwise one is generated. Passwords, tokens, cookies and authorization headers are redacted. Logs are quiet under test; `LOG_LEVEL` sets the level.
- Rate limits on the API: 600 `GET` and 60 `POST` requests per client address per minute by default, answered with `429` and `Retry-After`. `SYNCBOARD_RATE_WINDOW_SECONDS`, `SYNCBOARD_RATE_READS` and `SYNCBOARD_RATE_WRITES` change them.
- `SYNCBOARD_TRUST_PROXY` (a hop count, off by default) and `SYNCBOARD_CORS_ORIGINS` (an exact list of origins, none by default). A bad value stops the server at start with a message that names it.
- A graceful shutdown on SIGTERM and SIGINT: readiness fails first, idle and WebSocket connections are closed, the database is closed, and the process exits after 10 seconds at the latest.
- The workspace asks the browser once, after the first save, to keep its data when space runs low, and says plainly whether it agreed.
- A summary with a link to the field when a card, board or column form fails, and an explanation beside the name field when it is emptied. Typed values are kept.
- Tests for each of these, for the full-storage path, for blocked and upgraded database connections, and for focus after a delete.

### Changed
- Errors from the API are `application/problem+json` documents (`type`, `title`, `status`, `detail`, and `instance` for the request). `success` and `error` are still in the body.
- The API refuses what it does not take: a body over 16 KB (413), a body that is not JSON (415), unknown body fields, unknown query parameters and malformed board ids (400). The body limit was 100 KB.
- WebSocket frames over 32 KB close the connection.
- CORS is off unless origins are listed. It was open to every origin.
- The Docker image runs as the `node` user and its health check calls `/livez` with node. A data volume created by an earlier release is owned by root and needs its owner changed to user 1000. CI also checks `/livez`, `/readyz`, the page headers and that the container is not root.
- SQLite connections set `synchronous=NORMAL` and a 5 second busy timeout, next to WAL and foreign keys.
- Deleting a card, a column or any item that held focus moves focus to the next card or the column heading, and the delete confirmation moves focus to the button that replaces the one pressed.
- A message that appears over the focused control scrolls the control back into view.
- The card form no longer relies on the browser's own required-field bubble.

### Fixed
- After a WebSocket reconnect the live client waits for a fresh board sync before sending edits, asks for the edit lock again for an open draft, and saves against the card's current version. The sample data and the browser workspace are not affected.
- The activity feed refuses a `limit` that is not a whole number from 1 to 100.
- A full browser storage, or any other refused write, now says what to do (export a backup file, free space) and leaves the board as it was. A name or data source choice that cannot be saved is reported too.

### Security
- Responses carry Content-Security-Policy (the Pages policy plus `object-src 'none'` and `frame-ancestors 'none'`), HSTS, nosniff, Referrer-Policy `strict-origin-when-cross-origin`, a Permissions-Policy denying camera, microphone and geolocation, and Cross-Origin-Opener-Policy `same-origin`. `X-Powered-By` is gone and API answers are `no-store`.
- A 500 returns a generic body; stack traces, SQL and file paths stay in the log.
- Workflow actions are pinned to commit SHAs.

## [1.1.0] - 2026-12-13

### Added
- A private workspace on the GitHub Pages page, next to the sample data. Boards, columns and cards are saved in the browser (IndexedDB) and nothing is uploaded. Boards can be created, renamed and deleted; columns can be added, renamed, reordered and deleted; cards have a title, a description, labels and a due date, and a date in the past is marked overdue.
- Live sync between tabs of the same browser: changes, presence and card locks show up in the other tab, a closed tab releases its locks, and a tab that missed an update cannot overwrite newer data. Its change is refused with a message and the newer board is shown.
- Import of a SyncBoard board file (versioned JSON, checked completely, with the file name, path and expected value for each problem) and of a Trello board export (lists become columns; archived lists, archived cards and cards in archived lists are skipped and counted). The dialog states counts before an import adds to or replaces the workspace.
- Export of the current board or all boards as JSON, and of the cards as CSV. A backup reminder shows while there are changes since the last full export.
- Offline use after the first visit, a manifest, and a notice ("A new version is ready.") with a Reload button when an update is waiting. The page never reloads by itself.
- A Content-Security-Policy for the Pages build that allows only its own origin, with a test on the built page.
- A readable message and a working Clear workspace when saved data cannot be read.
- One line in the page and the README that sync is between tabs of this browser only, and that working with other people needs the server version.
- Tests for the store, revision checks, tab sync and locks, file import and export, the Trello import, CSV, keyboard moves and the new screens, including accessibility checks.
- A test that reads the stylesheet for every container that can scroll and checks it is reachable from the keyboard in the board and both card dialogs. Real-browser contrast and scroll checks at three widths found nothing to fix.
- Automated accessibility tests (axe, WCAG 2 A and AA rules) for the board, the edit and new card dialogs and the activity rail, plus a check that every drag handle has a name and works from the keyboard. Color contrast is verified outside jsdom. The checks found no violations in the current UI, so no product code changed.

### Fixed
- Moving a card to another column with the arrow keys dropped focus from its handle, so a second key press did nothing. Focus now stays on the handle.

## [1.0.0] - 2026-10-02

### Added
- Kanban boards with four columns (Backlog, In progress, In review, Done), replacing the free-form x/y canvas of the first commits. Cards keep a dense position inside their column.
- Drag and drop between and within columns, plus arrow-key moves on each card's handle and a column select in the edit dialog.
- Card locks: opening a card locks it for other people, and closing the dialog, deleting the card or dropping the connection releases it. The server clears every lock when it starts.
- A presence strip showing who is on the board and who has a card open, and an activity feed with the last 30 changes (stored in SQLite).
- Frame validation with readable errors for unknown message types, long titles, bad column ids and malformed versions.
- `GET /api/boards/:id/activity`, and `POST /api/boards/:id/cards` now goes through the same rules and broadcasts to connected clients.
- Heartbeats every 15 seconds; the server closes connections that stay silent for 45 seconds.
- Reconnect with backoff (1 s up to 10 s) and a fresh board sync after every reconnect.
- A shared room hub (`shared/hub.ts`) used by the server, the tests and the browser demo, with an in-memory store.
- GitHub Pages demo that runs the hub in the browser with sample boards and three scripted collaborators, a demo bar and a "Reset sample data" control.
- Server tests for the board rules, validation, hub, REST routes, persistence across a restart and live WebSocket sessions; client tests with React Testing Library and fake timers.
- Pages workflow, a `build:pages` script, a CI matrix on Node 22 and 24 that also runs `build:pages`, and a Docker build job.
- MIT license, package metadata, `.env.example` files for the client and the server, and rewritten decision records.
- Self-hosted Epilogue, Karla and Inconsolata fonts and a new interface: columns under heavy rules, rows instead of cards, a presence strip and an activity rail.

### Fixed
- The Docker image started `server/dist/index.js`, which the build never produced. It now runs the compiled server and serves the built client.
- `.gitignore` only matched `data/*.db` at the repository root, while the server run through npm writes its database under `server/data`. The database file and its WAL files are now ignored everywhere.
- An old database from the free-form canvas version is detected through `PRAGMA user_version` and rebuilt instead of failing on the new card shape.
- A rejected move or edit now shows the server's message in the page and restores the server's version of the board, instead of a browser alert and a board that had drifted.
- The README no longer lists live cursors, sub-millisecond latency and 60 fps dragging, which the code never provided or measured.
