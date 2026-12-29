import { execFile } from 'node:child_process';
import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { checkFfmpegBundleGate, verifyNoticesAgainstManifest, verifyNoticesRuntimeVersions } from './ffmpeg-licence.mjs';
import { verifyPackagedAppNotices } from './third-party-notices.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const appPath = process.argv[2] ?? 'release/mac-arm64/AI Video Cataloger.app';

const walk = async (root) => {
  const out = [];
  const visit = async (dir) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(full);
      } else {
        out.push(full);
      }
    }
  };
  await visit(root);
  return out;
};

const fail = (message) => {
  console.error(`verify-package: ${message}`);
  process.exitCode = 1;
};

const info = await stat(appPath).catch(() => null);
if (info === null || !info.isDirectory()) {
  fail(`app bundle not found at ${appPath}`);
  process.exit(process.exitCode ?? 1);
}

const files = await walk(appPath);

const legacySqliteAsset = 'sql-wasm.wasm';
const legacySqliteAssets = files
  .filter((file) => path.basename(file) === legacySqliteAsset)
  .map((file) => path.relative(appPath, file));
const archive = path.join('Contents', 'Resources', 'app.asar');
try {
  const require = createRequire(import.meta.url);
  const builderRequire = createRequire(require.resolve('electron-builder'));
  const appBuilderRequire = createRequire(builderRequire.resolve('app-builder-lib'));
  const { listPackage } = appBuilderRequire('@electron/asar');
  for (const entry of listPackage(path.join(appPath, archive))) {
    if (path.basename(entry) === legacySqliteAsset) legacySqliteAssets.push(`${archive}${entry}`);
  }
} catch (error) {
  fail(`cannot inspect ${archive}: ${error.message}`);
}
if (legacySqliteAssets.length > 0) {
  fail(`found legacy SQLite WebAssembly assets:\n${legacySqliteAssets.join('\n')}`);
}

const onnxBindings = files.filter((file) => file.endsWith(path.join('onnxruntime-node', 'bin', 'napi-v6', 'darwin', 'arm64', 'onnxruntime_binding.node')));
if (onnxBindings.length !== 1) {
  fail(`expected exactly one onnxruntime-node darwin binding, found ${onnxBindings.length}:\n${onnxBindings.join('\n')}`);
} else {
  console.log(`verify-package: onnxruntime-node darwin binding count = 1 (${path.relative(appPath, onnxBindings[0])})`);
}

const nonDarwinArtifacts = files.filter((file) => {
  if (/\.so(\.\d+)*$/.test(file)) return true;
  if (/onnxruntime-node.*bin.*napi-v6.*(linux|win32)/.test(file)) return true;
  if (/onnxruntime-node.*\.dll$/.test(file)) return true;
  return false;
});
if (nonDarwinArtifacts.length > 0) {
  fail(`found ${nonDarwinArtifacts.length} non-darwin onnxruntime artifact(s):\n${nonDarwinArtifacts.map((file) => path.relative(appPath, file)).join('\n')}`);
} else {
  console.log('verify-package: zero non-darwin onnxruntime artifacts (.so / linux / win32 / .dll)');
}

const cliOnnxPackage = path.join(appPath, 'Contents', 'Resources', 'cli', 'node_modules', 'onnxruntime-node', 'package.json');
const cliOnnxInfo = await stat(cliOnnxPackage).catch(() => null);
if (cliOnnxInfo === null || !cliOnnxInfo.isFile()) {
  fail(`packaged CLI cannot resolve onnxruntime-node (missing ${cliOnnxPackage})`);
} else {
  console.log('verify-package: packaged CLI resolves onnxruntime-node via cli/node_modules');
}

const noticesPath = path.join(appPath, 'Contents', 'Resources', 'THIRD_PARTY_NOTICES.md');
const noticesInfo = await stat(noticesPath).catch(() => null);
if (noticesInfo === null || !noticesInfo.isFile() || noticesInfo.size === 0) {
  fail(`packaged app is missing bundled third-party notices (expected ${noticesPath})`);
} else {
  console.log('verify-package: bundled third-party notices present at Contents/Resources/THIRD_PARTY_NOTICES.md');
}

