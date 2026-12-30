# Third-Party Notices

This file inventories the third-party components redistributed in the macOS
application bundle (`AI Video Cataloger.app`) and points to their verbatim
licence texts and copyright notices packaged under `Contents/Resources/`. Full
verbatim licence texts and copyright notices for all bundled JavaScript
packages, copied runtime `node_modules` packages, and bundled third-party data
and icon assets live in [`THIRD_PARTY_LICENSES.txt`](THIRD_PARTY_LICENSES.txt)
(packaged at `Contents/Resources/THIRD_PARTY_LICENSES.txt`).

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

## Desktop Runtime and Native Modules

- **Electron** (`41.10.7`, MIT) — desktop runtime. Electron's licence and
  Chromium/Node.js third-party notices are packaged at
  `Contents/Resources/electron-licenses/LICENSE` and
  `Contents/Resources/electron-licenses/LICENSES.chromium.html`.
- **ONNX Runtime** (`onnxruntime-node` `1.29.0`, `onnxruntime-common` `1.29.0`,
  MIT) — native `darwin-arm64` runtime binding in
  `Contents/Resources/app.asar.unpacked/node_modules/` (also reached by the
  packaged CLI via `Contents/Resources/cli/node_modules`). Verbatim ONNX
  Runtime licence and third-party sub-component notices are packaged at
  `Contents/Resources/onnxruntime-licenses/LICENSE` and
  `Contents/Resources/onnxruntime-licenses/ThirdPartyNotices.txt`; both npm
  packages are also included in [`THIRD_PARTY_LICENSES.txt`](THIRD_PARTY_LICENSES.txt).

## Bundled JavaScript Packages

<!-- BEGIN GENERATED: BUNDLED_PACKAGES -->

The table below lists all 48 third-party JavaScript and runtime packages bundled into the renderer (`dist/web`), desktop main/preload (`dist-electron`), packaged CLI (`Contents/Resources/cli/index.js`), or copied into packaged `node_modules`, derived directly from bundler module graphs and packaging inputs. Full verbatim licence texts and copyright notices for every entry are in [`THIRD_PARTY_LICENSES.txt`](THIRD_PARTY_LICENSES.txt) (packaged at `Contents/Resources/THIRD_PARTY_LICENSES.txt`).

| Package | Version | Licence | Shipped in | Copyright / Notice |
| --- | --- | --- | --- | --- |
| `@babel/runtime` | `7.29.7` | `MIT` | `renderer` | Copyright (c) 2014-present Sebastian McKenzie and other contributors |
| `@emotion/cache` | `11.14.0` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/hash` | `0.9.2` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/is-prop-valid` | `1.4.0` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/memoize` | `0.9.0` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/react` | `11.14.0` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/serialize` | `1.3.3` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/sheet` | `1.4.0` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/styled` | `11.14.1` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/unitless` | `0.10.0` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/use-insertion-effect-with-fallbacks` | `1.2.0` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@emotion/utils` | `1.4.2` | `MIT` | `renderer` | Copyright (c) Emotion team and other contributors |
| `@mui/material` | `9.2.0` | `MIT` | `renderer` | Copyright (c) 2014 Call-Em-All |
| `@mui/private-theming` | `9.2.0` | `MIT` | `renderer` | Copyright (c) 2014 Call-Em-All |
| `@mui/styled-engine` | `9.1.1` | `MIT` | `renderer` | Copyright (c) 2014 Call-Em-All |
| `@mui/system` | `9.2.0` | `MIT` | `renderer` | Copyright (c) 2014 Call-Em-All |
| `@mui/utils` | `9.2.0` | `MIT` | `renderer` | Copyright (c) 2014 Call-Em-All |
| `@opentelemetry/api` | `1.9.1` | `Apache-2.0` | `cli`, `main`, `renderer` | See `THIRD_PARTY_LICENSES.txt` |
| `@popperjs/core` | `2.11.8` | `MIT` | `renderer` | Copyright (c) 2019 Federico Zivolo |
| `@tanstack/history` | `1.162.0` | `MIT` | `renderer` | Copyright (c) 2021-present Tanner Linsley |
| `@tanstack/query-core` | `5.101.2` | `MIT` | `renderer` | Copyright (c) 2021-present Tanner Linsley |
| `@tanstack/react-query` | `5.101.2` | `MIT` | `renderer` | Copyright (c) 2021-present Tanner Linsley |
| `@tanstack/react-router` | `1.170.17` | `MIT` | `renderer` | Copyright (c) 2021-present Tanner Linsley |
| `@tanstack/react-store` | `0.9.3` | `MIT` | `renderer` | Copyright (c) 2021 Tanner Linsley |
| `@tanstack/router-core` | `1.171.14` | `MIT` | `renderer` | Copyright (c) 2021-present Tanner Linsley |
| `@tanstack/store` | `0.9.3` | `MIT` | `renderer` | Copyright (c) 2021 Tanner Linsley |
| `async` | `0.2.10` | `MIT` | `cli`, `main` | Copyright (c) 2010 Caolan McMahon |
| `clsx` | `2.1.1` | `MIT` | `renderer` | Copyright (c) Luke Edwards <luke.edwards05@gmail.com> (lukeed.com) |
| `commander` | `14.0.3` | `MIT` | `cli` | Copyright (c) 2011 TJ Holowaychuk <tj@vision-media.ca> |
| `drizzle-orm` | `0.45.2` | `Apache-2.0` | `cli`, `main` | See `THIRD_PARTY_LICENSES.txt` |
| `exifr` | `7.1.3` | `MIT` | `cli`, `main` | Copyright (c) 2020 Mike Kovařík, Mutiny.cz |
| `fluent-ffmpeg` | `2.1.3` | `MIT` | `cli`, `main` | Copyright (c) 2011-2015 The fluent-ffmpeg contributors |
| `hoist-non-react-statics` | `3.3.2` | `BSD-3-Clause` | `renderer` | Copyright (c) 2015, Yahoo! Inc. All rights reserved. |
| `hono` | `4.12.34` | `MIT` | `cli`, `main` | Copyright (c) 2021 - present, Yusuke Wada and Hono contributors |
| `isexe` | `2.0.0` | `ISC` | `cli`, `main` | Copyright (c) Isaac Z. Schlueter and Contributors |
| `onnxruntime-common` | `1.29.0` | `MIT` | `node_modules` | Copyright (c) Microsoft Corporation |
| `onnxruntime-node` | `1.29.0` | `MIT` | `node_modules` | Copyright (c) Microsoft Corporation |
| `openai` | `6.46.0` | `Apache-2.0` | `cli`, `main` | Copyright 2026 OpenAI |
| `react` | `19.2.7` | `MIT` | `renderer` | Copyright (c) Meta Platforms, Inc. and affiliates. |
| `react-dom` | `19.2.7` | `MIT` | `renderer` | Copyright (c) Meta Platforms, Inc. and affiliates. |
| `react-is` | `16.13.1` | `MIT` | `renderer` | Copyright (c) Facebook, Inc. and its affiliates. |
| `react-is` | `19.2.7` | `MIT` | `renderer` | Copyright (c) Meta Platforms, Inc. and affiliates. |
| `react-transition-group` | `4.4.5` | `BSD-3-Clause` | `renderer` | Copyright (c) 2018, React Community |
| `scheduler` | `0.27.0` | `MIT` | `renderer` | Copyright (c) Meta Platforms, Inc. and affiliates. |
| `stylis` | `4.2.0` | `MIT` | `renderer` | Copyright (c) 2016-present Sultan Tarimo |
| `use-sync-external-store` | `1.6.0` | `MIT` | `renderer` | Copyright (c) Meta Platforms, Inc. and affiliates. |
| `which` | `1.3.1` | `ISC` | `cli`, `main` | Copyright (c) Isaac Z. Schlueter and Contributors |
| `zod` | `4.4.3` | `MIT` | `cli`, `main`, `preload`, `renderer` | Copyright (c) 2025 Colin McDonnell |

