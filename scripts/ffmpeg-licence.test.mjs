import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  FFMPEG_BUILD_RECIPE,
  GENERATED_LICENSE_FILE,
  VENDOR_FFMPEG_DIR,
  getRecipeFileDigests,
} from './build-ffmpeg.mjs';
import {
  REQUIRED_IJG_NOTICE,
  assertFfmpegBundleGate,
  checkFfmpegBinaryOutput,
  checkFfmpegBundleGate,
  verifyNoticesAgainstManifest,
  verifyNoticesRuntimeVersions,
} from './ffmpeg-licence.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOTICES_PATH = path.join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md');
const LOCKFILE_PATH = path.join(REPO_ROOT, 'pnpm-lock.yaml');

const tempDirs = [];
const makeTempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'avc-ffmpeg-licence-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const LGPL_BODY = [
  'ffmpeg is free software; you can redistribute it and/or',
  'modify it under the terms of the GNU Lesser General Public',
  'License as published by the Free Software Foundation; either',
  'version 2.1 of the License, or (at your option) any later version.',
].join('\n');

const RECIPE_CONFIG = FFMPEG_BUILD_RECIPE.ffmpeg.configureArgs.join(' ');
const cleanVersion = (tool, version = FFMPEG_BUILD_RECIPE.ffmpeg.version, config = RECIPE_CONFIG) =>
  `${tool} version ${version} Copyright (c) 2000-2026 the FFmpeg developers\nconfiguration: ${config}\n`;

const writeFakeBinary = (dir, name, { versionOutput, licenseOutput, versionExit = 0, licenseExit = 0, mode = 0o755 }) => {
  const binPath = path.join(dir, name);
  const vFile = path.join(dir, `${name}.version.txt`);
  const lFile = path.join(dir, `${name}.license.txt`);
  writeFileSync(vFile, versionOutput, 'utf8');
  writeFileSync(lFile, licenseOutput, 'utf8');
  writeFileSync(
    binPath,
    [
      '#!/bin/sh',
      `if [ "$1" = "-version" ]; then cat '${vFile}'; exit ${String(versionExit)}; fi`,
      `if [ "$1" = "-L" ]; then cat '${lFile}'; exit ${String(licenseExit)}; fi`,
      'exit 2',
      '',
    ].join('\n'),
    'utf8',
  );
  chmodSync(binPath, mode);
  return binPath;
};

const copyVendorTree = () => {
  expect(existsSync(path.join(VENDOR_FFMPEG_DIR, 'ffmpeg')), 'run pnpm run ffmpeg:build before running tests').toBe(true);
  const dir = makeTempDir();
  cpSync(VENDOR_FFMPEG_DIR, dir, { recursive: true });
  return dir;
};

