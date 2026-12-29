import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import { auditCompiledSources } from './ffmpeg-source-audit.mjs';
import { computeMachoArm64ContentDigest } from './macho-digest.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPTS_DIR = path.dirname(SCRIPT_PATH);
const RAW_REPO_ROOT = path.resolve(SCRIPTS_DIR, '..');
const REPO_ROOT = existsSync(RAW_REPO_ROOT) ? realpathSync(RAW_REPO_ROOT) : RAW_REPO_ROOT;
const SOURCE_AUDIT_SCRIPT_PATH = path.join(SCRIPTS_DIR, 'ffmpeg-source-audit.mjs');
const MACHO_DIGEST_SCRIPT_PATH = path.join(SCRIPTS_DIR, 'macho-digest.mjs');

export const FFMPEG_PATCH_FILENAME = '8.1.4-lgpl-only.patch';
const REPO_PATCH_PATH = path.join(SCRIPTS_DIR, 'ffmpeg-patches', FFMPEG_PATCH_FILENAME);
export const FFMPEG_PATCH_PATH = existsSync(REPO_PATCH_PATH)
  ? REPO_PATCH_PATH
  : path.join(SCRIPTS_DIR, FFMPEG_PATCH_FILENAME);

export const FFMPEG_BUILD_RECIPE = Object.freeze({
  schemaVersion: 2,
  platform: 'darwin',
  arch: 'arm64',
  deploymentTarget: '12.0',
  ffmpeg: Object.freeze({
    version: '8.1.4',
    license: 'LGPL-2.1-or-later',
    sourceUrl: 'https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz',
    sha256: '8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac',
    patchFile: FFMPEG_PATCH_FILENAME,
    removedFiles: Object.freeze([
      'libavcodec/aarch64/ac3dsp_init_aarch64.c',
      'libavcodec/aarch64/ac3dsp_neon.S',
      'libavutil/aarch64/crc.S',
      'libavfilter/perlin.c',
      'libavfilter/qp_table.c',
      'libavfilter/qp_table.h',
    ]),
    configureArgs: Object.freeze([
      '--prefix=/usr/local',
      '--arch=arm64',
      '--cc=clang',
      '--disable-shared',
      '--enable-static',
      '--disable-debug',
      '--disable-doc',
      '--disable-ffplay',
      '--disable-network',
      '--disable-outdevs',
      '--disable-indevs',
      '--enable-indev=lavfi',
      '--disable-autodetect',
      '--enable-pthreads',
      '--enable-zlib',
      '--enable-bzlib',
      '--enable-libdav1d',
      '--enable-videotoolbox',
      '--disable-filter=perlin',
      '--disable-filter=codecview',
      '--disable-decoder=truemotion1',
      '--disable-arm-crc',
      '--pkg-config-flags=--static',
      '--extra-cflags=-mmacosx-version-min=12.0',
      '--extra-ldflags=-mmacosx-version-min=12.0',
    ]),
  }),
  dav1d: Object.freeze({
    version: '1.6.0',
    license: 'BSD-2-Clause',
    sourceUrl: 'https://downloads.videolan.org/pub/videolan/dav1d/1.6.0/dav1d-1.6.0.tar.xz',
    sha256: 'bf6e056c1260cd0de03bacc41a49c738809750c7c3544ec2629070dc512562b7',
    mesonArgs: Object.freeze([
      '--prefix=/opt/dav1d',
      '--default-library=static',
      '--buildtype=release',
      '-Ddebug=false',
      '-Db_ndebug=true',
      '-Denable_tools=false',
      '-Denable_tests=false',
      '-Denable_examples=false',
      '-Denable_docs=false',
    ]),
  }),
  buildTools: Object.freeze({
    meson: Object.freeze({
      version: '1.11.2',
      wheelSha256: '7e4f6e83fec83e3eaac928e058b073c7557b282c35b6a2024cea143a39926a39',
    }),
    ninja: Object.freeze({
      version: '1.13.2',
      wheelSha256: 'fd82e26c0706ad4ab88e5fdd26f3fab0a987a90f810160f6c322e752c6af298b',
    }),
  }),
});

export const VENDOR_FFMPEG_DIR = path.join(
  REPO_ROOT,
  'vendor',
  'ffmpeg',
  `${FFMPEG_BUILD_RECIPE.platform}-${FFMPEG_BUILD_RECIPE.arch}`,
);

export const LICENSE_FILES = Object.freeze([
  Object.freeze({
    source: `ffmpeg-${FFMPEG_BUILD_RECIPE.ffmpeg.version}/COPYING.LGPLv2.1`,
    target: 'licenses/ffmpeg-COPYING.LGPLv2.1',
  }),
  Object.freeze({
    source: `ffmpeg-${FFMPEG_BUILD_RECIPE.ffmpeg.version}/LICENSE.md`,
    target: 'licenses/ffmpeg-LICENSE.md',
  }),
  Object.freeze({
    source: `dav1d-${FFMPEG_BUILD_RECIPE.dav1d.version}/COPYING`,
    target: 'licenses/dav1d-COPYING',
  }),
]);

export const GENERATED_LICENSE_FILE = 'licenses/ffmpeg-additional-notices.txt';

export const REQUIRED_IJG_NOTICE =
  'This software is based in part on the work of the Independent JPEG Group.';

const ORDERED_NOTICE_CLASSES = ['lgpl-2.1-plus', 'ijg', 'bsd', 'mit', 'isc', 'zlib', 'bsl-1.0'];
const UNLICENSED_INPUT_CLASSES = new Set(['build-generated', 'bin2c-resource']);
const isAllowedSourceClass = (cls) => {
  if (UNLICENSED_INPUT_CLASSES.has(cls)) return true;
  const parts = cls.split('+');
  return cls.length > 0 && cls === ORDERED_NOTICE_CLASSES.filter((known) => parts.includes(known)).join('+');
};

const SHA256_RE = /^[0-9a-f]{64}$/;
const arraysEqual = (left, right) =>
  Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, i) => item === right[i]);
const sha256FileSync = (filePath) => createHash('sha256').update(readFileSync(filePath)).digest('hex');

export const checkRegularFile = (filePath, label, { executable = false } = {}) => {
  let stats;
  try {
    stats = lstatSync(filePath);
  } catch {
    return { ok: false, missing: true, reason: `${label}: file is missing` };
  }
  if (stats.isSymbolicLink()) return { ok: false, missing: false, reason: `${label}: must be a regular file, not a symlink` };
  if (!stats.isFile()) return { ok: false, missing: false, reason: `${label}: path is not a regular file` };
  if (executable) {
    try {
      accessSync(filePath, constants.X_OK);
    } catch {
      return { ok: false, missing: false, reason: `${label}: binary is not executable` };
    }
  }
  return { ok: true, missing: false, size: stats.size };
};

