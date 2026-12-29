import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  VENDOR_FFMPEG_DIR,
  buildPathHygieneConfig,
  checkFfmpegBinaryFile,
  computeCacheKey,
  detectMacosSdk,
  detectToolchain,
  findForbiddenPathMatches,
  publishDirectory,
  resolveScratchBaseDir,
  validateFfmpegManifest,
} from './build-ffmpeg.mjs';
import {
  classifySourceNotice,
  collectFfmpegCompiledFiles,
  formatAdditionalNotices,
  parseMakeDepFile,
  resolveAllowedSystemHeaderPrefixes,
  verifyCopyrightCoverage,
} from './ffmpeg-source-audit.mjs';

const tempDirs = [];
const makeTempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'avc-audit-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

const STANDARD_GPL_HEADER = [
  '/*',
  ' * This file is part of FFmpeg.',
  ' *',
  ' * FFmpeg is free software; you can redistribute it and/or modify',
  ' * it under the terms of the GNU General Public License as published by',
  ' * the Free Software Foundation; either version 2 of the License, or',
  ' * (at your option) any later version.',
  ' */',
].join('\n');

const STANDARD_LGPL_HEADER = [
  '/*',
  ' * This file is part of FFmpeg.',
  ' *',
  ' * FFmpeg is free software; you can redistribute it and/or',
  ' * modify it under the terms of the GNU Lesser General Public',
  ' * License as published by the Free Software Foundation; either',
  ' * version 2.1 of the License, or (at your option) any later version.',
  ' */',
].join('\n');

const MIT_BLOCK = [
  '/*',
  ' * Permission is hereby granted, free of charge, to any person obtaining a copy',
  ' * of this software to deal in the Software without restriction.',
  ' */',
].join('\n');

