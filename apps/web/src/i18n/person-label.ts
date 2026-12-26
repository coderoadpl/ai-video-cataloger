import type { SubjectKind } from '@core/domain/index.js';

import type { Dictionary } from './dictionary.js';

export interface LabelledPerson {
  kind: SubjectKind;
  displayName: string | null;
  fallbackIndex: number;
}

export const personLabel = (dictionary: Dictionary, person: LabelledPerson): string =>
  person.displayName ?? (person.kind === 'pet'
    ? dictionary.pets.petName(person.fallbackIndex)
    : dictionary.people.personName(person.fallbackIndex));

export const subjectCopy = (dictionary: Dictionary, kind: SubjectKind): Dictionary['people'] =>
  kind === 'pet' ? { ...dictionary.people, ...dictionary.pets } : dictionary.people;