describe('checkFfmpegBinaryOutput (text layer refusal checks)', () => {
  it('accepts clean LGPL-2.1+ output matching the recipe', () => {
    const dir = makeTempDir();
    const ffmpegPath = writeFakeBinary(dir, 'ffmpeg', { versionOutput: cleanVersion('ffmpeg'), licenseOutput: LGPL_BODY });
    const result = checkFfmpegBinaryOutput(ffmpegPath, 'ffmpeg', {
      expectedVersion: FFMPEG_BUILD_RECIPE.ffmpeg.version,
      expectedConfigureArgs: FFMPEG_BUILD_RECIPE.ffmpeg.configureArgs,
    });
    expect(result).toMatchObject({ ok: true, version: FFMPEG_BUILD_RECIPE.ffmpeg.version });
  });

  it.each([
    ['--enable-nonfree', '--prefix=/usr/local --enable-nonfree'],
    ['--enable-gpl', '--prefix=/usr/local --enable-gpl'],
    ['--enable-version3', '--prefix=/usr/local --enable-version3'],
  ])('refuses forbidden configuration flag %s', (flag, config) => {
    const bin = writeFakeBinary(makeTempDir(), 'ffmpeg', {
      versionOutput: cleanVersion('ffmpeg', FFMPEG_BUILD_RECIPE.ffmpeg.version, config),
      licenseOutput: LGPL_BODY,
    });
    const result = checkFfmpegBinaryOutput(bin, 'ffmpeg');
    expect(result.ok).toBe(false);
    expect(result.reasons.join('\n')).toContain(flag);
  });

  it.each([
    ['nonfree and unredistributable', 'This binary is nonfree and unredistributable.\n'],
    ['not legally redistributable', 'This version of ffmpeg has nonfree parts compiled in.\nTherefore it is not legally redistributable.\n'],
    ['GNU General Public License', 'ffmpeg is free software; GNU General Public License version 3.\n'],
  ])('refuses forbidden -L text containing "%s"', (needle, licenseOutput) => {
    const bin = writeFakeBinary(makeTempDir(), 'ffmpeg', { versionOutput: cleanVersion('ffmpeg'), licenseOutput });
    const result = checkFfmpegBinaryOutput(bin, 'ffmpeg');
    expect(result.ok).toBe(false);
    expect(result.reasons.join('\n').toLowerCase()).toContain(needle.toLowerCase());
  });

  it('refuses wrong version, wrong configuration, missing, symlinked, non-executable, empty, failing, and unreadable binaries', () => {
    const dir = makeTempDir();
    const expected = {
      expectedVersion: FFMPEG_BUILD_RECIPE.ffmpeg.version,
      expectedConfigureArgs: FFMPEG_BUILD_RECIPE.ffmpeg.configureArgs,
    };

    const wrongVer = writeFakeBinary(dir, 'ffmpeg-v99', { versionOutput: cleanVersion('ffmpeg', '99.0'), licenseOutput: LGPL_BODY });
    expect(checkFfmpegBinaryOutput(wrongVer, 'ffmpeg', expected).reasons.join('\n')).toContain('version mismatch');

    const wrongCfg = writeFakeBinary(dir, 'ffmpeg-cfg', {
      versionOutput: cleanVersion('ffmpeg', FFMPEG_BUILD_RECIPE.ffmpeg.version, '--prefix=/usr/local --disable-autodetect'),
      licenseOutput: LGPL_BODY,
    });
    expect(checkFfmpegBinaryOutput(wrongCfg, 'ffmpeg', expected).reasons.join('\n')).toContain('configuration does not match recipe');

    expect(checkFfmpegBinaryOutput(path.join(dir, 'missing'), 'ffmpeg').reasons.join('\n')).toContain('file is missing');

    const link = path.join(dir, 'link');
    symlinkSync(wrongVer, link);
    expect(checkFfmpegBinaryOutput(link, 'ffmpeg').reasons.join('\n')).toContain('not a symlink');

    const nonExec = writeFakeBinary(dir, 'ffprobe-noexec', { versionOutput: cleanVersion('ffprobe'), licenseOutput: LGPL_BODY, mode: 0o644 });
    expect(checkFfmpegBinaryOutput(nonExec, 'ffprobe').reasons.join('\n')).toContain('not executable');

    const emptyV = writeFakeBinary(dir, 'empty-v', { versionOutput: '', licenseOutput: LGPL_BODY });
    const emptyL = writeFakeBinary(dir, 'empty-l', { versionOutput: cleanVersion('ffmpeg'), licenseOutput: ' \n' });
    expect(checkFfmpegBinaryOutput(emptyV, 'ffmpeg').reasons.join('\n')).toContain('-version produced empty output');
    expect(checkFfmpegBinaryOutput(emptyL, 'ffmpeg').reasons.join('\n')).toContain('-L produced empty output');

    const failV = writeFakeBinary(dir, 'fail-v', { versionOutput: cleanVersion('ffmpeg'), licenseOutput: LGPL_BODY, versionExit: 2 });
    const failL = writeFakeBinary(dir, 'fail-l', { versionOutput: cleanVersion('ffmpeg'), licenseOutput: LGPL_BODY, licenseExit: 1 });
    expect(checkFfmpegBinaryOutput(failV, 'ffmpeg').ok).toBe(false);
    expect(checkFfmpegBinaryOutput(failL, 'ffmpeg').ok).toBe(false);

    const unreadable = writeFakeBinary(dir, 'bad-banner', { versionOutput: 'not an ffprobe banner\n', licenseOutput: LGPL_BODY });
    expect(checkFfmpegBinaryOutput(unreadable, 'ffprobe').reasons.join('\n')).toContain('configuration line');
  });
});

