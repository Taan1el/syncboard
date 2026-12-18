# SyncBoard

SyncBoard is a real-time kanban board. People open the same board, drag cards between columns, edit them, and see each other's moves, edits and locks as they happen over a WebSocket. Boards, cards and the activity feed are stored in SQLite, so they survive a server restart. It suits small teams who want a shared board they can host themselves with one Node process.

[![CI](https://github.com/Taan1el/syncboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Taan1el/syncboard/actions/workflows/ci.yml)
[![Pages](https://github.com/Taan1el/syncboard/actions/workflows/pages.yml/badge.svg)](https://github.com/Taan1el/syncboard/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Live page:** https://taan1el.github.io/syncboard/

The page runs entirely in your browser and has two data sources. **Sample data** runs the same room logic the server uses (`shared/hub.ts`) in the page, with three scripted collaborators (Mari, Karl and Liis) who lock, move and release cards every few seconds; "Reset sample data" restores the starting board. **Your workspace** is a private kanban board you can use for real: boards, columns and cards are saved in your browser, your own tabs stay in sync, and nothing is sent anywhere. See [Use it with your own data](#use-it-with-your-own-data). Sync is between tabs of this browser only; working with other people needs the server version below.

## Screenshots

![Release board with four columns, the presence strip and the activity rail](docs/screenshots/01-board.png)

More: [the edit dialog while a collaborator holds another card](docs/screenshots/02-edit-card.png) and [the board at phone width](docs/screenshots/04-mobile.png).

The board comes first. Each column is a flat list under a heavy ink rule, cards are plain rows separated by hairlines with a visible drag handle, a presence strip under the header lists who is on the board, and the activity feed sits in a slim right rail that folds into a toggle on narrow screens.

## Features

- **Four columns** (Backlog, In progress, In review, Done) per board, with cards that have a title and details.
- **Drag and drop or keyboard**: drag a row, or focus its handle and press the arrow keys. Up and down reorder, left and right change column. The edit dialog also has a column select for touch screens.
- **Presence**: a strip shows who is on the board and who has a card open.
- **Card locks**: opening a card for editing locks it for everyone else until you save, cancel or disconnect.
- **Activity feed**: the last 30 changes with who made them, newest first.
- **Reconnect with backoff**: after a dropped connection the client retries after 1 s, 2 s, 4 s, 8 s and then every 10 s, and rejoins the board each time.
- **Persistence**: SQLite in WAL mode; cards, positions and activity survive restarts.
- **REST API** for listing boards, cards and activity and for creating boards and cards.
- **GitHub Pages page** with deterministic sample data and a private workspace in the browser (see below).
- **Your workspace** (Pages build): create, rename and delete boards; add, rename, reorder and delete columns; cards with a title, description, labels and a due date, stored in IndexedDB.
- **Sync between your tabs**: two tabs of the same browser show each other's changes, presence and card locks live. A tab that missed a change cannot overwrite newer data.
- **Import and export**: a versioned board file (JSON), a CSV of the cards, and import of a Trello board export.
- **Offline**: after the first visit the page loads without a network, and an update shows a notice instead of reloading by itself.

## Use it with your own data

Open the [live page](https://taan1el.github.io/syncboard/) and choose **Your workspace** under Data source. There is nothing to install, no account and no key.

**What to import.** Import file takes either of these:
- A SyncBoard file: JSON with `"format": "syncboard.workspace"`, `"version": 1` and a `boards` list. Each board lists its columns (with ids) and its cards (each pointing to a column id). Export all boards writes one, so it is the easiest way to see the shape.
- A Trello board export (Trello menu, Print and export, Export as JSON). Lists become columns in Trello's order. Cards keep their name, description, labels and due date (as the UTC calendar date). Archived lists, archived cards and cards in archived lists are skipped, and the dialog says how many of each. Checklists, attachments, comments and members are not imported.

The whole file is checked before anything is saved. A problem is reported with the file name, the path inside the file and what was expected, for example `boards[0].cards[1].due: expected a date written as YYYY-MM-DD or null, got "tomorrow"`, and nothing changes. When your workspace already has boards, you choose between adding the file's boards and replacing everything, and the dialog states the counts of both before you confirm.

**What you get.**
- Boards, columns and cards you can edit, reorder and delete, with labels and due dates. A due date in the past is marked "overdue".
- Moves by drag, or by keyboard: focus a card's handle and press the arrow keys. Up and down reorder, left and right change column, and focus stays on the handle.
- Export board and Export all boards (JSON, the same format Import reads), and Export cards as CSV (one row per card in column order; a cell that starts with `=`, `+`, `-` or `@` gets a leading quote so a spreadsheet does not run it).
- Live sync between tabs: add a card in one tab and it appears in the other; open a card in one tab and it shows as being edited in the other; close a tab and its locks are released.

**What stays on your machine.** Everything. Boards are saved in this browser's IndexedDB for this site; nothing is uploaded, there is no account, and the page's content security policy allows no other host. Clearing site data or switching browser removes them, so a quiet reminder with an Export link shows while there are changes since your last full export. Clear workspace deletes everything after asking, and also works when saved data cannot be read.

**What this is not.** Sync is between tabs of this browser only. It does not share a board with another person or another device; that needs the server version of SyncBoard in this repository.

## Getting started

### Prerequisites
- Node.js 22.13 or newer (the server uses the built-in `node:sqlite` module, which is still marked experimental)
- npm 10 or newer

### Install
```bash
git clone https://github.com/Taan1el/syncboard.git
cd syncboard
npm install
```

### Run
```bash
npm run dev
```
This starts the server on port 4000 and the Vite dev server on port 5173. Open **http://localhost:5173**. Open it in two windows to see changes appear in both.

### Run a production build
```bash
npm run build
npm start
```
The server serves the built client from `client/dist` and the WebSocket at `/ws`, all on port 4000.

### Environment variables
Nothing is required for the defaults above. See `server/.env.example` and `client/.env.example`.

| Variable | Used by | Default | Purpose |
|---|---|---|---|
| `PORT` | server | `4000` | Port for HTTP and WebSocket. |
| `SYNCBOARD_DB` | server | `data/syncboard.db` under the working directory | SQLite file. `data/` and `*.db` are git-ignored. |
| `CLIENT_DIST` | server | `client/dist` | Directory with the built client. |
| `LOG_LEVEL` | server | `info` (`silent` under test) | Level of the JSON logs: `trace`, `debug`, `info`, `warn`, `error`, `fatal` or `silent`. |
| `SYNCBOARD_TRUST_PROXY` | server | off | Number of reverse proxies in front of the server (1 to 10). Only then is `X-Forwarded-For` used for the client address. A value that is not a whole number stops the server at start. |
| `SYNCBOARD_CORS_ORIGINS` | server | none | Comma separated origins, such as `https://app.example.com`, that may call `/api` from another site. Empty means no cross-origin access. `*` and `null` are refused. |
| `SYNCBOARD_RATE_WINDOW_SECONDS` | server | `60` | Length of the rate limit window. |
| `SYNCBOARD_RATE_READS` | server | `600` | `GET` requests per client in a window. |
| `SYNCBOARD_RATE_WRITES` | server | `60` | `POST` requests per client in a window. |
| `VITE_API_TARGET` | client (dev only) | `http://localhost:4000` | Where the Vite dev server proxies `/api` and `/ws`. |

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Server (with `tsx watch`) and Vite dev server together. |
| `npm run build` | Compiles the server to `server/dist` and builds the client to `client/dist`. |
| `npm start` | Runs the compiled server. |
| `npm run build:pages` | Builds the client in demo mode with the `/syncboard/` base path. |
| `npm run lint` | Type-checks server and client. |
| `npm test` | Runs the server and client test suites. |

## How it works

```
browser --ws /ws--> WebSocketService --> Hub --> SqliteStore --> data/syncboard.db
browser --REST-----> Express routes   --> Hub.run
demo page ---------------------------> Hub --> MemoryStore   (same Hub, no network)
workspace tabs --BroadcastChannel--> LocalWorkspace --> IndexedDB   (no server, same frames)
```

- **Hub** (`shared/hub.ts`) holds the room logic and does no I/O: who is on which board, who holds which lock, and what each operation turns into. Feed it a frame and it returns the frames to send and to whom.
- **Board rules** (`shared/board.ts`) apply one operation to the cards of a board: create, move, update, lock, unlock, delete. The client reuses the same function to apply what the server broadcasts.
- **Validation** (`shared/validate.ts`) turns untrusted frames into typed messages or a readable error.
- **Stores**: `SqliteStore` runs one transaction per operation; `MemoryStore` serves the demo and the tests.

### Sync model

- **Order**: operations are applied in the order the server receives them and broadcast to everyone on the board, including the sender. The sender applies its own move optimistically and applies the confirmation again later, which changes nothing.
- **Conflicts**: there is no version check. If two people move or edit the same card, the later write wins. The card's `version` becomes `max(stored, sent) + 1` and is shown for information only. The only thing that rejects an operation is another person's lock; the sender gets an error message and a fresh copy of the board.
- **Locks**: opening a card sends a lock. Saving, cancelling, deleting or disconnecting releases it. A connection that goes silent is closed after 45 seconds (clients send a heartbeat every 15), which releases its locks.
- **Reconnects**: the client retries with backoff and rejoins the board, then takes the server's state. Changes made while disconnected are not queued; frames sent while the socket is closed are dropped.
- **Restarts**: cards, positions and activity are in SQLite. Presence and locks are in memory and every lock is cleared when the server starts.
- **Text edits** are whole-field replacements. Two people cannot merge edits to the same card; the lock exists so that does not happen by accident.

### Browser workspace

The workspace reuses the hub's frames (`join_board`, `card_move`, `board_sync`, `card_locked`, `presence_update`), its validation and its board rules, and plugs into the same `Services` contract the page already uses for the server and the sample room. What differs is who decides. The server has one hub that sees every write. Tabs have no such owner, so IndexedDB decides.

- **Storage**: each board is one record holding its columns, cards and recent activity. Every write is one transaction that names the revision it was based on. The revision comes from one counter for the whole workspace and is never reused, not even after a delete, an import or a clear.
- **Stale tabs**: if the saved revision is not the one the tab last saw, nothing is written. The tab shows the latest board and says the change was not saved, so a tab that missed an update cannot overwrite newer data. Edits are whole-field replacements, as on the server.
- **Other tabs**: after a write the tab sends a notice over a BroadcastChannel and the others reload that board. Presence and card locks travel over the same channel and are not saved. If two tabs take the same lock at the same moment, the earlier one keeps it and the other is told.
- **Names**: tabs share your display name, so a second tab becomes "You 2" and so on, which is what lets a lock tell its owner.
- **Closed or frozen tabs**: a closing tab says goodbye and its locks go with it. A tab that goes silent is dropped after 20 seconds.
- **Without BroadcastChannel**: the workspace still works and the page says that tabs will not update each other.
- **Unreadable data**: every record is checked when it is read. A damaged record is reported by board and field, and Clear workspace still works.

### Project layout

```
shared/            Types, validation, board rules, Hub, MemoryStore, sample data, collaborator script
server/src/        Express app, WebSocket service, SQLite schema and store, REST controller
server/test/       API, rules, hub, persistence and live WebSocket tests
client/src/        App, components, services (WebSocket and demo), lib (state, moves, formatting)
client/src/local/  Browser workspace: IndexedDB store, tab sync, board files, Trello import, CSV, offline worker
client/src/test/   Component, reducer, helper, reconnect, workspace and file tests
docs/adr/          Decision records
```

## API reference

Responses are `{ "success": true, "data": ... }`. Failures are problem documents (`application/problem+json`, RFC 9457) that also keep the older fields: `{ "type": "about:blank", "title": "Bad Request", "status": 400, "detail": "...", "instance": "urn:syncboard:request:<id>", "success": false, "error": "..." }`. A 500 never carries a stack trace, SQL or a file path; the details go to the log.

Every response has an `X-Request-Id`. Send your own (letters, digits, `.`, `_`, `-`, up to 64 characters) to follow a request through the logs; otherwise one is generated. API answers are sent with `Cache-Control: no-store`.

Requests are checked before they run: a body over 16 KB gets `413`, a body that is not `application/json` gets `415`, and a body with a field the route does not take, a query parameter it does not take, or a board id that is not letters, digits, `-` or `_` (64 at most) gets `400`. Past the rate limit a client gets `429` with `Retry-After`. Frames over 32 KB close the WebSocket.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Health check. |
| `GET` | `/livez` | Liveness: answers 200 while the process runs. Checks nothing else. |
| `GET` | `/readyz` | Readiness: pings the database. `503` when it cannot be reached and while the server shuts down. |
| `GET` | `/api/boards` | List boards. |
| `POST` | `/api/boards` | Create a board. Body: `title`, optional `description`. |
| `GET` | `/api/boards/:id` | One board, `404` if unknown. |
| `GET` | `/api/boards/:id/cards` | Cards of a board. |
| `POST` | `/api/boards/:id/cards` | Create a card. Body: `title`, optional `content`, `column` (default `backlog`) and `updated_by` (default `API`). Connected clients see it immediately. |
| `GET` | `/api/boards/:id/activity` | Recent changes, newest first. Optional `limit` (1 to 100, default 30). |
| `GET` | `/api/metrics` | Board count, card count, open connections and total recorded changes. |

### WebSocket frames (`/ws`)

Client to server:

| `type` | Fields |
|---|---|
| `join_board` | `board_id`, `user_name`, `color` |
| `card_create` | `title`, `content`, `column` |
| `card_move` | `id`, `column`, `index`, `version` |
| `card_update` | `id`, `title`, `content`, `version` |
| `card_lock`, `card_unlock`, `card_delete` | `id` |
| `heartbeat` | none |

Server to client: `board_sync` (board, cards, presences, activity, your client id and name), `presence_update`, `card_created`, `card_moved`, `card_updated`, `card_locked`, `card_unlocked`, `card_deleted`, `activity` and `error`. Titles are limited to 120 characters, details to 2000 and names to 40. If a requested name is taken on the board, the server adds a number.

## Testing

```bash
npm test
```

The server suite (171 tests) covers the board rules and their edge cases, frame validation, the hub, the REST routes, SQLite persistence across a restart and live WebSocket sessions, plus the response headers, body and input limits, problem responses, rate limits, probes, shutdown handler, logging and container files. The client suite (145 tests) uses React Testing Library with fake timers for the sample-room flows (adding, editing, moving, locking, deleting, switching boards, resetting the demo, error and reconnect handling), plus the reducer, the move planning and the reconnect backoff. The workspace tests run against an in-memory IndexedDB and a pair of linked fake channels standing in for two tabs: store operations, revision checks that refuse a stale write, live sync and card locks between tabs, the lock race, the board file round trip with strict validation, the Trello import against a synthetic fixture, CSV, keyboard moves across a board's own columns, and the screens for boards, columns, import, export and clearing. Other tests build the Pages site and check its Content-Security-Policy, its manifest and the behavior of its service worker.

The client suite also includes automated accessibility checks (axe, WCAG 2 A and AA rules) for the board, the card dialogs, the activity rail, the update notice and every workspace screen. jsdom cannot compute colors, so color contrast is checked outside the test suite, in a real browser at 1440, 768 and 390 pixels wide.

## Deployment

### Docker
```bash
docker compose up --build
```
Open http://localhost:4000. The image builds the client and the server, serves the client from the same process, and keeps the database in the `syncboard-data` volume at `/app/data`. The container runs as the unprivileged `node` user, so a data volume created by an earlier release is owned by `root`; change its owner to user 1000 once (for example with a one-off `chown -R 1000:1000` on its contents) before you upgrade. Its health check calls `/livez`. On SIGTERM or SIGINT the server reports not ready, stops accepting connections, closes idle and WebSocket connections, closes the database and exits; it is forced to exit after 10 seconds. Logs are JSON lines on stdout with a request id, and passwords, tokens, cookies and authorization headers are redacted. CI builds the image on every push to `main`, starts it, and checks `/livez`, `/readyz`, the page headers and that it is not running as root.

### GitHub Pages
`.github/workflows/pages.yml` builds `npm run build:pages` and deploys `client/dist`. The deploy job only runs when the repository is public.

The Pages build is a local-first app. It carries a Content-Security-Policy meta tag that allows only its own origin (a test asserts the built `index.html` has it and names no external URL), a web app manifest and a service worker. The page workspace asks the browser once, after the first save, to keep its data when space runs low, and says plainly whether it agreed; if the browser refuses a write because storage is full, the message tells you to export a backup file and free space. The worker fetches the start page from the network first and falls back to its cached copy offline, precaches with fresh requests, and deletes older caches when it activates. When a new version is installed and waiting, the page shows "A new version is ready." with a Reload button; it never reloads by itself, so typing in a dialog is not lost.

## Design notes and limitations

- Type is Epilogue for headings, Karla for text and Inconsolata for numbers, all self-hosted. One blue accent; green and amber appear only as status dots and labels. No gradients and no shadows except on the dialog and the message toast.
- The server is a single process. Presence and locks live in its memory, so running several instances behind a load balancer would need a shared bus that is not built.
- There is no authentication. Anyone who can reach the server can join any board under any name. The rate limit counts requests by client address, so put the server behind a proxy that sets `SYNCBOARD_TRUST_PROXY` correctly, or accept that every client behind one proxy shares one budget. WebSocket frames are not rate limited.
- Last write wins. There is no undo, and no merging of text edits.
- The live client waits for a fresh board sync after reconnect before sending edits. Open card drafts stay in the dialog; an edit lock is requested again before saving. Edits are not queued while disconnected.
- The `node:sqlite` module is experimental in Node 22 and 24.
- On the server, boards are created through the API. In the browser workspace they are created from the page.
- Touch screens cannot drag rows (HTML drag and drop does not fire for touch); they use the column select in the edit dialog. Reordering inside one column without dragging is possible only with the arrow keys on a card's handle.
- The activity feed keeps the last 30 entries in view and shows times in UTC.

## Roadmap

- Create and rename boards from the interface of the server version, as the browser workspace already does.
- Touch-friendly dragging.
- Optional access token for the server.
- Queue edits made while offline and replay them on reconnect.

## License

MIT, see [LICENSE](LICENSE).
