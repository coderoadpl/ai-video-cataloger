import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FFMPEG_BUILD_RECIPE,
  REQUIRED_IJG_NOTICE,
  checkFfmpegBinaryFile,
  checkRegularFile,
  computeRecipeHash,
  getRecipeFileDigests,
  validateFfmpegManifest,
} from './build-ffmpeg.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export { REQUIRED_IJG_NOTICE, checkFfmpegBinaryFile, validateFfmpegManifest };

export const FORBIDDEN_CONFIG_FLAGS = Object.freeze([
  '--enable-nonfree',
  '--enable-gpl',
  '--enable-version3',
]);

export const FORBIDDEN_LICENCE_PHRASES = Object.freeze([
  'nonfree and unredistributable',
  'not legally redistributable',
]);

const COMMAND_TIMEOUT_MS = 15_000;

const normalizeWhitespace = (text) => text.replace(/\s+/g, ' ').trim();
const arraysEqual = (left, right) =>
  Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, i) => item === right[i]);

const tokenizeConfiguration = (configurationLine) => {
  const tokens = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < configurationLine.length; i += 1) {
    const ch = configurationLine[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
};

const runBinaryFlag = (binaryPath, flag) => {
  const result = spawnSync(binaryPath, [flag], {
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) return { ok: false, reason: `${flag} failed to execute: ${result.error.message}` };
  if (result.signal !== null) return { ok: false, reason: `${flag} terminated by signal ${result.signal}` };
  if (result.status !== 0) return { ok: false, reason: `${flag} exited with status ${String(result.status)}` };
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
  if (combined.length === 0) return { ok: false, reason: `${flag} produced empty output` };
  return { ok: true, combined };
};

// Layer 1: runtime text checks (-version and -L), separated from Mach-O checks so unit tests with fake scripts exercise every refusal.
export const checkFfmpegBinaryOutput = (
  binaryPath,
  expectedTool,
  { expectedVersion = null, expectedConfigureArgs = null } = {},
) => {
  const label = `${expectedTool} (${binaryPath || 'empty path'})`;
  if (typeof binaryPath !== 'string' || binaryPath.trim().length === 0) {
    return { ok: false, tool: expectedTool, path: binaryPath, missing: true, reasons: [`${label}: binary path is missing`] };
  }
  const fileCheck = checkRegularFile(binaryPath, label, { executable: true });
  if (!fileCheck.ok) {
    return { ok: false, tool: expectedTool, path: binaryPath, missing: fileCheck.missing, reasons: [fileCheck.reason] };
  }

  const reasons = [];
  const versionRun = runBinaryFlag(binaryPath, '-version');
  if (!versionRun.ok) reasons.push(`${label}: ${versionRun.reason}`);
  const licenseRun = runBinaryFlag(binaryPath, '-L');
  if (!licenseRun.ok) reasons.push(`${label}: ${licenseRun.reason}`);
  if (reasons.length > 0) return { ok: false, tool: expectedTool, path: binaryPath, missing: false, reasons };

  const versionLines = versionRun.combined.split(/\r?\n/);
  const version = new RegExp(`^\\s*${expectedTool}\\s+version\\s+(\\S+)`, 'm').exec(versionRun.combined)?.[1] ?? null;
  if (version === null) {
    reasons.push(`${label}: -version output did not contain a readable "${expectedTool} version" header`);
  } else if (expectedVersion !== null && version !== expectedVersion) {
    reasons.push(`${label}: version mismatch (got "${version}", expected "${expectedVersion}")`);
  }

  const configLine = versionLines.find((line) => /^\s*configuration:/.test(line));
  let configuration = null;
  if (configLine === undefined) {
    reasons.push(`${label}: -version output did not contain a configuration line`);
  } else {
    configuration = configLine.replace(/^\s*configuration:\s*/, '').trim();
    const tokens = tokenizeConfiguration(configuration);
    const tokenSet = new Set(tokens);
    for (const flag of FORBIDDEN_CONFIG_FLAGS) {
      if (tokenSet.has(flag)) reasons.push(`${label}: configuration contains forbidden flag ${flag}`);
    }
    if (expectedConfigureArgs !== null && !arraysEqual(tokens, expectedConfigureArgs)) {
      reasons.push(
        `${label}: configuration does not match recipe (got "${tokens.join(' ')}", expected "${expectedConfigureArgs.join(' ')}")`,
      );
    }
  }

  const combinedNormalized = normalizeWhitespace(`${versionRun.combined}\n${licenseRun.combined}`).toLowerCase();
  for (const flag of FORBIDDEN_CONFIG_FLAGS) {
    if (combinedNormalized.includes(flag) && !reasons.some((entry) => entry.includes(flag))) {
      reasons.push(`${label}: output contains forbidden flag ${flag}`);
    }
  }

  const licenseNormalized = normalizeWhitespace(licenseRun.combined).toLowerCase();
  for (const phrase of FORBIDDEN_LICENCE_PHRASES) {
    if (licenseNormalized.includes(phrase) || combinedNormalized.includes(phrase)) {
      reasons.push(`${label}: output contains forbidden phrase "${phrase}"`);
    }
  }
  if (licenseNormalized.includes('gnu general public license')) {
    reasons.push(`${label}: -L reports GNU General Public License instead of LGPL`);
  }
  if (!licenseNormalized.includes('gnu lesser general public license')) {
    reasons.push(`${label}: -L does not confirm GNU Lesser General Public License`);
  }

  return reasons.length > 0
    ? { ok: false, tool: expectedTool, path: binaryPath, missing: false, version, configuration, reasons }
    : { ok: true, tool: expectedTool, path: binaryPath, missing: false, version, configuration };
};

export const checkFfmpegBundleGate = ({
  ffmpegDir,
  ffmpegPath = path.join(ffmpegDir, 'ffmpeg'),
  ffprobePath = path.join(ffmpegDir, 'ffprobe'),
  mode = 'unsigned',
  expectedRecipe = FFMPEG_BUILD_RECIPE,
  expectedRecipeHash = computeRecipeHash(),
  expectedRecipeFiles = getRecipeFileDigests(),
}) => {
  const manifestReport = validateFfmpegManifest(ffmpegDir, {
    expectedRecipe,
    expectedRecipeHash,
    expectedRecipeFiles,
  });

  const checkTool = (tool, binaryPath) => {
    const binEntry = manifestReport.manifest?.binaries?.[tool];
    const fileReport = checkFfmpegBinaryFile(binaryPath, tool, {
      mode,
      expectedSha256: typeof binEntry?.sha256 === 'string' ? binEntry.sha256 : null,
      expectedMachoDigest: typeof binEntry?.machoContentSha256 === 'string' ? binEntry.machoContentSha256 : null,
      expectedSize: typeof binEntry?.size === 'number' ? binEntry.size : null,
    });
    const outputReport = checkFfmpegBinaryOutput(binaryPath, tool, {
      expectedVersion: expectedRecipe.ffmpeg.version,
      expectedConfigureArgs: expectedRecipe.ffmpeg.configureArgs,
    });

    const reasons = [...new Set([...(fileReport.ok ? [] : fileReport.reasons), ...(outputReport.ok ? [] : outputReport.reasons)])];
    return {
      ok: fileReport.ok && outputReport.ok,
      tool,
      path: binaryPath,
      missing: fileReport.missing || outputReport.missing,
      version: outputReport.version ?? null,
      configuration: outputReport.configuration ?? null,
      file: fileReport,
      output: outputReport,
      reasons,
    };
  };

  const ffmpeg = checkTool('ffmpeg', ffmpegPath);
  const ffprobe = checkTool('ffprobe', ffprobePath);
  const missing = manifestReport.missing || ffmpeg.missing || ffprobe.missing;
  const reasons = [
    ...(manifestReport.ok ? [] : manifestReport.reasons),
    ...(ffmpeg.ok ? [] : ffmpeg.reasons),
    ...(ffprobe.ok ? [] : ffprobe.reasons),
  ];

  return {
    ok: manifestReport.ok && ffmpeg.ok && ffprobe.ok,
    mode,
    missing,
    manifest: manifestReport.manifest,
    results: { ffmpeg, ffprobe },
    reasons,
  };
};

export const assertFfmpegBundleGate = ({
  ffmpegDir,
  ffmpegPath,
  ffprobePath,
  mode = 'unsigned',
  context = 'ffmpeg-licence',
  expectedRecipe = FFMPEG_BUILD_RECIPE,
  expectedRecipeHash = computeRecipeHash(),
  expectedRecipeFiles = getRecipeFileDigests(),
}) => {
  const report = checkFfmpegBundleGate({
    ffmpegDir,
    ffmpegPath,
    ffprobePath,
    mode,
    expectedRecipe,
    expectedRecipeHash,
    expectedRecipeFiles,
  });
  if (!report.ok) {
    const hint = report.missing ? '\nRun: pnpm run ffmpeg:build' : '';
    throw new Error(`${context}: LGPL licence gate failed:\n  - ${report.reasons.join('\n  - ')}${hint}`);
  }
  return report;
};

const extractBulletValue = (section, label) => {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*-\\s+\\*\\*${escaped}:\\*\\*\\s+\`([^\`]+)\`\\s*$`, 'm').exec(section)?.[1]?.trim() ?? null;
};

const extractSection = (markdown, heading) => {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = new RegExp(`^###\\s+${escaped}\\s*$`, 'm').exec(markdown);
  if (start === null) return null;
  const rest = markdown.slice(start.index + start[0].length);
  const nextHeading = /^##{1,2}\s+/m.exec(rest);
  return nextHeading === null ? rest : rest.slice(0, nextHeading.index);
};

export const verifyNoticesAgainstManifest = (markdown, manifest, { expectedPatchSha256 = null } = {}) => {
  const problems = [];
  if (!markdown.includes(REQUIRED_IJG_NOTICE)) {
    problems.push(`THIRD_PARTY_NOTICES.md is missing the required IJG notice: "${REQUIRED_IJG_NOTICE}"`);
  }
  for (const requiredRef of [
    'Contents/Resources/ffmpeg/licenses/ffmpeg-additional-notices.txt',
    'Contents/Resources/ffmpeg/build-ffmpeg.mjs',
    `Contents/Resources/ffmpeg/${manifest.ffmpeg.patchFile}`,
    'Contents/Resources/electron-licenses/LICENSE',
    'Contents/Resources/electron-licenses/LICENSES.chromium.html',
  ]) {
    if (!markdown.includes(`\`${requiredRef}\``)) {
      problems.push(`THIRD_PARTY_NOTICES.md is missing a pointer to ${requiredRef}`);
    }
  }

  const checkSection = (name, expectedBullets) => {
    const section = extractSection(markdown, name);
    if (section === null) {
      problems.push(`THIRD_PARTY_NOTICES.md is missing the "### ${name}" section`);
      return;
    }
    for (const [label, want] of expectedBullets) {
      const got = extractBulletValue(section, label);
      if (got !== want) {
        problems.push(`${name} ${label} mismatch: notices has "${got ?? 'missing'}", manifest has "${want}"`);
      }
    }
  };

  const patchSha256 = expectedPatchSha256 ?? manifest.ffmpeg.patchSha256 ?? getRecipeFileDigests().patch.sha256;
  checkSection('FFmpeg', [
    ['Version', manifest.ffmpeg.version],
    ['Licence', manifest.ffmpeg.license],
    ['Source URL', manifest.ffmpeg.sourceUrl],
    ['Source SHA-256', manifest.ffmpeg.sha256],
    ['Source patch', manifest.ffmpeg.patchFile],
    ['Source patch SHA-256', patchSha256],
    ['Configuration', manifest.ffmpeg.configureArgs.join(' ')],
  ]);
  checkSection('dav1d', [
    ['Version', manifest.dav1d.version],
    ['Licence', manifest.dav1d.license],
    ['Source URL', manifest.dav1d.sourceUrl],
    ['Source SHA-256', manifest.dav1d.sha256],
    ['Configuration', manifest.dav1d.mesonArgs.join(' ')],
  ]);

  return { ok: problems.length === 0, problems };
};

export const verifyNoticesRuntimeVersions = (markdown, lockfileText) => {
  const extractImporter = (pkg) =>
    new RegExp(`^\\s+${pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\r?\\n\\s+specifier:[^\\r\\n]+\\r?\\n\\s+version:\\s+([^\\s(]+)`, 'm').exec(
      lockfileText,
    )?.[1]?.trim() ?? null;
  const extractPkg = (pkg) =>
    new RegExp(`^\\s+${pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}@([^:\\s(]+):`, 'm').exec(lockfileText)?.[1]?.trim() ?? null;

  const pairs = [
    ['Electron', /\*\*Electron\*\*\s*\(`([^`]+)`/i.exec(markdown)?.[1] ?? null, extractImporter('electron') ?? extractPkg('electron')],
    ['onnxruntime-node', /`onnxruntime-node`\s+`([^`]+)`/i.exec(markdown)?.[1] ?? null, extractImporter('onnxruntime-node') ?? extractPkg('onnxruntime-node')],
    ['onnxruntime-common', /`onnxruntime-common`\s+`([^`]+)`/i.exec(markdown)?.[1] ?? null, extractPkg('onnxruntime-common')],
  ];

  const problems = [];
  for (const [label, got, want] of pairs) {
    if (want === null) problems.push(`pnpm-lock.yaml does not contain a resolved version for ${label}`);
    else if (got !== want) problems.push(`${label} version mismatch: THIRD_PARTY_NOTICES.md has "${got ?? 'missing'}", lockfile has "${want}"`);
  }
  return { ok: problems.length === 0, problems };
};

const isDirect =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirect) {
  const rawArgs = process.argv.slice(2);
  const mode = rawArgs.includes('--signed') ? 'signed' : 'unsigned';
  const positional = rawArgs.filter((arg) => arg !== '--signed' && arg !== '--unsigned');
  const ffmpegDir = positional[0] ?? path.join(REPO_ROOT, 'vendor', 'ffmpeg', `${process.platform}-${process.arch}`);
  const report = checkFfmpegBundleGate({ ffmpegDir, mode });
  if (!report.ok) {
    const hint = report.missing ? '\nRun: pnpm run ffmpeg:build\n' : '\n';
    process.stderr.write(`ffmpeg-licence: FAIL\n  - ${report.reasons.join('\n  - ')}${hint}`);
    process.exit(1);
  }
  process.stdout.write(
    `ffmpeg-licence: OK (${mode}) — ffmpeg ${report.results.ffmpeg.version} and ffprobe ${report.results.ffprobe.version} verified LGPL-2.1+\n`,
  );
}
