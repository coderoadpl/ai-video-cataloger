import { useState, type ReactElement } from 'react';
import { ThemeProvider } from '@mui/material/styles';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import type { z } from 'zod';

import type { faceArtifactEntrySchema, jobOutputSchema } from '@core/contract/index.js';

import { SavedSnackbar } from '../../components/ui/SavedSnackbar.js';
import { SavedToastProvider } from '../../components/ui/SavedToastProvider.js';
import { en, pl } from '../../i18n/dictionary.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { createAppTheme } from '../../theme.js';
import { ModelPack } from './ModelPack.js';
import { modelPackPercentage, modelPackSizeMib, modelPackState } from './models-model.js';

type Artifact = z.output<typeof faceArtifactEntrySchema>;
type Job = z.output<typeof jobOutputSchema>;

const theme = createAppTheme('light');
const renderThemed = (ui: ReactElement) =>
  renderWithProviders(<ThemeProvider theme={theme}><SavedToastProvider>{ui}<SavedSnackbar /></SavedToastProvider></ThemeProvider>);

const artifact = (id: Artifact['artifactId'], bytes: number, disk: 'valid' | 'broken' | 'absent'): Artifact => ({
  artifactId: id,
  filename: 'model.onnx',
  bytes,
  sha256: 'a'.repeat(64),
  url: 'https://example.invalid/model.onnx',
  license: 'Apache-2.0',
  path: '/models/model.onnx',
  downloaded: disk === 'valid',
  valid: disk === 'valid',
  sizeBytes: disk === 'absent' ? null : bytes,
  actualSha256: null,
  reason: null,
  remedy: null,
});

const petPack = (detector: 'valid' | 'broken' | 'absent', embedder: 'valid' | 'broken' | 'absent') => {
  const artifacts = [
    artifact('pet-detector/dfine-s-coco', 41_535_197, detector),
    artifact('pet-embedder/dinov2-small', 88_532_934, embedder),
  ];
  return { artifacts, ready: artifacts.every((entry) => entry.valid) };
};

