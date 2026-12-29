import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESBUILD_TARGETS, writeEsbuildBundleMeta } from './bundle-meta.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const requireShim = [
  'import { createRequire as __avcCreateRequire } from "node:module";',
  'import { dirname as __avcDirname } from "node:path";',
  'import { fileURLToPath as __avcFileURLToPath } from "node:url";',
  'const __filename = __avcFileURLToPath(import.meta.url);',
  'const __dirname = __avcDirname(__filename);',
  'const require = __avcCreateRequire(import.meta.url);',
].join('\n');

const googleOAuthDefines = {
  'process.env.AVC_GOOGLE_OAUTH_CLIENT_ID': JSON.stringify(process.env.AVC_GOOGLE_OAUTH_CLIENT_ID ?? ''),
  'process.env.AVC_GOOGLE_OAUTH_CLIENT_SECRET': JSON.stringify(process.env.AVC_GOOGLE_OAUTH_CLIENT_SECRET ?? ''),
};

await rm('dist-electron', { recursive: true, force: true });

const [mainResult, preloadResult] = await Promise.all([
  build({
    ...ESBUILD_TARGETS.main,
    metafile: true,
    banner: { js: requireShim },
    define: googleOAuthDefines,
  }),
  build({
    ...ESBUILD_TARGETS.preload,
    metafile: true,
  }),
]);

writeEsbuildBundleMeta({ target: 'main', metafile: mainResult.metafile, repoRoot });
writeEsbuildBundleMeta({ target: 'preload', metafile: preloadResult.metafile, repoRoot });
