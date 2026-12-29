import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const DEV_PORT = 9473;
const API_PROXY_TARGET = 'http://127.0.0.1:9411';

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
const GOOGLE_CLIENT_MODULES = [/^googleapis(?:\/|$)/, /^@googleapis\//, /^@google-cloud\/local-auth(?:\/|$)/];
const JS_TS_EXTENSION_RE = /\.[cm]?[jt]sx?$/i;

const asciiCompare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const toPosix = (value: string): string => value.split(path.sep).join('/');

export const forbiddenRendererDependencyReason = (source: string, importer: string | undefined): string | null => {
  if (NODE_BUILTINS.has(source)) {
    return `The renderer bundle graph reached the Node builtin "${source}" via ${importer ?? 'the entry'}. ` +
      'Renderer-reachable modules must be browser-safe — core/domain is in this graph.';
  }
  if (GOOGLE_CLIENT_MODULES.some((pattern) => pattern.test(source))) {
    return `The renderer bundle graph reached the Google client module "${source}" via ${importer ?? 'the entry'}.`;
  }
  return null;
};

const stripRollupId = (rawId: string): string =>
  (rawId.startsWith('\0') ? rawId.slice(1) : rawId).replace(/\?.*$/, '');

const canonicalRepoRelative = (rawId: string, repoRoot: string, canonicalRoot: string): string | null => {
  const stripped = stripRollupId(rawId);
  if (stripped.length === 0 || stripped.startsWith('virtual:')) return null;
  const resolved = path.isAbsolute(stripped) ? stripped : path.resolve(repoRoot, stripped);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) return null;
  const real = realpathSync(resolved);
  const relReal = path.relative(canonicalRoot, real);
  if (relReal.length > 0 && !relReal.startsWith('..') && !path.isAbsolute(relReal)) {
    return toPosix(relReal);
  }
  const relRaw = path.relative(repoRoot, resolved);
  if (relRaw.length > 0 && !relRaw.startsWith('..') && !path.isAbsolute(relRaw)) {
    return toPosix(relRaw);
  }
  return null;
};

const walkFiles = (rootDir: string): string[] => {
  const files: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  if (existsSync(rootDir)) visit(rootDir);
  return files;
};

export const writeRendererBundleMeta = ({
  repoRoot,
  outDir,
  metaPath,
  moduleIds,
  externalIds,
}: {
  repoRoot: string;
  outDir: string;
  metaPath: string;
  moduleIds: Iterable<string>;
  externalIds: Iterable<string>;
}): void => {
  const canonicalRoot = realpathSync(repoRoot);
  const outputs = walkFiles(outDir)
    .map((filePath) => {
      const bytes = readFileSync(filePath);
      return {
        file: toPosix(path.relative(repoRoot, filePath)),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
      };
    })
    .sort((left, right) => asciiCompare(left.file, right.file));

  const inputs = new Set<string>();
  for (const id of moduleIds) {
    const rel = canonicalRepoRelative(id, repoRoot, canonicalRoot);
    if (rel !== null) inputs.add(rel);
  }
  const externals = [...new Set(externalIds)]
    .filter((id) => !NODE_BUILTINS.has(id) && !id.startsWith('node:'))
    .sort(asciiCompare);

  mkdirSync(path.dirname(metaPath), { recursive: true });
  writeFileSync(
    metaPath,
    `${JSON.stringify({ schemaVersion: 1, target: 'renderer', outputs, inputs: [...inputs].sort(asciiCompare), externals }, null, 2)}\n`,
    'utf8',
  );
};

// vite silently externalizes a Node builtin unless it is imported by name, so a
// default or side-effect import ships a bundle that throws in the browser
// instead of failing the build (the configId regression, commit 1ee0502).
const rendererIsBrowserOnly = (): Plugin => ({
  name: 'avc-renderer-is-browser-only',
  apply: 'build',
  enforce: 'pre',
  resolveId: (source: string, importer: string | undefined): null => {
    const reason = forbiddenRendererDependencyReason(source, importer);
    if (reason === null) return null;
    throw new Error(reason);
  },
});

const rendererBundleMeta = (): Plugin => {
  const moduleIds = new Set<string>();
  const externalIds = new Set<string>();
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const outDir = fileURLToPath(new URL('../../dist/web', import.meta.url));
  const metaPath = fileURLToPath(new URL('../../dist/bundle-meta/renderer.json', import.meta.url));

  return {
    name: 'avc-renderer-bundle-meta',
    apply: 'build',
    generateBundle(_options, bundle) {
      moduleIds.clear();
      externalIds.clear();
      for (const item of Object.values(bundle)) {
        if (item.type !== 'chunk') continue;
        for (const [id, info] of Object.entries(item.modules)) {
          if (info.renderedLength > 0) moduleIds.add(id);
        }
        for (const imp of item.imports) {
          if (this.getModuleInfo(imp)?.isExternal === true) externalIds.add(imp);
        }
      }
      for (const id of this.getModuleIds()) {
        const stripped = stripRollupId(id);
        if (!JS_TS_EXTENSION_RE.test(stripped) && this.getModuleInfo(id)?.isExternal !== true) {
          moduleIds.add(id);
        }
      }
    },
    closeBundle() {
      writeRendererBundleMeta({ repoRoot, outDir, metaPath, moduleIds, externalIds });
    },
  };
};

export default defineConfig({
  root: 'apps/web',
  base: './',
  plugins: [rendererIsBrowserOnly(), rendererBundleMeta(), react()],
  resolve: {
    alias: {
      '@core': fileURLToPath(new URL('../../core', import.meta.url)),
    },
  },
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
  },
  server: {
    port: DEV_PORT,
    strictPort: false,
    proxy: {
      '/api': { target: API_PROXY_TARGET, changeOrigin: false },
    },
  },
});
