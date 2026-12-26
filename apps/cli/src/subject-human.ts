import type { z } from 'zod';

import type { ApiClient } from '@core/client/index.js';
import { facesIndexOutputSchema, facesReclusterOutputSchema, petsIndexOutputSchema } from '@core/contract/index.js';
import type { AppError, Result } from '@core/domain/index.js';

type OutputOf<K extends keyof ApiClient> = ApiClient[K] extends (...args: never[]) => Promise<Result<infer T, AppError>> ? T : never;
type SubjectNoun = 'people' | 'pets';

export const artifactsStatusHuman = (title: string, data: OutputOf<'faceArtifactsStatus'>): string => {
  const lines = [`${title}: ${data.ready ? 'ready' : 'not installed'}`];
  for (const artifact of data.artifacts) {
    lines.push(`${artifact.downloaded ? '*' : ' '} ${artifact.artifactId} (${artifact.license})`);
    if (artifact.reason !== null) lines.push(`  ${artifact.reason}`);
    if (artifact.remedy !== null) lines.push(`  ${artifact.remedy}`);
  }
  return lines.join('\n');
};

export const petArtifactsRemoveHuman = (data: OutputOf<'removePetArtifacts'>): string =>
  data.removed.length === 0 ? 'Pet models were not installed' : `Removed pet models: ${data.removed.join(', ')}`;

export const facesPeopleHuman = (data: OutputOf<'facesPeople'>): string => {
  if (data.people.length === 0) return 'No people indexed yet';
  return data.people
    .map((person) => `${person.personId} ${person.displayName ?? '(unnamed)'} - ${person.exemplarCount} exemplars (${person.exemplarCropPaths.length} crops)`)
    .join('\n');
};

export const petsListHuman = (data: OutputOf<'facesPeople'>): string => {
  if (data.people.length === 0) return 'No pets indexed yet';
  return data.people
    .map((pet) => {
      const species = pet.kind === 'pet' ? pet.species : undefined;
      return `${pet.personId} ${pet.displayName ?? `Pet ${String(pet.fallbackIndex + 1)}`} (${species ?? 'unknown species'})`
        + ` - ${String(pet.exemplarCount)} exemplars (${String(pet.exemplarCropPaths.length)} crops)`;
    })
    .join('\n');
};

export const facesStatusHuman = (data: OutputOf<'facesStatus'>): string =>
  `Faces: ${data.enabled ? 'enabled' : 'disabled'}, models ${data.artifactsReady ? 'ready' : 'missing'}\n`
  + `People: ${data.people}\nObservations: ${data.observations} (${data.assignedObservations} assigned, ${data.unassignedObservations} unassigned)\n`
  + `Files indexed: ${data.filesIndexed} (${data.videosIndexed} videos, ${data.photosWithFaces} photos with faces, ${data.photosProcessed} photos processed)`
  + staleFilesHuman(data.staleVersionFiles, data.stalePhotoFiles);

export const petsStatusHuman = (data: OutputOf<'petsStatus'>): string =>
  `Pets: ${data.enabled ? 'enabled' : 'disabled'}, models ${data.artifactsInstalled ? 'ready' : 'missing'}\n`
  + `Pets found: ${String(data.petCount)}\nObservations: ${String(data.observationCount)}\n`
  + `Files indexed: ${String(data.videosIndexed)} videos, ${String(data.photosWithPets)} photos with pets, ${String(data.photosProcessed)} photos processed`
  + staleFilesHuman(data.staleVideoFiles, data.stalePhotoFiles);

const staleFilesHuman = (videos: number, photos: number): string =>
  (videos > 0 ? `\nStale-version video files (need re-index): ${String(videos)}` : '')
  + (photos > 0 ? `\nStale-version photo files (need re-index): ${String(photos)}` : '');

export const facesIndexHuman = (data: unknown): string => {
  const parsed = facesIndexOutputSchema.safeParse(data);
  return parsed.success ? indexHuman('people', parsed.data, parsed.data.peopleCreated) : 'Face indexing complete';
};

export const petsIndexHuman = (data: unknown): string => {
  const parsed = petsIndexOutputSchema.safeParse(data);
  return parsed.success ? indexHuman('pets', parsed.data, parsed.data.petsCreated) : 'Pet indexing complete';
};

const indexHuman = (noun: SubjectNoun, output: Omit<z.output<typeof facesIndexOutputSchema>, 'peopleCreated'>, created: number): string => {
  if (output.filesScanned === 0 && output.photo.scanned === 0) {
    return `Nothing to index: ${output.foldersMatched} catalog folders, ${output.filesInScope} analyzed videos and `
      + `${output.photo.inScope} proxied photos already indexed`;
  }
  const rejectedLowQuality = output.rejectedLowQuality + output.photo.rejectedLowQuality;
  return `Indexed ${output.filesIndexed} videos and ${output.photo.indexed} photos, added `
    + `${output.observationsAdded + output.photo.observationsAdded} observations, created ${created} ${noun}`
    + (rejectedLowQuality > 0 ? `, rejected ${rejectedLowQuality} low-quality detection(s)` : '')
    + (output.filesFailed + output.photo.failed > 0 ? `, ${output.filesFailed + output.photo.failed} file(s) failed` : '');
};

export const facesReclusterHuman = (data: unknown): string => reclusterHuman('people', data, ', run `faces exemplars`');

export const petsReclusterHuman = (data: unknown): string => reclusterHuman('pets', data, '');

const reclusterHuman = (noun: SubjectNoun, data: unknown, missingPhotoRemedy: string): string => {
  const parsed = facesReclusterOutputSchema.safeParse(data);
  if (!parsed.success) return 'Recluster complete';
  const output = parsed.data;
  const largest = output.largestClusters.length === 0
    ? 'none'
    : output.largestClusters.map((cluster) => `${cluster.personId}:${String(cluster.observations)}`).join(', ');
  return `Reclustered ${output.observations} observations: ${output.personsBefore} → ${output.personsAfter} ${noun} `
    + `(${output.observationsReassigned} reassigned, ${output.observationsUnassigned} unassigned), `
    + `${output.namesCarried} names carried, ${output.namesDropped.length} names dropped, ${output.nameConflicts} name conflicts, `
    + `${output.constraintsApplied.mustLink} must-links, ${output.constraintsApplied.cannotLink} cannot-links, `
    + `${output.constraintConflicts} constraint conflicts, ${output.constraintsStale} stale constraints, largest clusters: ${largest}`
    + (output.dryRun ? ' — dry run, nothing written' : '')
    + (output.personsWithoutExemplar > 0 ? ` — ${output.personsWithoutExemplar} ${noun} have no photo yet${missingPhotoRemedy}` : '');
};
