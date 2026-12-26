import { ThemeProvider } from '@mui/material/styles';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { z } from 'zod';

import type { facesPairsOutputSchema, facesPeopleOutputSchema, petsStatusOutputSchema } from '@core/contract/index.js';

import { configResponse } from '../../test/config-response.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { createAppTheme } from '../../theme.js';
import { PeopleView, type PeopleViewProps } from './PeopleView.js';

type Person = z.output<typeof facesPeopleOutputSchema>['people'][number];
type PetsStatus = z.output<typeof petsStatusOutputSchema>;
type Pair = z.output<typeof facesPairsOutputSchema>['candidates'][number];

const theme = createAppTheme('light');
const FOLDER = '/videos';
const TIME = '2026-01-01T00:00:00.000Z';

const FACE_CENTROID = Array.from({ length: 128 }, () => 0);
const PET_CENTROID = Array.from({ length: 384 }, () => 0);

const shared = {
  displayName: null,
  createdAt: TIME,
  exemplarCount: 1,
  fallbackIndex: 0,
  observationCount: 12,
  videoCount: 9,
  photoCount: 3,
  fileCounts: { video: 2, photo: 1 },
  exemplarCropPath: null,
  exemplarCropPaths: [],
};

const DOG: Person = { ...shared, kind: 'pet', centroid: PET_CENTROID, species: 'dog', personId: 'pet-dog', displayName: 'Rex' };
const CAT: Person = { ...shared, kind: 'pet', centroid: PET_CENTROID, species: 'cat', personId: 'pet-cat', fallbackIndex: 1, observationCount: 4, fileCounts: { video: 0, photo: 4 } };
const LILY: Person = { ...CAT, personId: 'pet-lily', displayName: 'Lily' };
const ADA: Person = { ...shared, kind: 'face', centroid: FACE_CENTROID, personId: 'face-ada', displayName: 'Ada' };

const pairOf = (a: Person, b: Person): Pair => {
  const side = (person: Person): Pair['a'] => ({
    personId: person.personId,
    displayName: person.displayName,
    fallbackIndex: person.fallbackIndex,
    observationCount: person.observationCount,
    fileCounts: person.fileCounts,
    cropPaths: [],
  });
  return {
    a: side(a),
    b: side(b),
    similarity: 0.5,
    centroidSimilarity: 0.5,
    bestObservationSimilarity: 0.5,
    expectedValue: 0.5,
    aboveClusterCut: false,
    survivorIfSame: a.personId,
  };
};

interface World {
  facesEnabled: boolean;
  petsEnabled: boolean;
  packReady: boolean;
  people: Person[];
  pets: Person[];
  status: Partial<PetsStatus>;
  pairs: Pair[];
  jobs: Array<{ kind: string; current: number; total: number }>;
  calls: Array<{ path: string; body: unknown }>;
}

