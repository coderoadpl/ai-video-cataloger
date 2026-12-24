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

Arrow keys move the selection, Space or Return opens the preview, Esc closes it,
⌘F searches and ⌘R reloads the catalog.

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

This seeds a temporary catalog with 65,000 files (about 1 GB), measures 30 warm
runs and one cold run per scenario, and deletes the catalog. Add `--home <dir>`
to measure an existing catalog without changing it.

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
