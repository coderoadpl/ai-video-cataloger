import { rm, symlink } from 'node:fs/promises';
import path from 'node:path';

import { assertFfmpegBundleGate } from './scripts/ffmpeg-licence.mjs';
import { resolveMacSigning } from './scripts/mac-signing.mjs';
import { checkRepoNotices, verifyPackagedAppNotices } from './scripts/third-party-notices.mjs';

const signing = resolveMacSigning(process.env);
for (const warning of signing.warnings) console.warn(warning);
// electron-builder checks partial Apple ID credentials before a complete API key set.
if (signing.ignorePartialAppleId) {
  delete process.env.APPLE_ID;
  delete process.env.APPLE_APP_SPECIFIC_PASSWORD;
}

const config = {
  appId: 'com.ai-video-cataloger.app',
  productName: 'AI Video Cataloger',
  directories: {
    output: 'release',
    buildResources: 'build',
  },
  files: [
    'dist-electron/**/*',
    'dist/web/**/*',
    'package.json',
    '!node_modules/**/*',
    'node_modules/onnxruntime-node/dist/**/*',
    'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/**/*',
    'node_modules/onnxruntime-node/package.json',
    'node_modules/onnxruntime-common/dist/**/*',
    'node_modules/onnxruntime-common/package.json',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32/**',
    '!node_modules/onnxruntime-node/bin/napi-v6/linux/**',
  ],
  asarUnpack: [
    'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/**/*',
    'node_modules/onnxruntime-common/**/*',
  ],
  beforePack: async (context) => {
    if (context.electronPlatformName !== 'darwin') return;
    const vendorDir = path.join(context.packager.projectDir, 'vendor', 'ffmpeg', 'darwin-arm64');
    assertFfmpegBundleGate({
      ffmpegDir: vendorDir,
      mode: 'unsigned',
      context: 'electron:package (beforePack)',
    });
    const notices = checkRepoNotices({ repoRoot: context.packager.projectDir });
    if (!notices.ok) {
      throw new Error(`third-party notices gate failed in beforePack:\n  - ${notices.problems.join('\n  - ')}`);
    }
  },
  afterPack: async (context) => {
    if (context.electronPlatformName !== 'darwin') return;
    const resources = path.join(
      context.appOutDir,
      `${context.packager.appInfo.productFilename}.app`,
      'Contents',
      'Resources',
    );
    assertFfmpegBundleGate({
      ffmpegDir: path.join(resources, 'ffmpeg'),
      mode: 'unsigned',
      context: 'electron:package (afterPack)',
    });
    const cliNodeModules = path.join(resources, 'cli', 'node_modules');
    await rm(cliNodeModules, { recursive: true, force: true });
    await symlink(path.join('..', 'app.asar.unpacked', 'node_modules'), cliNodeModules);
    const notices = verifyPackagedAppNotices({
      appPath: path.resolve(resources, '../..'),
      repoRoot: context.packager.projectDir,
      beforeSigning: true,
    });
    if (!notices.ok) {
      throw new Error(`third-party notices gate failed in afterPack:\n  - ${notices.problems.join('\n  - ')}`);
    }
  },
  afterSign: async (context) => {
    if (context.electronPlatformName !== 'darwin') return;
    const resources = path.join(
      context.appOutDir,
      `${context.packager.appInfo.productFilename}.app`,
      'Contents',
      'Resources',
    );
    assertFfmpegBundleGate({
      ffmpegDir: path.join(resources, 'ffmpeg'),
      mode: 'signed',
      context: 'electron:package (afterSign)',
    });
  },
  extraResources: [
    {
      from: 'dist/cli',
      to: 'cli',
      filter: ['**/*'],
    },
    {
      from: 'vendor/ffmpeg/darwin-arm64',
      to: 'ffmpeg',
      filter: ['**/*'],
    },
    {
      from: 'THIRD_PARTY_NOTICES.md',
      to: 'THIRD_PARTY_NOTICES.md',
    },
    {
      from: 'THIRD_PARTY_LICENSES.txt',
      to: 'THIRD_PARTY_LICENSES.txt',
    },
    {
      from: 'third-party/onnxruntime/LICENSE',
      to: 'onnxruntime-licenses/LICENSE',
    },
    {
      from: 'third-party/onnxruntime/ThirdPartyNotices.txt',
      to: 'onnxruntime-licenses/ThirdPartyNotices.txt',
    },
    {
      from: 'node_modules/electron/dist/LICENSE',
      to: 'electron-licenses/LICENSE',
    },
    {
      from: 'node_modules/electron/dist/LICENSES.chromium.html',
      to: 'electron-licenses/LICENSES.chromium.html',
    },
  ],
  mac: {
    target: [
      { target: 'dir', arch: ['arm64'] },
      { target: 'dmg', arch: ['arm64'] },
    ],
    icon: 'build/icon.icns',
    category: 'public.app-category.utilities',
    darkModeSupport: true,
    ...signing.mac,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
  },
  dmg: {
    artifactName: 'AI-Video-Cataloger-${arch}.dmg',
    contents: [
      {
        x: 130,
        y: 220,
      },
      {
        x: 410,
        y: 220,
        type: 'link',
        path: '/Applications',
      },
    ],
  },
};

export default config;
