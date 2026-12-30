import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';

export const BUNDLE_META_REL_DIR = 'dist/bundle-meta';

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);

const asciiCompare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const toPosix = (value) => value.split(path.sep).join('/');

export const ESBUILD_TARGETS = Object.freeze({
  main: Object.freeze({
    entryPoints: ['apps/desktop/src/main.ts'],
    outfile: 'dist-electron/main.js',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron', 'onnxruntime-node'],
  }),
  preload: Object.freeze({
    entryPoints: ['apps/desktop/src/preload.ts'],
    outfile: 'dist-electron/preload.cjs',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  }),
  cli: Object.freeze({
    entryPoints: ['apps/cli/src/main.ts'],
    outfile: 'dist/cli/index.js',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['onnxruntime-node'],
  }),
});

export const isNodeBuiltinSpecifier = (specifier) =>
  NODE_BUILTINS.has(specifier) || specifier.startsWith('node:');

export const canonicalRepoRelative = (rawPath, repoRoot, canonicalRoot = realpathSync(repoRoot)) => {
  const withoutNull = rawPath.startsWith('\0') ? rawPath.slice(1) : rawPath;
  const stripped = withoutNull.replace(/\?.*$/, '');
  if (stripped.length === 0 || stripped.startsWith('virtual:')) return null;
  const resolved = path.isAbsolute(stripped) ? stripped : path.resolve(repoRoot, stripped);
  if (!existsSync(resolved)) return null;
  let stats;
  try {
    stats = statSync(resolved);
  } catch {
    return null;
  }
  if (!stats.isFile()) return null;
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

export const extractEsbuildBundleMeta = ({ target, metafile, repoRoot, includeOutputs = true }) => {
  const canonicalRoot = realpathSync(repoRoot);
  const outputs = [];
  const inputSet = new Set();
  const externalSet = new Set();

  for (const [outFile, outInfo] of Object.entries(metafile.outputs ?? {})) {
    if (outFile.endsWith('.map')) continue;
    if (includeOutputs) {
      const absOut = path.isAbsolute(outFile) ? outFile : path.resolve(repoRoot, outFile);
      const bytes = readFileSync(absOut);
      outputs.push({
        file: toPosix(path.relative(repoRoot, absOut)),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
      });
    }
    for (const [inputPath, inputInfo] of Object.entries(outInfo.inputs ?? {})) {
      if ((inputInfo?.bytesInOutput ?? 0) <= 0) continue;
      const rel = canonicalRepoRelative(inputPath, repoRoot, canonicalRoot);
      if (rel !== null) inputSet.add(rel);
    }
    for (const imp of outInfo.imports ?? []) {
      if (imp.external === true && typeof imp.path === 'string' && !isNodeBuiltinSpecifier(imp.path)) {
        externalSet.add(imp.path);
      }
    }
  }

  outputs.sort((left, right) => asciiCompare(left.file, right.file));
  return {
    schemaVersion: 1,
    target,
    outputs,
    inputs: [...inputSet].sort(asciiCompare),
    externals: [...externalSet].sort(asciiCompare),
  };
};

export const writeEsbuildBundleMeta = ({ target, metafile, repoRoot }) => {
  const payload = extractEsbuildBundleMeta({ target, metafile, repoRoot, includeOutputs: true });
  const metaPath = path.join(repoRoot, BUNDLE_META_REL_DIR, `${target}.json`);
  mkdirSync(path.dirname(metaPath), { recursive: true });
  writeFileSync(metaPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return payload;
};
