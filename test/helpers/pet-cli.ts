import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { z } from 'zod';

import { SqliteGlobalCatalogStore } from '@adapters/db/global-catalog.js';
import { EXIT_CODE_BY_ERROR_CODE } from '@core/contract/index.js';

import { petEmbedding, petFixture, petObservationFixture } from '../server/usecases/pet-fakes.js';
import { createTestDir } from '../setup.js';
import { findEvent, parseJsonEvents, runCli } from './cli-runner.js';

type RefusalCode = 'validation' | 'confirmation_required' | 'pets_disabled' | 'conflict' | 'not_found';

export const createPetCliHome = async () => {
  const root = createTestDir();
  await mkdir(join(root, '.ai-video-cataloger'), { recursive: true });
  const run = (args: string[]) => runCli(args, { cwd: root, env: { HOME: root, PATH: '/nonexistent' } });
  const events = async (args: string[]) => {
    const result = await run([...args, '--json']);
    return { exitCode: result.exitCode, events: parseJsonEvents(result.stdout) };
  };
  return {
    root,
    run,
    events,
    listed: async (args: string[]) => {
      const result = await events(args);
      return z.object({ people: z.array(z.object({ personId: z.string(), displayName: z.string().nullable(), species: z.string().optional() })) })
        .parse(findEvent(result.events, 'completed')?.data).people;
    },
    configure: (config: Record<string, string>) => writeFile(join(root, '.ai-video-cataloger', 'config.json'), JSON.stringify(config)),
    expectRefusal: async (args: string[], code: RefusalCode) => {
      const result = await events(args);
      expect(findEvent(result.events, 'error'), args.join(' ')).toMatchObject({ code: code.toUpperCase() });
      expect(result.exitCode, args.join(' ')).toBe(EXIT_CODE_BY_ERROR_CODE[code]);
      expect(findEvent(result.events, 'completed')).toBeUndefined();
    },
  };
};

export const seedPetsAndOnePerson = async (homeDirectory: string) => {
  const store = new SqliteGlobalCatalogStore({ homeDirectory });
  const embedding = Array.from({ length: 128 }, (_, index) => (index === 0 ? 1 : 0));
  await store.upsertPerson({ personId: 'person-1', displayName: 'Alice', kind: 'face', createdAt: '2026-01-01T00:00:00.000Z', centroid: embedding, exemplarCount: 1 });
  await store.upsertFaceObservation({
    obsId: 'fp-9:face:1:1', fingerprint: 'fp-9', personId: 'person-1', kind: 'face', media: 'video', frameTsS: 0,
    bbox: { x: 0, y: 0, width: 100, height: 100 }, embedding, quality: 0.9, cropPath: null,
  });
  for (const [index, species] of (['dog', 'cat', 'dog'] as const).entries()) {
    const id = String(index + 1);
    const petVector = petEmbedding(index);
    await store.upsertPerson(petFixture({ personId: `pet-${id}`, centroid: petVector }));
    await store.upsertFaceObservation(petObservationFixture({
      obsId: `fp-${id}:pet:1:1`, fingerprint: `fp-${id}`, personId: `pet-${id}`, species, embedding: petVector,
    }));
  }
  await store.dispose();
};
