# ADR-0025: Bundled LGPL-2.1+ FFmpeg and ffprobe built from official sources

Date: 2026-12-29 · Status: proposed · Proposes superseding the FFmpeg/ffprobe
npm wrapper entries in [ADR-0006](0006-package-manager-pnpm.md) · Aligns with
[ADR-0009](0009-license-elv2-voiceink-model.md)

## Context

The application bundles `ffmpeg` and `ffprobe` for media probing, frame and
audio extraction, thumbnail rendering, and RGB frame decoding/JPEG encoding
(`adapters/ffmpeg/index.ts`). At run time it only needs FFmpeg's native
demuxers, parsers, and decoders for local files (plus software AV1 decoding on
Macs without AV1 hardware), `mjpeg`, `rawvideo`/`rgb24`, `pcm_s16le`, the
`scale` and `crop` filters, `image2pipe`/`rawvideo` pipes, and `ffprobe` JSON
output. HEIC and RAW photos go through macOS `sips`. Test harnesses additionally
generate synthetic MP4 clips using `-f lavfi` and an H.264 encoder playable by
Electron's Chromium.

The project requires LGPL-2.1+ binaries built from a reproducible recipe with
pinned source hashes and bundled upstream licence texts; nothing in the
application requires GPL or nonfree components.

## Decision

1. **Build `ffmpeg` and `ffprobe` from official sources under LGPL-2.1+.**
   `scripts/build-ffmpeg.mjs` (`pnpm run ffmpeg:build`) downloads pinned source
   tarballs directly from the upstream release hosts — FFmpeg `8.1.4` from
   `ffmpeg.org` and `dav1d` `1.6.0` (BSD-2-Clause) from
   `downloads.videolan.org` — verifies their pinned SHA-256 digests before
   unpacking, compiles static `libdav1d`, and compiles static-library `ffmpeg`
   and `ffprobe` executables for `darwin-arm64`.
2. **Strict LGPL-2.1+ configuration with explicit external dependencies only.**
   FFmpeg is configured with `--disable-autodetect` and **no** `--enable-gpl`,
   `--enable-version3`, or `--enable-nonfree`. Only explicitly justified
   dependencies are enabled:
   - `--enable-pthreads` for multithreaded decoding;
   - `--enable-zlib` (macOS system `libz`) for PNG and zlib-compressed container
     headers;
   - `--enable-bzlib` (macOS system `libbz2`) for bzip2-compressed Matroska
     tracks and headers;
   - `--enable-libdav1d` (statically linked BSD-2-Clause `dav1d`) so AV1 video
     decodes in software on Macs without hardware AV1 support;
   - `--enable-videotoolbox` (Apple system frameworks) for macOS VideoToolbox
     support, including `h264_videotoolbox -allow_sw 1` for generating
     Chromium-playable H.264 MP4 fixtures in tests without `libx264`.
   The FFmpeg 8.1.4 release tarball's configure flags alone are not sufficient
   for an LGPL-only build because six files compiled without `--enable-gpl`
   carry GPL-2.0+ headers (`libavcodec/aarch64/ac3dsp_init_aarch64.c`,
   `libavcodec/aarch64/ac3dsp_neon.S`, `libavutil/aarch64/crc.S`,
   `libavfilter/perlin.c`, `libavfilter/qp_table.c`, and
   `libavfilter/qp_table.h`). Before running `./configure`, the build deletes
   those six files from the per-run source tree, applies a minimal strict
   patch (`scripts/ffmpeg-patches/8.1.4-lgpl-only.patch`, zero fuzz, carrying
   LGPL-2.1 section 2 change notices) so AC-3/E-AC-3 uses FFmpeg's portable C
   code, disables `perlin`, `codecview`, and `--disable-arm-crc`, and verifies
   `#define HAVE_ARM_CRC 0` (and `HAVE_NEON 1`) in `config.h` while keeping all
   other NEON and ARMv8 optimizations active. After compilation,
   `scripts/ffmpeg-source-audit.mjs` inspects every compiled source and header
   referenced by the FFmpeg Makefile `.d` files and `dav1d`'s `ninja -t deps`,
   and fails closed if any compiled file carries a GPL, LGPL-3.0, AGPL,
   Apache, MPL, nonfree, missing, or unrecognized notice. The patch can be
   dropped once the project upgrades to an FFmpeg release where upstream has
   relicensed or excluded all six files.
   The `truemotion1` decoder is excluded (`--disable-decoder=truemotion1`)
   because its data tables (`libavcodec/truemotion1data.h`) are of GPL origin.
   All remaining native decoders, parsers, and demuxers for **all local file
   formats** remain enabled so no practical local input media format is lost. Network support
   (including network-based demuxers and protocols), documentation, `ffplay`,
   output devices, and input devices other than `lavfi` are disabled. System
   `lzma` (used only by TIFF LZMA decoding) and `iconv` (used only for subtitle
   charset conversion and MPEG-TS DVB text descriptors) remain disabled.
3. **Deployment target, linkage, and path hygiene.**
   Both `dav1d` and FFmpeg compile with `-mmacosx-version-min=12.0` to match
   Electron's minimum supported macOS version. A PATH compiler wrapper applies
   `-ffile-prefix-map` and a hermetic `pkg-config` shim reads only the staged
   `dav1d` prefix, so no local paths enter the binary configuration string or
   strings table and no host package-manager libraries can leak into linkage.
   The build script verifies with `otool -L` that only `/System/Library/Frameworks/`
   and `/usr/lib/` are linked and checks `strings` before publishing outputs.