export const checkFfmpegBinaryFile = (
  binaryPath,
  expectedTool,
  { mode = 'unsigned', expectedSha256 = null, expectedMachoDigest = null, expectedSize = null } = {},
) => {
  const label = `${expectedTool} (${binaryPath || 'empty path'})`;
  if (typeof binaryPath !== 'string' || binaryPath.trim().length === 0) {
    return { ok: false, tool: expectedTool, path: binaryPath, missing: true, reasons: [`${label}: binary path is missing`] };
  }
  const fileCheck = checkRegularFile(binaryPath, label, { executable: true });
  if (!fileCheck.ok) {
    return { ok: false, tool: expectedTool, path: binaryPath, missing: fileCheck.missing, reasons: [fileCheck.reason] };
  }

  const macho = computeMachoArm64ContentDigest(binaryPath);
  if (!macho.ok) {
    return { ok: false, tool: expectedTool, path: binaryPath, missing: false, reasons: [`${label}: ${macho.reason}`] };
  }

  const reasons = [];
  if (mode === 'unsigned') {
    if (expectedSize !== null && fileCheck.size !== expectedSize) {
      reasons.push(`${label}: size mismatch (got ${String(fileCheck.size)}, expected ${String(expectedSize)})`);
    }
    if (expectedSha256 !== null && macho.fileSha256 !== expectedSha256) {
      reasons.push(`${label}: SHA-256 digest mismatch (got ${macho.fileSha256}, expected ${expectedSha256})`);
    }
  } else if (mode === 'signed') {
    if (!macho.signed) reasons.push(`${label}: expected a signed Mach-O binary after signing`);
    if (expectedSize !== null && expectedSize < macho.contentEnd) {
      reasons.push(
        `${label}: recorded size (${String(expectedSize)}) is smaller than Mach-O content (${String(macho.contentEnd)})`,
      );
    }
  } else {
    reasons.push(`${label}: unknown verification mode "${String(mode)}"`);
  }

  if (expectedMachoDigest !== null && macho.digest !== expectedMachoDigest) {
    reasons.push(
      `${label}: signature-independent Mach-O digest mismatch (got ${macho.digest}, expected ${expectedMachoDigest})`,
    );
  }

  return reasons.length > 0
    ? { ok: false, tool: expectedTool, path: binaryPath, missing: false, macho, reasons }
    : { ok: true, tool: expectedTool, path: binaryPath, missing: false, macho };
};

export const listRelativeFiles = (rootDir) => {
  const results = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else results.push(path.relative(rootDir, fullPath));
    }
  };
  visit(rootDir);
  return results.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
};

export const getRecipeFileDigests = () => ({
  buildScript: {
    file: 'build-ffmpeg.mjs',
    sha256: sha256FileSync(SCRIPT_PATH),
  },
  patch: {
    file: FFMPEG_PATCH_FILENAME,
    sha256: sha256FileSync(FFMPEG_PATCH_PATH),
  },
  sourceAudit: {
    file: 'ffmpeg-source-audit.mjs',
    sha256: sha256FileSync(SOURCE_AUDIT_SCRIPT_PATH),
  },
  machoDigest: {
    file: 'macho-digest.mjs',
    sha256: sha256FileSync(MACHO_DIGEST_SCRIPT_PATH),
  },
});

export const computeRecipeHash = (recipe = FFMPEG_BUILD_RECIPE, recipeFiles = getRecipeFileDigests()) =>
  createHash('sha256').update(JSON.stringify({ recipe, recipeFiles })).digest('hex');

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, {
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: options.capture ? 'utf8' : undefined,
    cwd: options.cwd,
    env: options.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = options.capture
      ? `\nstdout:\n${result.stdout ?? ''}\nstderr:\n${result.stderr ?? ''}`
      : '';
    throw new Error(`Command failed (exit ${String(result.status)}): ${command} ${args.join(' ')}${detail}`);
  }
  return result;
};

const macosxProbeEnv = (env = process.env) => ({
  PATH: '/usr/bin:/bin',
  ...(env.DEVELOPER_DIR ? { DEVELOPER_DIR: env.DEVELOPER_DIR } : {}),
});

export const detectMacosSdk = (env = process.env) => {
  const probeEnv = macosxProbeEnv(env);
  const sdkPath = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], {
    capture: true,
    env: probeEnv,
  }).stdout.trim();
  const sdkVersion = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'], {
    capture: true,
    env: probeEnv,
  }).stdout.trim();
  const clangPath = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--find', 'clang'], {
    capture: true,
    env: probeEnv,
  }).stdout.trim();
  if (!sdkPath || !sdkVersion || !clangPath) {
    throw new Error('Could not determine macOS SDK path, version, or clang via xcrun --sdk macosx');
  }
  return { sdkName: 'macosx', sdkPath, sdkVersion, clangPath };
};

export const detectToolchain = (env = process.env, macosSdk = detectMacosSdk(env)) => {
  const clangOut = run(macosSdk.clangPath, ['--version'], {
    capture: true,
    env: { ...macosxProbeEnv(env), SDKROOT: macosSdk.sdkPath },
  }).stdout;
  const clangVersion = clangOut.split(/\r?\n/)[0]?.trim() ?? '';
  if (!clangVersion) {
    throw new Error('Could not determine macOS clang version');
  }
  return { clangVersion, sdkName: macosSdk.sdkName, sdkVersion: macosSdk.sdkVersion };
};

export const computeBuildKey = ({
  recipe = FFMPEG_BUILD_RECIPE,
  recipeFiles = getRecipeFileDigests(),
  toolchain = detectToolchain(),
} = {}) =>
  createHash('sha256')
    .update(JSON.stringify({ recipeHash: computeRecipeHash(recipe, recipeFiles), toolchain }))
    .digest('hex');

export const computeCacheKey = (options = {}) => {
  const recipe = options.recipe ?? FFMPEG_BUILD_RECIPE;
  return `ffmpeg-${recipe.platform}-${recipe.arch}-${computeBuildKey(options)}`;
};

const sha256File = async (filePath) => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
};

