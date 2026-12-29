import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { forbiddenRendererDependencyReason, writeRendererBundleMeta } from '../apps/web/vite.config.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('renderer dependency guard', () => {
  it.each([
    'googleapis',
    '@googleapis/drive',
    '@google-cloud/local-auth',
    'node:fs',
  ])('rejects %s from the renderer module graph', (source) => {
    expect(forbiddenRendererDependencyReason(source, '/renderer/importer.ts')).toMatch(/renderer bundle graph/i);
  });

  it('allows browser-safe dependencies', () => {
    expect(forbiddenRendererDependencyReason('@core/domain/index.js', '/renderer/importer.ts')).toBeNull();
  });
});

describe('writeRendererBundleMeta', () => {
  it('writes deterministic repo-relative outputs, inputs, and non-builtin externals', () => {
    const repoRoot = mkdtempSync(path.join(tmpdir(), 'avc-renderer-meta-'));
    tempDirs.push(repoRoot);
    const outDir = path.join(repoRoot, 'dist', 'web');
    const srcFile = path.join(repoRoot, 'apps', 'web', 'src', 'main.tsx');
    const pkgFile = path.join(repoRoot, 'node_modules', 'demo-pkg', 'index.js');
    mkdirSync(path.join(outDir, 'assets'), { recursive: true });
    mkdirSync(path.dirname(srcFile), { recursive: true });
    mkdirSync(path.dirname(pkgFile), { recursive: true });
    writeFileSync(path.join(outDir, 'index.html'), '<!doctype html>\n', 'utf8');
    writeFileSync(path.join(outDir, 'assets', 'app.js'), 'console.log(1);\n', 'utf8');
    writeFileSync(srcFile, 'export {};\n', 'utf8');
    writeFileSync(pkgFile, 'export const ok = true;\n', 'utf8');

    const metaPath = path.join(repoRoot, 'dist', 'bundle-meta', 'renderer.json');
    writeRendererBundleMeta({
      repoRoot,
      outDir,
      metaPath,
      moduleIds: [`\0${pkgFile}?commonjs-es-import`, srcFile, '\0vite/preload-helper.js', 'virtual:ignored'],
      externalIds: ['node:fs', 'fs', 'external-pkg'],
    });

    const parsed: {
      schemaVersion: number;
      target: string;
      outputs: Array<{ file: string; sha256: string; size: number }>;
      inputs: string[];
      externals: string[];
    } = JSON.parse(readFileSync(metaPath, 'utf8'));

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.target).toBe('renderer');
    expect(parsed.outputs.map((entry) => entry.file)).toEqual(['dist/web/assets/app.js', 'dist/web/index.html']);
    expect(parsed.outputs.every((entry) => /^[0-9a-f]{64}$/.test(entry.sha256) && entry.size > 0)).toBe(true);
    expect(parsed.inputs).toEqual(['apps/web/src/main.tsx', 'node_modules/demo-pkg/index.js']);
    expect(parsed.externals).toEqual(['external-pkg']);
  });
});