const stubWorld = (input: Partial<World> = {}): World => {
  const world: World = {
    facesEnabled: true,
    petsEnabled: true,
    packReady: true,
    people: [ADA],
    pets: [DOG, CAT],
    status: {},
    pairs: [],
    jobs: [],
    calls: [],
    ...input,
  };
  const ok = (data: unknown) => HttpResponse.json({ ok: true, data });
  const record = async (request: Request): Promise<void> => {
    world.calls.push({ path: new URL(request.url).pathname, body: await request.json() });
  };
  const accept = (jobId: string) => async ({ request }: { request: Request }) => {
    await record(request);
    return ok({ jobId });
  };
  const kindOf = (request: Request): string | null => new URL(request.url).searchParams.get('kind');
  const job = (jobId: string, kind: string, status: string, progress: unknown) => ({
    jobId, kind, status, progress, progressEvents: [], error: null, createdAt: TIME, updatedAt: TIME,
  });
  server.use(
    http.get('/api/config', () => {
      const response = configResponse('en');
      const flags = { faces_enabled: String(world.facesEnabled), pets_enabled: String(world.petsEnabled) };
      return ok({ ...response.data, effective: { ...response.data.effective, ...flags } });
    }),
    http.get('/api/models/faces', () => ok({ artifacts: [], ready: true })),
    http.get('/api/models/pets', () => ok({ artifacts: [], ready: world.packReady })),
    http.get('/api/faces/status', () => ok({
      enabled: true,
      artifactsReady: true,
      people: world.people.length,
      observations: 12,
      assignedObservations: 12,
      unassignedObservations: 0,
      filesIndexed: 1,
      videosIndexed: 1,
      photosWithFaces: 0,
      photosProcessed: 0,
      staleVersionFiles: 0,
      stalePhotoFiles: 0,
    })),
    http.get('/api/pets/status', () => ok({
      enabled: world.petsEnabled,
      artifactsInstalled: world.packReady,
      videosIndexed: 1,
      videosProcessed: 1,
      photosWithPets: 1,
      photosProcessed: 1,
      staleVideoFiles: 0,
      stalePhotoFiles: 0,
      petCount: world.pets.length,
      observationCount: world.pets.reduce((total, pet) => total + pet.observationCount, 0),
      ...world.status,
    })),
    http.get('/api/faces/people', ({ request }) => ok({ people: kindOf(request) === 'pet' ? world.pets : world.people })),
    http.get('/api/faces/pairs', ({ request }) => {
      const candidates = kindOf(request) === 'pet' ? world.pairs : [];
      return ok({ scope: 'standard', askLow: 0.2, clusterCut: 0.6, candidates, pending: candidates.length, truncated: false });
    }),
    http.post('/api/faces/pairs/decide', async ({ request }) => {
      await record(request);
      world.pairs = world.pairs.slice(1);
      return ok({ personAId: 'pet-cat', personBId: 'pet-dog', decision: 'skip', merge: null, survivingPersonId: null, pending: world.pairs.length });
    }),
    http.post('/api/faces/pairs/undo', async ({ request }) => {
      await record(request);
      return ok({ undone: true, reason: null, personAId: 'pet-cat', personBId: 'pet-dog', pending: world.pairs.length });
    }),
    http.post('/api/faces/name', async ({ request }) => {
      await record(request);
      return ok({ personId: 'pet-cat', displayName: 'Mia', affectedFingerprints: [] });
    }),
    http.post('/api/faces/merge', async ({ request }) => {
      await record(request);
      return ok({ fromPersonId: 'pet-cat', toPersonId: 'pet-dog', movedObservations: 4, decisionsInvalidated: 0, affectedFingerprints: [] });
    }),
    http.post('/api/faces/forget', async ({ request }) => {
      await record(request);
      return ok({ personId: 'pet-cat', deleted: true, cropPathsDeleted: 0, affectedFingerprints: [] });
    }),
    http.post('/api/pets/index', accept('job-pets_index')),
    http.post('/api/pets/recluster', accept('job-pets_recluster')),
    http.get('/api/jobs/status', ({ request }) => {
      const jobId = new URL(request.url).searchParams.get('jobId') ?? '';
      return ok(job(jobId, jobId.replace('job-', ''), 'completed', null));
    }),
    http.get('/api/jobs', () => ok({
      jobs: world.jobs.map(({ kind, current, total }) => job(`running-${kind}`, kind, 'running', { step: 'pets_detecting', message: '', current, total })),
    })),
  );
  return world;
};

const renderView = (props: Partial<PeopleViewProps> = {}) => {
  const handlers = { onOpenSettings: vi.fn(), onOpenInCollection: vi.fn(), addLine: vi.fn() };
  const view = renderWithProviders(
    <ThemeProvider theme={theme}>
      <PeopleView active folder={FOLDER} intervalMs={5} {...handlers} {...props} />
    </ThemeProvider>,
  );
  return { ...view, ...handlers };
};

const openPets = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: /^Pets/ }));
  await screen.findAllByTestId('people-card');
};

const headerTitle = (): string | null => within(screen.getByTestId('people-header')).getByRole('heading', { level: 1 }).textContent;

