import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NodeFileSystemPort } from './index.js';

describe('NodeFileSystemPort.replaceSqliteDatabase', () => {
  const fs = new NodeFileSystemPort();
  let directory: string;
  let livePath: string;
  let stagedPath: string;

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'avc-replace-sqlite-'));
    livePath = path.join(directory, 'catalog.db');
    stagedPath = `${livePath}.restore-tmp`;
    writeFileSync(livePath, 'old database');
    writeFileSync(stagedPath, 'restored database');
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('removes all sidecars and replaces the target before returning', () => {
    const sidecars = ['-wal', '-shm', '-journal'].map((suffix) => `${livePath}${suffix}`);
    for (const sidecar of sidecars) writeFileSync(sidecar, 'stale sidecar');

    expect(fs.replaceSqliteDatabase(stagedPath, livePath)).toEqual({ ok: true, value: undefined });

    expect(readFileSync(livePath, 'utf8')).toBe('restored database');
    expect(sidecars.filter(existsSync)).toEqual([]);
    expect(existsSync(stagedPath)).toBe(false);
  });

  it('leaves both database files in place when sidecar removal fails', () => {
    mkdirSync(`${livePath}-journal`);

    expect(fs.replaceSqliteDatabase(stagedPath, livePath)).toMatchObject({ ok: false, error: { code: 'internal' } });

    expect(readFileSync(livePath, 'utf8')).toBe('old database');
    expect(readFileSync(stagedPath, 'utf8')).toBe('restored database');
  });
});