describe('checkFfmpegBundleGate (Mach-O, symlink, manifest, file inventory, and signing checks)', () => {
  it('accepts the real built vendor directory unsigned and after hardened-runtime ad-hoc codesign in signed mode', () => {
    const report = assertFfmpegBundleGate({ ffmpegDir: VENDOR_FFMPEG_DIR, mode: 'unsigned', context: 'vendor' });
    expect(report.results.ffmpeg.version).toBe(FFMPEG_BUILD_RECIPE.ffmpeg.version);
    expect(report.results.ffprobe.version).toBe(FFMPEG_BUILD_RECIPE.ffmpeg.version);

    const copyDir = copyVendorTree();
    const entitlements = path.join(REPO_ROOT, 'build', 'entitlements.mac.plist');
    for (const tool of ['ffmpeg', 'ffprobe']) {
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', '--entitlements', entitlements, path.join(copyDir, tool)]);
    }
    expect(checkFfmpegBundleGate({ ffmpegDir: copyDir, mode: 'unsigned' }).reasons.join('\n')).toContain('SHA-256 digest mismatch');
    expect(assertFfmpegBundleGate({ ffmpegDir: copyDir, mode: 'signed', context: 'afterSign' }).ok).toBe(true);
  });

  it('refuses a symlinked binary', () => {
    const symlinkDir = copyVendorTree();
    rmSync(path.join(symlinkDir, 'ffmpeg'));
    symlinkSync(path.join(VENDOR_FFMPEG_DIR, 'ffmpeg'), path.join(symlinkDir, 'ffmpeg'));
    expect(checkFfmpegBundleGate({ ffmpegDir: symlinkDir }).reasons.join('\n')).toContain('not a symlink');
  });

  it('refuses a fake shell script', () => {
    const scriptDir = copyVendorTree();
    writeFakeBinary(scriptDir, 'ffmpeg', { versionOutput: cleanVersion('ffmpeg'), licenseOutput: LGPL_BODY });
    expect(checkFfmpegBundleGate({ ffmpegDir: scriptDir }).reasons.join('\n')).toContain('not a 64-bit Mach-O binary');
  });

  it('refuses a failing ffprobe', () => {
    const badFfprobeDir = copyVendorTree();
    writeFakeBinary(badFfprobeDir, 'ffprobe', {
      versionOutput: cleanVersion('ffprobe', FFMPEG_BUILD_RECIPE.ffmpeg.version, '--enable-gpl'),
      licenseOutput: LGPL_BODY,
    });
    expect(() => assertFfmpegBundleGate({ ffmpegDir: badFfprobeDir, context: 'electron:package' })).toThrow(
      /electron:package: LGPL licence gate failed[\s\S]*--enable-gpl/,
    );
  });

  it('refuses a tampered __LINKEDIT.vmsize', () => {
    const vmsizeDir = copyVendorTree();
    const binPath = path.join(vmsizeDir, 'ffprobe');
    const buf = Buffer.from(readFileSync(binPath));
    const ncmds = buf.readUInt32LE(16);
    let off = 32;
    for (let i = 0; i < ncmds; i += 1) {
      const cmd = buf.readUInt32LE(off);
      const cmdsize = buf.readUInt32LE(off + 4);
      if (cmd === 0x19 && buf.subarray(off + 8, off + 24).toString('ascii').replace(/\0.*$/, '') === '__LINKEDIT') {
        buf.writeBigUInt64LE(buf.readBigUInt64LE(off + 32) + 0x4000n, off + 32);
        break;
      }
      off += cmdsize;
    }
    writeFileSync(binPath, buf);
    expect(checkFfmpegBundleGate({ ffmpegDir: vmsizeDir, mode: 'signed' }).reasons.join('\n')).toContain('vmsize');
  });

  it('refuses a missing manifest', () => {
    const missingManifestDir = copyVendorTree();
    rmSync(path.join(missingManifestDir, 'manifest.json'));
    expect(() => assertFfmpegBundleGate({ ffmpegDir: missingManifestDir, context: 'beforePack' })).toThrow(/pnpm run ffmpeg:build/);
  });

  it('refuses a missing binary', () => {
    const missingBinDir = copyVendorTree();
    rmSync(path.join(missingBinDir, 'ffmpeg'));
    expect(() => assertFfmpegBundleGate({ ffmpegDir: missingBinDir, context: 'beforePack' })).toThrow(/pnpm run ffmpeg:build/);
  });

  it('refuses an invalid manifest', () => {
    const invalidJsonDir = copyVendorTree();
    writeFileSync(path.join(invalidJsonDir, 'manifest.json'), '{not-json', 'utf8');
    expect(checkFfmpegBundleGate({ ffmpegDir: invalidJsonDir }).reasons.join('\n')).toContain('invalid JSON');
  });

  it('refuses a stripped notices file', () => {
    // Replacing ffmpeg-additional-notices.txt with only the IJG sentence must fail SHA-256 verification.
    const strippedNoticesDir = copyVendorTree();
    const noticesFile = path.join(strippedNoticesDir, GENERATED_LICENSE_FILE);
    const noticesContent = readFileSync(noticesFile, 'utf8');
    expect(noticesContent).toContain(REQUIRED_IJG_NOTICE);
    expect(noticesContent).toContain('ffmpeg/libavcodec/jfdctfst.c');
    expect(noticesContent).toContain('Copyright © 2021, Martin Storsjo');
    writeFileSync(noticesFile, `${REQUIRED_IJG_NOTICE}\n`, 'utf8');
    expect(checkFfmpegBundleGate({ ffmpegDir: strippedNoticesDir, mode: 'signed' }).reasons.join('\n')).toContain(
      `${GENERATED_LICENSE_FILE}: SHA-256 mismatch`,
    );
  });

  it('refuses unexpected extra files', () => {
    // Unexpected extra files anywhere in the bundled ffmpeg directory must be refused.
    const extraFileDir = copyVendorTree();
    writeFileSync(path.join(extraFileDir, 'unexpected.txt'), 'stray file\n', 'utf8');
    expect(checkFfmpegBundleGate({ ffmpegDir: extraFileDir, mode: 'signed' }).reasons.join('\n')).toContain(
      'unexpected.txt: unexpected extra file',
    );
  });

  describe('with a changed manifest', () => {
    let bundleDir = '';
    let originalManifest = '';
    const checkChanged = (mode, mutate) => {
      const manifest = JSON.parse(originalManifest);
      mutate(manifest);
      writeFileSync(path.join(bundleDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
      return checkFfmpegBundleGate({ ffmpegDir: bundleDir, mode });
    };

    beforeAll(() => {
      bundleDir = mkdtempSync(path.join(tmpdir(), 'avc-ffmpeg-licence-'));
      cpSync(VENDOR_FFMPEG_DIR, bundleDir, { recursive: true });
      originalManifest = readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8');
    });
    afterAll(() => {
      rmSync(bundleDir, { recursive: true, force: true });
    });

    it('accepts a manifest built with a different clang and SDK version', () => {
      const report = checkChanged('unsigned', (m) => {
        m.toolchain = { clangVersion: 'Apple clang version 17.0.0', sdkName: 'macosx', sdkVersion: '15.5' };
        m.buildKey = 'b'.repeat(64);
      });
      expect(report.ok).toBe(true);
    });

    const wrongDigest = (m) => {
      m.binaries.ffprobe.machoContentSha256 = '0'.repeat(64);
    };
    const wrongBinarySize = (m) => {
      m.binaries.ffmpeg.size = 1;
    };
    it.each([
      ['Mach-O digest', 'unsigned', 'Mach-O digest mismatch', wrongDigest],
      ['Mach-O digest', 'signed', 'Mach-O digest mismatch', wrongDigest],
      ['binary size', 'unsigned', 'size mismatch', wrongBinarySize],
      ['binary size', 'signed', 'smaller than Mach-O content', wrongBinarySize],
      ['recipeHash', 'unsigned', 'stale recipeHash', (m) => {
        m.recipeHash = 'a'.repeat(64);
      }],
      ['file size', 'unsigned', 'size mismatch', (m) => {
        m.files['build-ffmpeg.mjs'].size += 1;
      }],
      ['empty countsByClass', 'unsigned', 'countsByClass must not be empty', (m) => {
        m.sourceAudit.ffmpeg.countsByClass = {};
      }],
      ['incomplete countsByClass', 'unsigned', 'countsByClass sum', (m) => {
        m.sourceAudit.ffmpeg.countsByClass['lgpl-2.1-plus'] -= 1;
      }],
      ['deploymentTarget', 'unsigned', 'deploymentTarget mismatch', (m) => {
        m.deploymentTarget = '15.0';
      }],
      ['sdkName', 'unsigned', 'sdkName="macosx"', (m) => {
        m.toolchain.sdkName = 'iphoneos';
      }],
    ])('refuses a wrong %s in %s mode', (_name, mode, reason, mutate) => {
      expect(checkChanged(mode, mutate).reasons.join('\n')).toContain(reason);
    });
  });
});

describe('THIRD_PARTY_NOTICES.md consistency with build manifest and lockfile', () => {
  const noticesMarkdown = readFileSync(NOTICES_PATH, 'utf8');
  const lockfileText = readFileSync(LOCKFILE_PATH, 'utf8');

  it('agrees with FFMPEG_BUILD_RECIPE, the built manifest.json, and pnpm-lock.yaml runtime versions', () => {
    expect(verifyNoticesAgainstManifest(noticesMarkdown, FFMPEG_BUILD_RECIPE)).toEqual({ ok: true, problems: [] });
    const builtManifest = JSON.parse(readFileSync(path.join(VENDOR_FFMPEG_DIR, 'manifest.json'), 'utf8'));
    expect(verifyNoticesAgainstManifest(noticesMarkdown, builtManifest)).toEqual({ ok: true, problems: [] });
    expect(verifyNoticesRuntimeVersions(noticesMarkdown, lockfileText)).toEqual({ ok: true, problems: [] });
  });

  it.each([
    ['FFmpeg version', `- **Version:** \`${FFMPEG_BUILD_RECIPE.ffmpeg.version}\``, '- **Version:** `9.9.9`'],
    ['FFmpeg licence', `- **Licence:** \`${FFMPEG_BUILD_RECIPE.ffmpeg.license}\``, '- **Licence:** `GPL-3.0-only`'],
    ['FFmpeg source URL', FFMPEG_BUILD_RECIPE.ffmpeg.sourceUrl, 'https://example.com/ffmpeg.tar.xz'],
    ['FFmpeg SHA-256', FFMPEG_BUILD_RECIPE.ffmpeg.sha256, '0'.repeat(64)],
    ['FFmpeg patch SHA-256', getRecipeFileDigests().patch.sha256, '1'.repeat(64)],
    ['FFmpeg configuration', FFMPEG_BUILD_RECIPE.ffmpeg.configureArgs.join(' '), '--prefix=/usr/local --enable-gpl'],
    ['dav1d version', `- **Version:** \`${FFMPEG_BUILD_RECIPE.dav1d.version}\``, '- **Version:** `9.9.9`'],
    ['dav1d licence', `- **Licence:** \`${FFMPEG_BUILD_RECIPE.dav1d.license}\``, '- **Licence:** `GPL-2.0-only`'],
    ['dav1d source URL', FFMPEG_BUILD_RECIPE.dav1d.sourceUrl, 'https://example.com/dav1d.tar.xz'],
    ['dav1d SHA-256', FFMPEG_BUILD_RECIPE.dav1d.sha256, 'f'.repeat(64)],
    ['dav1d configuration', FFMPEG_BUILD_RECIPE.dav1d.mesonArgs.join(' '), '--prefix=/opt/dav1d'],
    ['IJG attribution sentence', REQUIRED_IJG_NOTICE, 'Removed attribution.'],
    ['Electron LICENSE pointer', 'Contents/Resources/electron-licenses/LICENSE', 'Contents/Resources/missing'],
    ['Chromium notices pointer', 'Contents/Resources/electron-licenses/LICENSES.chromium.html', 'LICENSES.chromium.html'],
  ])('fails when %s disagrees between THIRD_PARTY_NOTICES.md and the manifest', (_label, original, mutated) => {
    const drifted = noticesMarkdown.replace(original, mutated);
    expect(drifted).not.toBe(noticesMarkdown);
    expect(verifyNoticesAgainstManifest(drifted, FFMPEG_BUILD_RECIPE).ok).toBe(false);
  });

  it('fails when Electron or ONNX Runtime versions in THIRD_PARTY_NOTICES.md drift from pnpm-lock.yaml', () => {
    expect(verifyNoticesRuntimeVersions(noticesMarkdown.replace('`41.10.7`', '`40.0.0`'), lockfileText).ok).toBe(false);
    expect(verifyNoticesRuntimeVersions(noticesMarkdown.replace('`onnxruntime-node` `1.29.0`', '`onnxruntime-node` `1.28.0`'), lockfileText).ok).toBe(false);
  });
});
