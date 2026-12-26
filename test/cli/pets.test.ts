import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { petsStatusOutputSchema } from '@core/contract/index.js';

import { findEvent } from '../helpers/cli-runner.js';
import { createPetCliHome, seedPetsAndOnePerson } from '../helpers/pet-cli.js';
import { cleanupTestDir } from '../setup.js';

let home: Awaited<ReturnType<typeof createPetCliHome>>;

beforeEach(async () => {
  home = await createPetCliHome();
});
afterEach(() => cleanupTestDir(home.root));

describe('pets commands', () => {
  it('answers status while pets are disabled and refuses indexing, regrouping and an empty listing', async () => {
    const status = await home.events(['pets', 'status']);
    expect(status.exitCode).toBe(0);
    expect(findEvent(status.events, 'started')).toMatchObject({ command: 'pets_status' });
    expect(petsStatusOutputSchema.parse(findEvent(status.events, 'completed')?.data)).toMatchObject({ enabled: false, artifactsInstalled: false, petCount: 0 });
    await home.expectRefusal(['pets', 'index', home.root], 'pets_disabled');
    await home.expectRefusal(['pets', 'recluster'], 'pets_disabled');
    await home.expectRefusal(['pets', 'list'], 'pets_disabled');
  });

  it('lists, names and merges pets', async () => {
    await seedPetsAndOnePerson(home.root);
    await home.configure({ faces_enabled: 'true', pets_enabled: 'true' });
    expect(await home.listed(['pets', 'list'])).toEqual([
      { personId: 'pet-1', displayName: null, species: 'dog' },
      { personId: 'pet-2', displayName: null, species: 'cat' },
      { personId: 'pet-3', displayName: null, species: 'dog' },
    ]);
    expect((await home.run(['pets', 'list'])).stdout).toContain('pet-2 Pet 2 (cat)');

    const named = await home.events(['pets', 'name', 'pet-1', 'Rex']);
    expect(named.exitCode).toBe(0);
    expect(findEvent(named.events, 'started')).toMatchObject({ command: 'pets_name' });
    expect(findEvent(named.events, 'completed')).toMatchObject({ data: { personId: 'pet-1', displayName: 'Rex' } });

    const merged = await home.events(['pets', 'merge', 'pet-3', 'pet-1']);
    expect(merged.exitCode).toBe(0);
    expect(findEvent(merged.events, 'started')).toMatchObject({ command: 'pets_merge' });
    expect(findEvent(merged.events, 'completed')).toMatchObject({ data: { fromPersonId: 'pet-3', toPersonId: 'pet-1', movedObservations: 1 } });
  });

  it('forgets and purges pets only with --force and without touching people', async () => {
    await seedPetsAndOnePerson(home.root);
    await home.configure({ faces_enabled: 'true', pets_enabled: 'true' });
    await home.expectRefusal(['pets', 'forget', 'pet-2'], 'confirmation_required');
    const forgotten = await home.events(['pets', 'forget', 'pet-2', '--force']);
    expect(forgotten.exitCode).toBe(0);
    expect(findEvent(forgotten.events, 'completed')).toMatchObject({ data: { personId: 'pet-2', deleted: true } });

    await home.expectRefusal(['pets', 'purge'], 'confirmation_required');
    const purged = await home.events(['pets', 'purge', '--force']);
    expect(purged.exitCode).toBe(0);
    expect(findEvent(purged.events, 'started')).toMatchObject({ command: 'pets_purge' });
    expect(findEvent(purged.events, 'completed')).toMatchObject({ data: { petsDeleted: 2, observationsDeleted: 2 } });
    expect((await home.listed(['faces', 'people'])).map((person) => person.displayName)).toEqual(['Alice']);
  });

  it('streams a recluster dry run and leaves the pets alone', async () => {
    await seedPetsAndOnePerson(home.root);
    await home.configure({ pets_enabled: 'true' });
    const preview = await home.events(['pets', 'recluster', '--dry-run']);
    expect(preview.exitCode).toBe(0);
    expect(findEvent(preview.events, 'started')).toMatchObject({ command: 'pets_recluster', data: { dryRun: true } });
    expect(findEvent(preview.events, 'completed')).toMatchObject({ data: { dryRun: true, observations: 3, personsBefore: 3 } });
    expect((await home.listed(['pets', 'list'])).map((pet) => pet.personId)).toEqual(['pet-1', 'pet-2', 'pet-3']);
  });
});