const isRegularExecutable = (filePath) => {
  try {
    if (!lstatSync(filePath).isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const isReadableNonEmptyFile = (filePath) => {
  try {
    const info = lstatSync(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
};

// Shared validator used by both build-ffmpeg.mjs (up-to-date check) and ffmpeg-licence.mjs (unsigned/signed release gate).
export const validateFfmpegManifest = (
  ffmpegDir,
  {
    expectedRecipe = FFMPEG_BUILD_RECIPE,
    expectedRecipeHash = computeRecipeHash(),
    expectedRecipeFiles = getRecipeFileDigests(),
    expectedBuildKey = null,
    expectedToolchain = null,
  } = {},
) => {
  const manifestPath = path.join(ffmpegDir, 'manifest.json');
  const manifestFile = checkRegularFile(manifestPath, `manifest (${manifestPath})`);
  if (!manifestFile.ok) {
    return { ok: false, missing: manifestFile.missing, manifest: null, reasons: [manifestFile.reason] };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return { ok: false, missing: false, manifest: null, reasons: [`manifest (${manifestPath}): invalid JSON (${error.message})`] };
  }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, missing: false, manifest: null, reasons: [`manifest (${manifestPath}): must be a JSON object`] };
  }

  const reasons = [];
  let missing = false;

  if (manifest.schemaVersion !== expectedRecipe.schemaVersion) {
    reasons.push(`manifest: schemaVersion mismatch (got ${String(manifest.schemaVersion)}, expected ${String(expectedRecipe.schemaVersion)})`);
  }
  if (manifest.platform !== expectedRecipe.platform || manifest.arch !== expectedRecipe.arch) {
    reasons.push(`manifest: target mismatch (got ${String(manifest.platform)}-${String(manifest.arch)}, expected ${expectedRecipe.platform}-${expectedRecipe.arch})`);
  }
  if (manifest.deploymentTarget !== expectedRecipe.deploymentTarget) {
    reasons.push(
      `manifest: deploymentTarget mismatch (got ${String(manifest.deploymentTarget ?? 'missing')}, expected ${expectedRecipe.deploymentTarget})`,
    );
  }
  if (manifest.recipeHash !== expectedRecipeHash) {
    reasons.push(`manifest: stale recipeHash (got ${String(manifest.recipeHash ?? 'missing')}, expected ${expectedRecipeHash})`);
  }
  if (typeof manifest.buildKey !== 'string' || !SHA256_RE.test(manifest.buildKey)) {
    reasons.push('manifest: buildKey must be a 64-character hex SHA-256 digest');
  } else if (expectedBuildKey !== null && manifest.buildKey !== expectedBuildKey) {
    reasons.push(`manifest: buildKey mismatch (got ${manifest.buildKey}, expected ${expectedBuildKey})`);
  }
  if (
    typeof manifest.toolchain?.clangVersion !== 'string' ||
    manifest.toolchain.clangVersion.trim().length === 0 ||
    manifest.toolchain?.sdkName !== 'macosx' ||
    typeof manifest.toolchain?.sdkVersion !== 'string' ||
    manifest.toolchain.sdkVersion.trim().length === 0
  ) {
    reasons.push('manifest: toolchain must include non-empty clangVersion, sdkVersion, and sdkName="macosx"');
  } else if (
    expectedToolchain !== null &&
    (manifest.toolchain.clangVersion !== expectedToolchain.clangVersion ||
      manifest.toolchain.sdkName !== expectedToolchain.sdkName ||
      manifest.toolchain.sdkVersion !== expectedToolchain.sdkVersion)
  ) {
    reasons.push('manifest: toolchain does not match current host');
  }

  const checkFields = (prefix, actual, expected) => {
    for (const [key, want] of Object.entries(expected)) {
      const got = actual?.[key];
      const matches = Array.isArray(want) ? arraysEqual(got, want) : got === want;
      if (!matches) reasons.push(`manifest: ${prefix}.${key} does not match recipe`);
    }
  };
  checkFields('ffmpeg', manifest.ffmpeg, {
    version: expectedRecipe.ffmpeg.version,
    license: expectedRecipe.ffmpeg.license,
    sourceUrl: expectedRecipe.ffmpeg.sourceUrl,
    sha256: expectedRecipe.ffmpeg.sha256,
    patchFile: expectedRecipe.ffmpeg.patchFile,
    patchSha256: expectedRecipeFiles.patch.sha256,
    removedFiles: expectedRecipe.ffmpeg.removedFiles,
    configureArgs: expectedRecipe.ffmpeg.configureArgs,
  });
  checkFields('dav1d', manifest.dav1d, {
    version: expectedRecipe.dav1d.version,
    license: expectedRecipe.dav1d.license,
    sourceUrl: expectedRecipe.dav1d.sourceUrl,
    sha256: expectedRecipe.dav1d.sha256,
    mesonArgs: expectedRecipe.dav1d.mesonArgs,
  });

  let expectedNoticeFileCount = 0;
  for (const component of ['ffmpeg', 'dav1d']) {
    const auditEntry = manifest.sourceAudit?.[component];
    const countsObj = auditEntry?.countsByClass;
    if (
      auditEntry === null ||
      typeof auditEntry !== 'object' ||
      !Number.isInteger(auditEntry.sourceFileCount) ||
      auditEntry.sourceFileCount <= 0 ||
      !Number.isInteger(auditEntry.buildGeneratedFileCount) ||
      auditEntry.buildGeneratedFileCount < 0 ||
      !Number.isInteger(auditEntry.nonDepResourceCount) ||
      auditEntry.nonDepResourceCount < 0 ||
      countsObj === null ||
      typeof countsObj !== 'object' ||
      Array.isArray(countsObj)
    ) {
      reasons.push(`manifest: sourceAudit.${component} is missing or invalid`);
    } else {
      const entries = Object.entries(countsObj);
      if (entries.length === 0) {
        reasons.push(`manifest: sourceAudit.${component}.countsByClass must not be empty`);
      } else {
        let sum = 0;
        let countsValid = true;
        for (const [cls, count] of entries) {
          if (!Number.isInteger(count) || count < 0) {
            reasons.push(`manifest: sourceAudit.${component}.countsByClass["${cls}"] must be a non-negative integer`);
            countsValid = false;
            continue;
          }
          sum += count;
          if (!UNLICENSED_INPUT_CLASSES.has(cls) && (component === 'dav1d' || cls !== 'lgpl-2.1-plus')) {
            expectedNoticeFileCount += count;
          }
          if (!isAllowedSourceClass(cls)) {
            reasons.push(`manifest: sourceAudit.${component} contains disallowed class "${cls}" (${String(count)})`);
          }
        }
        const expectedTotal =
          auditEntry.sourceFileCount + auditEntry.buildGeneratedFileCount + auditEntry.nonDepResourceCount;
        if (countsValid && sum !== expectedTotal) {
          reasons.push(
            `manifest: sourceAudit.${component}.countsByClass sum (${String(sum)}) does not equal file count total (${String(expectedTotal)})`,
          );
        }
        const recordedGenerated = countsObj['build-generated'] ?? 0;
        if (countsValid && recordedGenerated !== auditEntry.buildGeneratedFileCount) {
          reasons.push(
            `manifest: sourceAudit.${component} build-generated count (${String(recordedGenerated)}) does not match buildGeneratedFileCount (${String(auditEntry.buildGeneratedFileCount)})`,
          );
        }
        const recordedResources = countsObj['bin2c-resource'] ?? 0;
        if (countsValid && recordedResources !== auditEntry.nonDepResourceCount) {
          reasons.push(
            `manifest: sourceAudit.${component} bin2c-resource count (${String(recordedResources)}) does not match nonDepResourceCount (${String(auditEntry.nonDepResourceCount)})`,
          );
        }
      }
    }
  }

  if (manifest.sourceAudit?.additionalNoticeFileCount !== expectedNoticeFileCount) {
    reasons.push(
      `manifest: sourceAudit.additionalNoticeFileCount mismatch (got ${String(manifest.sourceAudit?.additionalNoticeFileCount ?? 'missing')}, expected ${String(expectedNoticeFileCount)})`,
    );
  }

  for (const tool of ['ffmpeg', 'ffprobe']) {
    const entry = manifest.binaries?.[tool];
    if (
      entry === null ||
      typeof entry !== 'object' ||
      typeof entry.sha256 !== 'string' ||
      !SHA256_RE.test(entry.sha256) ||
      typeof entry.machoContentSha256 !== 'string' ||
      !SHA256_RE.test(entry.machoContentSha256) ||
      typeof entry.size !== 'number' ||
      !Number.isInteger(entry.size) ||
      entry.size <= 0
    ) {
      reasons.push(`manifest: binaries.${tool} is missing valid sha256, machoContentSha256, or size`);
    }
  }

  const requiredFiles = [
    ...Object.values(expectedRecipeFiles).map((item) => item.file),
    ...LICENSE_FILES.map((item) => item.target),
    GENERATED_LICENSE_FILE,
  ];
  const manifestFiles = manifest.files;
  if (manifestFiles === null || typeof manifestFiles !== 'object' || Array.isArray(manifestFiles)) {
    reasons.push('manifest: files inventory is missing or invalid');
  } else {
    for (const relPath of requiredFiles) {
      if (!(relPath in manifestFiles)) {
        reasons.push(`manifest: files inventory is missing required entry "${relPath}"`);
      }
    }
    for (const shipped of Object.values(expectedRecipeFiles)) {
      if (manifestFiles[shipped.file]?.sha256 !== shipped.sha256) {
        reasons.push(`manifest: files["${shipped.file}"].sha256 does not match repository file`);
      }
    }

    const expectedPaths = new Set(['manifest.json', 'ffmpeg', 'ffprobe', ...Object.keys(manifestFiles)]);
    for (const relPath of listRelativeFiles(ffmpegDir)) {
      if (!expectedPaths.has(relPath)) {
        reasons.push(`${relPath}: unexpected extra file in bundled ffmpeg directory`);
      }
    }

    for (const [relPath, entry] of Object.entries(manifestFiles)) {
      if (
        entry === null ||
        typeof entry !== 'object' ||
        typeof entry.sha256 !== 'string' ||
        !SHA256_RE.test(entry.sha256) ||
        typeof entry.size !== 'number' ||
        !Number.isInteger(entry.size) ||
        entry.size <= 0
      ) {
        reasons.push(`manifest: files["${relPath}"] is missing valid sha256 or size`);
        continue;
      }
      const fullPath = path.join(ffmpegDir, relPath);
      const check = checkRegularFile(fullPath, relPath);
      if (!check.ok) {
        if (check.missing) missing = true;
        reasons.push(check.reason);
        continue;
      }
      if (check.size !== entry.size) {
        reasons.push(`${relPath}: size mismatch (got ${String(check.size)}, expected ${String(entry.size)})`);
      }
      const actualSha = sha256FileSync(fullPath);
      if (actualSha !== entry.sha256) {
        reasons.push(`${relPath}: SHA-256 mismatch (got ${actualSha}, expected ${entry.sha256})`);
      }
      if (relPath === GENERATED_LICENSE_FILE && !readFileSync(fullPath, 'utf8').includes(REQUIRED_IJG_NOTICE)) {
        reasons.push(`${GENERATED_LICENSE_FILE}: missing required Independent JPEG Group attribution sentence`);
      }
    }
  }

  return { ok: reasons.length === 0, missing, manifest, reasons };
};

const isOutputUpToDate = (outputDir, expectedRecipeHash, expectedBuildKey, expectedRecipeFiles, toolchain) => {
  const report = validateFfmpegManifest(outputDir, {
    expectedRecipe: FFMPEG_BUILD_RECIPE,
    expectedRecipeHash,
    expectedRecipeFiles,
    expectedBuildKey,
    expectedToolchain: toolchain,
  });
  if (!report.ok) return false;
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const entry = report.manifest.binaries[tool];
    const binCheck = checkFfmpegBinaryFile(path.join(outputDir, tool), tool, {
      mode: 'unsigned',
      expectedSha256: entry.sha256,
      expectedMachoDigest: entry.machoContentSha256,
      expectedSize: entry.size,
    });
    if (!binCheck.ok) return false;
  }
  return true;
};

const downloadVerified = async (url, destination, expectedSha256) => {
  if (existsSync(destination)) {
    try {
      const existing = await sha256File(destination);
      if (existing === expectedSha256) {
        console.log(`build-ffmpeg: reusing verified archive ${path.basename(destination)}`);
        return;
      }
    } catch {
      // Another concurrent build may have replaced the destination mid-read; fall through to download.
    }
  }

  mkdirSync(path.dirname(destination), { recursive: true });
  const tempPath = `${destination}.tmp-${String(process.pid)}-${randomBytes(6).toString('hex')}`;
  console.log(`build-ffmpeg: downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok || response.body === null) {
    throw new Error(`Download failed (HTTP ${String(response.status)}) for ${url}`);
  }
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tempPath));
    const actualSha256 = await sha256File(tempPath);
    if (actualSha256 !== expectedSha256) {
      throw new Error(
        `SHA-256 mismatch for ${path.basename(destination)}: expected ${expectedSha256}, got ${actualSha256}`,
      );
    }
    renameSync(tempPath, destination);
    console.log(`build-ffmpeg: verified ${path.basename(destination)} (${actualSha256})`);
  } finally {
    rmSync(tempPath, { force: true });
  }
};

// Swap a complete staging directory into place without lock files; losing a concurrent publish race is harmless when the winner satisfies the same recipe.
export const publishDirectory = (stagingOut, outputDir, { isWinnerAcceptable = () => false } = {}) => {
  mkdirSync(path.dirname(outputDir), { recursive: true });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      renameSync(stagingOut, outputDir);
      return;
    } catch (error) {
      if (error?.code !== 'EEXIST' && error?.code !== 'ENOTEMPTY') throw error;
    }

    const backupDir = `${outputDir}.old-${String(process.pid)}-${randomBytes(4).toString('hex')}`;
    let movedOld = false;
    try {
      renameSync(outputDir, backupDir);
      movedOld = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }

    try {
      renameSync(stagingOut, outputDir);
      if (movedOld) rmSync(backupDir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ENOTEMPTY') {
        if (movedOld) rmSync(backupDir, { recursive: true, force: true });
        if (isWinnerAcceptable()) return;
        continue;
      }
      if (movedOld && !existsSync(outputDir)) {
        try {
          renameSync(backupDir, outputDir);
        } catch {
          // Another publisher already populated outputDir.
        }
      }
      throw error;
    }
  }
  throw new Error(`Could not publish ${outputDir} after repeated concurrent rename races`);
};

const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

// Inject prefix maps in a PATH compiler wrapper rather than ./configure flags so local paths never enter FFMPEG_CONFIGURATION.
const writeCompilerWrapper = (binDir, clangPath, prefixMaps) => {
  const mapFlags = prefixMaps
    .map(([from, to]) => `-ffile-prefix-map=${shellQuote(`${from}=${to}`)}`)
    .join(' ');
  const quotedClang = shellQuote(clangPath);
  const wrapperPath = path.join(binDir, 'clang');
  const script = [
    '#!/bin/sh',
    'for arg in "$@"; do',
    '  if [ "$arg" = "-c" ]; then',
    `    exec ${quotedClang} ${mapFlags} "$@"`,
    '  fi',
    'done',
    `exec ${quotedClang} "$@"`,
    '',
  ].join('\n');
  writeFileSync(wrapperPath, script, 'utf8');
  chmodSync(wrapperPath, 0o755);
  return wrapperPath;
};

// A hermetic pkg-config shim reads only PKG_CONFIG_PATH so builds work without Homebrew pkg-config and cannot pick up host libraries.
const writePkgConfigShim = (binDir) => {
  const implPath = path.join(binDir, 'pkg-config-shim.mjs');
  const wrapperPath = path.join(binDir, 'pkg-config');
  const impl = `import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('0.29.2\\n');
  process.exit(0);
}

const searchDirs = (process.env.PKG_CONFIG_PATH ?? '').split(':').filter(Boolean);
const sysroot = process.env.PKG_CONFIG_SYSROOT_DIR ?? '';

let wantExists = false;
let wantCflags = false;
let wantLibs = false;
let wantModversion = false;
let wantStatic = false;
let variableName = null;
const specs = [];

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--exists') wantExists = true;
  else if (arg === '--print-errors' || arg === '--silence-errors' || arg === '--errors-to-stdout') continue;
  else if (arg === '--cflags') wantCflags = true;
  else if (arg === '--libs') wantLibs = true;
  else if (arg === '--modversion') wantModversion = true;
  else if (arg === '--static') wantStatic = true;
  else if (arg.startsWith('--variable=')) variableName = arg.slice('--variable='.length);
  else if (!arg.startsWith('-')) specs.push(arg);
}

const parsePcFile = (pkgName) => {
  for (const dir of searchDirs) {
    const candidate = path.join(dir, pkgName + '.pc');
    if (!existsSync(candidate)) continue;
    const vars = new Map();
    const fields = new Map();
    for (const rawLine of readFileSync(candidate, 'utf8').split(/\\r?\\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      const colon = line.indexOf(':');
      if (eq !== -1 && (colon === -1 || eq < colon)) {
        vars.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
      } else if (colon !== -1) {
        fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
      }
    }
    const expand = (value, depth = 0) => {
      if (depth > 8 || !value) return value ?? '';
      return value.replace(/\\$\\{([^}]+)\\}/g, (_, key) => expand(vars.get(key) ?? '', depth + 1));
    };
    return { vars, fields, expand };
  }
  return null;
};

const compareVersions = (left, right) => {
  const a = left.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const b = right.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const applySysroot = (flagList) => {
  if (!sysroot) return flagList;
  return flagList
    .split(/\\s+/)
    .filter(Boolean)
    .map((token) => {
      if (token.startsWith('-I/')) return '-I' + path.join(sysroot, token.slice(2));
      if (token.startsWith('-L/')) return '-L' + path.join(sysroot, token.slice(2));
      return token;
    })
    .join(' ');
};

const tokens = specs.flatMap((spec) => spec.trim().split(/\\s+/).filter(Boolean));
const requested = [];
for (let i = 0; i < tokens.length; i += 1) {
  const name = tokens[i];
  const next = tokens[i + 1];
  if (next === '>=' || next === '=' || next === '<=' || next === '>' || next === '<') {
    requested.push({ name, op: next, version: tokens[i + 2] ?? '' });
    i += 2;
  } else {
    requested.push({ name, op: null, version: null });
  }
}

if (requested.length === 0) process.exit(1);

const resolved = [];
for (const req of requested) {
  const pc = parsePcFile(req.name);
  if (pc === null) {
    process.stderr.write('Package ' + req.name + ' was not found in PKG_CONFIG_PATH\\n');
    process.exit(1);
  }
  const actual = pc.expand(pc.fields.get('Version') ?? '');
  if (req.op !== null && req.version !== null) {
    const cmp = compareVersions(actual, req.version);
    const matches =
      (req.op === '>=' && cmp >= 0) ||
      (req.op === '=' && cmp === 0) ||
      (req.op === '<=' && cmp <= 0) ||
      (req.op === '>' && cmp > 0) ||
      (req.op === '<' && cmp < 0);
    if (!matches) {
      process.stderr.write('Package ' + req.name + ' version ' + actual + ' does not satisfy ' + req.op + ' ' + req.version + '\\n');
      process.exit(1);
    }
  }
  resolved.push({ req, pc, actual });
}

if (wantExists) process.exit(0);

if (wantModversion) {
  process.stdout.write(resolved.map((entry) => entry.actual).join('\\n') + '\\n');
  process.exit(0);
}

if (variableName !== null) {
  const values = resolved.map((entry) => {
    const raw = entry.pc.expand(entry.pc.vars.get(variableName) ?? '');
    if (sysroot && raw.startsWith('/') && (variableName === 'includedir' || variableName === 'libdir' || variableName === 'prefix')) {
      return path.join(sysroot, raw);
    }
    return raw;
  });
  process.stdout.write(values.join(' ') + '\\n');
  process.exit(0);
}

const out = [];
if (wantCflags) {
  for (const entry of resolved) {
    const cflags = applySysroot(entry.pc.expand(entry.pc.fields.get('Cflags') ?? ''));
    if (cflags) out.push(cflags);
  }
}
if (wantLibs) {
  for (const entry of resolved) {
    const libs = applySysroot(entry.pc.expand(entry.pc.fields.get('Libs') ?? ''));
    if (libs) out.push(libs);
    if (wantStatic) {
      const priv = applySysroot(entry.pc.expand(entry.pc.fields.get('Libs.private') ?? ''));
      if (priv) out.push(priv);
    }
  }
}
process.stdout.write(out.join(' ') + '\\n');
`;
  writeFileSync(implPath, impl, 'utf8');
  const wrapper = `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(implPath)} "$@"\n`;
  writeFileSync(wrapperPath, wrapper, 'utf8');
  chmodSync(wrapperPath, 0o755);
  return wrapperPath;
};

const setupBuildVenv = (runDir) => {
  const venvDir = path.join(runDir, 'venv');
  const pipCacheDir = path.join(runDir, 'pip-cache');
  const reqPath = path.join(runDir, 'build-tools-requirements.txt');
  const mesonBin = path.join(venvDir, 'bin', 'meson');
  const ninjaBin = path.join(venvDir, 'bin', 'ninja');

  const requirements = [
    `meson==${FFMPEG_BUILD_RECIPE.buildTools.meson.version} --hash=sha256:${FFMPEG_BUILD_RECIPE.buildTools.meson.wheelSha256}`,
    `ninja==${FFMPEG_BUILD_RECIPE.buildTools.ninja.version} --hash=sha256:${FFMPEG_BUILD_RECIPE.buildTools.ninja.wheelSha256}`,
    '',
  ].join('\n');

  mkdirSync(pipCacheDir, { recursive: true });
  writeFileSync(reqPath, requirements, 'utf8');

  console.log('build-ffmpeg: creating throwaway Python virtualenv for meson and ninja');
  run('/usr/bin/python3', ['-m', 'venv', venvDir]);
  run(
    path.join(venvDir, 'bin', 'pip'),
    [
      'install',
      '--disable-pip-version-check',
      '--no-input',
      '--no-deps',
      '--only-binary=:all:',
      '--require-hashes',
      '-r',
      reqPath,
    ],
    {
      env: {
        ...process.env,
        PIP_CACHE_DIR: pipCacheDir,
      },
    },
  );

  return { venvBin: path.join(venvDir, 'bin'), mesonBin, ninjaBin };
};

const removeGplFilesAndPatch = (ffmpegSrc) => {
  for (const relPath of FFMPEG_BUILD_RECIPE.ffmpeg.removedFiles) {
    const target = path.join(ffmpegSrc, relPath);
    if (!existsSync(target)) {
      throw new Error(`Expected GPL-headed file to remove was missing from FFmpeg source tree: ${relPath}`);
    }
    rmSync(target);
    if (existsSync(target)) {
      throw new Error(`Failed to remove ${relPath} from FFmpeg source tree`);
    }
  }

  console.log(`build-ffmpeg: applying strict LGPL-only patch (${FFMPEG_PATCH_FILENAME})`);
  run('/usr/bin/patch', ['-d', ffmpegSrc, '-p1', '-t', '-N', '-F', '0', '-r', '/dev/null', '-i', FFMPEG_PATCH_PATH]);
};

const verifyConfiguredHeaders = (ffmpegBuild) => {
  const configH = readFileSync(path.join(ffmpegBuild, 'config.h'), 'utf8');
  const configComponentsH = readFileSync(path.join(ffmpegBuild, 'config_components.h'), 'utf8');

  const expectedConfig = [
    ['HAVE_ARM_CRC', '0'],
    ['HAVE_NEON', '1'],
    ['CONFIG_BZLIB', '1'],
    ['CONFIG_ZLIB', '1'],
    ['CONFIG_LIBDAV1D', '1'],
    ['CONFIG_VIDEOTOOLBOX', '1'],
    ['CONFIG_GPL', '0'],
    ['CONFIG_VERSION3', '0'],
    ['CONFIG_NONFREE', '0'],
  ];
  for (const [macro, value] of expectedConfig) {
    if (!new RegExp(`^#define\\s+${macro}\\s+${value}$`, 'm').test(configH)) {
      throw new Error(`FFmpeg config.h failed verification: expected #define ${macro} ${value}`);
    }
  }

  const expectedComponents = [
    ['CONFIG_PERLIN_FILTER', '0'],
    ['CONFIG_CODECVIEW_FILTER', '0'],
    ['CONFIG_TRUEMOTION1_DECODER', '0'],
    ['CONFIG_AC3_DECODER', '1'],
    ['CONFIG_EAC3_DECODER', '1'],
  ];
  for (const [macro, value] of expectedComponents) {
    if (!new RegExp(`^#define\\s+${macro}\\s+${value}$`, 'm').test(configComponentsH)) {
      throw new Error(`FFmpeg config_components.h failed verification: expected #define ${macro} ${value}`);
    }
  }
};

