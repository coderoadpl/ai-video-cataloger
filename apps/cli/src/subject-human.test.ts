import { describe, expect, it } from 'vitest';

import {
  artifactsStatusHuman,
  facesIndexHuman,
  facesReclusterHuman,
  petArtifactsRemoveHuman,
  petsIndexHuman,
  petsListHuman,
  petsReclusterHuman,
  petsStatusHuman,
} from './subject-human.js';

const counts = {
  root: '/media', foldersMatched: 1, filesInScope: 2, filesScanned: 2, filesIndexed: 2, observationsAdded: 3,
  rejectedLowQuality: 1, filesFailed: 1, failures: [], aborted: false,
  photo: { inScope: 4, scanned: 4, indexed: 4, observationsAdded: 5, rejectedLowQuality: 1, failed: 0 },
};
const idle = {
  ...counts, filesScanned: 0, filesIndexed: 0, observationsAdded: 0, rejectedLowQuality: 0, filesFailed: 0,
  photo: { inScope: 4, scanned: 0, indexed: 0, observationsAdded: 0, rejectedLowQuality: 0, failed: 0 },
};
const recluster = {
  constraintsApplied: { mustLink: 1, cannotLink: 2 }, constraintConflicts: 3, constraintsStale: 4, nameConflicts: 5, dryRun: true,
  observations: 9, personsBefore: 4, personsAfter: 2, observationsReassigned: 6, observationsAssigned: 8, observationsUnassigned: 1,
  namesCarried: 1, namesDropped: ['Rex'], personsWithoutExemplar: 2, largestClusters: [{ personId: 'id-1', observations: 7 }], elapsedMs: 1,
};
const pet = (overrides: { personId: string; displayName: string | null; species?: 'dog' | 'cat'; fallbackIndex: number }) => ({
  kind: 'pet' as const, createdAt: '2026-01-01T00:00:00.000Z', centroid: [], exemplarCount: 2, observationCount: 2, videoCount: 0, photoCount: 2,
  fileCounts: { video: 0, photo: 2 }, exemplarCropPath: null, exemplarCropPaths: ['a.jpg'], ...overrides,
});
const petStatus = {
  enabled: true, artifactsInstalled: true, videosIndexed: 1, videosProcessed: 1, photosWithPets: 2, photosProcessed: 3,
  staleVideoFiles: 0, stalePhotoFiles: 0, petCount: 2, observationCount: 5,
};

describe('index and recluster summaries', () => {
  it('counts people for faces and pets for pets', () => {
    const line = 'Indexed 2 videos and 4 photos, added 8 observations, created 1 NOUN, rejected 2 low-quality detection(s), 1 file(s) failed';
    expect(facesIndexHuman({ ...counts, peopleCreated: 1 })).toBe(line.replace('NOUN', 'people'));
    expect(petsIndexHuman({ ...counts, petsCreated: 1 })).toBe(line.replace('NOUN', 'pets'));
  });

  it('says when there was nothing left to index', () => {
    const line = 'Nothing to index: 1 catalog folders, 2 analyzed videos and 4 proxied photos already indexed';
    expect(facesIndexHuman({ ...idle, peopleCreated: 0 })).toBe(line);
    expect(petsIndexHuman({ ...idle, petsCreated: 0 })).toBe(line);
    expect(petsIndexHuman({})).toBe('Pet indexing complete');
  });

  it('offers the exemplars repair only for people, because pets have no such command', () => {
    const line = 'Reclustered 9 observations: 4 → 2 NOUN (6 reassigned, 1 unassigned), 1 names carried, 1 names dropped, 5 name conflicts, '
      + '1 must-links, 2 cannot-links, 3 constraint conflicts, 4 stale constraints, largest clusters: id-1:7 — dry run, nothing written — 2 NOUN have no photo yet';
    expect(facesReclusterHuman(recluster)).toBe(`${line.replaceAll('NOUN', 'people')}, run \`faces exemplars\``);
    expect(petsReclusterHuman(recluster)).toBe(line.replaceAll('NOUN', 'pets'));
  });
});

describe('pet listings', () => {
  it('lists names or Pet N with the species', () => {
    expect(petsListHuman({ people: [
      pet({ personId: 'pet-a', displayName: 'Rex', species: 'dog', fallbackIndex: 0 }),
      pet({ personId: 'pet-b', displayName: null, species: 'cat', fallbackIndex: 1 }),
      pet({ personId: 'pet-c', displayName: null, fallbackIndex: 2 }),
    ] })).toBe([
      'pet-a Rex (dog) - 2 exemplars (1 crops)',
      'pet-b Pet 2 (cat) - 2 exemplars (1 crops)',
      'pet-c Pet 3 (unknown species) - 2 exemplars (1 crops)',
    ].join('\n'));
    expect(petsListHuman({ people: [] })).toBe('No pets indexed yet');
  });

  it('reports the status with stale files only when there are any', () => {
    expect(petsStatusHuman(petStatus)).toBe(
      'Pets: enabled, models ready\nPets found: 2\nObservations: 5\nFiles indexed: 1 videos, 2 photos with pets, 3 photos processed',
    );
    expect(petsStatusHuman({ ...petStatus, enabled: false, artifactsInstalled: false, staleVideoFiles: 1, stalePhotoFiles: 2 })).toBe(
      'Pets: disabled, models missing\nPets found: 2\nObservations: 5\nFiles indexed: 1 videos, 2 photos with pets, 3 photos processed'
        + '\nStale-version video files (need re-index): 1\nStale-version photo files (need re-index): 2',
    );
  });
});

describe('model packs', () => {
  it('titles the pack and prints reason and remedy', () => {
    expect(artifactsStatusHuman('Pet models', { ready: false, artifacts: [{
      artifactId: 'pet-detector/dfine-s-coco', filename: 'a.onnx', bytes: 1, sizeBytes: null, sha256: 'a', actualSha256: null,
      url: 'https://example.com/a.onnx', path: '/models/a.onnx', license: 'Apache-2.0', downloaded: false, valid: false,
      reason: 'Missing file.', remedy: 'Run: ai-video-cataloger models pets install --force',
    }] })).toBe('Pet models: not installed\n  pet-detector/dfine-s-coco (Apache-2.0)\n  Missing file.\n  Run: ai-video-cataloger models pets install --force');
  });

  it('names what was removed', () => {
    expect(petArtifactsRemoveHuman({ removed: ['pet-detector/dfine-s-coco', 'pet-embedder/dinov2-small'] }))
      .toBe('Removed pet models: pet-detector/dfine-s-coco, pet-embedder/dinov2-small');
    expect(petArtifactsRemoveHuman({ removed: [] })).toBe('Pet models were not installed');
  });
});
