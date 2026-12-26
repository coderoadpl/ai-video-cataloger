import { describe, expect, it } from 'vitest';

import { API_ROUTES, facePersonSchema, facesPeopleOutputSchema } from './routes.js';

const subject = (kind: 'face' | 'pet', dimension: number) => ({
  personId: `${kind}-1`,
  displayName: null,
  kind,
  createdAt: '2026-01-01T00:00:00.000Z',
  centroid: Array.from({ length: dimension }, () => 0),
  exemplarCount: 1,
  observationCount: 1,
  videoCount: 0,
  photoCount: 1,
  fileCounts: { video: 0, photo: 1 },
  fallbackIndex: 0,
  exemplarCropPath: null,
  exemplarCropPaths: [],
});

describe('pet model routes', () => {
  it('exposes status, install and removal next to the face models', () => {
    expect(API_ROUTES.petArtifactsStatus).toMatchObject({ method: 'GET', path: '/api/models/pets' });
    expect(API_ROUTES.petArtifactsInstall).toMatchObject({ method: 'POST', path: '/api/models/pets/install' });
    expect(API_ROUTES.petArtifactsRemove).toMatchObject({ method: 'DELETE', path: '/api/models/pets' });
    expect(API_ROUTES.petArtifactsInstall.input.parse({})).toEqual({ force: false });
    expect(API_ROUTES.petArtifactsRemove.input.parse({})).toEqual({ force: false });
    expect(API_ROUTES.petArtifactsRemove.output.parse({ removed: ['pet-detector/dfine-s-coco'] })).toEqual({ removed: ['pet-detector/dfine-s-coco'] });
    expect(API_ROUTES.petArtifactsRemove.output.safeParse({ removed: ['unknown'] }).success).toBe(false);
  });
});

describe('pet lifecycle routes', () => {
  it('exposes status, index, recluster and purge', () => {
    expect(API_ROUTES.petsStatus).toMatchObject({ method: 'GET', path: '/api/pets/status' });
    expect(API_ROUTES.petsIndex).toMatchObject({ method: 'POST', path: '/api/pets/index' });
    expect(API_ROUTES.petsRecluster).toMatchObject({ method: 'POST', path: '/api/pets/recluster' });
    expect(API_ROUTES.petsPurge).toMatchObject({ method: 'POST', path: '/api/pets/purge' });
    expect(API_ROUTES.petsIndex.input.parse({ root: '/media' })).toEqual({ root: '/media' });
    expect(API_ROUTES.petsRecluster.input.parse({})).toEqual({ dryRun: false });
    expect(API_ROUTES.petsPurge.input.parse({})).toEqual({ force: false });
  });

  it('round-trips a status and a purge result', () => {
    const status = {
      enabled: true, artifactsInstalled: true, videosIndexed: 1, videosProcessed: 5, photosWithPets: 2, photosProcessed: 3,
      staleVideoFiles: 0, stalePhotoFiles: 0, petCount: 1, observationCount: 4,
    };
    const purge = { petsDeleted: 1, observationsDeleted: 4, cropPathsDeleted: 4 };
    expect(API_ROUTES.petsStatus.output.parse(status)).toEqual(status);
    expect(API_ROUTES.petsPurge.output.parse(purge)).toEqual(purge);
  });
});

describe('kind on the shared people routes', () => {
  it('lists every kind by default and accepts only known kinds', () => {
    expect(API_ROUTES.facesPeople.input.parse({})).toEqual({ kind: 'all' });
    for (const kind of ['face', 'pet', 'all']) expect(API_ROUTES.facesPeople.input.parse({ kind })).toEqual({ kind });
    expect(API_ROUTES.facesPeople.input.safeParse({ kind: 'bird' }).success).toBe(false);
  });

  it('reviews people by default and never both kinds at once', () => {
    expect(API_ROUTES.facesPairs.input.parse({ kind: 'pet' })).toMatchObject({ kind: 'pet' });
    expect(API_ROUTES.facesPairs.input.parse({})).toMatchObject({ kind: 'face' });
    expect(API_ROUTES.facesPairsUndo.input.parse({})).toEqual({ kind: 'face' });
    expect(API_ROUTES.facesPairsDecide.input.parse({ personAId: 'a', personBId: 'b', decision: 'skip' })).toMatchObject({ kind: 'face' });
    for (const route of [API_ROUTES.facesPairs, API_ROUTES.facesPairsUndo]) {
      expect(route.input.safeParse({ kind: 'all' }).success).toBe(false);
    }
  });

  it('takes an optional kind on name, merge and forget and leaves it out when it was not sent', () => {
    const name = { personId: 'a', displayName: 'Rex' };
    const merge = { fromPersonId: 'a', toPersonId: 'b' };
    expect(API_ROUTES.facesName.input.parse({ ...name, kind: 'pet' })).toMatchObject({ kind: 'pet' });
    expect(API_ROUTES.facesMerge.input.parse({ ...merge, kind: 'face' })).toMatchObject({ kind: 'face' });
    expect(API_ROUTES.facesForget.input.parse({ personId: 'a', kind: 'pet' })).toMatchObject({ kind: 'pet' });
    expect(API_ROUTES.facesName.input.parse(name)).not.toHaveProperty('kind');
    expect(API_ROUTES.facesMerge.input.parse(merge)).not.toHaveProperty('kind');
    expect(API_ROUTES.facesForget.input.parse({ personId: 'a' })).not.toHaveProperty('kind');
    expect(API_ROUTES.facesForget.input.safeParse({ personId: 'a', kind: 'all' }).success).toBe(false);
  });

  it('ties the centroid length to the kind', () => {
    expect(facePersonSchema.safeParse(subject('face', 128)).success).toBe(true);
    expect(facePersonSchema.safeParse(subject('pet', 384)).success).toBe(true);
    expect(facePersonSchema.safeParse(subject('face', 384)).success).toBe(false);
    expect(facePersonSchema.safeParse(subject('pet', 128)).success).toBe(false);
  });

  it('carries a species for pets only', () => {
    const people = [{ ...subject('face', 128), species: 'dog' }, { ...subject('pet', 384), species: 'cat' }];
    const parsed = facesPeopleOutputSchema.parse({ people }).people;
    expect(parsed[0]).not.toHaveProperty('species');
    expect(parsed[1]).toMatchObject({ kind: 'pet', species: 'cat' });
  });
});

describe('skipPets on the processing inputs', () => {
  it('keeps the flag and leaves it out when it was not sent', () => {
    expect(API_ROUTES.processDrive.input.parse({ root: '/drive', skipPets: true })).toMatchObject({ skipPets: true });
    expect(API_ROUTES.processDrive.input.parse({ root: '/drive' })).not.toHaveProperty('skipPets');
    expect(API_ROUTES.photosProcess.input.parse({ skipPets: true })).toMatchObject({ skipPets: true });
    expect(API_ROUTES.photosProcess.input.parse({})).not.toHaveProperty('skipPets');
  });
});