describe('classifySourceNotice', () => {
  it('accepts standard line-wrapped FFmpeg LGPL v2.1+ headers without duplicating them into additional notices', () => {
    const result = classifySourceNotice(`${STANDARD_LGPL_HEADER}\n#include <stdint.h>\n`, {
      component: 'ffmpeg',
      relPath: 'libavcodec/example.c',
    });
    expect(result.allowed).toBe(true);
    expect(result.licenseClass).toBe('lgpl-2.1-plus');
    expect(result.includeInNotices).toBe(false);
  });

  it('refuses plain GPL v2+ headers, "GNU Public License" without "General", and GPL combined with MIT or LGPL', () => {
    const wrappedGpl = [
      '/*',
      ' * FFmpeg is free software; you can redistribute it and/or modify',
      ' * it under the terms of the GNU General Public',
      ' * License as published by the Free Software Foundation; either',
      ' * version 2 of the License, or (at your option) any later version.',
      ' */',
      'void fn(void) {}',
    ].join('\n');
    expect(classifySourceNotice(wrappedGpl, { relPath: 'libavcodec/gpl_only.c' })).toMatchObject({
      allowed: false,
      licenseClass: 'gpl',
    });

    expect(
      classifySourceNotice('/* Distributed under the GNU Public License v2. */\nint x = 0;\n', {
        relPath: 'libavcodec/short_gnu.c',
      }),
    ).toMatchObject({ allowed: false, licenseClass: 'gpl' });

    expect(
      classifySourceNotice(`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* Ported under GNU Public License v2 */\n`, {
        relPath: 'libavcodec/mixed_gnu.c',
      }),
    ).toMatchObject({ allowed: false, licenseClass: 'gpl' });

    for (const sample of [
      `${STANDARD_GPL_HEADER}\n\n${MIT_BLOCK}\nint a = 1;\n`,
      `${MIT_BLOCK}\nint a = 1;\n${STANDARD_GPL_HEADER}\n`,
      `${STANDARD_GPL_HEADER}\n\n${STANDARD_LGPL_HEADER}\nint a = 1;\n`,
    ]) {
      expect(classifySourceNotice(sample, { relPath: 'libavcodec/combo.c' })).toMatchObject({
        allowed: false,
        licenseClass: 'gpl',
      });
    }
  });

  it('classifies each notice block independently, refusing later non-commercial or disallowed SPDX comments behind an LGPL header', () => {
    const cases = [
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* Non-commercial use only */\n`, 'nonfree'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* SPDX-License-Identifier: LGPL-3.0-only */\n`, 'spdx-disallowed'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* SPDX-License-Identifier: LicenseRef-Proprietary */\n`, 'spdx-disallowed'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* LicenseRef-Proprietary */\n`, 'nonfree'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* SPDX-License-Identifier: GPL-2.0-or-later */\n`, 'spdx-disallowed'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* Licensed under LGPLv3 only */\n`, 'lgpl-3.0'],
      [
        '/* This code is under LGPL-2.1-or-later.\n * The table is under the GNU Lesser General Public License version 3 only. */\nint x = 0;\n',
        'lgpl-3.0',
      ],
      [
        '// This code is under LGPL-2.1-or-later.\n// The table is under the GNU Lesser General Public License, version 3 of the License only.\nint x = 0;\n',
        'lgpl-3.0',
      ],
      [
        '/* This code is under LGPL-2.1-or-later. The table is licensed only under version 3 of the GNU Lesser General Public License. */\nint x = 0;\n',
        'lgpl-3.0',
      ],
      ['/* This code is under LGPL-2.1-or-later. The table is under the LGPL, only version 3. */\nint x = 0;\n', 'lgpl-3.0'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* Licensed under LGPL v3 only */\n`, 'lgpl-3.0'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* LGPL-3.0-only */\n`, 'lgpl-3.0'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* Licensed under Apache-2.0 */\n`, 'apache'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* MPL-2.0 */\n`, 'mpl'],
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* parts taken from x264, licensed under the GPL */\n`, 'gpl'],
    ];
    for (const [sample, expectedClass] of cases) {
      expect(classifySourceNotice(sample, { relPath: 'libavcodec/mixed.c' })).toMatchObject({
        allowed: false,
        licenseClass: expectedClass,
      });
    }

    expect(
      classifySourceNotice(`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* Released under the LGPL v2.1+ */\n`, {
        relPath: 'libavformat/mpegtsenc.c',
      }),
    ).toMatchObject({ allowed: true, licenseClass: 'lgpl-2.1-plus' });

    expect(
      classifySourceNotice(
        '/* This code is under LGPL-2.1-or-later. Only version 3 of the file format is supported. */\nint x = 0;\n',
        { relPath: 'libavformat/versioned.c' },
      ),
    ).toMatchObject({ allowed: true, licenseClass: 'lgpl-2.1-plus' });

    expect(
      classifySourceNotice(`${STANDARD_LGPL_HEADER}\n/** @file MPL2 subtitles decoder */\nint x = 0;\n`, {
        relPath: 'libavcodec/mpl2dec.c',
      }),
    ).toMatchObject({ allowed: true, licenseClass: 'lgpl-2.1-plus' });

    expect(
      classifySourceNotice('/* SPDX-License-Identifier: LGPL-2.1-or-later */\nint x = 0;\n', {
        relPath: 'libavcodec/spdx_ok.c',
      }),
    ).toMatchObject({ allowed: true, licenseClass: 'lgpl-2.1-plus' });

    const withStringLiteral = `${STANDARD_LGPL_HEADER}\nconst char *msg = "GNU General Public License GPLv2";\n`;
    expect(classifySourceNotice(withStringLiteral, { relPath: 'fftools/opt_common.c' })).toMatchObject({
      allowed: true,
      licenseClass: 'lgpl-2.1-plus',
    });

    const lgplShort = `${STANDARD_LGPL_HEADER}\nint x = 0;\n/* compatible with LGPLv2.1 and LGPL-2.1 */\n`;
    expect(classifySourceNotice(lgplShort, { relPath: 'libavcodec/ok.c' })).toMatchObject({
      allowed: true,
      licenseClass: 'lgpl-2.1-plus',
    });
  });

  it('refuses LGPL v3-only, AGPL, Apache 2.0, MPL, nonfree, empty, and unknown notices', () => {
    const cases = [
      ['/* Licensed under the GNU Lesser General Public License version 3 only. */', 'lgpl-3.0'],
      ['/* Licensed under the GNU Affero General Public License version 3. */', 'agpl'],
      ['/* Licensed under the Apache License, Version 2.0. */', 'apache'],
      ['/* Subject to the Mozilla Public License, v. 2.0. */', 'mpl'],
      ['/* Licensed for non-commercial use only. */', 'nonfree'],
      ['int no_comment = 1;', 'no-notice'],
      ['/* Copyright 2026 Some Author. Custom bespoke terms apply. */', 'unknown'],
    ];

    for (const [source, expectedClass] of cases) {
      expect(classifySourceNotice(source, { relPath: 'libavcodec/test.c' })).toMatchObject({
        allowed: false,
        licenseClass: expectedClass,
      });
    }
  });

  it('includes every compiled dav1d header (including additional copyright holders), deduplicates identical notices, and checks Copyright coverage', () => {
    const dav1dWithExtraAuthor = [
      '/*',
      ' * Copyright © 2021, VideoLAN and dav1d authors',
      ' * Copyright © 2021, Martin Storsjo',
      ' * All rights reserved.',
      ' *',
      ' * Redistribution and use in source and binary forms, with or without',
      ' * modification, are permitted provided that the following conditions are met:',
      ' */',
    ].join('\n');
    const dav1dBase = [
      '/*',
      ' * Copyright © 2018, VideoLAN and dav1d authors',
      ' * All rights reserved.',
      ' *',
      ' * Redistribution and use in source and binary forms, with or without',
      ' * modification, are permitted provided that the following conditions are met:',
      ' */',
    ].join('\n');

    const resA = classifySourceNotice(dav1dWithExtraAuthor, { component: 'dav1d', relPath: 'src/arm/64/filmgrain.S' });
    const resB = classifySourceNotice(dav1dBase, { component: 'dav1d', relPath: 'src/a.c' });
    const resC = classifySourceNotice(dav1dBase, { component: 'dav1d', relPath: 'src/b.c' });
    expect(resA).toMatchObject({ allowed: true, licenseClass: 'bsd', includeInNotices: true });
    expect(resB).toMatchObject({ allowed: true, licenseClass: 'bsd', includeInNotices: true });
    expect(resC).toMatchObject({ allowed: true, licenseClass: 'bsd', includeInNotices: true });

    const rendered = formatAdditionalNotices(
      [
        { component: 'dav1d', relPath: 'src/b.c', licenseClass: 'bsd', noticeText: resC.noticeText },
        { component: 'dav1d', relPath: 'src/arm/64/filmgrain.S', licenseClass: 'bsd', noticeText: resA.noticeText },
        { component: 'dav1d', relPath: 'src/a.c', licenseClass: 'bsd', noticeText: resB.noticeText },
        { component: 'ffmpeg', relPath: 'libavcodec/jfdctfst.c', licenseClass: 'ijg', noticeText: '/* Copyright (C) 1994, Thomas G. Lane. Independent JPEG Group. */' },
      ],
      { ffmpegVersion: '8.1.4', dav1dVersion: '1.6.0' },
    );

    expect(rendered).toContain('This software is based in part on the work of the Independent JPEG Group.');
    expect(rendered).toContain('Copyright © 2021, Martin Storsjo');
    expect(rendered).toContain('[dav1d | bsd] (2 files):');
    expect(rendered.match(/Copyright © 2018, VideoLAN and dav1d authors/g)).toHaveLength(1);

    expect(
      verifyCopyrightCoverage(
        [
          { label: 'dav1d/src/arm/64/filmgrain.S', source: dav1dWithExtraAuthor },
          { label: 'dav1d/src/a.c', source: dav1dBase },
        ],
        rendered,
      ),
    ).toEqual({ ok: true, missing: [] });

    expect(
      verifyCopyrightCoverage(
        [{ label: 'dav1d/src/arm/64/filmgrain.S', source: dav1dWithExtraAuthor }],
        rendered.replace('Martin Storsjo', 'Removed'),
      ).ok,
    ).toBe(false);
  });

  it('classifies IJG, LGPL+BSD, and LGPL+BSL-1.0 notices for inclusion in additional notices', () => {
    expect(
      classifySourceNotice('/* Copyright (C) 1994-1996, Thomas G. Lane. Part of the Independent JPEG Group software. */', {
        relPath: 'libavcodec/jfdctfst.c',
      }),
    ).toMatchObject({ allowed: true, licenseClass: 'ijg', includeInNotices: true });

    expect(
      classifySourceNotice(
        `${STANDARD_LGPL_HEADER}\n/* Redistribution and use in source and binary forms, with or without modification, are permitted. */`,
        { relPath: 'libavutil/uuid.c' },
      ),
    ).toMatchObject({ allowed: true, licenseClass: 'lgpl-2.1-plus+bsd', includeInNotices: true });

    expect(
      classifySourceNotice(
        `${STANDARD_LGPL_HEADER}\nint x = 0;\n/* Boost Software License - Version 1.0. Permission is hereby granted, free of charge. */`,
        { relPath: 'libavutil/libm.h' },
      ),
    ).toMatchObject({ allowed: true, licenseClass: 'lgpl-2.1-plus+bsl-1.0', includeInNotices: true });
  });
});

describe('macosx SDK selection, narrow audit roots, lock-free publish, and shared validator', () => {
  it('accepts headers under a versioned macOS SDK and clang toolchain via symlink, while refusing sibling platform SDKs', () => {
    const dir = makeTempDir();
    const versionedXcode = path.join(dir, 'Xcode_16.4.app', 'Contents', 'Developer');
    const sdkHeaderDir = path.join(versionedXcode, 'Platforms', 'MacOSX.platform', 'Developer', 'SDKs', 'MacOSX15.4.sdk', 'usr', 'include');
    const iosHeaderDir = path.join(versionedXcode, 'Platforms', 'iPhoneOS.platform', 'Developer', 'SDKs', 'iPhoneOS18.4.sdk', 'usr', 'include');
    const clangBinDir = path.join(versionedXcode, 'Toolchains', 'XcodeDefault.xctoolchain', 'usr', 'bin');
    const clangIncludeDir = path.join(versionedXcode, 'Toolchains', 'XcodeDefault.xctoolchain', 'usr', 'lib', 'clang', '16', 'include');
    mkdirSync(sdkHeaderDir, { recursive: true });
    mkdirSync(iosHeaderDir, { recursive: true });
    mkdirSync(clangBinDir, { recursive: true });
    mkdirSync(clangIncludeDir, { recursive: true });

    const sdkHeader = path.join(sdkHeaderDir, 'stdio.h');
    const iosHeader = path.join(iosHeaderDir, 'ios.h');
    const clangHeader = path.join(clangIncludeDir, 'stddef.h');
    const clangBin = path.join(clangBinDir, 'clang');
    writeFileSync(sdkHeader, '/* sdk */\n');
    writeFileSync(iosHeader, '/* ios */\n');
    writeFileSync(clangHeader, '/* clang */\n');
    writeFileSync(clangBin, '');

    const xcodeSymlink = path.join(dir, 'Xcode.app');
    symlinkSync(path.join(dir, 'Xcode_16.4.app'), xcodeSymlink);

    const prefixes = resolveAllowedSystemHeaderPrefixes({
      sdkPath: path.join(xcodeSymlink, 'Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX15.4.sdk'),
      clangPath: path.join(xcodeSymlink, 'Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang'),
    });

    const srcDir = path.join(dir, 'src');
    const buildDir = path.join(dir, 'build');
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(buildDir, { recursive: true });
    writeFileSync(path.join(srcDir, 'ok.c'), STANDARD_LGPL_HEADER);
    writeFileSync(path.join(buildDir, 'ok.o'), 'obj');
    writeFileSync(path.join(buildDir, 'ok.d'), `ok.o: ../src/ok.c ${sdkHeader} ${clangHeader}\n`);

    const collected = collectFfmpegCompiledFiles(srcDir, buildDir, { systemHeaderPrefixes: prefixes });
    expect(collected.sourceFiles).toEqual(['ok.c']);

    // Sibling iOS SDK under the same Developer directory must NOT be allowed.
    writeFileSync(path.join(buildDir, 'ok.d'), `ok.o: ../src/ok.c ${iosHeader}\n`);
    expect(() => collectFfmpegCompiledFiles(srcDir, buildDir, { systemHeaderPrefixes: prefixes })).toThrow(
      /Unexpected external dependency/,
    );

    const foreignHeader = path.join(dir, 'homebrew', 'include', 'evil.h');
    mkdirSync(path.dirname(foreignHeader), { recursive: true });
    writeFileSync(foreignHeader, '/* foreign */\n');
    writeFileSync(path.join(buildDir, 'ok.d'), `ok.o: ../src/ok.c ${foreignHeader}\n`);
    expect(() => collectFfmpegCompiledFiles(srcDir, buildDir, { systemHeaderPrefixes: prefixes })).toThrow(
      /Unexpected external dependency/,
    );
  });

  it('always resolves xcrun --sdk macosx and ignores inherited SDKROOT for toolchain detection and cache key', () => {
    const cleanSdk = detectMacosSdk({ ...process.env, SDKROOT: '' });
    const poisonedSdk = detectMacosSdk({ ...process.env, SDKROOT: '/tmp/nonexistent-iphone-sdk' });
    expect(poisonedSdk).toEqual(cleanSdk);
    expect(cleanSdk.sdkName).toBe('macosx');
    expect(cleanSdk.sdkPath).toMatch(/MacOSX.*\.sdk$/);

    const cleanToolchain = detectToolchain({ ...process.env, SDKROOT: '' });
    const poisonedToolchain = detectToolchain({ ...process.env, SDKROOT: '/tmp/nonexistent-iphone-sdk' });
    expect(poisonedToolchain).toEqual(cleanToolchain);
    expect(computeCacheKey({ toolchain: poisonedToolchain })).toBe(computeCacheKey({ toolchain: cleanToolchain }));
  });

  it('refuses unparseable .d files, missing dependencies, and unlisted .o files without .d files', () => {
    expect(() => parseMakeDepFile('bad.d', 'no colon here')).toThrow(/missing ':'/);
    expect(() => parseMakeDepFile('empty.d', '   ')).toThrow(/empty/);

    const dir = makeTempDir();
    const srcDir = path.join(dir, 'src');
    const buildDir = path.join(dir, 'build');
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(buildDir, { recursive: true });
    writeFileSync(path.join(buildDir, 'a.o'), 'obj');
    writeFileSync(path.join(buildDir, 'a.d'), 'a.o: ../src/missing.c\n');

    expect(() => collectFfmpegCompiledFiles(srcDir, buildDir)).toThrow(/Missing dependency/);

    writeFileSync(path.join(srcDir, 'missing.c'), STANDARD_LGPL_HEADER);
    writeFileSync(path.join(buildDir, 'mystery.o'), 'obj');
    expect(() => collectFfmpegCompiledFiles(srcDir, buildDir)).toThrow(/EXPLICIT_NON_DEP_OBJECTS/);
  });

  it('publishes staging directories atomically without lock files and handles replacing existing outputs', () => {
    const dir = makeTempDir();
    const outputDir = path.join(dir, 'vendor');
    const stage1 = path.join(dir, 'stage-1');
    const stage2 = path.join(dir, 'stage-2');
    mkdirSync(stage1, { recursive: true });
    mkdirSync(stage2, { recursive: true });
    writeFileSync(path.join(stage1, 'marker.txt'), 'first\n', 'utf8');
    writeFileSync(path.join(stage2, 'marker.txt'), 'second\n', 'utf8');

    publishDirectory(stage1, outputDir);
    expect(readFileSync(path.join(outputDir, 'marker.txt'), 'utf8')).toBe('first\n');
    expect(existsSync(stage1)).toBe(false);

    publishDirectory(stage2, outputDir);
    expect(readFileSync(path.join(outputDir, 'marker.txt'), 'utf8')).toBe('second\n');
    expect(existsSync(stage2)).toBe(false);
    expect(existsSync(`${outputDir}.publish-lock`)).toBe(false);
  });

  it('shared manifest validator refuses recorded size mismatches, empty, incomplete or unknown countsByClass, wrong deploymentTarget, and wrong sdkName', () => {
    expect(existsSync(path.join(VENDOR_FFMPEG_DIR, 'manifest.json')), 'run pnpm run ffmpeg:build first').toBe(true);
    const copyDir = makeTempDir();
    cpSync(VENDOR_FFMPEG_DIR, copyDir, { recursive: true });
    const manifestPath = path.join(copyDir, 'manifest.json');
    const originalManifest = readFileSync(manifestPath, 'utf8');
    const mutateAndCheck = (mutate) => {
      const manifest = JSON.parse(originalManifest);
      mutate(manifest);
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      return { copyDir, manifest, report: validateFfmpegManifest(copyDir) };
    };

    const badFileSize = mutateAndCheck((manifest) => {
      manifest.files['build-ffmpeg.mjs'].size += 1;
    });
    expect(badFileSize.report.ok).toBe(false);
    expect(badFileSize.report.reasons.join('\n')).toContain('size mismatch');

    const badBinSize = mutateAndCheck((manifest) => {
      manifest.binaries.ffmpeg.size = 1;
    });
    const binUnsigned = checkFfmpegBinaryFile(path.join(badBinSize.copyDir, 'ffmpeg'), 'ffmpeg', {
      mode: 'unsigned',
      expectedSha256: badBinSize.manifest.binaries.ffmpeg.sha256,
      expectedMachoDigest: badBinSize.manifest.binaries.ffmpeg.machoContentSha256,
      expectedSize: badBinSize.manifest.binaries.ffmpeg.size,
    });
    expect(binUnsigned.ok).toBe(false);
    expect(binUnsigned.reasons.join('\n')).toContain('size mismatch');

    const emptyCounts = mutateAndCheck((manifest) => {
      manifest.sourceAudit.ffmpeg.countsByClass = {};
    });
    expect(emptyCounts.report.ok).toBe(false);
    expect(emptyCounts.report.reasons.join('\n')).toContain('countsByClass must not be empty');

    const incompleteCounts = mutateAndCheck((manifest) => {
      manifest.sourceAudit.ffmpeg.countsByClass['lgpl-2.1-plus'] -= 1;
    });
    expect(incompleteCounts.report.ok).toBe(false);
    expect(incompleteCounts.report.reasons.join('\n')).toContain('countsByClass sum');

    const unknownClass = mutateAndCheck((manifest) => {
      const counts = manifest.sourceAudit.ffmpeg.countsByClass;
      counts.bds = counts.bsd;
      delete counts.bsd;
    });
    expect(unknownClass.report.reasons.join('\n')).toContain('disallowed class "bds"');

    for (const cls of ['bsd+bsd', 'mit+bsd', 'bsd+lgpl-2.1-plus', '']) {
      const nonCanonical = mutateAndCheck((manifest) => {
        manifest.sourceAudit.ffmpeg.countsByClass[cls] = 0;
      });
      expect(nonCanonical.report.reasons.join('\n')).toContain(`disallowed class "${cls}"`);
    }

    const badNoticeCount = mutateAndCheck((manifest) => {
      manifest.sourceAudit.additionalNoticeFileCount = 0;
    });
    expect(badNoticeCount.report.reasons.join('\n')).toContain('additionalNoticeFileCount mismatch');

    const badTarget = mutateAndCheck((manifest) => {
      manifest.deploymentTarget = '15.0';
    });
    expect(badTarget.report.ok).toBe(false);
    expect(badTarget.report.reasons.join('\n')).toContain('deploymentTarget mismatch');

    const badSdk = mutateAndCheck((manifest) => {
      manifest.toolchain.sdkName = 'iphoneos';
    });
    expect(badSdk.report.ok).toBe(false);
    expect(badSdk.report.reasons.join('\n')).toContain('sdkName="macosx"');
  });

  it('canonicalizes symlinked scratch, repo, and home paths for prefix maps and reports matched path kinds without leaking paths', () => {
    const dir = makeTempDir();
    const realScratch = path.join(dir, 'private', 'var', 'scratch');
    const linkScratch = path.join(dir, 'var-scratch');
    const realRepo = path.join(dir, 'private', 'repo');
    const linkRepo = path.join(dir, 'repo-link');
    const realHome = path.join(dir, 'private', 'users', 'builder');
    const linkHome = path.join(dir, 'home-link');
    mkdirSync(realScratch, { recursive: true });
    mkdirSync(realRepo, { recursive: true });
    mkdirSync(realHome, { recursive: true });
    symlinkSync(realScratch, linkScratch);
    symlinkSync(realRepo, linkRepo);
    symlinkSync(realHome, linkHome);

    const scratch = resolveScratchBaseDir(linkScratch);
    expect(scratch.canonical).toBe(realpathSync(realScratch));
    expect(scratch.raw).toBe(path.resolve(linkScratch));

    const runDir = path.join(scratch.canonical, 'run-abc');
    const ffmpegSrc = path.join(runDir, 'src', 'ffmpeg-8.1.4');
    const { prefixMaps, forbiddenChecks } = buildPathHygieneConfig({
      rawBaseScratchDir: scratch.raw,
      baseScratchDir: scratch.canonical,
      runDir,
      dav1dSrc: path.join(runDir, 'src', 'dav1d-1.6.0'),
      ffmpegSrc,
      dav1dBuild: path.join(runDir, 'build', 'dav1d'),
      ffmpegBuild: path.join(runDir, 'build', 'ffmpeg'),
      rawRepoRoot: linkRepo,
      repoRoot: realpathSync(realRepo),
      rawHomeDir: linkHome,
      homeDir: realpathSync(realHome),
    });

    // Prefix map must rewrite the canonical physical path (not only the symlink path).
    expect(prefixMaps).toContainEqual([ffmpegSrc, '/src/ffmpeg']);
    expect(prefixMaps).toContainEqual([scratch.canonical, '/build']);
    expect(prefixMaps).toContainEqual([realpathSync(realRepo), '/workspace']);

    // Forbidden checks must catch both canonical and symlinked forms and return only abstract path kinds.
    const sampleLeaks = [
      `${ffmpegSrc}/libavcodec/put_bits.h`,
      `${linkRepo}/scripts/build-ffmpeg.mjs`,
      `${realpathSync(realHome)}/.cache/foo`,
    ].join('\n');
    const kinds = findForbiddenPathMatches(sampleLeaks, forbiddenChecks);
    expect(kinds).toContain('run directory');
    expect(kinds).toContain('scratch base directory');
    expect(kinds).toContain('repository root');
    expect(kinds).toContain('home directory');
    for (const kind of kinds) {
      expect(kind).not.toContain(dir);
      expect(kind).not.toContain('builder');
    }
  });
});
