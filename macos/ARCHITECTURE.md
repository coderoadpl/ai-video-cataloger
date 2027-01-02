# Native macOS app — architecture and migration plan

Status: Phase 1, read-only step. It reads the catalog and never writes to it. The
Electron app and the CLI remain the product until Phase 3 is accepted.

The rules in [`docs/architecture.md`](../docs/architecture.md) and the ADRs stay
in force. [ADR-0023](../docs/decisions/0023-native-macos-read-only-prototype.md)
records the exception that allows this prototype. This file only adds what is
specific to `macos/`.

## Principles

1. **One catalog, unchanged.** The native app opens the same `catalog.db` and
   `photos.db` in `~/.ai-video-cataloger/` as Electron and the CLI. It adds no
   tables, columns, indexes or pragmas, and has no migrations of its own.
2. **No feature disappears.** Electron is retired only when every row of the
   [parity checklist](#parity-checklist) is done or explicitly waived by the
   owner. Until then both apps can be installed side by side.
3. **The CLI is a public contract.** Its commands, NDJSON events and exit codes
   outlive Electron.
4. **Same answers, not similar answers.** Queries are checked against fixtures
   exported from the TypeScript use-cases, not against a reading of the code.
5. **Local first.** No remote map tiles ([ADR-0013](../docs/decisions/0013-map-view-and-tile-privacy.md)),
   no telemetry, no network access.

## Isolation from the TypeScript workspace

`macos/` is a standalone SwiftPM package without a `package.json`. It is outside
the globs of `tsconfig`, ESLint, dependency-cruiser and knip, and no CI workflow
refers to it. `privacy-lint` and `doc-lint` do cover it, because they scan every
tracked file.

The two `.mts` files in `Scripts/` import the TypeScript adapters to export
fixtures and to time Electron's queries. They are developer tools and run only by
hand.

## Targets

| Target | Role |
|---|---|
| `AVCCore` | Read-only catalog library: SQLite wrapper, queries, search grammar, map clustering, artwork paths, image decoding. No UI imports. |
| `AVCApp` | SwiftUI app in English and Polish: sidebar, filter bar, grid, inspector, photo preview, video playback, people, offline map. |
| `AVCSynthetic` | Builds synthetic catalogs from the exported real schema. Used by tests and the benchmark only. |
| `avc-bench` | Seeds synthetic catalogs and measures latency. |
| `AVCCoreTests`, `AVCAppTests` | Parity, filter, read-only, offline-storage, image cache, playback, selection, saved state, localisation, model and in-process window tests. |

There are no third-party dependencies. `AVCCore` links the system `libsqlite3`
through a small typed wrapper. The app needs one connection type and about a
dozen prepared statements, and the parity work is in the SQL itself, so an ORM
would add a dependency without removing work.

## Reading the catalog safely

| Situation | Behaviour |
|---|---|
| Any catalog, open elsewhere or closed | Read from a private clone, never from the source. See below. |
| Source changes while it is being cloned | Up to three attempts. After that, `sourceKeepsChanging` on first open; a library that is already open keeps its previous snapshot, says so and tries again. |
| `-wal` is a link to nothing, or to something other than a file | Handled as a source that keeps changing, because reading without the log would hide commits. |
| Clone fails its integrity check, or SQLite reports it as corrupt or not a database | `snapshotDamaged`; the clone is removed. Other SQLite errors and cancellation are reported as they are. |
| Schema older than supported | `migrationRequired`: the user is asked to open Electron or run the CLI once. The native app never migrates. |
| Schema newer than supported | `snapshotIncompatible`, the same meaning as in [ADR-0022](../docs/decisions/0022-native-sqlite-wal.md). |
| `photos.db` missing, at launch or later | Video-only library. Photos appear once the file does. |
| `photos.db` cannot be opened, or a photo query fails | Video-only library with a notice that names the reason; the notice goes away once that query works again. Only `catalog.db` can keep the library from opening. |
| Refresh fails after the library has opened | The last good snapshot keeps answering, and a notice names the reason until a refresh succeeds. |
| Catalog replaced by a restore | Detected by its signature and cloned again. |

**Private clones.** A read-only SQLite connection still writes to the catalog
home: it updates read marks in `-shm`, and creates that file when it is missing.
`immutable=1` on the source is ruled out by ADR-0022 because it returns wrong
results if a writer is active. The reader therefore never opens the source. It
works in four steps:

1. Resolve symbolic links for the database and for its `-wal`, and record the
   path, inode, size, modification time and SQLite header bytes (100 for the
   database, 32 for the WAL) of both files, or that there is no
   `-wal`.
2. Copy both files into a private temporary directory. `-shm` is not copied;
   SQLite rebuilds it there.
3. Record the signature again. If it differs, a commit or checkpoint may have
   fallen between the two copies, so the clone is discarded and copied again.
   Header comparison also detects WAL restarts or resets that leave a changed
   header even when timestamps are too coarse to distinguish two writes.
   An empty WAL before and after a checkpoint can leave both headers unchanged;
   with equal metadata, a non-atomic database copy can still mix pages. Header
   comparison and quick_check do not guarantee a transaction-consistent copy in
   that case.
4. Check the integrity of the clone before any query reads it. The result is that
   of `PRAGMA quick_check`: one connection verifies the pages, and one more per
   full-text index has it re-tokenise its content, all in parallel.

All connections to one database share a clone. It is removed when the last of
them closes or the process exits, and a clone left by a crash is removed by the
next launch.

On APFS a clone is copy-on-write and takes no extra space. If the temporary
directory is on another volume or file system, it is a full copy. The check reads
the whole database: opening a 930 MB catalog to the first page takes about 0.9 s,
nearly all of it in the check of the largest full-text index. A large library
pays that again for each new snapshot, in the background. Electron opens the
catalog without a check, so its repeated openings are faster.

Supported versions are `catalog.db` 20 and `photos.db` 8. A test compares them
with the exported TypeScript schema, so a schema bump there has to be followed by
a re-export here.

**Live updates.** Each database has a `CatalogSource` that publishes one
snapshot. Queries only read the published snapshot; they never compare
signatures, copy or check anything. While the window is visible and not fully
covered, the app asks both sources to refresh every two seconds, and a source
decides on its own queue whether a new clone is due:

- A changed database is cloned once its signature is the same in two checks in a
  row, or ten seconds after the first change if it never settles. A burst of
  commits therefore costs one clone.
- Hiding, minimizing or fully covering the window, or hiding the app, stops the
  polling. When the window becomes visible again both sources are checked at once,
  without waiting for a second matching signature. Remembered query failures,
  refused signatures and the wait after a failure still apply.
- The clone, its integrity check and its schema check finish before the snapshot
  is published. The next query on each connection switches to it.
- After a failure the source waits 4 s, then twice as long each time up to 60 s.
  An unsupported schema is not copied again until the file changes. Neither is a
  damaged database, once a second copy of the same version has confirmed the
  damage: a single damaged copy can come from a healthy source. Reload Catalog
  and Try Again refresh at once and keep the current view.
- Periodic work, including the copy and the checks, runs at utility priority. The
  first opening, Reload Catalog and Try Again are user-initiated.

The price is freshness: a change appears a few seconds after it was committed,
and later while another process keeps writing.

## Query speed

- **Filters start from the smaller side.** A folder, tag, person or search first
  yields its set of files. Up to 2,000 rows are then sorted in memory; larger
  sets are read in index order and tested row by row.
- **Results are kept until the next snapshot.** Facets and total counts belong to
  one clone and are dropped with it, so they cannot describe older data. Video
  and photo facets are computed in parallel and merged once.
- **Pages use keyset cursors**, so the hundredth page costs as much as the first.

`avc-bench` reports each scenario with and without kept results.

## Preview and playback

- A photo shows its cached proxy at once and the decoded original after the
  selection has rested for 150 ms. Formats are those ImageIO can decode; when it
  cannot, the proxy stays.
- A video plays in the window through one `AVPlayer`. The item is released when
  the selection changes, the preview closes, or its volume is about to unmount,
  so no file stays open. The volume's path is compared in memory with the
  original path, resolved path and volume recorded when the file was opened, so
  an original opened through a symbolic link is released too and an unmounting
  share is never read from the main thread. The file's paths are resolved on
  their own queue because a stalled share can block it; a volume that
  unmounts before the path is known cancels the opening, and the preview retries
  once the mounts have changed. References from a movie to other files are not
  followed.
- Decoded images live in an `NSCache` limited to 256 MB and 2,000 images. A
  request whose cell scrolled away returns at once, even when its volume is
  stalled, and is not decoded if it has not started. A read that already started
  cannot be interrupted, so it keeps its slot in that volume's queue. A proxy shown
  in place of an unreadable original is never stored as the original, so the next
  request tries the original again.
- The preview and the inspector check whether the original exists on a background
  queue. An answer for a file that is no longer selected is dropped. A check that
  takes longer than 150 ms says so; a faster one changes nothing on screen. Each
  mount path in the mount table has its own queue of two checks, shared by all
  windows, so a stalled mount cannot hold up a check on another one. This
  separates mount paths, not physical disks: two volumes of one disk count as two.
  Idle queues are dropped when a new mount path gets its own.
- A file on a disconnected drive, a missing file and a video that cannot be played each show
  their own message over the stored thumbnail.

## Fresh thumbnails

- Each decoded image keeps the inode, size and modification time of the files it
  was chosen from. The background queue compares them again when a cell appears,
  the catalog changes, a drive is connected or disconnected, or the window
  becomes active, and decodes only what changed. The cell shows the image it has
  until then, and keeps it when the file is gone.
- Requests for the same image share one decode when they ask for the same size and see
  the same version of every candidate file. Cancelling one leaves the work running for
  the others, and an image that was already being decoded is cached even when nobody
  waits for it any more.
- A person card drops its picture when the cover is removed and keeps it when the file
  cannot be read for a moment.
- A visible cell without an image looks again every 3 seconds. This stops while
  its window is hidden or minimized, and the cell looks once when the window is
  back. A visible image is not polled, so an idle window keeps no disk busy: a
  thumbnail replaced without a catalog change shows up at the next of the moments
  above.

## Map

- When the points cannot be read, the map shows the reason and Try Again instead
  of the loading caption. Try Again asks for a new snapshot, as Reload Catalog does.
- A background refresh, or a notice that resizes the map, keeps the selection, the
  open file list and the point the keyboard acts on. Panning closes the list; zooming
  also clears that point.
- When a resize or a refresh leaves that point in an empty cell, the keyboard acts on the nearest
  visible cluster. A point panned out of the window stays out of reach until an arrow
  key picks another.
- When the file list of a cluster cannot be read, its rows are removed and it shows
  the reason and Try Again under the last known count.
- The points are drawn in one canvas. The same points are published as
  accessibility buttons at the same place, with the kind of file or the number of
  files as the label and the position as the value.
- The arrows follow the reading order of the clusters, so every point in the
  window can be reached. Choosing a point with a click or through accessibility
  also makes it the point the keyboard acts on.

## Selecting several files

- ⌘A selects every file that matches the current view, including pages that are
  not loaded yet. When the view changes, files it no longer lists leave the
  selection.
- The inspector shows the number of videos and photos, their total size and the
  total duration. When the catalog has no duration for some of the videos, it
  says how many are counted.
- Reveal in Finder skips files on disconnected drives and files that are no
  longer in their folders, and says how many it skipped. It asks first when the
  files are in more than ten folders, because Finder opens a window for each.

## Saved view and language

- The section, filters, sort order, hidden files, panels and window frame are
  kept in the app's own preferences, never in the catalog. The search text and
  the selection are not kept. Each value is read separately, so a damaged one
  falls back to its default, and a filter whose folder or person is gone is
  dropped. A window that would open outside every screen is centred on the main
  one.
- The interface follows the language macOS picks for the app, not the catalog's
  `ui_language`. `AVCCore` holds no interface texts. A test fails when a key is
  missing or empty in either language, or is used in the code but not
  translated.

## Offline and network storage

A catalog often refers to files on a disconnected drive or a slow NAS.

- Availability comes from the system mount table (`getfsstat` with `MNT_NOWAIT`),
  never from a `stat` of the original path.
- Artwork is looked up in the local catalog home first. If a local thumbnail
  exists, no other path is touched.
- Artwork beside an original on a mounted share is checked and opened only by the
  background decoder. Each mounted volume has its own queue of three operations for
  these checks and for decoding, so a stalled share delays neither local thumbnails
  nor other volumes.
- Decoding uses `CGImageSource` thumbnails away from the main actor.
- URLs of originals are made with an explicit "not a directory" hint. Without it
  Foundation reads the disk, which would freeze the main thread on a stalled volume.
  Open Original uses the asynchronous `NSWorkspace` call. Reveal in Finder has no
  asynchronous variant, so it can still wait for a stalled volume.

Tests verify the first three with a recording file-system probe.

While the Collection is open, it keeps its rows, counts, selection and scroll
position until the replacement page is ready. This applies to catalog changes
and, with Hide Unavailable Files on, to mount changes. On return from Map or
People, the Collection hides rows and counts from an older catalog or mount
state before displaying the grid. An unchanged query and catalog reuse the
loaded pages if the mounts also match or the filter is off. Late pages and
selections from the previous generation cannot replace the new results.

Each filtered request uses one mount table for both media types. If the photo
folders cannot be read, photos are omitted from pages, counts, search and Select
All, and the photo notice explains why. Videos remain available. A missing
optional photo database still needs no notice.

## Deliberate differences from Electron

| Area | Electron | Native |
|---|---|---|
| Hide unavailable files | Probes each video folder; photos are hidden only by the stored `missing_at` | Mount table plus the stored `missing_at`, for videos and photos |
| Map | Sends all points, clusters in the renderer | Queries by viewport and clusters natively |
| People page | Hidden when `faces_enabled` is off | Always listed |
| Language | `ui_language` in the settings | The language macOS picks for the app: English or Polish |
| Saved view | Window size and last folder | Also section, filters, sort order and panels |
| Rating filter | None | Minimum star rating from the photo's EXIF data; leaves videos out |
| Codec in the inspector | Not shown | Read from the video while it is previewed, because the catalog does not store it |

Two behaviours that may look like bugs are kept on purpose, because Electron has
them too: tag, year and place counts in the sidebar cover videos only, and
photos are left out when a place or GPS filter is active.

## Phases

### Phase 0 — read-only browser

Folders and facets, unified video and photo grid, full-text search, inspector,
preview and playback, people, offline map, live refresh.

To close the phase: honouring `ui_language` and `faces_enabled`, a check on a real catalog and a real NAS, a VoiceOver pass, and
a macOS CI job.

### Phase 1 — fast browsing, then edits through the existing engine

**Step 1, read-only (done).** Faster folder, tag, person and facet queries,
photo originals and video playback in the window, combined filters, selecting
several files, and work from the keyboard. This step writes nothing, so it needs
no engine.

**Step 2, edits (not started).**
Tags, aliases, variant selection, hide and unhide, move to Trash, person names
and merges, GPS backfill, settings.

**Recommendation: the native app calls the packaged CLI for every write.** It
runs the same use-cases as Electron, takes the same `catalog.lock`, and reports
through a public contract of NDJSON events and exit codes. A second writer in
Swift would need its own copy of the search-document rebuilds, variant selection,
undo and lock rules, where a small mistake corrupts user data silently.

| Option | Verdict |
|---|---|
| Packaged CLI as a subprocess | Chosen. One implementation of the write rules; process start is the only cost. |
| Long-lived local engine over a Unix socket | Next step if process start is too slow for bulk edits. Same use-cases, new transport. |
| Direct Swift WAL writer | Only per operation, after its result matches the TypeScript use-case row for row. |

`catalog.lock` still means one writer at a time. While Electron holds it, the
native app stays readable and shows edits as unavailable.

To close the phase: every edit round-trips through both apps on the same
catalog, and `catalog_locked` is handled in the UI.

The app has no user-defined collections today; "Collection" is the name of the
unified library view. If they are added, the schema change goes through the
TypeScript migrations first.

### Phase 2 — analysis, people and backup

Native views for folder analysis, drive runs, readiness and setup, model
management (Ollama, Whisper, faces), cloud and CLI-based analyzers, indexing and
pairwise review of people, backup and restore.

The engine stays in TypeScript, driven by the same bridge as Phase 1. Moving a
piece to Swift (for example frame extraction with AVFoundation) is a separate
decision with its own benchmark and must leave the stored artifacts unchanged.
Credentials stay in the Keychain
([ADR-0007](../docs/decisions/0007-credentials-in-keychain.md)). Reading items
created by Electron needs an access-group decision before this phase starts.

To close the phase: the real-provider suite passes when driven from the native
app, and a backup made by either app restores in the other.

### Phase 3 — replacing Electron

Signed and notarized DMG, update check, release walkthrough, accessibility
review, and migration of window state and preferences. The DMG keeps shipping
the CLI and its engine.

To close the phase: every checklist row is done or waived, the release gates in
[`docs/qa/release-readiness.md`](../docs/qa/release-readiness.md) have a native
equivalent, and one release has shipped with both apps available as a way back.

## Parity checklist

`[x]` works, `[~]` works partly, `[ ]` not started. The behavioural detail
behind each row is in
[`tasks/parity-inventory.md`](../tasks/parity-inventory.md).

### Library

- [x] Unified video and photo grid with incremental loading
- [x] Sort by relevance, date (both directions) and name
- [x] Full-text search with the same grammar, aliases and ranking
- [x] Optional broad (prefix) matching
- [x] Filters: folder, tag, year, place, person, media type, unavailable files
- [x] Combining several filters, with a count for each and one reset
- [x] Show hidden files, with their count
- [x] Missing and offline files are marked
- [ ] Hide, unhide and move to Trash — Phase 1
- [x] Select several files, with a summary and Reveal in Finder

### File details

- [x] Description, tags, transcript, scene, camera data, place, people
- [x] View all analysis variants
- [ ] Select, delete, translate or set a default variant — Phase 1
- [x] Preview of photo originals and in-window playback of the video formats macOS supports
- [~] Other video formats show their thumbnail and open in the default app
- [x] Reveal in Finder

### Map

- [x] Offline base map, clustering, pan and zoom
- [x] Select a file from the map
- [x] List of files in a cluster that cannot be split further
- [x] Reach and open every point from the keyboard and with VoiceOver
- [ ] GPS backfill from a location timeline — Phase 1

### People

- [x] People across videos and photos, with covers and counts
- [x] Files of a person
- [ ] Rename, merge, forget and purge — Phase 1
- [ ] "Same person?" review with undo — Phase 2
- [ ] Face indexing, reclustering, exemplars and imported decisions — Phase 2

### Analysis

- [ ] Open a folder and analyse videos: rename, notes, thumbnails, tags — Phase 2
- [ ] Photo scan, proxies, processing and Libra import — Phase 2
- [ ] Drive runs with pause, resume and progress — Phase 2
- [ ] Analyzers: Ollama, cloud APIs, installed CLI tools — Phase 2
- [ ] Transcription: Whisper and the other sources — Phase 2
- [ ] Read-only folders in index-only mode — Phase 2
- [ ] Terminal panel with friendly and raw logs — Phase 2

### Setup, settings and data

- [ ] First-run wizard, readiness and prerequisites — Phase 2
- [ ] Model manager and managed runtimes — Phase 2
- [ ] Settings with folder and global scope — Phase 1
- [ ] Credentials in the Keychain — Phase 2
- [ ] Backup, status, restore and reset — Phase 2
- [ ] Index rebuild, forget and relocate root — Phase 2
- [ ] Materialize the catalog into folders — Phase 2

### App shell

- [x] Three columns, keyboard navigation, light and dark appearance
- [~] Menus: standard set plus reload and find
- [x] English and Polish interface
- [x] Window and folder state restored after relaunch
- [ ] Update check — Phase 3
- [ ] Signed and notarized DMG — Phase 3

### CLI contract

The CLI is not rewritten. These commands must keep their arguments, NDJSON
events and exit codes in every phase, because scripts and the native app depend
on them:

`setup`, `health`, `doctor`, `check`, `status`, `config`, `models`, `scan`,
`process`, `process-drive`, `thumbnail`, `thumbnails`, `materialize`, `search`,
`library`, `variants`, `tags`, `index`, `gps`, `faces`, `photos`, `backup`,
`restore`, `reset`.

## Keeping parity honest

`Scripts/export-fixtures.mts` has two jobs:

- `schema` runs the TypeScript migrations and dumps the resulting DDL into
  `AVCSynthetic`, so synthetic catalogs use the real schema.
- `golden` runs Electron's use-cases on a synthetic catalog and records the
  answers. `ElectronParityTests` replays the same requests in Swift.

When a TypeScript change alters the schema or a query, re-export both and fix the
Swift side in the same change. CI does not enforce this yet; a macOS job that
runs `swift test` and compares a fresh export is the first follow-up.
