import { execFile } from 'node:child_process';
import { access, constants, readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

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

const bundledFfmpegAssets = [
  ['ffmpeg', path.join('ffmpeg', 'ffmpeg'), true],
  ['ffprobe', path.join('ffmpeg', 'ffprobe'), true],
  ['ffmpeg manifest', path.join('ffmpeg', 'manifest.json'), false],
  ['ffmpeg build recipe', path.join('ffmpeg', 'build-ffmpeg.mjs'), false],
  ['FFmpeg LGPL patch', path.join('ffmpeg', '8.1.4-lgpl-only.patch'), false],
  ['FFmpeg LGPL licence', path.join('ffmpeg', 'licenses', 'ffmpeg-COPYING.LGPLv2.1'), false],
  ['FFmpeg LICENSE.md', path.join('ffmpeg', 'licenses', 'ffmpeg-LICENSE.md'), false],
  ['FFmpeg additional notices', path.join('ffmpeg', 'licenses', 'ffmpeg-additional-notices.txt'), false],
  ['dav1d licence', path.join('ffmpeg', 'licenses', 'dav1d-COPYING'), false],
];
for (const [label, relative, executable] of bundledFfmpegAssets) {
  const assetPath = path.join(appPath, 'Contents', 'Resources', relative);
  const assetInfo = await stat(assetPath).catch(() => null);
  if (assetInfo === null || !assetInfo.isFile()) {
    fail(`packaged app is missing bundled ${label} (expected ${assetPath})`);
    continue;
  }
  if (executable) {
    try {
      await access(assetPath, constants.X_OK);
      console.log(`verify-package: bundled ${label} present and executable at Contents/Resources/${relative}`);
    } catch {
      fail(`bundled ${label} is not executable at ${assetPath}`);
    }
  } else {
    console.log(`verify-package: bundled ${label} present at Contents/Resources/${relative}`);
  }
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
