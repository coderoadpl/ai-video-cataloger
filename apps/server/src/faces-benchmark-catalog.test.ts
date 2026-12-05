import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { openHomeDatabase } from '@adapters/db/sqlite-client.js';

import { readFacesBenchmarkCatalog } from './faces-benchmark-catalog.js';

it('reads committed photo observations from the WAL and decodes their embeddings', () => {
  const directory = mkdtempSync(join(tmpdir(), 'avc-benchmark-catalog-'));
  const catalogPath = join(directory, 'catalog.db');
  const writer = openHomeDatabase(catalogPath);
  try {
    writer.run('CREATE TABLE face_observations (obs_id TEXT, fingerprint TEXT, bbox_json TEXT, embedding BLOB, quality REAL, media TEXT)');
    const bbox = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
    const embedding = [0.25, 0.5];
    const blob = Buffer.from(Float32Array.from(embedding).buffer);
    writer.run('INSERT INTO face_observations VALUES (?, ?, ?, ?, ?, ?)', ['observation-photo', 'photo-hash', JSON.stringify(bbox), blob, 0.75, 'photo']);
    writer.run('INSERT INTO face_observations VALUES (?, ?, ?, ?, ?, ?)', ['observation-video', 'video-hash', JSON.stringify(bbox), blob, 0.75, 'video']);

    expect(readFacesBenchmarkCatalog(catalogPath)).toEqual({
      ok: true,
      value: [{ obsId: 'observation-photo', fingerprint: 'photo-hash', bbox, embedding, quality: 0.75 }],
    });
    const missingPath = join(directory, 'missing.db');
    expect(readFacesBenchmarkCatalog(missingPath)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(existsSync(missingPath)).toBe(false);
  } finally {
    writer.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
