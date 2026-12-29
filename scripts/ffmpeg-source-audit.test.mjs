import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { withPublishLock } from './build-ffmpeg.mjs';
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
      [`${STANDARD_LGPL_HEADER}\nint x = 0;\n/* parts taken from x264, licensed under the GPL */\n`, 'gpl'],
    ];
    for (const [sample, expectedClass] of cases) {
      expect(classifySourceNotice(sample, { relPath: 'libavcodec/mixed.c' })).toMatchObject({
        allowed: false,
        licenseClass: expectedClass,
      });
    }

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

describe('toolchain-derived system headers, strict dep collection, and atomic publish lock', () => {
  it('accepts headers under a versioned Xcode directory accessed through a symlink and rejects headers outside the toolchain', () => {
    const dir = makeTempDir();
    const versionedXcode = path.join(dir, 'Xcode_16.4.app', 'Contents', 'Developer');
    const sdkHeaderDir = path.join(versionedXcode, 'Platforms', 'MacOSX.platform', 'Developer', 'SDKs', 'MacOSX15.4.sdk', 'usr', 'include');
    const clangBinDir = path.join(versionedXcode, 'Toolchains', 'XcodeDefault.xctoolchain', 'usr', 'bin');
    const clangIncludeDir = path.join(versionedXcode, 'Toolchains', 'XcodeDefault.xctoolchain', 'usr', 'lib', 'clang', '16', 'include');
    mkdirSync(sdkHeaderDir, { recursive: true });
    mkdirSync(clangBinDir, { recursive: true });
    mkdirSync(clangIncludeDir, { recursive: true });

    const sdkHeader = path.join(sdkHeaderDir, 'stdio.h');
    const clangHeader = path.join(clangIncludeDir, 'stddef.h');
    const clangBin = path.join(clangBinDir, 'clang');
    writeFileSync(sdkHeader, '/* sdk */\n');
    writeFileSync(clangHeader, '/* clang */\n');
    writeFileSync(clangBin, '');

    const xcodeSymlink = path.join(dir, 'Xcode.app');
    symlinkSync(path.join(dir, 'Xcode_16.4.app'), xcodeSymlink);

    const prefixes = resolveAllowedSystemHeaderPrefixes({
      sdkPath: path.join(xcodeSymlink, 'Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX15.4.sdk'),
      developerDir: path.join(xcodeSymlink, 'Contents/Developer'),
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

    const foreignHeader = path.join(dir, 'homebrew', 'include', 'evil.h');
    mkdirSync(path.dirname(foreignHeader), { recursive: true });
    writeFileSync(foreignHeader, '/* foreign */\n');
    writeFileSync(path.join(buildDir, 'ok.d'), `ok.o: ../src/ok.c ${foreignHeader}\n`);
    expect(() => collectFfmpegCompiledFiles(srcDir, buildDir, { systemHeaderPrefixes: prefixes })).toThrow(
      /Unexpected external dependency/,
    );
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

  it('recovers from a stale or empty publish lock file without timing out', async () => {
    const dir = makeTempDir();
    const outputDir = path.join(dir, 'out');
    writeFileSync(`${outputDir}.publish-lock`, '99999999\n', 'utf8');
    const value = await withPublishLock(outputDir, async () => 'recovered-dead-pid');
    expect(value).toBe('recovered-dead-pid');

    writeFileSync(`${outputDir}.publish-lock`, '', 'utf8');
    const valueEmpty = await withPublishLock(outputDir, async () => 'recovered-empty');
    expect(valueEmpty).toBe('recovered-empty');
  });
});
