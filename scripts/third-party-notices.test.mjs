import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { extractEsbuildBundleMeta, isNodeBuiltinSpecifier } from './bundle-meta.mjs';
import {
  GENERATED_ASSETS_END,
  GENERATED_ASSETS_START,
  GENERATED_PACKAGES_END,
  GENERATED_PACKAGES_START,
  LICENSES_TXT_REL,
  NOTICES_MD_REL,
  OVERRIDES_REL,
  checkRepoNotices,
  collectShippedInventory,
  evaluateLicensePolicy,
  extractCopyrightLines,
  parseLockfileProdClosure,
  parseSpdxExpression,
  verifyPackagedAppNotices,
} from './third-party-notices.mjs';

const tempDirs = [];
const makeTempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'avc-notices-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const MIT_TEXT = (holder) =>
  `MIT License\n\nCopyright (c) 2025 ${holder}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.\n`;

const BASE_NOTICES_TEMPLATE = [
  '# Third-Party Notices',
  '',
  '## Bundled JavaScript Packages',
  '',
  GENERATED_PACKAGES_START,
  '',
  GENERATED_PACKAGES_END,
  '',
  '## Bundled Third-Party Data and Icon Assets',
  '',
  GENERATED_ASSETS_START,
  '',
  GENERATED_ASSETS_END,
  '',
].join('\n');