for (const filename of ['LICENSE', 'LICENSES.chromium.html']) {
  const sourcePath = path.join(repoRoot, 'node_modules', 'electron', 'dist', filename);
  const bundledPath = path.join(appPath, 'Contents', 'Resources', 'electron-licenses', filename);
  const bundledInfo = await lstat(bundledPath).catch(() => null);
  if (bundledInfo === null || bundledInfo.isSymbolicLink() || !bundledInfo.isFile()) {
    fail(`packaged app is missing bundled Electron ${filename} (expected ${bundledPath})`);
    continue;
  }
  const [sourceBytes, bundledBytes] = await Promise.all([readFile(sourcePath), readFile(bundledPath)]);
  if (!sourceBytes.equals(bundledBytes)) {
    fail(`bundled Electron ${filename} does not match ${sourcePath}`);
  } else {
    console.log(`verify-package: bundled Electron ${filename} matches installed electron package (${String(bundledBytes.length)} bytes)`);
  }
}

const bundledFfmpegDir = path.join(appPath, 'Contents', 'Resources', 'ffmpeg');
const licenceReport = checkFfmpegBundleGate({
  ffmpegDir: bundledFfmpegDir,
  mode: 'signed',
});
if (!licenceReport.ok) {
  fail(`bundled FFmpeg/ffprobe failed LGPL licence gate:\n  - ${licenceReport.reasons.join('\n  - ')}`);
} else {
  console.log(
    `verify-package: bundled ffmpeg ${licenceReport.results.ffmpeg.version}, ffprobe ${licenceReport.results.ffprobe.version}, and all manifest-tracked files passed signed LGPL licence gate`,
  );
}

try {
  const noticesText = await readFile(noticesPath, 'utf8');
  const manifest = JSON.parse(await readFile(path.join(bundledFfmpegDir, 'manifest.json'), 'utf8'));
  const noticesCheck = verifyNoticesAgainstManifest(noticesText, manifest);
  if (!noticesCheck.ok) {
    fail(`bundled THIRD_PARTY_NOTICES.md disagrees with manifest:\n  - ${noticesCheck.problems.join('\n  - ')}`);
  } else {
    console.log('verify-package: bundled THIRD_PARTY_NOTICES.md matches manifest and includes IJG notice');
  }
  const lockfileText = await readFile(path.join(repoRoot, 'pnpm-lock.yaml'), 'utf8');
  const runtimeCheck = verifyNoticesRuntimeVersions(noticesText, lockfileText);
  if (!runtimeCheck.ok) {
    fail(`bundled THIRD_PARTY_NOTICES.md runtime versions disagree with pnpm-lock.yaml:\n  - ${runtimeCheck.problems.join('\n  - ')}`);
  } else {
    console.log('verify-package: bundled THIRD_PARTY_NOTICES.md runtime versions match pnpm-lock.yaml');
  }
} catch (error) {
  fail(`could not validate bundled THIRD_PARTY_NOTICES.md against manifest: ${error.message}`);
}

const thirdPartyReport = verifyPackagedAppNotices({ appPath, repoRoot });
if (!thirdPartyReport.ok) {
  fail(`bundled third-party notices failed verification:\n  - ${thirdPartyReport.problems.join('\n  - ')}`);
} else {
  console.log(
    `verify-package: bundled third-party notices verified (${String(thirdPartyReport.componentCount)} packages, ${String(thirdPartyReport.assetCount)} non-npm asset(s), ${String(thirdPartyReport.discoveredBundlePackages.length)} packaged node_modules package(s))`,
  );
}

try {
  await execFileAsync('codesign', ['--verify', '--deep', '--strict', appPath]);
  console.log('verify-package: codesign --verify --deep --strict exit 0');
} catch (error) {
  fail(`codesign --verify --deep --strict failed: ${error.stderr ?? error.message}`);
}

try {
  const { stderr } = await execFileAsync('codesign', ['-dvvv', appPath]);
  const identifier = /^Identifier=(.+)$/m.exec(stderr)?.[1];
  const sealed = /^Sealed Resources ?(.+)$/m.exec(stderr)?.[1];
  if (identifier === undefined || identifier === 'Electron') {
    fail(`bundle identifier is not the app identifier (got ${identifier ?? 'none'})`);
  } else {
    console.log(`verify-package: bundle Identifier=${identifier}`);
  }
  if (sealed === undefined || sealed.startsWith('=none')) {
    fail(`bundle resources are not sealed (Sealed Resources ${sealed ?? 'none'})`);
  } else {
    console.log(`verify-package: Sealed Resources ${sealed}`);
  }
} catch (error) {
  fail(`codesign -dvvv failed: ${error.stderr ?? error.message}`);
}

if (process.exitCode === 1) {
  console.error('verify-package: FAILED');
  process.exit(1);
}
console.log('verify-package: OK');