const cardOf = (personId: string): HTMLElement => {
  const card = screen.getAllByTestId('people-card').find((entry) => entry.dataset['personId'] === personId);
  if (card === undefined) throw new Error(`no card for ${personId}`);
  return card;
};

const tick = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  (await screen.findByRole('checkbox', { name })).focus();
  await user.keyboard(' ');
};

const openMenu = async (user: ReturnType<typeof userEvent.setup>, personId: string) => {
  await user.click(within(cardOf(personId)).getByRole('button', { name: /^More actions/ }));
};

beforeEach(() => window.localStorage.clear());

describe('switching between people and pets', () => {
  it('keeps the people page as it was while pets are off and none is stored', async () => {
    stubWorld({ petsEnabled: false, pets: [] });
    renderView();
    expect(await screen.findByText('Ada')).toBeDefined();
    await waitFor(() => expect(headerTitle()).toBe('People'));
    expect(screen.queryByTestId('people-kind-switch')).toBeNull();
    expect(screen.queryByTestId('people-index-pets')).toBeNull();
    expect(screen.getByTestId('people-danger-area')).toBeDefined();
  });

  it('shows both kinds with their counts and switches with the keyboard', async () => {
    stubWorld();
    const user = userEvent.setup();
    renderView();
    const group = await screen.findByRole('group', { name: 'People or pets' });
    await waitFor(() => expect(within(group).getByRole('button', { name: 'Pets (2)' })).toBeDefined());
    const people = await within(group).findByRole('button', { name: 'People (1)' });
    expect(people.getAttribute('aria-pressed')).toBe('true');
    expect(await screen.findByText('Ada')).toBeDefined();
    within(group).getByRole('button', { name: 'Pets (2)' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Rex')).toBeDefined();
    expect(screen.queryByText('Ada')).toBeNull();
    expect(headerTitle()).toBe('Pets');
  });

  it('is offered for stored pets even with the pet switch off', async () => {
    stubWorld({ petsEnabled: false });
    renderView();
    expect(await screen.findByTestId('people-kind-switch')).toBeDefined();
  });

  it('remembers the chosen side after leaving and re-entering', async () => {
    stubWorld();
    const user = userEvent.setup();
    const first = renderView();
    await openPets(user);
    first.unmount();
    renderView();
    expect(await screen.findByText('Rex')).toBeDefined();
    expect(screen.queryByText('Ada')).toBeNull();
  });

  it('opens on pets when faces are off, with the disabled state behind the people side', async () => {
    stubWorld({ facesEnabled: false });
    const user = userEvent.setup();
    renderView();
    expect(await screen.findByText('Rex')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'People' }));
    expect(await screen.findByTestId('people-disabled-state')).toBeDefined();
  });

  it('clears the selection when the kind changes', async () => {
    stubWorld();
    const user = userEvent.setup();
    renderView();
    await openPets(user);
    await tick(user, /Rex/);
    expect(screen.getByTestId('people-selection-bar')).toBeDefined();
    await user.click(screen.getByRole('button', { name: /^People/ }));
    await screen.findByText('Ada');
    expect(screen.queryByTestId('people-selection-bar')).toBeNull();
    await openPets(user);
    expect(screen.queryByTestId('people-selection-bar')).toBeNull();
  });
});