const safeRealpath = (targetPath) => {
  const resolved = path.resolve(targetPath);
  return existsSync(resolved) ? realpathSync(resolved) : resolved;
};

export const resolveScratchBaseDir = (rawBaseDir) => {
  const raw = path.resolve(rawBaseDir);
  mkdirSync(raw, { recursive: true });
  return { raw, canonical: realpathSync(raw) };
};

export const buildPathHygieneConfig = ({
  rawBaseScratchDir,
  baseScratchDir,
  runDir,
  dav1dSrc,
  ffmpegSrc,
  dav1dBuild,
  ffmpegBuild,
  rawRepoRoot = RAW_REPO_ROOT,
  repoRoot = REPO_ROOT,
  rawHomeDir = homedir(),
  homeDir = safeRealpath(rawHomeDir),
}) => {
  const prefixMaps = [];
  const seenPrefixes = new Set();
  const addPrefixMap = (from, to) => {
    if (typeof from !== 'string' || from.length === 0 || seenPrefixes.has(from)) return;
    seenPrefixes.add(from);
    prefixMaps.push([from, to]);
  };

  addPrefixMap(dav1dSrc, '/src/dav1d');
  addPrefixMap(ffmpegSrc, '/src/ffmpeg');
  addPrefixMap(dav1dBuild, '/build/dav1d');
  addPrefixMap(ffmpegBuild, '/build/ffmpeg');
  addPrefixMap(runDir, '/build');
  addPrefixMap(baseScratchDir, '/build');
  addPrefixMap(rawBaseScratchDir, '/build');
  addPrefixMap(repoRoot, '/workspace');
  addPrefixMap(rawRepoRoot, '/workspace');

  const forbiddenChecks = [];
  const seenNeedles = new Set();
  const addForbidden = (kind, needle) => {
    if (typeof needle !== 'string' || needle.length <= 1 || seenNeedles.has(needle)) return;
    seenNeedles.add(needle);
    forbiddenChecks.push({ kind, needle });
  };

  addForbidden('run directory', runDir);
  addForbidden('scratch base directory', baseScratchDir);
  addForbidden('scratch base directory', rawBaseScratchDir);
  addForbidden('repository root', repoRoot);
  addForbidden('repository root', rawRepoRoot);
  addForbidden('home directory', homeDir);
  addForbidden('home directory', rawHomeDir);
  for (const candidateHome of [homeDir, rawHomeDir]) {
    if (typeof candidateHome !== 'string' || candidateHome.length === 0) continue;
    const parent = path.dirname(candidateHome);
    if (parent !== '/' && parent !== '.' && parent.length > 1) {
      addForbidden('home parent directory', `${parent}/`);
    }
  }
  addForbidden('Homebrew prefix', '/opt/homebrew');

  return { prefixMaps, forbiddenChecks };
};

