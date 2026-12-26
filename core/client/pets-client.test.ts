import { QueryClient } from '@tanstack/query-core';
import { describe, expect, it, vi } from 'vitest';

import { createApiClient } from './http.js';
import {
  facesPairsQuery,
  facesPeopleQuery,
  invalidatePetConsumers,
  petArtifactsQuery,
  petsPurgeMutation,
  petsStatusQuery,
  removePetArtifactsMutation,
} from './queries.js';

const recordingClient = (data: unknown = {}) => {
  const calls: Array<{ url: string; method: string | undefined; body: unknown }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { api: createApiClient({ baseUrl: '', fetchImpl }), calls };
};

describe('pet client calls', () => {
  it('reaches every pet route with parsed input', async () => {
    const { api, calls } = recordingClient();
    await api.petArtifactsStatus();
    await api.installPetArtifacts({});
    await api.removePetArtifacts({ force: true });
    await api.petsStatus();
    await api.petsIndex({ root: '/media' });
    await api.petsRecluster({ dryRun: true });
    await api.petsPurge({ force: true });
    expect(calls).toEqual([
      { url: '/api/models/pets', method: 'GET', body: null },
      { url: '/api/models/pets/install', method: 'POST', body: { force: false } },
      { url: '/api/models/pets', method: 'DELETE', body: { force: true } },
      { url: '/api/pets/status', method: 'GET', body: null },
      { url: '/api/pets/index', method: 'POST', body: { root: '/media' } },
      { url: '/api/pets/recluster', method: 'POST', body: { dryRun: true } },
      { url: '/api/pets/purge', method: 'POST', body: { force: true } },
    ]);
  });

  it('sends the kind on the shared people calls', async () => {
    const { api, calls } = recordingClient();
    await api.facesPeople({ kind: 'face' });
    await api.facesPeople({ kind: 'pet' });
    await api.facesPairs({ kind: 'pet', limit: 5 });
    await api.facesPairs();
    await api.facesPairsDecide({ personAId: 'pet-1', personBId: 'pet-2', decision: 'skip', kind: 'pet' });
    await api.facesPairsUndo({ kind: 'pet' });
    expect(calls.map(({ url }) => url)).toEqual([
      '/api/faces/people?kind=face',
      '/api/faces/people?kind=pet',
      '/api/faces/pairs?limit=5&kind=pet',
      '/api/faces/pairs?limit=200&kind=face',
      '/api/faces/pairs/decide',
      '/api/faces/pairs/undo',
    ]);
    expect(calls[4]?.body).toMatchObject({ kind: 'pet' });
    expect(calls[5]?.body).toEqual({ kind: 'pet' });
  });
});

describe('pet query keys', () => {
  const { api } = recordingClient();

  it('keeps one cache entry per kind', () => {
    expect(facesPeopleQuery(api, { kind: 'face' }).queryKey).toEqual(['faces', 'people', 'face']);
    expect(facesPeopleQuery(api, { kind: 'pet' }).queryKey).toEqual(['faces', 'people', 'pet']);
    expect(facesPairsQuery(api).queryKey).toEqual(['faces', 'pairs', 'face', 200]);
    expect(facesPairsQuery(api, { kind: 'pet' }).queryKey).toEqual(['faces', 'pairs', 'pet', 200]);
  });

  it('refreshes everything that shows a pet after pet data changes', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await invalidatePetConsumers(client);
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ['pets'],
      ['faces'],
      ['libraryCollection'],
      ['search'],
      ['library', 'facets'],
      ['libraryPreview'],
      ['photos'],
    ]);
  });

  it('refreshes after a purge, even one that failed half-way, and after the pack is removed', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const invalidated = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    const context = { client, meta: undefined };

    await petsPurgeMutation(api).onSettled?.(undefined, null, { force: true }, undefined, context);
    expect(invalidated()).toContainEqual(petsStatusQuery(api).queryKey.slice(0, 1));
    expect(invalidated()).toContainEqual(['faces']);

    invalidate.mockClear();
    await removePetArtifactsMutation(api).onSuccess?.({ removed: [] }, { force: true }, undefined, context);
    expect(invalidated()).toEqual([petArtifactsQuery(api).queryKey, ['pets'], ['doctor']]);
  });
});