const writePkg = (repoRoot, { name, version, license, licenseFile = 'LICENSE', licenseText = null, noticeText = null, entryFile = 'index.js' }) => {
  const safeName = name.replace(/\//g, '+');
  const pkgDir = path.join(repoRoot, 'node_modules', '.pnpm', `${safeName}@${version}`, 'node_modules', ...name.split('/'));
  mkdirSync(pkgDir, { recursive: true });
  const manifest = { name, version };
  if (license !== undefined) manifest.license = license;
  writeFileSync(path.join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writeFileSync(path.join(pkgDir, entryFile), 'export const ok = true;\n', 'utf8');
  if (licenseFile !== null) {
    writeFileSync(path.join(pkgDir, licenseFile), licenseText ?? MIT_TEXT(`${name} authors`), 'utf8');
  }
  if (noticeText !== null) {
    writeFileSync(path.join(pkgDir, 'NOTICE'), noticeText, 'utf8');
  }
  return path.relative(repoRoot, path.join(pkgDir, entryFile)).split(path.sep).join('/');
};

const createSyntheticFixture = ({
  packages = [
    { name: 'alpha', version: '1.2.3', license: 'MIT' },
    { name: 'beta', version: '2.0.0', license: 'Apache-2.0', noticeText: 'Beta NOTICE\nCopyright 2025 Beta Corp\n' },
  ],
  overrides = { schemaVersion: 1, packageOverrides: {}, externalNoticePackages: {}, nonNpmAssets: [], firstPartyAssets: [] },
  extraRendererInputs = [],
} = {}) => {
  const repoRoot = makeTempDir();
  mkdirSync(path.join(repoRoot, 'dist', 'bundle-meta'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'dist', 'web'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'dist-electron'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'dist', 'cli'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'scripts'), { recursive: true });

  const inputPaths = packages.map((pkg) => writePkg(repoRoot, pkg));
  const webContent = 'console.log("web");\n';
  const mainContent = 'console.log("main");\n';
  const preloadContent = 'console.log("preload");\n';
  const cliContent = '#!/usr/bin/env node\nconsole.log("cli");\n';

  writeFileSync(path.join(repoRoot, 'dist', 'web', 'index.js'), webContent, 'utf8');
  writeFileSync(path.join(repoRoot, 'dist-electron', 'main.js'), mainContent, 'utf8');
  writeFileSync(path.join(repoRoot, 'dist-electron', 'preload.cjs'), preloadContent, 'utf8');
  writeFileSync(path.join(repoRoot, 'dist', 'cli', 'index.js'), cliContent, 'utf8');

  const writeMeta = (target, outRel, content, inputs, externals = []) => {
    writeFileSync(
      path.join(repoRoot, 'dist', 'bundle-meta', `${target}.json`),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          target,
          outputs: [{ file: outRel, sha256: sha256(content), size: Buffer.byteLength(content) }],
          inputs,
          externals,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  };

  writeMeta('renderer', 'dist/web/index.js', webContent, [...inputPaths, ...extraRendererInputs]);
  writeMeta('main', 'dist-electron/main.js', mainContent, inputPaths.slice(0, 1), ['electron']);
  writeMeta('preload', 'dist-electron/preload.cjs', preloadContent, [], ['electron']);
  writeMeta('cli', 'dist/cli/index.js', cliContent, inputPaths.slice(0, 1));

  writeFileSync(path.join(repoRoot, OVERRIDES_REL), `${JSON.stringify(overrides, null, 2)}\n`, 'utf8');
  writeFileSync(path.join(repoRoot, NOTICES_MD_REL), BASE_NOTICES_TEMPLATE, 'utf8');

  return {
    repoRoot,
    outputs: {
      'dist/web/index.js': Buffer.from(webContent, 'utf8'),
      'dist-electron/main.js': Buffer.from(mainContent, 'utf8'),
      'dist-electron/preload.cjs': Buffer.from(preloadContent, 'utf8'),
      'dist/cli/index.js': Buffer.from(cliContent, 'utf8'),
    },
  };
};

const createSyntheticApp = ({ repoRoot, outputs, extraAsarFiles = {}, extraUnpackedFiles = {} }) => {
  const appPath = path.join(makeTempDir(), 'AI Video Cataloger.app');
  const resources = path.join(appPath, 'Contents', 'Resources');
  mkdirSync(path.join(resources, 'cli'), { recursive: true });
  mkdirSync(path.join(resources, 'app.asar.unpacked'), { recursive: true });

  writeFileSync(path.join(resources, NOTICES_MD_REL), readFileSync(path.join(repoRoot, NOTICES_MD_REL)));
  writeFileSync(path.join(resources, LICENSES_TXT_REL), readFileSync(path.join(repoRoot, LICENSES_TXT_REL)));
  writeFileSync(path.join(resources, 'cli', 'index.js'), outputs['dist/cli/index.js']);
  writeFileSync(path.join(resources, 'app.asar'), 'stub-asar', 'utf8');

  for (const [rel, content] of Object.entries(extraUnpackedFiles)) {
    const abs = path.join(appPath, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }

  const asarFiles = new Map([
    ['dist/web/index.js', outputs['dist/web/index.js']],
    ['dist-electron/main.js', outputs['dist-electron/main.js']],
    ['dist-electron/preload.cjs', outputs['dist-electron/preload.cjs']],
    ...Object.entries(extraAsarFiles).map(([key, value]) => [key, Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8')]),
  ]);

  const asarApi = {
    statFile: () => ({ unpacked: false }),
    listPackage: () => [...asarFiles.keys()].map((entry) => `/${entry}`),
    extractFile: (_asarPath, entry) => {
      const normalized = entry.replace(/^\/+/, '');
      const found = asarFiles.get(normalized);
      if (found === undefined) throw new Error(`missing asar entry: ${normalized}`);
      return found;
    },
  };

  return { appPath, resources, asarApi };
};

describe('SPDX parsing and licence policy', () => {
  it('accepts standard permissive SPDX identifiers and AND combinations', () => {
    expect(evaluateLicensePolicy({ pkgKey: 'p@1.0.0', declaredLicense: 'MIT' })).toMatchObject({
      ok: true,
      effectiveLicense: 'MIT',
    });
    expect(evaluateLicensePolicy({ pkgKey: 'p@1.0.0', declaredLicense: 'MIT AND BSD-3-Clause' })).toMatchObject({
      ok: true,
      effectiveLicense: 'MIT AND BSD-3-Clause',
    });
  });

  it.each([
    ['GPL-3.0-only', 'copyleft'],
    ['GPL-2.0-or-later', 'copyleft'],
    ['AGPL-3.0-only', 'copyleft'],
    ['LGPL-2.1-only', 'copyleft'],
    ['MPL-2.0', 'copyleft'],
    ['UNLICENSED', 'unlicensed'],
    ['SEE LICENSE IN CUSTOM.txt', 'see-license'],
    ['Custom-Proprietary-1.0', 'unknown'],
    ['', 'missing'],
    [null, 'missing'],
    ['(MIT OR Apache-2.0)', 'dual-unselected'],
  ])('refuses %s (%s) without an explicit reviewed override', (declaredLicense, expectedCategory) => {
    const result = evaluateLicensePolicy({ pkgKey: 'probe@1.0.0', declaredLicense });
    expect(result.ok).toBe(false);
    expect(result.category).toBe(expectedCategory);
  });

  it('accepts a dual licence only when chosenLicense matches a declared option and carries reason and source', () => {
    const good = evaluateLicensePolicy({
      pkgKey: 'dual@1.0.0',
      declaredLicense: '(MIT OR Apache-2.0)',
      override: {
        declaredLicense: '(MIT OR Apache-2.0)',
        chosenLicense: 'MIT',
        source: 'package.json',
        reason: 'Select MIT from dual licence.',
      },
    });
    expect(good).toMatchObject({ ok: true, effectiveLicense: 'MIT', isDualChoice: true });

    const invalidChoice = evaluateLicensePolicy({
      pkgKey: 'dual@1.0.0',
      declaredLicense: '(MIT OR Apache-2.0)',
      override: {
        declaredLicense: '(MIT OR Apache-2.0)',
        chosenLicense: 'ISC',
        source: 'package.json',
        reason: 'Not in declared options.',
      },
    });
    expect(invalidChoice.ok).toBe(false);
  });

  it('parses complex parenthesized SPDX expressions deterministically', () => {
    expect(parseSpdxExpression('(BSD-2-Clause OR MIT OR Apache-2.0)')).toMatchObject({ kind: 'or' });
    expect(parseSpdxExpression('((MIT)')).toMatchObject({ kind: 'invalid' });
  });
});

describe('third-party notices generator, check mode, and violating probes', () => {
  it('generates deterministic LF-only output with no absolute paths and passes check mode', () => {
    const { repoRoot } = createSyntheticFixture();
    const first = checkRepoNotices({ repoRoot, write: true });
    expect(first.ok).toBe(true);

    const md1 = readFileSync(path.join(repoRoot, NOTICES_MD_REL), 'utf8');
    const txt1 = readFileSync(path.join(repoRoot, LICENSES_TXT_REL), 'utf8');
    expect(md1).not.toContain('\r');
    expect(txt1).not.toContain('\r');
    expect(md1).not.toContain(repoRoot);
    expect(txt1).not.toContain(repoRoot);
    expect(txt1).toContain('[NOTICE: NOTICE]');

    const second = checkRepoNotices({ repoRoot, write: true });
    expect(second.ok).toBe(true);
    expect(readFileSync(path.join(repoRoot, NOTICES_MD_REL), 'utf8')).toBe(md1);
    expect(readFileSync(path.join(repoRoot, LICENSES_TXT_REL), 'utf8')).toBe(txt1);

    expect(checkRepoNotices({ repoRoot, write: false }).ok).toBe(true);
  });

  it('fails on a missing entry in THIRD_PARTY_NOTICES.md or THIRD_PARTY_LICENSES.txt', () => {
    const { repoRoot } = createSyntheticFixture();
    expect(checkRepoNotices({ repoRoot, write: true }).ok).toBe(true);

    const mdPath = path.join(repoRoot, NOTICES_MD_REL);
    const originalMd = readFileSync(mdPath, 'utf8');
    writeFileSync(mdPath, originalMd.replace(/\| `beta` \|.*\n/, ''), 'utf8');
    const missingMd = checkRepoNotices({ repoRoot });
    expect(missingMd.ok).toBe(false);
    expect(missingMd.problems.join('\n')).toContain('missing table entry for beta@2.0.0');

    writeFileSync(mdPath, originalMd, 'utf8');
    const txtPath = path.join(repoRoot, LICENSES_TXT_REL);
    const originalTxt = readFileSync(txtPath, 'utf8');
    writeFileSync(txtPath, originalTxt.replace('Component: beta\nVersion: 2.0.0\n', ''), 'utf8');
    const missingTxt = checkRepoNotices({ repoRoot });
    expect(missingTxt.ok).toBe(false);
    expect(missingTxt.problems.join('\n')).toContain('missing licence section for beta@2.0.0');
  });

  it('fails when an installed package licence text changes', () => {
    const { repoRoot } = createSyntheticFixture();
    expect(checkRepoNotices({ repoRoot, write: true }).ok).toBe(true);

    const licensePath = path.join(repoRoot, 'node_modules', '.pnpm', 'alpha@1.2.3', 'node_modules', 'alpha', 'LICENSE');
    writeFileSync(licensePath, MIT_TEXT('Changed Upstream Holder'), 'utf8');

    const result = checkRepoNotices({ repoRoot });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain(`${LICENSES_TXT_REL} is out of date`);
  });

  it('fails on a GPL package', () => {
    const { repoRoot } = createSyntheticFixture({
      packages: [{ name: 'gpl-probe', version: '1.0.0', license: 'GPL-3.0-only' }],
    });
    const result = collectShippedInventory({ repoRoot });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('copyleft licence "GPL-3.0-only"');
  });

  it('fails on an unknown licence, UNLICENSED, SEE LICENSE IN, and missing licence file', () => {
    const { repoRoot } = createSyntheticFixture({
      packages: [
        { name: 'unknown-pkg', version: '1.0.0', license: 'Proprietary-Custom' },
        { name: 'unlicensed-pkg', version: '1.0.0', license: 'UNLICENSED' },
        { name: 'see-pkg', version: '1.0.0', license: 'SEE LICENSE IN TERMS.txt' },
        { name: 'nofile-pkg', version: '1.0.0', license: 'MIT', licenseFile: null },
      ],
    });
    const result = collectShippedInventory({ repoRoot });
    expect(result.ok).toBe(false);
    const joined = result.problems.join('\n');
    expect(joined).toContain('unknown-pkg@1.0.0: unknown or non-allowed licence');
    expect(joined).toContain('unlicensed-pkg@1.0.0: UNLICENSED');
    expect(joined).toContain('see-pkg@1.0.0: "SEE LICENSE IN TERMS.txt"');
    expect(joined).toContain('nofile-pkg@1.0.0: no licence file found');
  });

  it('fails on a stale version in notices or in overrides', () => {
    const { repoRoot } = createSyntheticFixture({
      packages: [{ name: 'dual-pkg', version: '2.0.0', license: '(MIT OR Apache-2.0)' }],
      overrides: {
        schemaVersion: 1,
        packageOverrides: {
          'dual-pkg@1.0.0': {
            declaredLicense: '(MIT OR Apache-2.0)',
            chosenLicense: 'MIT',
            source: 'package.json',
            reason: 'Old version choice.',
          },
        },
        externalNoticePackages: {},
        nonNpmAssets: [],
        firstPartyAssets: [],
      },
    });
    const staleOverride = collectShippedInventory({ repoRoot });
    expect(staleOverride.ok).toBe(false);
    expect(staleOverride.problems.join('\n')).toContain('stale override entry "dual-pkg@1.0.0"');

    const { repoRoot: repo2 } = createSyntheticFixture();
    expect(checkRepoNotices({ repoRoot: repo2, write: true }).ok).toBe(true);
    const mdPath = path.join(repo2, NOTICES_MD_REL);
    writeFileSync(mdPath, readFileSync(mdPath, 'utf8').replace('`1.2.3`', '`1.2.2`'), 'utf8');
    const staleDoc = checkRepoNotices({ repoRoot: repo2 });
    expect(staleDoc.ok).toBe(false);
    expect(staleDoc.problems.join('\n')).toContain('alpha@1.2.3');
  });

  it('fails when an unclassified asset enters the renderer bundle', () => {
    const { repoRoot } = createSyntheticFixture({
      extraRendererInputs: ['apps/web/src/assets/unreviewed.woff2'],
    });
    const result = collectShippedInventory({ repoRoot });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('unclassified bundled asset "apps/web/src/assets/unreviewed.woff2"');
  });

  it('fails when a bundle references an unaccounted external non-builtin package', () => {
    const { repoRoot } = createSyntheticFixture();
    const mainMetaPath = path.join(repoRoot, 'dist', 'bundle-meta', 'main.json');
    const mainMeta = JSON.parse(readFileSync(mainMetaPath, 'utf8'));
    mainMeta.externals = ['electron', 'mystery-native-pkg'];
    writeFileSync(mainMetaPath, `${JSON.stringify(mainMeta, null, 2)}\n`, 'utf8');
    const result = collectShippedInventory({ repoRoot });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('unaccounted external dependency "mystery-native-pkg"');
  });
  it('fails when an override repoLicenseFile or externalNoticePackages file fails SHA-256 verification', () => {
    const { repoRoot } = createSyntheticFixture({
      packages: [{ name: 'nofile-pkg', version: '1.0.0', license: 'MIT', licenseFile: null }],
      overrides: {
        schemaVersion: 1,
        packageOverrides: {
          'nofile-pkg@1.0.0': {
            declaredLicense: 'MIT',
            repoLicenseFile: 'third-party/nofile/LICENSE',
            repoLicenseFileSha256: '0'.repeat(64),
            source: 'https://example.com/nofile/LICENSE',
            reason: 'Pinned upstream licence.',
          },
        },
        externalNoticePackages: {},
        nonNpmAssets: [],
        firstPartyAssets: [],
      },
    });
    mkdirSync(path.join(repoRoot, 'third-party', 'nofile'), { recursive: true });
    writeFileSync(path.join(repoRoot, 'third-party', 'nofile', 'LICENSE'), MIT_TEXT('Nofile'), 'utf8');

    const result = collectShippedInventory({ repoRoot });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('SHA-256 mismatch');
  });

  it('ignores Apache-2.0 Licensor definition boilerplate when extracting copyright lines', () => {
    const lines = extractCopyrightLines(
      '"Licensor" shall mean the copyright owner or entity authorized by\ncopyright notice that is included in or attached to the work\nCopyright (c) 2025 Real Author\n',
    );
    expect(lines).toEqual(['Copyright (c) 2025 Real Author']);
  });

  it('keeps repository third-party notices LF-only and free of absolute paths', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const md = readFileSync(path.join(repoRoot, NOTICES_MD_REL), 'utf8');
    const txt = readFileSync(path.join(repoRoot, LICENSES_TXT_REL), 'utf8');
    expect(md).not.toContain('\r');
    expect(txt).not.toContain('\r');
    expect(md).not.toContain(repoRoot);
    expect(txt).not.toContain(repoRoot);
    expect(md).not.toContain(path.dirname(repoRoot));
    expect(txt).not.toContain(path.dirname(repoRoot));
  });
});

describe('verifyPackagedAppNotices (packaged bundle refusal probes)', () => {
  it('requires copied runtime packages and rejects missing, changed and extra runtime files', () => {
    const { repoRoot, outputs } = createSyntheticFixture();
    const runtimeDir = path.join(repoRoot, 'node_modules', '.pnpm', 'alpha@1.2.3', 'node_modules', 'alpha');
    mkdirSync(path.join(runtimeDir, 'dist'));
    writeFileSync(path.join(runtimeDir, 'dist', 'index.js'), 'export const ok = true;');
    writeFileSync(path.join(runtimeDir, 'dist', 'data'), 'asset');
    writeFileSync(path.join(repoRoot, 'electron-builder.config.js'), "export default { files: ['node_modules/alpha/dist/**/*', 'node_modules/alpha/package.json'] };");
    expect(checkRepoNotices({ repoRoot, write: true }).ok).toBe(true);
    const manifestPath = path.join(runtimeDir, 'package.json');
    const manifest = readFileSync(manifestPath);
    writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(manifest), keywords: ['fixture'], scripts: { test: 'example' } }));
    const valid = {
      'node_modules/alpha/package.json': manifest,
      'node_modules/alpha/dist/index.js': 'export const ok = true;',
      'node_modules/alpha/dist/data': 'asset',
    };
    const check = (extraAsarFiles, extraUnpackedFiles = {}, unpacked = false) => {
      const { appPath, asarApi } = createSyntheticApp({ repoRoot, outputs, extraAsarFiles, extraUnpackedFiles });
      if (unpacked) asarApi.statFile = (_path, entry) => ({ unpacked: entry.startsWith('node_modules/') });
      return verifyPackagedAppNotices({ repoRoot, appPath, asarApi }).problems;
    };
    expect(check(valid)).toEqual([]);
    const expanded = Object.fromEntries(Object.entries(valid).map(([file, bytes]) => [`Contents/Resources/app.asar.unpacked/${file}`, bytes]));
    expect(check(valid, expanded, true)).toEqual([]);
    expect(check(valid, {}, true).join(' ')).toContain('missing runtime file in app.asar.unpacked');
    expect(check({ ...valid, 'node_modules/alpha/package.json': JSON.stringify({ ...JSON.parse(manifest), main: 'wrong.js' }) }).join(' ')).toContain('runtime file differs');
    expect(check({}).join(' ')).toContain('missing runtime file');
    expect(check({ 'node_modules/alpha/package.json': manifest, 'node_modules/alpha/dist/index.js': valid['node_modules/alpha/dist/index.js'] }).join(' ')).toContain('missing runtime file in app.asar: node_modules/alpha/dist/data');
    expect(check({ 'node_modules/alpha/package.json': manifest }).join(' ')).toContain('missing runtime file');
    expect(check({ ...valid, 'node_modules/alpha/dist/index.js': 'changed' }).join(' ')).toContain('runtime file differs');
    expect(check({ ...valid, 'node_modules/alpha/dist/other.js': 'extra' }).join(' ')).toContain('unexpected runtime file');
    expect(check({ ...valid, 'node_modules/beta/package.json': JSON.stringify({ name: 'beta', version: '2.0.0' }) }).join(' ')).toContain('unexpected runtime file');
    expect(check(valid, { 'Contents/Resources/app.asar.unpacked/node_modules/alpha/node_modules/extra/index.js': 'extra' }).join(' ')).toContain('unexpected runtime file');
  });

  it('rejects a bundled module with missing package metadata rather than treating it as first party', () => {
    const { repoRoot } = createSyntheticFixture({ extraRendererInputs: ['node_modules/no-manifest/index.js'] });
    expect(collectShippedInventory({ repoRoot }).problems.join(' ')).toContain('unresolved package input');
  });

  it('accepts a matching packaged app and refuses an extra package in app.asar, unpacked node_modules, unexpected native lib, tampered bundle, or removed notice entry', () => {
    const { repoRoot, outputs } = createSyntheticFixture();
    expect(checkRepoNotices({ repoRoot, write: true }).ok).toBe(true);

    const clean = createSyntheticApp({ repoRoot, outputs });
    expect(verifyPackagedAppNotices({ appPath: clean.appPath, repoRoot, asarApi: clean.asarApi })).toMatchObject({
      ok: true,
      problems: [],
    });

    const extraAsar = createSyntheticApp({
      repoRoot,
      outputs,
      extraAsarFiles: {
        'node_modules/sneaky-pkg/package.json': JSON.stringify({ name: 'sneaky-pkg', version: '0.1.0' }),
      },
    });
    const extraAsarReport = verifyPackagedAppNotices({ appPath: extraAsar.appPath, repoRoot, asarApi: extraAsar.asarApi });
    expect(extraAsarReport.ok).toBe(false);
    expect(extraAsarReport.problems.join('\n')).toContain('extra package in bundle without licence notice: sneaky-pkg@0.1.0');

    const extraUnpacked = createSyntheticApp({
      repoRoot,
      outputs,
      extraUnpackedFiles: {
        'Contents/Resources/app.asar.unpacked/node_modules/unpacked-extra/package.json': JSON.stringify({
          name: 'unpacked-extra',
          version: '3.0.0',
        }),
      },
    });
    const extraUnpackedReport = verifyPackagedAppNotices({
      appPath: extraUnpacked.appPath,
      repoRoot,
      asarApi: extraUnpacked.asarApi,
    });
    expect(extraUnpackedReport.ok).toBe(false);
    expect(extraUnpackedReport.problems.join('\n')).toContain('unpacked-extra@3.0.0');

    const strayNative = createSyntheticApp({
      repoRoot,
      outputs,
      extraUnpackedFiles: {
        'Contents/Resources/stray.dylib': 'fake-dylib',
      },
    });
    const strayNativeReport = verifyPackagedAppNotices({
      appPath: strayNative.appPath,
      repoRoot,
      asarApi: strayNative.asarApi,
    });
    expect(strayNativeReport.ok).toBe(false);
    expect(strayNativeReport.problems.join('\n')).toContain('unexpected native/model/font asset');

    const tamperedBundle = createSyntheticApp({
      repoRoot,
      outputs,
      extraAsarFiles: {
        'dist-electron/main.js': 'console.log("tampered");\n',
      },
    });
    const tamperedReport = verifyPackagedAppNotices({
      appPath: tamperedBundle.appPath,
      repoRoot,
      asarApi: tamperedBundle.asarApi,
    });
    expect(tamperedReport.ok).toBe(false);
    expect(tamperedReport.problems.join('\n')).toContain('does not match audited bundler metadata SHA-256');

    const removedEntry = createSyntheticApp({ repoRoot, outputs });
    const bundledMd = path.join(removedEntry.resources, NOTICES_MD_REL);
    writeFileSync(bundledMd, readFileSync(bundledMd, 'utf8').replace(/\| `alpha` \|.*\n/, ''), 'utf8');
    const removedReport = verifyPackagedAppNotices({
      appPath: removedEntry.appPath,
      repoRoot,
      asarApi: removedEntry.asarApi,
    });
    expect(removedReport.ok).toBe(false);
    expect(removedReport.problems.join('\n')).toContain('missing table entry for alpha@1.2.3');

    const symlinkApp = createSyntheticApp({ repoRoot, outputs });
    const symlinkTarget = path.join(symlinkApp.resources, 'app.asar.unpacked', 'node_modules', 'linked-pkg');
    mkdirSync(path.dirname(symlinkTarget), { recursive: true });
    symlinkSync(repoRoot, symlinkTarget);
    const symlinkReport = verifyPackagedAppNotices({
      appPath: symlinkApp.appPath,
      repoRoot,
      asarApi: symlinkApp.asarApi,
    });
    expect(symlinkReport.ok).toBe(false);
    expect(symlinkReport.problems.join('\n')).toContain('unexpected symlink inside app.asar.unpacked/node_modules');

    const noManifestAsar = createSyntheticApp({
      repoRoot,
      outputs,
      extraAsarFiles: {
        'node_modules/ghost-pkg/index.js': 'module.exports = 1;\n',
      },
    });
    const noManifestReport = verifyPackagedAppNotices({
      appPath: noManifestAsar.appPath,
      repoRoot,
      asarApi: noManifestAsar.asarApi,
    });
    expect(noManifestReport.ok).toBe(false);
    expect(noManifestReport.problems.join('\n')).toContain('unaccounted node_modules package "ghost-pkg"');

    const extraCliFile = createSyntheticApp({
      repoRoot,
      outputs,
      extraUnpackedFiles: {
        'Contents/Resources/cli/rogue.js': 'console.log("rogue");\n',
      },
    });
    const extraCliReport = verifyPackagedAppNotices({
      appPath: extraCliFile.appPath,
      repoRoot,
      asarApi: extraCliFile.asarApi,
    });
    expect(extraCliReport.ok).toBe(false);
    expect(extraCliReport.problems.join('\n')).toContain('unexpected extra file in packaged CLI output');
  });
});

describe('bundle-meta and lockfile helpers', () => {
  it('extracts deterministic esbuild bundle metadata and filters Node builtins', () => {
    const repoRoot = makeTempDir();
    const outFile = path.join(repoRoot, 'dist', 'cli', 'index.js');
    const usedInput = path.join(repoRoot, 'apps', 'cli', 'src', 'main.ts');
    const shakenInput = path.join(repoRoot, 'apps', 'cli', 'src', 'unused.ts');
    mkdirSync(path.dirname(outFile), { recursive: true });
    mkdirSync(path.dirname(usedInput), { recursive: true });
    writeFileSync(outFile, 'console.log("ok");\n', 'utf8');
    writeFileSync(usedInput, 'export const a = 1;\n', 'utf8');
    writeFileSync(shakenInput, 'export const b = 2;\n', 'utf8');

    const meta = extractEsbuildBundleMeta({
      target: 'cli',
      repoRoot,
      metafile: {
        outputs: {
          'dist/cli/index.js': {
            inputs: {
              'apps/cli/src/main.ts': { bytesInOutput: 42 },
              'apps/cli/src/unused.ts': { bytesInOutput: 0 },
            },
            imports: [
              { path: 'node:fs', external: true },
              { path: 'path', external: true },
              { path: 'onnxruntime-node', external: true },
            ],
          },
        },
      },
    });
    expect(meta.inputs).toEqual(['apps/cli/src/main.ts']);
    expect(meta.externals).toEqual(['onnxruntime-node']);
    expect(isNodeBuiltinSpecifier('node:sqlite')).toBe(true);
    expect(isNodeBuiltinSpecifier('onnxruntime-node')).toBe(false);
  });

  it('computes transitive production closure from pnpm-lock.yaml format', () => {
    const sampleLock = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      a:',
      '        specifier: ^1.0.0',
      '        version: 1.0.0(b@2.0.0)',
      '    devDependencies:',
      '      dev-only:',
      '        specifier: ^1.0.0',
      '        version: 1.0.0',
      'snapshots:',
      '  a@1.0.0(b@2.0.0):',
      '    dependencies:',
      '      b: 2.0.0',
      '  b@2.0.0: {}',
      '  dev-only@1.0.0: {}',
      '',
    ].join('\n');
    expect(parseLockfileProdClosure(sampleLock)).toEqual(['a@1.0.0', 'b@2.0.0']);
  });
});