describe('pet cards', () => {
  it('show the name or the pet number, the species and the file counts', async () => {
    stubWorld();
    const user = userEvent.setup();
    renderView();
    await openPets(user);
    expect(within(cardOf('pet-dog')).getByText('Rex')).toBeDefined();
    expect(within(cardOf('pet-dog')).getByText('Dog')).toBeDefined();
    expect(within(cardOf('pet-cat')).getByText('Pet 2')).toBeDefined();
    expect(within(cardOf('pet-cat')).getByText('Cat')).toBeDefined();
    expect(within(cardOf('pet-dog')).getByTestId('people-card-body').textContent).toContain('2 videos');
    expect(screen.getByTestId('people-groups-hint')).toBeDefined();
  });

  it('open the Collection filtered by the pet', async () => {
    stubWorld();
    const user = userEvent.setup();
    const { onOpenInCollection } = renderView();
    await openPets(user);
    await user.click(within(cardOf('pet-cat')).getByTestId('people-card-body'));
    expect(onOpenInCollection).toHaveBeenCalledWith('pet-cat', 'Pet 2', 'all', 'pet');
  });

  it('rename, merge and delete within the pet kind', async () => {
    const world = stubWorld();
    const user = userEvent.setup();
    renderView();
    await openPets(user);
    await openMenu(user, 'pet-cat');
    await user.click(await screen.findByTestId('people-rename'));
    const input = await screen.findByRole('textbox', { name: 'Name' });
    await user.clear(input);
    await user.type(input, 'Mia{Enter}');
    await waitFor(() => expect(world.calls).toContainEqual({ path: '/api/faces/name', body: { personId: 'pet-cat', displayName: 'Mia', kind: 'pet' } }));

    await tick(user, /Rex/);
    await tick(user, /Pet 2/);
    await waitFor(() => expect(screen.getByTestId('people-merge-selected').hasAttribute('disabled')).toBe(false));
    await user.click(screen.getByTestId('people-merge-selected'));
    const mergeDialog = await screen.findByRole('dialog', { name: 'Merge pets' });
    expect(mergeDialog.textContent).not.toMatch(/person|people|face/i);
    await user.click(within(mergeDialog).getByTestId('people-merge-confirm'));
    await waitFor(() => expect(world.calls).toContainEqual({ path: '/api/faces/merge', body: { fromPersonId: 'pet-cat', toPersonId: 'pet-dog', kind: 'pet' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await openMenu(user, 'pet-cat');
    await user.click(await screen.findByTestId('people-forget'));
    const forgetDialog = await screen.findByRole('dialog', { name: 'Delete pet' });
    await user.click(within(forgetDialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(world.calls).toContainEqual({ path: '/api/faces/forget', body: { personId: 'pet-cat', force: true, kind: 'pet' } }));
  });
});

describe('indexing and regrouping pets', () => {
  it('indexes the open folder and refreshes the grid when the job ends', async () => {
    const world = stubWorld({ pets: [], status: { videosProcessed: 0, photosProcessed: 0 } });
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('button', { name: /^Pets/ }));
    expect((await screen.findByTestId('people-empty-state')).textContent).toContain('Pets are not indexed yet');
    world.pets = [DOG];
    await user.click(screen.getByRole('button', { name: 'Index pets' }));
    expect(await screen.findByText('Rex')).toBeDefined();
    expect(world.calls).toEqual([{ path: '/api/pets/index', body: { root: FOLDER } }]);
  });

  it('shows how far a running job is and blocks a second one', async () => {
    stubWorld({ jobs: [{ kind: 'pets_index', current: 3, total: 12 }] });
    const user = userEvent.setup();
    renderView();
    await openPets(user);
    const notice = await screen.findByTestId('people-active-job');
    expect(notice.textContent).toContain('3 of 12');
    expect(within(notice).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
    expect(screen.getByRole('button', { name: 'Index pets' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Regroup' }).hasAttribute('disabled')).toBe(true);
  });

  it.each([
    ['nothing was indexed before', 0],
    ['earlier runs found no pets', 4],
  ])('says pets are being looked for while a job runs and %s', async (_name, photosProcessed) => {
    stubWorld({
      pets: [],
      status: { videosProcessed: 0, photosProcessed },
      jobs: [{ kind: 'pets_index', current: 1, total: 12 }],
    });
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('button', { name: /^Pets/ }));
    expect((await screen.findByTestId('people-indexing-state')).textContent).toContain('Looking for dogs and cats');
    expect(screen.queryByTestId('people-empty-state')).toBeNull();
    expect(screen.queryByTestId('people-nothing-found-state')).toBeNull();
  });

  it('asks before regrouping once a pet has a name', async () => {
    const world = stubWorld();
    const user = userEvent.setup();
    renderView();
    await openPets(user);
    await user.click(screen.getByRole('button', { name: 'Regroup' }));
    const dialog = await screen.findByRole('dialog', { name: 'Regroup all pets?' });
    expect(world.calls).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Regroup' }));
    await waitFor(() => expect(world.calls).toEqual([{ path: '/api/pets/recluster', body: { dryRun: false } }]));
  });

  it('regroups at once while no pet has a name', async () => {
    const world = stubWorld({ pets: [CAT] });
    const user = userEvent.setup();
    renderView();
    await openPets(user);
    await user.click(screen.getByRole('button', { name: 'Regroup' }));
    await waitFor(() => expect(world.calls).toEqual([{ path: '/api/pets/recluster', body: { dryRun: false } }]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before regrouping when a hidden pet could lose its name', async () => {
    const world = stubWorld({ pets: [CAT], status: { petCount: 2 } });
    const user = userEvent.setup();
    renderView();
    await openPets(user);
    await user.click(screen.getByRole('button', { name: 'Regroup' }));
    expect(await screen.findByRole('dialog', { name: 'Regroup all pets?' })).toBeDefined();
    expect(world.calls).toEqual([]);
  });

  it.each([
    ['the switch is off', { petsEnabled: false }, 'people-off-banner', 'Turn on pet recognition in Settings'],
    ['the pack is missing', { packReady: false }, 'people-models-banner', 'Install the pet recognition models in Settings'],
  ] as const)('explains why both are disabled when %s and links to Settings', async (_label, world, banner, reason) => {
    stubWorld(world);
    const user = userEvent.setup();
    const { onOpenSettings } = renderView();
    await openPets(user);
    const notice = await screen.findByTestId(banner);
    for (const name of ['Index pets', 'Regroup']) {
      const button = screen.getByRole('button', { name });
      expect(button.hasAttribute('disabled')).toBe(true);
      expect(button.getAttribute('title')).toBe(reason);
    }
    await user.click(within(notice).getByRole('button', { name: 'Open Settings' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('points at Settings when nothing is stored and the pack is missing', async () => {
    stubWorld({ pets: [], packReady: false, status: { videosProcessed: 0, photosProcessed: 0 } });
    const user = userEvent.setup();
    const { onOpenSettings } = renderView();
    await user.click(await screen.findByRole('button', { name: /^Pets/ }));
    const empty = await screen.findByTestId('people-no-models-state');
    expect(within(empty).queryByTestId('people-install-models')).toBeNull();
    await user.click(within(empty).getByRole('button', { name: 'Open Settings' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('says so when indexing ran and found no pets', async () => {
    stubWorld({ pets: [] });
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole('button', { name: /^Pets/ }));
    expect((await screen.findByTestId('people-nothing-found-state')).textContent).toContain('No pets found');
  });
});

describe('pet pair review', () => {
  it('asks about the pet and answers and undoes with the keys for the pet kind', async () => {
    const world = stubWorld({ pairs: [pairOf(DOG, CAT), pairOf(CAT, LILY)] });
    const user = userEvent.setup();
    renderView();
    await openPets(user);
    await user.click(await screen.findByRole('button', { name: 'Review similar pets (2)' }));
    expect(await screen.findByRole('heading', { name: 'Same pet?' })).toBeDefined();
    expect(screen.getByTestId('people-pair-review-person-b').textContent).toContain('Pet 2');
    expect(screen.queryByTestId('people-kind-switch')).toBeNull();
    await user.keyboard('1');
    const dialog = await screen.findByRole('dialog', { name: 'Merge these two pets' });
    expect(dialog.textContent).not.toMatch(/person|people|face/i);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.keyboard('3');
    await waitFor(() => expect(world.calls).toEqual([
      { path: '/api/faces/pairs/decide', body: { personAId: 'pet-dog', personBId: 'pet-cat', decision: 'skip', kind: 'pet' } },
    ]));
    await waitFor(() => expect(screen.getByTestId('people-pair-review-undo').hasAttribute('disabled')).toBe(false));
    await user.keyboard('{Backspace}');
    await waitFor(() => expect(world.calls.at(-1)).toEqual({ path: '/api/faces/pairs/undo', body: { kind: 'pet' } }));
  });
});
