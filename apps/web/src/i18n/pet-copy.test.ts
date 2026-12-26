import { describe, expect, it } from 'vitest';

import { en, pl, type Dictionary } from './dictionary.js';
import { subjectCopy } from './person-label.js';

const render = (value: unknown): string => {
  if (typeof value === 'function') return String(value('X', 'Y'));
  return typeof value === 'string' ? value : JSON.stringify(value);
};

const NEVER_ON_THE_PET_SIDE = new Set([
  'disabledTitle',
  'disabledBody',
  'emptyTitle',
  'emptyBody',
  'localFaceGroupingOffTitle',
  'localFaceGroupingOffBody',
  'noFolderBody',
  'runIndexingBody',
  'dangerBody',
  'reclusterDryRunBody',
  'reclusterPeopleBefore',
  'reclusterPeopleAfter',
  'deleteAllFaceData',
  'deleteAllFaceDataBody',
  'deletedAllFaceDataLog',
  'deleteAllFaceDataFailedLog',
  'personName',
  'installingModelsLog',
  'modelsInstalledLog',
  'installModelsFailedLog',
  'reclusterDryRunLog',
  'reclusterDryRunReadyLog',
  'reclusterDryRunFailedLog',
]);
const NAMES_BOTH_KINDS = new Set(['personSelectionSummary', 'skipSharedWithOtherPeople', 'switchLabel']);

const leaking = (dictionary: Dictionary, wording: RegExp): string[] =>
  Object.entries(subjectCopy(dictionary, 'pet'))
    .filter(([, value]) => wording.test(render(value)))
    .map(([key]) => key)
    .filter((key) => !NEVER_ON_THE_PET_SIDE.has(key) && !NAMES_BOTH_KINDS.has(key));

describe('pet copy', () => {
  it.each([
    ['English', en, /person|people|face/i],
    ['Polish', pl, /osob|osób|twarz/i],
  ] as const)('keeps people and face wording out of the %s pet side', (_name, dictionary, wording) => {
    expect(leaking(dictionary, wording)).toEqual([]);
  });
});
