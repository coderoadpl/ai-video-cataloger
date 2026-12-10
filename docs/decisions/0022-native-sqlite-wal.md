# ADR-0022: Native SQLite through `node:sqlite`, WAL for the home databases

Date: 2026-12-05 · Status: accepted · Supersedes the driver choice in
[`docs/architecture.md`](../architecture.md) Delta 3 and the "keep sql.js"
decision in [`docs/architecture-photos.md`](../architecture-photos.md) §1a ·
Extends [ADR-0002](0002-global-catalog-layer.md) (global catalog, single-writer
lock, read-only folders), [ADR-0003](0003-sqlite-data-conventions.md) (data
conventions), [ADR-0006](0006-package-manager-pnpm.md) (no install scripts) and
[ADR-0019](0019-google-drive-backup-format.md) (database snapshots in a backup)

## Context

Every database of the app — the global catalog, the photos catalog and the
per-folder catalogs — ran on `sql.js`, SQLite compiled to WebAssembly. That
driver kept the whole database in process memory and persisted by exporting the
whole file, writing it to a temporary file, syncing and renaming it. The cost of
one persisted row therefore grew with the size of the library, not with the
size of the change, as did the resident memory of each process that opened the
catalog. The architecture named this from the start ("`better-sqlite3` is
the named alternative if sql.js performance ever hurts") and the photos design
accepted it as write amplification worked around by batching.

The alternative was rejected so far for one reason: a native addon reopens the
packaging problem this app avoids on purpose (prebuilt binaries per platform and
runtime ABI, an install-script exception, a rebuild for Electron). Since then
the runtimes the app already ships gained a built-in driver: `node:sqlite`
(`DatabaseSync`) is part of Node 22 and of the Node runtime inside Electron 41.

## Evidence

A spike ran the same probes under the pinned Node 22 (bundled SQLite 3.51) and
under Electron 41, both as the main process and run-as-node (bundled SQLite
3.53). Results were identical in both runtimes unless noted.

- **Capabilities.** WAL, `synchronous`, busy timeout, UPSERT, named and
  positional parameters, BLOB as `Uint8Array`, window functions, `json_each`,
  FTS4 and FTS5, `pragma_*` table functions, `EXPLAIN QUERY PLAN`,
  `defer_foreign_keys`, `integrity_check`, `BEGIN IMMEDIATE`, multi-statement
  `exec`, `VACUUM INTO`, the online backup API, `readOnly`, `immutable=1`,
  array-mode rows and column metadata all work. No addon, no install script, no
  rebuild.
- **Defaults differ from sql.js.** `node:sqlite` enforces foreign keys and
  rejects double-quoted string literals by default; `sql.js` does neither. Two
  constructor options restore the old behaviour. `node:sqlite` rejects boolean
  and `undefined` bindings (sql.js stored booleans as 1/0), takes positional
  parameters as separate arguments, and throws on an integer above 2^53 unless
  big-integer reads are enabled. Rows returned as objects collapse duplicate
  column names; array mode does not.
- **Node 22 prints an `ExperimentalWarning`** on the first load of the module;
  the Electron 41 runtime does not.
- **Snapshots.** `VACUUM INTO` writes a self-contained file with a
  rollback-journal header and is byte-deterministic: the same content produces
  the same bytes across checkpoints, reopenings and reads, and writing a value
  back restores the earlier bytes. It refuses to run inside a transaction and
  refuses an existing target. The backup API copies the WAL header mode.
- **Old builds.** `sql.js` opens a database that a WAL connection closed
  cleanly. A cleanly closed WAL database leaves no `-wal` or `-shm` file.
- **Stale sidecars are dangerous.** A `-wal` file left next to a main file that
  was replaced makes the database unreadable ("database disk image is
  malformed").
- **Removable media (exFAT), mounted read-write.** Rollback journal and WAL
  both work.
- **Removable media, mounted read-only.** A rollback-journal database opens and
  rejects writes with a read-only error. A database with a WAL header does not
  open at all, read-write or read-only, even after a clean close; only
  `immutable=1` opens it, and `immutable=1` silently ignores a hot `-wal`. A
  private copy of the database and its sidecars in a writable directory opens,
  recovers and accepts writes in every case.
- **Driver-level benchmark** (synthetic 50 000-row database, 24 MB file, 25
  single-row updates each made durable, three runs):

  | | flush median | flush p95 | resident memory added |
  |---|---|---|---|
  | `sql.js`, whole-file rewrite | 22.5–25.6 ms | 43–50 ms | +110–134 MB at peak |
  | `node:sqlite`, WAL commit + checkpoint | 0.11–0.48 ms | 0.2–2.5 ms | +3.7 MB at peak |

- **Store-level benchmark:** `pnpm run bench:storage` (defaults: 50 000 rows,
  25 single-row updates with a flush each), Node 22.23.1, range across three runs.

  | Measurement | Before (`sql.js`) | After (`node:sqlite` with WAL) |
  |---|---:|---:|
  | Catalog rows | 50 000 | 50 000 |
  | Database size (bytes) | 152 477 696 | 151 789 568 |
  | Open (ms) | 44.96–166.08 | 5.23–5.66 |
  | Write + flush median (ms) | 86.27–154.59 | 0.57–0.74 |
  | Write + flush p95 (ms) | 165.50–343.58 | 0.88–1.96 |
  | Write + flush max (ms) | 168.79–409.43 | 1.35–3.36 |
  | Flush median (ms) | 85.21–153.51 | 0.36–0.52 |
  | RSS after open (MiB) | 308.4–342.6 | 153.0–190.3 |
  | Peak sampled RSS (MiB) | 557.8–609.5 | 154.9–192.1 |
  | Process RSS high-water mark (MiB) | 557.8–609.5 | 165.3–192.2 |

No probe found a blocker, so the fallback to a native addon is not taken.

## Decision

**D1 — The driver is `node:sqlite`.** `sql.js` and its WebAssembly asset leave
the dependencies and the package. `better-sqlite3` stays the named fallback if a
future runtime drops or breaks the built-in module; taking it needs a new ADR
because it brings back an install-script exception and a per-ABI binary.

**D2 — One module owns the driver.** `adapters/db/sqlite-client.ts` is the only
file that loads `node:sqlite`. It loads the module with
`process.getBuiltinModule('node:sqlite')`, which keeps the specifier away from
bundlers and test transformers, and drops exactly one warning during that load —
the experimental-feature notice — so the CLI's stderr stays what it was under
Node 22. Everything else works through a small `SqliteClient` facade (execute,
run, prepare/step, rows modified, transaction state, close) and helper functions
for opening, transactions, checkpoints, snapshots, private copies and sidecar
removal. Positional parameters, named parameters and result shapes are
normalised there; BLOBs are handed out as `Buffer`. Queries that need every row
can read in bulk; bounded-memory callers can still step through a cursor.

**D3 — Drizzle keeps working through a local synchronous session.** Drizzle
ships no `node:sqlite` driver. `adapters/db/sqlite-drizzle.ts` builds a
synchronous SQLite database over the facade from Drizzle's public
`sqlite-core` classes, with mapped queries read in array mode. The app uses
only the query builders, so nothing else is needed. The file obeys the same
lint rules as the rest of the tree (no casts, no `any`, no non-null assertions).

**D4 — Behaviour parity of the connection.** Every connection is opened with
foreign-key enforcement off and double-quoted string literals accepted, exactly
as under `sql.js`: the schemas declare foreign keys that were never enforced,
and turning enforcement on is a data migration of its own, outside this change.
Every file-backed connection, including read-only connections, opens with a
2,000 ms busy timeout before issuing any statements.
The full-text index stays FTS4 (ADR-0002 §a): existing files hold FTS4 tables
and older builds must keep opening them.

**D5 — Home databases run in WAL.** `catalog.db` and `photos.db` in the app's
home directory are opened once per process and kept open, with
`journal_mode = WAL`, `synchronous = NORMAL`, an in-memory temp store and a
bounded page cache. If the journal mode cannot be changed the store
proceeds in the mode the database reports. Consequences inside the stores:

- A write is durable against a process crash at commit. Every top-level write
  operation runs in one transaction; a write nested in an open transaction runs
  in a savepoint. A failing write rolls back only itself — it no longer discards
  every other write since the last flush.
- `flush()` is a WAL checkpoint (`TRUNCATE`). The existing auto-flush cadence
  and exit hooks stay and now drive checkpoints, which keeps the main file
  current for file-level tools and bounds what a power loss can undo to the same
  window as before. The store runs no checkpoint inside a batch or an open
  transaction; SQLite's own automatic checkpoint stays enabled as a bound on
  WAL growth. A checkpoint that reports busy is retried at the next cadence point; one that
  fails is reported through the existing durability status.
- Other processes see commits through the WAL, so the reload-on-file-change
  polling of the stores is gone. The single-writer rule is unchanged:
  `catalog.lock` still decides which process may write and a second writer still
  gets `catalog_locked`.
- Creating or migrating a home database stays a write: it happens only when the
  caller may persist (it holds the lock, or the store runs without a lock). A
  reader that meets a missing or older database without the lock serves a
  detached view — an in-memory database for a missing file, a private migrated
  copy for an older one — re-evaluated when the real files change, and replaced
  by the real database at its first write.
- Closing a store checkpoints and closes the connection; a clean close leaves a
  single file.

**D6 — Per-folder databases stay in rollback-journal mode and hold no handle.**
A catalog inside `{folder}/.ai-video-cataloger/` lives on media the user
unplugs, mounts read-only and opens with other builds. It is opened per
operation and closed again, with `journal_mode = DELETE` and
`synchronous = FULL`. No open handle blocks ejecting a drive, a write from
another process is visible to the next operation without polling, and the file
stays openable on a read-only mount. Opening still creates nothing: the
directory and the file appear at the first write.

**D7 — Unwritable catalog storage uses a private copy.** When the catalog
directory or the existing database file rejects writes, even in a writable
folder, the repository runs in index-only mode. It copies the database and its
sidecars into a private temporary directory — or uses an in-memory database
when no file exists — and works on that for the life of the repository. Writes
succeed without changing the source, `writable()` reports false, and the copy
is removed on dispose. The source is never opened with `immutable=1`.

**D8 — Snapshots are `VACUUM INTO`.** `snapshotTo` takes its lease, checkpoints,
writes `VACUUM INTO` to a temporary name next to the target, verifies the result
with `PRAGMA integrity_check` through a read-only connection and renames it into
place. A snapshot is a self-contained rollback-journal file that every build can
open, and unchanged content yields unchanged bytes, which keeps the backup
fingerprint stable.

**D9 — Replacing a database file removes its sidecars first.** Restore, restore
recovery at startup and every tool that swaps or copies a database file treat
`-wal`, `-shm` and `-journal` as part of the database: a swap deletes the
sidecars of the file being replaced before the rename, and a copy that must be
readable takes the sidecars with it. Restore applies sidecar cleanup to both home
catalogs and to per-folder mirror catalogs, not to non-database files. Home
promotion never opens the source through SQLite: it stages the main file and
any WAL or rollback journal, checks that their file identities stayed stable
during the copy, and recovers and integrity-checks a single install file in
scratch. See the
[consolidation runbook](../qa/consolidation-runbook.md#preflight).

**D10 — Names follow the driver.** The stores and the folder repository drop
the `SqlJs` prefix for `Sqlite`, and `adapters/db/sql-js.ts` becomes
`adapters/db/folder-catalog.ts`.

## Alternatives rejected

- **Keep `sql.js`.** Flush cost and memory grow with the library; batching only
  hides it for bulk scans and does nothing for interactive writes or for the
  resident size of each process.
- **`better-sqlite3`.** Same engine, a richer API and a Drizzle driver, but a
  native addon: an entry in `onlyBuiltDependencies`, a binary per platform and
  ABI, an Electron rebuild in packaging and a second copy in the packaged CLI.
  The spike found nothing it would solve that the built-in module does not.
- **WAL for per-folder databases.** A WAL-header database cannot be opened on a
  read-only mount at all and leaves sidecars on media that gets unplugged.
- **`immutable=1` on read-only media.** It ignores a hot journal, so it can
  return an older state without any error.
- **The online backup API for snapshots.** It copies the WAL header mode and
  its output is not byte-stable across runs.
- **Turning on foreign keys with the driver change.** Existing libraries may
  hold rows the declared constraints reject; that needs its own migration and
  its own decision.
- **A long-lived connection per folder.** It holds a file handle on removable
  media and brings back change polling.

## Migration of existing data

None. The file format and the schemas are unchanged; schema versions do not
move. A home database switches to WAL the first time this build opens it, which
rewrites two header bytes. Per-folder databases are not rewritten by opening
them. The first backup after the upgrade sees new snapshot bytes once, because
`VACUUM INTO` lays pages out differently from a `sql.js` export.

## Rollback

Older builds open the files this build closes: a clean close checkpoints and
removes the sidecars, and `sql.js` reads a file with a WAL header. After an
unclean stop, start this build once (it recovers the WAL) and quit it before
going back. Reverting the code is a revert of the change that lands this ADR;
no data step is needed.

## Consequences

- A single-row write costs a WAL append instead of a rewrite of the whole file,
  and a process holds a bounded page cache instead of the whole database.
- While a process has a home database open, `catalog.db-wal` / `catalog.db-shm`
  (and the same for `photos.db`) exist next to it. This is a recorded deviation
  in the on-disk layout; anything that walks the home directory skips them.
- The WebAssembly asset leaves the package, the packaged CLI and the smoke
  asset list.
- The module is experimental in Node 22. Its surface is confined to one file,
  the pinned runtimes are the tested ones, and a runtime upgrade re-runs the
  storage tests in both Node and Electron before it merges.
- Calls are synchronous as before, but they now touch the disk: a query on a
  cold cache waits for I/O on the calling thread. The page cache bound and the
  existing query budgets keep this in check; a query that exceeds its budget is
  a bug in the query, not a reason to move storage to a worker.
- Tests and tools that built or inspected database files through `sql.js` use
  `node:sqlite` connections.
