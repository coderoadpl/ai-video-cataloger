# Third-Party Notices

> **Status: Skeleton — inventory not complete yet.**
>
> This file records the third-party components redistributed in the macOS
> application bundle (`AI Video Cataloger.app`). The bundled media binaries
> (`FFmpeg` and `dav1d`) carry complete provenance, build configuration, source
> patch, build recipe, and verbatim upstream licence texts packaged under
> `Contents/Resources/ffmpeg/`. This inventory is not complete yet: full
> verbatim licence texts and transitive copyright notices for bundled
> JavaScript packages and ONNX Runtime sub-components have not been generated
> or audited yet.

## Bundled Media Binaries

The bundled `ffmpeg` and `ffprobe` executables are built from official
upstream source tarballs using the exact build recipe shipped inside the bundle
at `Contents/Resources/ffmpeg/build-ffmpeg.mjs` (alongside its helper modules
`Contents/Resources/ffmpeg/ffmpeg-source-audit.mjs` and
`Contents/Resources/ffmpeg/macho-digest.mjs`, and in the repository at
`scripts/build-ffmpeg.mjs`, run via `pnpm run ffmpeg:build`).

Exact source availability:

- The exact upstream source tarballs (`ffmpeg-8.1.4.tar.xz` and
  `dav1d-1.6.0.tar.xz`) are identified by the upstream URLs and pinned SHA-256
  digests listed below and in `Contents/Resources/ffmpeg/manifest.json`. The
  project's release procedure (`docs/qa/release-readiness.md`) requires
  publishing both pinned source tarballs alongside each release DMG.
- The FFmpeg `8.1.4` source is **modified** before compilation: six files that
  carry GPL headers in the upstream release tarball are deleted from the build
  tree and a minimal patch (`Contents/Resources/ffmpeg/8.1.4-lgpl-only.patch`,
  also in the repository at `scripts/ffmpeg-patches/8.1.4-lgpl-only.patch`) is
  applied so the resulting binaries contain only LGPL-2.1+ and compatible
  permissive code.

This software is based in part on the work of the Independent JPEG Group.

Verbatim notices reproducing every distinct copyright and licence header from
all compiled dav1d source and header files and from every compiled FFmpeg
source and header file whose notice is not the plain FFmpeg LGPL-2.1+ header
(including the Independent JPEG Group notices) are packaged at
`Contents/Resources/ffmpeg/licenses/ffmpeg-additional-notices.txt`.

### FFmpeg

- **Version:** `8.1.4`
- **Licence:** `LGPL-2.1-or-later`
- **Source URL:** `https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz`
- **Source SHA-256:** `8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac`
- **Source patch:** `8.1.4-lgpl-only.patch`
- **Source patch SHA-256:** `bb93b3caf1121a02f824e958964d41ce250dc3945b9952461bb189eac22e8152`
- **Configuration:** `--prefix=/usr/local --arch=arm64 --cc=clang --disable-shared --enable-static --disable-debug --disable-doc --disable-ffplay --disable-network --disable-outdevs --disable-indevs --enable-indev=lavfi --disable-autodetect --enable-pthreads --enable-zlib --enable-bzlib --enable-libdav1d --enable-videotoolbox --disable-filter=perlin --disable-filter=codecview --disable-decoder=truemotion1 --disable-arm-crc --pkg-config-flags=--static --extra-cflags=-mmacosx-version-min=12.0 --extra-ldflags=-mmacosx-version-min=12.0`
- **Bundled licence texts and recipe:** `Contents/Resources/ffmpeg/licenses/ffmpeg-COPYING.LGPLv2.1`, `Contents/Resources/ffmpeg/licenses/ffmpeg-LICENSE.md`, `Contents/Resources/ffmpeg/licenses/ffmpeg-additional-notices.txt`, `Contents/Resources/ffmpeg/build-ffmpeg.mjs`, `Contents/Resources/ffmpeg/ffmpeg-source-audit.mjs`, `Contents/Resources/ffmpeg/macho-digest.mjs`, `Contents/Resources/ffmpeg/8.1.4-lgpl-only.patch`

### dav1d

Statically linked into the bundled `ffmpeg` and `ffprobe` executables for
software AV1 video decoding.

- **Version:** `1.6.0`
- **Licence:** `BSD-2-Clause`
- **Source URL:** `https://downloads.videolan.org/pub/videolan/dav1d/1.6.0/dav1d-1.6.0.tar.xz`
- **Source SHA-256:** `bf6e056c1260cd0de03bacc41a49c738809750c7c3544ec2629070dc512562b7`
- **Configuration:** `--prefix=/opt/dav1d --default-library=static --buildtype=release -Ddebug=false -Db_ndebug=true -Denable_tools=false -Denable_tests=false -Denable_examples=false -Denable_docs=false`
- **Bundled licence texts:** `Contents/Resources/ffmpeg/licenses/dav1d-COPYING`, `Contents/Resources/ffmpeg/licenses/ffmpeg-additional-notices.txt`

## Desktop Runtime and Native Modules (Skeleton Inventory)

- **Electron** (`41.10.7`, MIT) — desktop runtime. Electron's licence and
  Chromium/Node.js third-party notices are packaged at
  `Contents/Resources/electron-licenses/LICENSE` and
  `Contents/Resources/electron-licenses/LICENSES.chromium.html`.
- **ONNX Runtime** (`onnxruntime-node` `1.29.0`, `onnxruntime-common` `1.29.0`,
  MIT) — native `darwin-arm64` runtime binding in
  `Contents/Resources/app.asar.unpacked/node_modules/` (also reached by the
  packaged CLI via `Contents/Resources/cli/node_modules`).
  *Not yet complete: verbatim MIT licence text and ONNX Runtime third-party
  sub-component notices are not included yet.*

## Bundled JavaScript Dependencies and Data Assets (Skeleton Inventory)

The renderer (`dist/web` inside `Contents/Resources/app.asar`), desktop
main/preload (`dist-electron` inside `Contents/Resources/app.asar`), unbundled
`node_modules` inside `Contents/Resources/app.asar`, and packaged CLI
(`Contents/Resources/cli/index.js`) bundle or include code from the direct
runtime dependencies declared in `package.json` and their transitive
dependencies:

- **MIT:** `react`, `react-dom`, `@mui/material`, `@emotion/react`,
  `@emotion/styled`, `@tanstack/query-core`, `@tanstack/react-query`,
  `@tanstack/react-router`, `@types/fluent-ffmpeg`, `commander`, `exifr`,
  `fluent-ffmpeg`, `hono`, `zod`
- **Apache-2.0:** `@opentelemetry/api`, `drizzle-orm`, `openai`
- **Offline map geometry:** land polygon outlines derived at build time from
  `world-atlas` (ISC) / Natural Earth (Public Domain) into
  `apps/web/src/features/map/basemap/land-110m.json` and bundled into the
  renderer (`dist/web`).

*Not yet complete: automated generation of full transitive dependency versions,
copyright lines, and verbatim MIT/Apache-2.0/BSD/ISC licence texts for all
bundled JavaScript packages has not been added yet.*

## Components Not Bundled in the Application

The following optional runtimes and datasets are downloaded on user request
into the user's local application directory and are not redistributed inside the
`.app` or `.dmg`:

- Managed `whisper.cpp` runtime and Whisper GGML models
- Managed Ollama runtime and local LLM models
- Local face recognition and pet recognition ONNX model packs
- Offline places dataset
