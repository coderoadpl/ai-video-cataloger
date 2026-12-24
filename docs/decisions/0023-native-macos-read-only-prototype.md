# ADR-0023: A read-only native macOS prototype beside the Electron app

Date: 2026-12-24 · Status: accepted (owner-requested prototype) · Narrow
exception to [ADR-0001](0001-local-first-electron.md) points 3 and 5 · Reads the
files defined by [ADR-0002](0002-global-catalog-layer.md) and
[ADR-0022](0022-native-sqlite-wal.md)

## Context

ADR-0001 fixes the shape of the product: Electron is the only app shell, and
`core/contract` is the only bridge to the catalog. The owner asked for a
prototype that shows what a native SwiftUI browser gives on an existing library.
Such a prototype is a second shell. Running it through the contract would mean
shipping the Node runtime inside it, which would hide most of what it is meant
to measure.

## Decision

1. **A second app shell may live in `macos/` as a prototype.** It is a
   standalone SwiftPM package outside the pnpm workspace. The Electron app and
   the CLI remain the product, and ADR-0001 stays in force for them.
2. **It may read `catalog.db` and `photos.db` with SQL, without
   `core/contract`.** The exception covers reading these two databases, the
   artwork files they refer to and, for preview and playback, the original media
   files. It does not extend to TypeScript code.
3. **It never writes to the catalog home, sidecars included.** SQLite updates
   the `-shm` file even for a read-only connection, so the app never opens the
   source. It copies the database and its `-wal` into a private temporary
   directory, accepts the copy only if the inode, size and modification time of
   both files are the same before and after and `PRAGMA quick_check`, which may
   run in parallel parts, finds no damage, and queries only that copy.
4. **It owns no schema.** It has no migrations and refuses a schema version it
   does not support. Its queries are tested against answers exported from the
   TypeScript use-cases.
5. **Writes stay in the existing engine.** The first step of Phase 1 is read-only.
   If the prototype continues to edits, they go through the CLI, with its use-cases, `catalog.lock`, NDJSON
   events and exit codes. A Swift writer needs a new ADR.

The design and the migration phases are in
[`macos/ARCHITECTURE.md`](../../macos/ARCHITECTURE.md).

## Rejected alternatives

- **Opening the live files with `SQLITE_OPEN_READONLY`.** It writes read marks to
  `-shm` and creates that file when it is missing.
- **`immutable=1` on the live files.** ADR-0022 rules it out: it ignores the WAL
  and gives wrong results while a writer is active.
- **Calling the CLI for every read.** Process start and JSON transport on every
  scroll and keystroke would dominate the latency the prototype measures.

## Consequences

- No change to the Electron app, the CLI, the schemas or the on-disk layout.
  Removing `macos/` removes the prototype completely.
- Read queries exist twice. A schema or query change in TypeScript requires a
  fresh fixture export for `macos/`; no CI job enforces this yet.
- Every change to the catalog costs a new copy and a new check, which read the
  whole database. On APFS the copy is copy-on-write; elsewhere it takes the full
  size of the database in the temporary directory.
- Replacing Electron is not decided here. It needs its own ADR.