export const findForbiddenPathMatches = (extractedStrings, forbiddenChecks) => {
  const matchedKinds = [];
  const seenKinds = new Set();
  for (const { kind, needle } of forbiddenChecks) {
    if (needle.length > 0 && extractedStrings.includes(needle) && !seenKinds.has(kind)) {
      seenKinds.add(kind);
      matchedKinds.push(kind);
    }
  }
  return matchedKinds;
};

const verifyBuiltBinary = (binaryPath, forbiddenChecks) => {
  const macho = computeMachoArm64ContentDigest(binaryPath);
  if (!macho.ok) {
    throw new Error(`${path.basename(binaryPath)} failed Mach-O arm64 validation: ${macho.reason}`);
  }

  const otool = run('/usr/bin/otool', ['-L', binaryPath], { capture: true });
  const deps = otool.stdout
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/)[0] ?? '')
    .filter(Boolean);
  const nonSystem = deps.filter(
    (dep) => !dep.startsWith('/System/Library/Frameworks/') && !dep.startsWith('/usr/lib/'),
  );
  if (nonSystem.length > 0) {
    throw new Error(`${path.basename(binaryPath)} links non-system libraries: ${nonSystem.join(', ')}`);
  }

  const extractedStrings = run('/usr/bin/strings', ['-a', binaryPath], { capture: true }).stdout;
  const leakedKinds = findForbiddenPathMatches(extractedStrings, forbiddenChecks);
  if (leakedKinds.length > 0) {
    throw new Error(
      `${path.basename(binaryPath)} contains forbidden local path strings (${String(leakedKinds.length)} match(es): ${leakedKinds.join(', ')})`,
    );
  }

  const versionOut = run(binaryPath, ['-version'], { capture: true }).stdout;
  for (const forbidden of ['--enable-gpl', '--enable-version3', '--enable-nonfree']) {
    if (versionOut.includes(forbidden)) {
      throw new Error(`${path.basename(binaryPath)} -version contains forbidden flag ${forbidden}`);
    }
  }
  const licenseOut = `${run(binaryPath, ['-L'], { capture: true }).stdout}`.replace(/\s+/g, ' ');
  if (!licenseOut.includes('GNU Lesser General Public License')) {
    throw new Error(`${path.basename(binaryPath)} -L does not report GNU Lesser General Public License`);
  }

  return macho;
};

