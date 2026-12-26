import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { SqliteGlobalCatalogStore } from '@adapters/db/global-catalog.js';
import { EXIT_CODE_BY_ERROR_CODE } from '@core/contract/index.js';

import { findEvent, parseJsonEvents, runCli } from '../helpers/cli-runner.js';
import { cleanupTestDir, createTestDir } from '../setup.js';
import { petFixture, petObservationFixture } from '../server/usecases/pet-fakes.js';

describe('people commands next to stored pets', () => {
  let root: string;

  const configure = (config: Record<string, string>) =>
    writeFile(join(root, '.ai-video-cataloger', 'config.json'), JSON.stringify(config));
  const run = (args: string[]) => runCli(args, { cwd: root, env: { HOME: root } });

  beforeEach(async () => {
    root = createTestDir();
    await mkdir(join(root, '.ai-video-cataloger'), { recursive: true });
    const store = new SqliteGlobalCatalogStore({ homeDirectory: root });
    const embedding = Array.from({ length: 128 }, (_, index) => (index === 0 ? 1 : 0));
    await store.upsertPerson({ personId: 'person-1', displayName: 'Rex', kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: embedding, exemplarCount: 1 });
    await store.upsertFaceObservation({
      obsId: 'fp-1:face:1:1', fingerprint: 'fp-1', personId: 'person-1', kind: 'face', media: 'video', frameTsS: 0,
      bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding, quality: 0.9, cropPath: null,
    });
    await store.upsertPerson(petFixture({ personId: 'pet-1', displayName: 'Rex' }));
    await store.upsertFaceObservation(petObservationFixture({ personId: 'pet-1' }));
    await store.dispose();
  });

  afterEach(() => cleanupTestDir(root));

  it('lists only people and resolves a --person name to a person even when a pet shares it', async () => {
    await configure({ faces_enabled: 'true', pets_enabled: 'true' });
    const [listed, searched] = await Promise.all([run(['faces', 'people', '--json']), run(['search', '--person', 'Rex', '--json'])]);
    const data = z.object({ people: z.array(z.object({ personId: z.string() })) }).parse(findEvent(parseJsonEvents(listed.stdout), 'completed')?.data);
    expect(data.people.map((person) => person.personId)).toEqual(['person-1']);
    expect(findEvent(parseJsonEvents(searched.stdout), 'error')).toBeUndefined();
    expect(searched.exitCode).toBe(0);
  });

  it('still answers faces_disabled while faces are off', async () => {
    await configure({ faces_enabled: 'false', pets_enabled: 'true' });
    const result = await run(['faces', 'people', '--json']);
    expect(result.exitCode).toBe(EXIT_CODE_BY_ERROR_CODE.faces_disabled);
    expect(findEvent(parseJsonEvents(result.stdout), 'error')).toMatchObject({ code: 'FACES_DISABLED' });
  });
});
