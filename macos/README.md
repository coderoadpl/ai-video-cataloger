# AI Video Cataloger — native macOS prototype

A SwiftUI browser for an existing AI Video Cataloger library. It is read-only:
tagging, hiding, analysis and everything else that changes data stays in the main
app and the CLI. The plan is in [ARCHITECTURE.md](ARCHITECTURE.md).

Requires macOS 15 and Xcode 27 (Swift 6.4). Run the commands from `macos/`.

## Run

```sh
swift run AVCApp
```

To build an app bundle with ad-hoc signing in `macos/build/`:

```sh
Scripts/make-app.sh
```

The app reads `~/.ai-video-cataloger`. To try it on synthetic data instead:

```sh
swift run avc-bench seed --home /tmp/avc-demo --size small --artwork 160
swift run AVCApp --home /tmp/avc-demo
```

Keys in the grid:

| Key | Action |
|---|---|
| Arrows, Home, End | Move the selection, also while the preview is open |
| ⌘-click | Add a file to the selection or remove it |
| ⇧-click, ⇧ with arrows | Select a range |
| ⌘A | Select every file that matches the current view |
| Space | Open the preview; play or pause when it shows a video |
| Return | Open or close the preview |
| Esc | Close the preview, then clear a selection of several files, then the search, then the selection |
| ⌘F | Search |
| ⌘R | Read the latest changes now, keeping the current view |

Keys on the map:

| Key | Action |
|---|---|
| ← and → | Move to the previous or next point in the window |
| ↑ and ↓ | Move to the nearest point above or below |
| Return, Space | Select the file of the point, zoom in on a group, or list a group that cannot be split; on the selected file, open the preview |
| + and − | Zoom |
| 0 | Show every point |

⌘-click in the sidebar combines filters. Every active filter is a chip above the
grid with its own count; click it to remove the filter, or Reset to remove all.

## Test

```sh
swift test
```

Set `AVC_SNAPSHOT_DIR` to an existing directory to save window screenshots from
`AVCAppTests`.

## Benchmark

```sh
swift run -c release avc-bench run
```

This seeds a temporary catalog with 65,000 files (about 1 GB), measures every
scenario and deletes the catalog. Add `--home <dir>` to measure an existing
catalog without changing it, and `--only <text>` to run the scenarios whose name
contains that text.

| Column | Measured with |
|---|---|
| Cold | A library opened right after the database files were evicted from the page cache |
| First | A newly opened library, files in the page cache |
| Uncached | The same library, with the results kept in memory dropped before each run |
| Warm | Repeated on the same library, as in the app |

To measure an open library while a second process commits to its catalog:

```sh
swift run -c release avc-bench live
```

This seeds the same kind of temporary catalog, commits every 250 ms for 30
seconds and queries the first page every 100 ms. It reports the snapshots built,
the query latency, the processor time and how long after the last commit the
library showed it. It changes the catalog, so it refuses a `--home`
that holds anything but a synthetic one.

To time Electron's own queries on the same data, seed a large catalog and run
from the repository root:

```sh
node --import tsx macos/Scripts/bench-electron.mts <home> 30
```

## Refresh the fixtures

After a schema or query change in the TypeScript code, from the repository root:

```sh
node --import tsx macos/Scripts/export-fixtures.mts schema macos/Sources/AVCSynthetic/Resources
node --import tsx macos/Scripts/export-fixtures.mts golden <small-synthetic-home> macos/Tests/AVCCoreTests/Fixtures/golden.json
```
