import { rm, symlink } from 'node:fs/promises';
import path from 'node:path';

import { resolveMacSigning } from './scripts/mac-signing.mjs';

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
    'node_modules/ffmpeg-static/ffmpeg',
    'node_modules/ffmpeg-static/package.json',
    'node_modules/@ffprobe-installer/ffprobe/package.json',
    'node_modules/@ffprobe-installer/darwin-arm64/ffprobe',
    'node_modules/@ffprobe-installer/darwin-arm64/package.json',
    'node_modules/sql.js/dist/sql-wasm.wasm',
    'node_modules/onnxruntime-node/dist/**/*',
    'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/**/*',
    'node_modules/onnxruntime-node/package.json',
    'node_modules/onnxruntime-common/dist/**/*',
    'node_modules/onnxruntime-common/package.json',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32/**',
    '!node_modules/onnxruntime-node/bin/napi-v6/linux/**',
  ],
  asarUnpack: [
    'node_modules/ffmpeg-static/ffmpeg',
    'node_modules/@ffprobe-installer/darwin-arm64/ffprobe',
    'node_modules/sql.js/dist/sql-wasm.wasm',
    'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/**/*',
    'node_modules/onnxruntime-common/**/*',
  ],
  afterPack: async (context) => {
    if (context.electronPlatformName !== 'darwin') return;
    const resources = path.join(
      context.appOutDir,
      `${context.packager.appInfo.productFilename}.app`,
      'Contents',
      'Resources',
    );
    const cliNodeModules = path.join(resources, 'cli', 'node_modules');
    await rm(cliNodeModules, { recursive: true, force: true });
    await symlink(path.join('..', 'app.asar.unpacked', 'node_modules'), cliNodeModules);
  },
  extraResources: [
    {
      from: 'dist/cli',
      to: 'cli',
      filter: ['**/*'],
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