const petJob = (overrides: Partial<Job>): Job => ({
  jobId: 'pets-1',
  kind: 'pet_artifact_download',
  status: 'running',
  progress: { step: 'downloading', percentage: 50, current: 1, total: 2 },
  progressEvents: [],
  error: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

interface PetServer {
  pack: ReturnType<typeof petPack>;
  jobs: Job[];
}

const servePets = (state: PetServer): void => {
  server.use(
    http.get('/api/models/pets', () => HttpResponse.json({ ok: true, data: state.pack })),
    http.get('/api/jobs', () => HttpResponse.json({ ok: true, data: { jobs: state.jobs } })),
  );
};

const petTitle = en.models.pack.titles.pet;
const installName = en.models.pack.actionName(en.models.pack.install, petTitle);
const removeName = en.models.pack.actionName(en.models.pack.remove, petTitle);

describe('model pack model', () => {
  it('tells installed, missing and damaged packs apart', () => {
    expect(modelPackState(petPack('valid', 'valid'))).toBe('installed');
    expect(modelPackState(petPack('absent', 'absent'))).toBe('missing');
    expect(modelPackState(petPack('broken', 'valid'))).toBe('damaged');
    expect(modelPackState(petPack('valid', 'absent'))).toBe('damaged');
  });

  it('sizes the pack from its manifest', () => {
    expect(modelPackSizeMib(petPack('absent', 'absent').artifacts)).toBe(124);
  });

  it('weighs the progress of each file by its size, so the bar never runs backwards', () => {
    const { artifacts } = petPack('absent', 'absent');
    const at = (current: number, percentage: number) =>
      modelPackPercentage({ step: 'downloading', percentage, current, total: 2 }, artifacts);
    expect([at(1, 0), at(1, 50), at(1, 100), at(2, 0), at(2, 50), at(2, 100)]).toEqual([0, 16, 32, 32, 66, 100]);
    expect(modelPackPercentage(null, artifacts)).toBe(0);
    expect(modelPackPercentage({ step: 'downloading', percentage: 100 }, artifacts)).toBe(100);
  });
});

describe('pet model pack', () => {
  it('shows a missing pack with its size and licence, and offers no removal', async () => {
    servePets({ pack: petPack('absent', 'absent'), jobs: [] });
    renderThemed(<ModelPack kind="pet" addLine={vi.fn()} />);

    const row = await screen.findByTestId('model-pack-pet');
    expect(row.textContent).toContain(en.models.pack.states.missing);
    expect(row.textContent).toContain(en.models.pack.size(124));
    expect(row.textContent).toContain('Apache-2.0');
    expect(screen.getByRole('button', { name: installName })).toBeDefined();
    expect(screen.queryByRole('button', { name: removeName })).toBeNull();
  });

  it('stays out of the way while the pack is missing and nobody asked for it', async () => {
    servePets({ pack: petPack('absent', 'absent'), jobs: [] });
    const Host = () => {
      const [wanted, setWanted] = useState(false);
      return (
        <>
          <button onClick={() => setWanted(true)}>Want pets</button>
          <ModelPack kind="pet" addLine={vi.fn()} quietWhenMissing={!wanted} />
        </>
      );
    };
    const { queryClient } = renderThemed(<Host />);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByTestId('model-pack-pet')).toBeNull();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Want pets' }));
    expect(await screen.findByRole('button', { name: installName })).toBeDefined();
  });

  it('offers both a reinstall and a removal for a damaged pack', async () => {
    servePets({ pack: petPack('broken', 'valid'), jobs: [] });
    renderThemed(<ModelPack kind="pet" addLine={vi.fn()} />);

    expect((await screen.findByTestId('model-pack-pet')).textContent).toContain(en.models.pack.states.damaged);
    expect(screen.getByRole('button', { name: en.models.pack.actionName(en.models.pack.reinstall, petTitle) })).toBeDefined();
    expect(screen.getByRole('button', { name: removeName })).toBeDefined();
  });

  it('installs from the keyboard, shows the progress and ends installed', async () => {
    const state: PetServer = { pack: petPack('absent', 'absent'), jobs: [] };
    servePets(state);
    server.use(
      http.post('/api/models/pets/install', () => {
        state.jobs = [petJob({})];
        return HttpResponse.json({ ok: true, data: { jobId: 'pets-1' } });
      }),
    );
    const addLine = vi.fn();
    const user = userEvent.setup();
    renderThemed(<ModelPack kind="pet" addLine={addLine} intervalMs={5} />);

    await screen.findByRole('button', { name: installName });
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: installName }));
    await user.keyboard('{Enter}');

    const progress = await screen.findByRole('progressbar', { name: en.models.pack.downloading(petTitle) });
    await waitFor(() => expect(progress.getAttribute('aria-valuenow')).toBe('16'));
    expect(screen.queryByRole('button', { name: installName })).toBeNull();

    state.pack = petPack('valid', 'valid');
    state.jobs = [petJob({ status: 'completed', progress: { step: 'downloading', percentage: 100 } })];

    expect(await screen.findByRole('button', { name: removeName })).toBeDefined();
    expect(screen.getByTestId('model-pack-pet').textContent).toContain(en.models.pack.states.installed);
    expect(addLine).toHaveBeenCalledWith(en.models.pack.installed(petTitle), 'success');
    expect(addLine.mock.calls.filter((call) => call[1] === 'success')).toHaveLength(1);
  });

  it('picks up a download that was already running when the view opened', async () => {
    servePets({ pack: petPack('absent', 'absent'), jobs: [petJob({ progress: { step: 'downloading', percentage: 50, current: 2, total: 2 } })] });
    renderThemed(<ModelPack kind="pet" addLine={vi.fn()} intervalMs={5} />);

    const progress = await screen.findByRole('progressbar', { name: en.models.pack.downloading(petTitle) });
    expect(progress.getAttribute('aria-valuenow')).toBe('66');
  });

  it('reports a failed download and lets the user try again', async () => {
    const state: PetServer = { pack: petPack('absent', 'absent'), jobs: [] };
    servePets(state);
    server.use(
      http.post('/api/models/pets/install', () => {
        state.jobs = [petJob({ status: 'failed', progress: null, error: { code: 'download_error', message: 'HTTP error: 503' } })];
        return HttpResponse.json({ ok: true, data: { jobId: 'pets-1' } });
      }),
    );
    const user = userEvent.setup();
    renderThemed(<ModelPack kind="pet" addLine={vi.fn()} intervalMs={5} />);

    await user.click(await screen.findByRole('button', { name: installName }));

    expect((await screen.findByTestId('model-pack-pet-error')).textContent).toBe(en.models.pack.installFailed('HTTP error: 503'));
    expect(await screen.findByRole('button', { name: installName })).toBeDefined();
  });

  it('removes only after the confirmation, and says what happens to found pets', async () => {
    const state: PetServer = { pack: petPack('valid', 'valid'), jobs: [] };
    servePets(state);
    const removals: string[] = [];
    server.use(
      http.delete('/api/models/pets', ({ request }) => {
        removals.push(new URL(request.url).search);
        state.pack = petPack('absent', 'absent');
        return HttpResponse.json({ ok: true, data: { removed: ['pet-detector/dfine-s-coco', 'pet-embedder/dinov2-small'] } });
      }),
    );
    const user = userEvent.setup();
    renderThemed(<ModelPack kind="pet" addLine={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: removeName }));
    expect((await screen.findByRole('dialog')).textContent).toContain(en.models.pack.removePetsBody(124));
    await user.click(screen.getByTestId('model-pack-pet-remove-confirm-cancel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(removals).toEqual([]);

    await user.click(screen.getByRole('button', { name: removeName }));
    await user.click(await screen.findByTestId('model-pack-pet-remove-confirm'));

    expect(await screen.findByRole('button', { name: installName })).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(removals).toHaveLength(1);
  });

  it('explains a removal refused because the models are in use, without the raw server text', async () => {
    servePets({ pack: petPack('valid', 'valid'), jobs: [] });
    server.use(
      http.delete('/api/models/pets', () => HttpResponse.json(
        { ok: false, error: { code: 'conflict', message: 'The pet models may be in use. Locked by pid 1.' } },
        { status: 409 },
      )),
    );
    const user = userEvent.setup();
    renderThemed(<ModelPack kind="pet" addLine={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: removeName }));
    await user.click(await screen.findByTestId('model-pack-pet-remove-confirm'));

    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toBe(en.models.pack.inUse);
  });

  it('keeps the Polish copy short and in sentence case', () => {
    expect(pl.models.pack.titles.pet).toBe('Modele rozpoznawania zwierząt');
    expect(pl.models.pack.remove).toBe('Usuń modele');
    expect(pl.models.pack.size(124)).toBe('ok. 124 MiB');
  });
});

describe('face model pack', () => {
  it('shares the row and has no removal, because faces have no removal route', async () => {
    server.use(
      http.get('/api/models/faces', () => HttpResponse.json({
        ok: true,
        data: { artifacts: [artifact('face-detector/yunet-2023mar', 38_928_942, 'valid')], ready: true },
      })),
      http.get('/api/jobs', () => HttpResponse.json({ ok: true, data: { jobs: [petJob({})] } })),
    );
    renderThemed(<ModelPack kind="face" addLine={vi.fn()} />);

    const row = await screen.findByTestId('model-pack-face');
    expect(row.textContent).toContain(en.models.pack.titles.face);
    expect(row.textContent).toContain(en.models.pack.states.installed);
    expect(within(row).queryByRole('button')).toBeNull();
    expect(within(row).queryByRole('progressbar')).toBeNull();
  });
});