export const buildFfmpeg = async ({
  force = false,
  keepScratch = false,
  outputDir = VENDOR_FFMPEG_DIR,
} = {}) => {
  if (process.platform !== FFMPEG_BUILD_RECIPE.platform || process.arch !== FFMPEG_BUILD_RECIPE.arch) {
    throw new Error(
      `build-ffmpeg only supports ${FFMPEG_BUILD_RECIPE.platform}-${FFMPEG_BUILD_RECIPE.arch} (current host: ${process.platform}-${process.arch})`,
    );
  }

  const recipeFiles = getRecipeFileDigests();
  const macosSdk = detectMacosSdk();
  const toolchain = detectToolchain(process.env, macosSdk);
  const expectedRecipeHash = computeRecipeHash(FFMPEG_BUILD_RECIPE, recipeFiles);
  const expectedBuildKey = computeBuildKey({ recipe: FFMPEG_BUILD_RECIPE, recipeFiles, toolchain });

  if (!force && isOutputUpToDate(outputDir, expectedRecipeHash, expectedBuildKey, recipeFiles, toolchain)) {
    console.log(
      `build-ffmpeg: up to date (recipe ${expectedRecipeHash.slice(0, 12)}, build ${expectedBuildKey.slice(0, 12)}, FFmpeg ${FFMPEG_BUILD_RECIPE.ffmpeg.version} + dav1d ${FFMPEG_BUILD_RECIPE.dav1d.version})`,
    );
    return { rebuilt: false, recipeHash: expectedRecipeHash, buildKey: expectedBuildKey };
  }

  const startedAt = Date.now();
  const { raw: rawBaseScratchDir, canonical: baseScratchDir } = resolveScratchBaseDir(
    process.env.AVC_FFMPEG_BUILD_DIR || path.join(tmpdir(), 'avc-ffmpeg-build'),
  );
  const downloadsDir = path.join(baseScratchDir, 'downloads');
  mkdirSync(downloadsDir, { recursive: true });

  const runDir = mkdtempSync(path.join(baseScratchDir, 'run-'));
  const stagingOut = `${outputDir}.staging-${String(process.pid)}-${randomBytes(6).toString('hex')}`;
  const jobs = String(Math.max(1, availableParallelism()));

  try {
    const dav1dArchive = path.join(downloadsDir, `dav1d-${FFMPEG_BUILD_RECIPE.dav1d.version}.tar.xz`);
    const ffmpegArchive = path.join(downloadsDir, `ffmpeg-${FFMPEG_BUILD_RECIPE.ffmpeg.version}.tar.xz`);

    await Promise.all([
      downloadVerified(FFMPEG_BUILD_RECIPE.dav1d.sourceUrl, dav1dArchive, FFMPEG_BUILD_RECIPE.dav1d.sha256),
      downloadVerified(FFMPEG_BUILD_RECIPE.ffmpeg.sourceUrl, ffmpegArchive, FFMPEG_BUILD_RECIPE.ffmpeg.sha256),
    ]);

    const binDir = path.join(runDir, 'bin');
    const srcDir = path.join(runDir, 'src');
    const buildDir = path.join(runDir, 'build');
    const dav1dStageDir = path.join(runDir, 'dav1d-stage');
    const ffmpegStageDir = path.join(runDir, 'ffmpeg-stage');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(buildDir, { recursive: true });
    mkdirSync(dav1dStageDir, { recursive: true });
    mkdirSync(ffmpegStageDir, { recursive: true });

    const { venvBin, mesonBin, ninjaBin } = setupBuildVenv(runDir);

    console.log('build-ffmpeg: extracting source archives');
    run('/usr/bin/tar', ['-xf', dav1dArchive, '-C', srcDir]);
    run('/usr/bin/tar', ['-xf', ffmpegArchive, '-C', srcDir]);

    const dav1dSrc = path.join(srcDir, `dav1d-${FFMPEG_BUILD_RECIPE.dav1d.version}`);
    const ffmpegSrc = path.join(srcDir, `ffmpeg-${FFMPEG_BUILD_RECIPE.ffmpeg.version}`);
    const dav1dBuild = path.join(buildDir, 'dav1d');
    const ffmpegBuild = path.join(buildDir, 'ffmpeg');
    mkdirSync(ffmpegBuild, { recursive: true });

    removeGplFilesAndPatch(ffmpegSrc);

    const { prefixMaps, forbiddenChecks } = buildPathHygieneConfig({
      rawBaseScratchDir,
      baseScratchDir,
      runDir,
      dav1dSrc,
      ffmpegSrc,
      dav1dBuild,
      ffmpegBuild,
    });
    const clangWrapper = writeCompilerWrapper(binDir, macosSdk.clangPath, prefixMaps);
    writePkgConfigShim(binDir);

    const sanitizedPath = `${venvBin}:${binDir}:/usr/bin:/bin`;
    const baseEnv = {
      PATH: sanitizedPath,
      HOME: runDir,
      TMPDIR: path.join(runDir, 'tmp'),
      TERM: 'dumb',
      MACOSX_DEPLOYMENT_TARGET: FFMPEG_BUILD_RECIPE.deploymentTarget,
      SDKROOT: macosSdk.sdkPath,
      ...(process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {}),
    };
    mkdirSync(baseEnv.TMPDIR, { recursive: true });

    console.log(`build-ffmpeg: building static dav1d ${FFMPEG_BUILD_RECIPE.dav1d.version} (-j ${jobs})`);
    const dav1dEnv = {
      ...baseEnv,
      CC: clangWrapper,
      CFLAGS: `-mmacosx-version-min=${FFMPEG_BUILD_RECIPE.deploymentTarget}`,
      LDFLAGS: `-mmacosx-version-min=${FFMPEG_BUILD_RECIPE.deploymentTarget}`,
    };
    run(mesonBin, ['setup', dav1dBuild, dav1dSrc, ...FFMPEG_BUILD_RECIPE.dav1d.mesonArgs], { env: dav1dEnv });
    run(ninjaBin, ['-C', dav1dBuild, '-j', jobs], { env: dav1dEnv });
    run(ninjaBin, ['-C', dav1dBuild, 'install'], { env: { ...dav1dEnv, DESTDIR: dav1dStageDir } });

    const dav1dStaticLib = path.join(dav1dStageDir, 'opt', 'dav1d', 'lib', 'libdav1d.a');
    if (!isReadableNonEmptyFile(dav1dStaticLib)) {
      throw new Error(`Expected static dav1d library at ${dav1dStaticLib}`);
    }

    console.log(`build-ffmpeg: configuring FFmpeg ${FFMPEG_BUILD_RECIPE.ffmpeg.version} (LGPL-2.1+)`);
    const ffmpegEnv = {
      ...baseEnv,
      PATH: `${binDir}:/usr/bin:/bin`,
      PKG_CONFIG_PATH: path.join(dav1dStageDir, 'opt', 'dav1d', 'lib', 'pkgconfig'),
      PKG_CONFIG_SYSROOT_DIR: dav1dStageDir,
    };
    run(
      '/bin/sh',
      [path.relative(ffmpegBuild, path.join(ffmpegSrc, 'configure')), ...FFMPEG_BUILD_RECIPE.ffmpeg.configureArgs],
      { cwd: ffmpegBuild, env: ffmpegEnv },
    );

    verifyConfiguredHeaders(ffmpegBuild);

    console.log(`build-ffmpeg: compiling FFmpeg ${FFMPEG_BUILD_RECIPE.ffmpeg.version} (-j ${jobs})`);
    run('/usr/bin/make', [`-j${jobs}`], { cwd: ffmpegBuild, env: ffmpegEnv });
    run('/usr/bin/make', [`DESTDIR=${ffmpegStageDir}`, 'install'], { cwd: ffmpegBuild, env: ffmpegEnv });

    console.log('build-ffmpeg: auditing every compiled source and header licence notice');
    const sourceAudit = auditCompiledSources({
      ffmpegSrcDir: ffmpegSrc,
      ffmpegBuildDir: ffmpegBuild,
      ffmpegVersion: FFMPEG_BUILD_RECIPE.ffmpeg.version,
      dav1dSrcDir: dav1dSrc,
      dav1dBuildDir: dav1dBuild,
      dav1dStageDir,
      dav1dVersion: FFMPEG_BUILD_RECIPE.dav1d.version,
      ninjaBin,
      sdkPath: macosSdk.sdkPath,
      clangPath: macosSdk.clangPath,
    });

    const builtFfmpeg = path.join(ffmpegStageDir, 'usr', 'local', 'bin', 'ffmpeg');
    const builtFfprobe = path.join(ffmpegStageDir, 'usr', 'local', 'bin', 'ffprobe');
    if (!isRegularExecutable(builtFfmpeg) || !isRegularExecutable(builtFfprobe)) {
      throw new Error('FFmpeg build finished without producing executable ffmpeg and ffprobe binaries');
    }

    console.log('build-ffmpeg: verifying linkage, path hygiene, Mach-O digest, and licence output');
    verifyBuiltBinary(builtFfmpeg, forbiddenChecks);
    verifyBuiltBinary(builtFfprobe, forbiddenChecks);

    mkdirSync(path.join(stagingOut, 'licenses'), { recursive: true });

    const stagedFfmpeg = path.join(stagingOut, 'ffmpeg');
    const stagedFfprobe = path.join(stagingOut, 'ffprobe');
    copyFileSync(builtFfmpeg, stagedFfmpeg);
    copyFileSync(builtFfprobe, stagedFfprobe);
    chmodSync(stagedFfmpeg, 0o755);
    chmodSync(stagedFfprobe, 0o755);

    copyFileSync(SCRIPT_PATH, path.join(stagingOut, recipeFiles.buildScript.file));
    copyFileSync(FFMPEG_PATCH_PATH, path.join(stagingOut, recipeFiles.patch.file));
    copyFileSync(SOURCE_AUDIT_SCRIPT_PATH, path.join(stagingOut, recipeFiles.sourceAudit.file));
    copyFileSync(MACHO_DIGEST_SCRIPT_PATH, path.join(stagingOut, recipeFiles.machoDigest.file));

    for (const { source, target } of LICENSE_FILES) {
      const sourcePath = path.join(srcDir, source);
      const targetPath = path.join(stagingOut, target);
      if (!isReadableNonEmptyFile(sourcePath)) {
        throw new Error(`Expected licence text in source archive at ${source}`);
      }
      copyFileSync(sourcePath, targetPath);
    }
    writeFileSync(path.join(stagingOut, GENERATED_LICENSE_FILE), sourceAudit.additionalNoticesText, 'utf8');

    const ffmpegMacho = computeMachoArm64ContentDigest(stagedFfmpeg);
    const ffprobeMacho = computeMachoArm64ContentDigest(stagedFfprobe);
    if (!ffmpegMacho.ok || !ffprobeMacho.ok) {
      throw new Error('Staged binaries failed Mach-O arm64 content digest check');
    }

    const shippedFiles = {};
    for (const relPath of listRelativeFiles(stagingOut)) {
      if (relPath === 'ffmpeg' || relPath === 'ffprobe') continue;
      const fullPath = path.join(stagingOut, relPath);
      shippedFiles[relPath] = {
        sha256: sha256FileSync(fullPath),
        size: statSync(fullPath).size,
      };
    }

    const manifest = {
      schemaVersion: FFMPEG_BUILD_RECIPE.schemaVersion,
      platform: FFMPEG_BUILD_RECIPE.platform,
      arch: FFMPEG_BUILD_RECIPE.arch,
      recipeHash: expectedRecipeHash,
      buildKey: expectedBuildKey,
      toolchain,
      deploymentTarget: FFMPEG_BUILD_RECIPE.deploymentTarget,
      recipeFiles,
      ffmpeg: {
        version: FFMPEG_BUILD_RECIPE.ffmpeg.version,
        license: FFMPEG_BUILD_RECIPE.ffmpeg.license,
        sourceUrl: FFMPEG_BUILD_RECIPE.ffmpeg.sourceUrl,
        sha256: FFMPEG_BUILD_RECIPE.ffmpeg.sha256,
        patchFile: recipeFiles.patch.file,
        patchSha256: recipeFiles.patch.sha256,
        removedFiles: [...FFMPEG_BUILD_RECIPE.ffmpeg.removedFiles],
        configureArgs: [...FFMPEG_BUILD_RECIPE.ffmpeg.configureArgs],
      },
      dav1d: {
        version: FFMPEG_BUILD_RECIPE.dav1d.version,
        license: FFMPEG_BUILD_RECIPE.dav1d.license,
        sourceUrl: FFMPEG_BUILD_RECIPE.dav1d.sourceUrl,
        sha256: FFMPEG_BUILD_RECIPE.dav1d.sha256,
        mesonArgs: [...FFMPEG_BUILD_RECIPE.dav1d.mesonArgs],
      },
      sourceAudit: sourceAudit.summary,
      files: shippedFiles,
      binaries: {
        ffmpeg: {
          sha256: ffmpegMacho.fileSha256,
          machoContentSha256: ffmpegMacho.digest,
          size: statSync(stagedFfmpeg).size,
        },
        ffprobe: {
          sha256: ffprobeMacho.fileSha256,
          machoContentSha256: ffprobeMacho.digest,
          size: statSync(stagedFfprobe).size,
        },
      },
    };
    writeFileSync(path.join(stagingOut, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    publishDirectory(stagingOut, outputDir, {
      isWinnerAcceptable: () =>
        isOutputUpToDate(outputDir, expectedRecipeHash, expectedBuildKey, recipeFiles, toolchain),
    });

    const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `build-ffmpeg: built FFmpeg ${FFMPEG_BUILD_RECIPE.ffmpeg.version} + dav1d ${FFMPEG_BUILD_RECIPE.dav1d.version} in ${elapsedS}s`,
    );
    return {
      rebuilt: true,
      recipeHash: expectedRecipeHash,
      buildKey: expectedBuildKey,
      elapsedSeconds: Number(elapsedS),
    };
  } finally {
    rmSync(stagingOut, { recursive: true, force: true });
    if (!keepScratch) {
      rmSync(runDir, { recursive: true, force: true });
    } else {
      console.log(`build-ffmpeg: kept per-run scratch directory at ${runDir}`);
    }
  }
};

const isDirect =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH;

if (isDirect) {
  if (process.argv.includes('--cache-key')) {
    process.stdout.write(`${computeCacheKey()}\n`);
    process.exit(0);
  }
  const force = process.argv.includes('--force');
  const keepScratch = process.argv.includes('--keep-scratch');
  await buildFfmpeg({ force, keepScratch });
}