<!-- END GENERATED: BUNDLED_PACKAGES -->

## Bundled Third-Party Data and Icon Assets

<!-- BEGIN GENERATED: BUNDLED_ASSETS -->

| Asset | Version | Licence | Bundled source | Attribution / Source |
| --- | --- | --- | --- | --- |
| Google Material Icons (including adapted paths) | `inlined-svg` | `Apache-2.0` | `apps/web/src/components/ui/icons.tsx` | https://github.com/google/material-design-icons/blob/10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7/LICENSE |
| World Atlas / Natural Earth 110m Land Basemap | `2.0.2` | `ISC (world-atlas); Public Domain (Natural Earth)` | `apps/web/src/features/map/basemap/land-110m.json` | world-atlas@2.0.2 (countries-110m.json, land object) |

<!-- END GENERATED: BUNDLED_ASSETS -->

No third-party font files or machine-learning model weights are bundled inside
the application; the UI uses operating-system font stacks.

## Components Not Bundled in the Application

The following optional runtimes and datasets are downloaded on user request
into the user's local application directory and are not redistributed inside the
`.app` or `.dmg`:

- Managed `whisper.cpp` runtime and Whisper GGML models
- Managed Ollama runtime and local LLM models
- Local face recognition and pet recognition ONNX model packs
- Offline places dataset

## Scope and Limits

- **Bundled inventory:** JavaScript and runtime packages are collected from
  Rollup and esbuild bundler metadata (`dist/bundle-meta/`) for the renderer,
  desktop main, desktop preload, and packaged CLI, combined with the runtime
  packages copied into packaged `node_modules`. Development-only and test-only
  dependencies that do not enter those outputs are excluded.
- **Licence extraction and policy:** Licence texts and `NOTICE` files are read
  from the installed package trees. Any package with a missing licence file, a
  dual licence requiring selection, a copyleft or unknown licence,
  `UNLICENSED`, or `SEE LICENSE IN` fails the check unless an explicit reviewed
  entry with source and reason exists in
  `scripts/third-party-notices.overrides.json`.
- **Gate coverage:** `pnpm run notices:check` (run inside `pnpm run check`)
  verifies that `THIRD_PARTY_NOTICES.md` and `THIRD_PARTY_LICENSES.txt` match
  the current bundler module graphs and installed licence texts.
  `pnpm run verify:package` verifies the built `.app` bundle directly: bundle
  outputs inside `app.asar` and `Contents/Resources/cli/` match the audited
  bundler SHA-256 digests, every packaged `node_modules` entry and native
  library is accounted for, and every notice file under `Contents/Resources/`
  is present and matches the expected output.
- **Outside scope:** Optional runtimes, model packs, and datasets downloaded on
  user request (listed above), dynamically linked macOS system libraries and
  frameworks under `/System/Library/Frameworks/` and `/usr/lib/`, and
  operating-system fonts are not redistributed in the bundle and are outside
  this inventory. For prebuilt runtimes (Electron/Chromium/Node.js, ONNX
  Runtime) and npm packages, automated checks rely on upstream package
  manifests, licence files, and notice files rather than re-auditing every
  individual upstream source file.