4. **Hermetic build tools and isolated per-run scratch directories.**
   Building `dav1d` uses `meson` (`1.11.2`) and `ninja` (`1.13.2`) installed
   into a throwaway Python virtual environment using `pip install --require-hashes
   --only-binary=:all: --no-deps`. The base build directory can be directed off
   the internal disk via `AVC_FFMPEG_BUILD_DIR`. Each build runs inside a fresh
   `mkdtemp` subdirectory for sources, build trees, stages, and venv, sharing
   only the verified `downloads/` cache via atomic renames, and deletes its
   per-run directory on exit (including failures) unless `--keep-scratch` is
   set.
5. **Idempotent git-ignored output, compiled-file notices, and app packaging.**
   Outputs are written to `vendor/ffmpeg/darwin-arm64/` (git-ignored): `ffmpeg`,
   `ffprobe`, `build-ffmpeg.mjs` (the exact build recipe),
   `8.1.4-lgpl-only.patch` (the exact source patch), `manifest.json`
   (versions, source URLs, SHA-256 digests, patch SHA-256, removed GPL files,
   configure arguments, recipe script digests, toolchain versions, recipe hash,
   build key, per-class compiled-source audit counts, and both raw and
   signature-independent Mach-O arm64 content digests), verbatim upstream
   licence texts (`licenses/ffmpeg-COPYING.LGPLv2.1`, `licenses/ffmpeg-LICENSE.md`,
   `licenses/dav1d-COPYING`), and `licenses/ffmpeg-additional-notices.txt`
   generated deterministically at build time from the compiled Makefile `.d`
   dependency files and `dav1d`'s `ninja -t deps` to capture every
   non-standard-LGPL notice (including the Independent JPEG Group
   attribution). Subsequent runs compare the recipe hash (recipe + scripts +
   patch), the toolchain build key (recipe hash + clang version + SDK version),
   and output digests and exit immediately when up to date.
   `electron-builder.config.js` copies `vendor/ffmpeg/darwin-arm64` into
   `Contents/Resources/ffmpeg/` via `extraResources`. `adapters/ffmpeg/index.ts`
   resolves `Contents/Resources/ffmpeg/` in both the packaged desktop app and
   the packaged CLI (`Contents/Resources/cli/`), walks upward to
   `vendor/ffmpeg/<platform>-<arch>/` in development and tests, and preserves
   the fallback to system binaries on `PATH`.
6. **CI caching and `onlyBuiltDependencies` reduction.**
   Hosted workflows (`check`, `smoke`, `e2e`) compute the cache key with
   `node scripts/build-ffmpeg.mjs --cache-key` (covering recipe, script
   content, clang version, and SDK version), cache `vendor/ffmpeg/darwin-arm64`
   with commit-SHA-pinned `actions/cache`, and run `pnpm run ffmpeg:build`.
   Removing the old npm wrappers reduces `pnpm-workspace.yaml`'s
   `onlyBuiltDependencies` to `electron` alone.
7. **Verification gate and threat model.**
   The build and packaging licence gate checks that both `ffmpeg` and `ffprobe`
   are regular arm64 Mach-O executables (refusing symlinks and scripts), report
   the exact recipe version and configuration with no GPL/nonfree flags or
   phrases, match the current `recipeHash` and validated manifest (without
   requiring the packaging host to share the build host's Xcode/SDK version),
   match exact raw SHA-256 before signing (`beforePack` / `afterPack`), and
   match the signature-independent Mach-O arm64 content digest after signing
   (`afterSign` and `verify:package`). **Threat model:** this gate catches
   wrong, stale, missing, symlinked, script-substituted, or accidentally
   replaced binaries; it does not defend against an adversary who can rewrite
   the binaries, manifest, and build/gate scripts together.

## Alternatives considered

- **Option A — Own LGPL-2.1+ build from official sources (chosen).**
  Gives exact control over licence flags, retains native decoders for local
  file formats (excluding only `truemotion1`) plus software AV1 via
  BSD-2-Clause `libdav1d`, links only
  macOS system libraries, bundles verbatim upstream licence texts, compiled-file
  notices, and the build recipe, and removes third-party install scripts from
  `pnpm-workspace.yaml`.
- **Option B — GPLv3 build with x264/x265 (rejected).**
  Compiling FFmpeg under GPLv3 with `libx264` and `libx265` would introduce GPL
  compliance and corresponding-source obligations for the redistributed binaries
  while giving the application nothing it uses at run time: H.264 and HEVC
  decoding are handled by FFmpeg's built-in LGPL decoders, and test fixtures
  encode H.264 through macOS `h264_videotoolbox -allow_sw 1`.
- **Option C — Prebuilt third-party npm wrappers (rejected).**
  Prebuilt npm packages ship opaque build configurations, lack reproducible
  source recipes or bundled licence texts, and require install-script exceptions
  in `pnpm-workspace.yaml`.

## Consequences

- Local setup runs `pnpm run ffmpeg:build` once after `pnpm install` (and again
  when `scripts/build-ffmpeg.mjs` or the Xcode/SDK toolchain changes).
  `pnpm run smoke` fails closed and names `pnpm run ffmpeg:build` when either
  binary is missing.
- `pnpm-workspace.yaml` allows install scripts only for `electron`.
- `test/e2e/helpers.ts` generates synthetic H.264 MP4 fixtures using
  `h264_videotoolbox -allow_sw 1`, which falls back to software encoding on
  virtualized runners without a hardware encoder while remaining playable in
  Electron's Chromium.
- AVI files with TrueMotion 1 video are no longer decoded because `truemotion1`
  is excluded.
- Release packaging publishes the two pinned upstream source tarballs alongside
  the DMG (`docs/qa/release-readiness.md`).
