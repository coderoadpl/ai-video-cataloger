import { describe, expect, it } from 'vitest';

import { en, pl } from './dictionary.js';
import { personLabel, subjectCopy } from './person-label.js';

describe('personLabel', () => {
  it('prefers the stored display name', () => {
    expect(personLabel(en, { kind: 'face', displayName: 'Ada', fallbackIndex: 4 })).toBe('Ada');
  });

  it('UI-029 names an unnamed person by its one-based fallback index, never its identifier', () => {
    expect(personLabel(en, { kind: 'face', displayName: null, fallbackIndex: 4 })).toBe('Person 5');
    expect(personLabel(pl, { kind: 'face', displayName: null, fallbackIndex: 0 })).toBe('Osoba 1');
  });
});

describe('subject labels by kind', () => {
  it('names an unnamed pet as a pet and never as a person', () => {
    expect(personLabel(en, { kind: 'pet', displayName: null, fallbackIndex: 1 })).toBe('Pet 2');
    expect(personLabel(pl, { kind: 'pet', displayName: null, fallbackIndex: 1 })).toBe('Zwierzak 2');
    expect(personLabel(pl, { kind: 'pet', displayName: 'Rex', fallbackIndex: 1 })).toBe('Rex');
  });

  it('swaps in the pet wording and keeps the people wording untouched', () => {
    expect(subjectCopy(en, 'face')).toBe(en.people);
    expect(subjectCopy(en, 'pet').pairReviewQuestion).toBe('Same pet?');
    expect(subjectCopy(pl, 'pet').pairReviewQuestion).toBe('Ten sam zwierzak?');
    expect(subjectCopy(pl, 'pet').merge).toBe(pl.people.merge);
  });

  it('applies the Polish plural forms to counted pets', () => {
    expect(pl.pets.otherPeopleTile(1, 1)).toBe('Inne — 1 zwierzę · 1 wystąpienie');
    expect(pl.pets.otherPeopleTile(2, 3)).toBe('Inne — 2 zwierzęta · 3 wystąpienia');
    expect(pl.pets.otherPeopleTile(5, 12)).toBe('Inne — 5 zwierząt · 12 wystąpień');
    expect(pl.pets.mergeBody(2, 'Rex')).toContain('Scalić 2 zwierzęta w „Rex”?');
    expect(pl.pets.mergeBody(5, 'Rex')).toContain('Scalić 5 zwierząt w „Rex”?');
  });
});
