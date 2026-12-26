import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPetCliHome, seedPetsAndOnePerson } from '../helpers/pet-cli.js';
import { cleanupTestDir } from '../setup.js';

let home: Awaited<ReturnType<typeof createPetCliHome>>;

beforeEach(async () => {
  home = await createPetCliHome();
});
afterEach(() => cleanupTestDir(home.root));

describe('the kind of a pets or faces target', () => {
  beforeEach(async () => {
    await seedPetsAndOnePerson(home.root);
    await home.configure({ faces_enabled: 'true', pets_enabled: 'true' });
  });
  afterEach(async () => {
    const [pets, people] = await Promise.all([home.listed(['pets', 'list']), home.listed(['faces', 'people'])]);
    expect(pets.map((pet) => pet.displayName)).toEqual([null, null, null]);
    expect(people.map((person) => person.displayName)).toEqual(['Alice']);
  });

  it('refuses a person id in pets commands', async () => {
    await home.expectRefusal(['pets', 'name', 'person-1', 'Rex'], 'validation');
    await home.expectRefusal(['pets', 'merge', 'person-1', 'pet-1'], 'validation');
    await home.expectRefusal(['pets', 'forget', 'person-1', '--force'], 'validation');
    await home.expectRefusal(['pets', 'name', 'missing', 'Rex'], 'not_found');
  });

  it('refuses a pet id in faces commands', async () => {
    await home.expectRefusal(['faces', 'name', 'pet-1', 'Alice'], 'validation');
    await home.expectRefusal(['faces', 'merge', 'pet-3', 'pet-1'], 'validation');
    await home.expectRefusal(['faces', 'forget', 'pet-1', '--force'], 'validation');
  });
});
