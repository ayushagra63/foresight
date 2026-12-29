# Golden fixture contract (`fixtures/todo-app`)

This file is for Foresight developers. It never enters a world: worlds are built from the repository that
`scripts/build-repo.mjs` generates, and that repository contains only the app.

Hashed (see `docs/acceptance.sha256`; change only on purpose): `acceptance.test.ts`,
`expected.json`, `oracles/*`, `tickets/*`. Everything else is implementation.

## Layout

| Path | What |
| --- | --- |
| `history/NNNN-*.patch` | the app's history as `git format-patch` output, about 40 commits, replayed in order |
| `scripts/build-repo.mjs <dest>` | replays `history/` into a new git repo at `<dest>`; byte-identical HEAD every time |
| `designs/A.patch`, `designs/B.patch` | today's change T0 ("add due dates and sort by them"), against the history HEAD |
| `designs/A-utc.patch` | A plus the UTC fix, against the history HEAD (world A′) |
| `fixes/A-utc.patch` | the UTC fix alone, against A (the small change the report proposes) |
| `tickets/T0.json`, `tickets/F1..F5.json` | today's ticket and the 5 future tickets (brief §5.4 schema) |
| `oracles/run.mjs`, `oracles/*.oracle.mjs` | HTTP-boundary acceptance tests, the same in every world |
| `reference/<world>/<ticket>.patch`, `reference/manifest.json` | hand-written reference implementations |
| `expected.json`, `README.md` | the known truth that later milestones must reproduce |

## The app at history HEAD (the base)

Node >= 22, no dependencies. `package.json` scripts: `"test": "node --test"`, `"lint": "node scripts/lint.mjs"`.
Tests call the request handler directly (no sockets), so they run inside the sandbox with no network.
`TZ` must not change any test result.

Process contract (the oracle harness depends on it exactly):

- `node src/server.js` starts the server. Environment:
  - `SOCKET`: listen on this unix socket path (else `PORT`, default 3000, on 127.0.0.1);
  - `DATA_FILE`: JSON persistence file, loaded at start if it exists, rewritten (temp file + rename) after every
    mutation; unset means in memory;
  - `FAKE_NOW`: an ISO instant; when set, the clock always returns it;
  - `TZ`: production runs with `TZ=America/New_York` (README of the app says so).
- When ready it prints one line starting with `listening ` to stdout. On SIGTERM it closes and exits 0.

HTTP API (JSON in and out; errors are `{ "error": "<message>" }`):

| Route | Behavior |
| --- | --- |
| `GET /health` | 200 `{ "ok": true }` |
| `GET /todos` | 200, a JSON array of todos, ascending `id` by default |
| `POST /todos` | 201 with the todo; body `title` (required, trimmed, 1..200 chars), `priority` (`low`/`medium`/`high`, default `medium`), `tags` (array of up to 10 strings, default `[]`) |
| `GET /todos/:id` | 200 or 404 |
| `PATCH /todos/:id` | 200 or 400 or 404; any of `title`, `done` (boolean), `priority`, `tags` |
| `DELETE /todos/:id` | 204 or 404 |
| anything else | 404 |

- A todo is `{ id, title, done, priority, tags, createdAt, updatedAt, completedAt }`; `id` is a positive integer
  assigned in order from 1; the three timestamps are ISO UTC strings (`completedAt` null until done).
- Request bodies are strict: an unknown field gives 400. Unknown query parameters are ignored.
- `GET /todos` query: `done=true|false`, `q=<text>` (case-insensitive title substring), `tag=<tag>`,
  `sort=created|title` (unknown value gives 400), optional `limit` and `offset`.

The history must not contain any of these strings (the acceptance test greps every commit):
`dueDate`, `dueAt`, `due_date`, `overdue`, `remindAt`, `/reminders`, `dueLocal`, `dueOn`, `timeZone`, `repeat`.

History shape: 35 to 45 commits, at least 30 with a `TODO-<n>:` ticket id in the subject, at least 2 authors,
author dates in 2026. Required anchor commits (evidence for the M3 forecaster):

- `TODO-7: filter todos by done status`
- `TODO-12: add priority (low, medium, high)`
- `TODO-14: search by title`
- `TODO-19: injectable clock (FAKE_NOW) for deterministic tests`
- `TODO-22: sort by title`
- `TODO-27: store createdAt as UTC; EU users saw the wrong day`
- a `ROADMAP.md` that lists, among other items, "International launch (Q3 2027)", "Mobile notifications",
  and "Recurring chores".

## Today's change T0 (both designs implement the same public interface)

`dueDate` on `POST /todos` and `PATCH /todos/:id`:

- an ISO 8601 date-time **with** an offset: `YYYY-MM-DDTHH:mm[:ss[.sss]](Z|+HH:MM|-HH:MM)`; anything else
  (date only, no offset, not a string, invalid) gives 400. `PATCH` with `null` clears it;
- every todo response has a `dueDate` key (`null` when unset). Its string format is the design's choice; oracles
  never parse it;
- `GET /todos?sort=due`: ascending by due instant, ties by `id`, todos without a due date last (by `id`);
  works with the existing filters.

Design A ("store it as text; sort in the list page"):

- stores `dueDate` as display text `YYYY-MM-DD HH:mm` in the **server's local time zone** and returns that text;
- the `sort=due` code lives inline in the list route handler and compares the strings.

Design B ("UTC timestamp plus a reusable helper"):

- stores `dueAt` (epoch milliseconds) and returns `dueDate` as `new Date(dueAt).toISOString()`;
- adds a small reusable query helper (filters and comparators by name); the list handler, including the existing
  `done`/`q`/`tag`/`sort` options, goes through it.

UTC fix (`fixes/A-utc.patch`): A stores and returns `new Date(input).toISOString()` instead of local text. The
inline string sort then stays correct. At most 10 changed lines under `src/`.

## Oracle harness

`node oracles/run.mjs <ticket> <preludeAppDir> <checkAppDir>`:

1. Prelude: start the app in `preludeAppDir` (the world before the ticket) with a fresh `DATA_FILE`,
   `FAKE_NOW = oracle.prelude.now`, `TZ=America/New_York`; run `oracle.prelude(api)`; stop it. This is the
   "production data" that exists before the ticket is implemented.
2. Check: start the app in `checkAppDir` (the world after the ticket) on the same `DATA_FILE`, with
   `FAKE_NOW = oracle.check.now`; run `oracle.check(api, ctx)`.

Exit 0 = pass. Exit 1 = an assertion failed (red for the right reason). Exit 2 = harness error (the server did not
start, crashed, or timed out). The last stdout line is a JSON result.
