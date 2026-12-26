import { describe, expect, it } from 'vitest';

import { isSubjectJobKind, parseSubjectKindChoice, resolveSubjectKind } from './subject-kind.js';

describe('resolveSubjectKind', () => {
  it('stays on people while pets are neither on nor stored', () => {
    expect(resolveSubjectKind({ choice: { kind: 'pet', facesEnabled: true }, facesEnabled: true, petsAvailable: false })).toBe('face');
    expect(resolveSubjectKind({ choice: null, facesEnabled: false, petsAvailable: false })).toBe('face');
  });

  it('keeps the last choice', () => {
    expect(resolveSubjectKind({ choice: { kind: 'pet', facesEnabled: true }, facesEnabled: true, petsAvailable: true })).toBe('pet');
    expect(resolveSubjectKind({ choice: { kind: 'face', facesEnabled: true }, facesEnabled: true, petsAvailable: true })).toBe('face');
    expect(resolveSubjectKind({ choice: { kind: 'face', facesEnabled: false }, facesEnabled: false, petsAvailable: true })).toBe('face');
  });

  it('opens on people by default and on pets once faces are off', () => {
    expect(resolveSubjectKind({ choice: null, facesEnabled: true, petsAvailable: true })).toBe('face');
    expect(resolveSubjectKind({ choice: null, facesEnabled: false, petsAvailable: true })).toBe('pet');
    expect(resolveSubjectKind({ choice: { kind: 'face', facesEnabled: true }, facesEnabled: false, petsAvailable: true })).toBe('pet');
  });
});

describe('parseSubjectKindChoice', () => {
  it('reads a stored choice and ignores anything else', () => {
    expect(parseSubjectKindChoice('{"kind":"pet","facesEnabled":false}')).toEqual({ kind: 'pet', facesEnabled: false });
    for (const raw of [null, '', 'pet', '{"kind":"bird","facesEnabled":true}']) expect(parseSubjectKindChoice(raw)).toBeNull();
  });
});

describe('isSubjectJobKind', () => {
  it('tells pet jobs from face jobs', () => {
    expect(isSubjectJobKind('pet', 'pets_index')).toBe(true);
    expect(isSubjectJobKind('pet', 'faces_index')).toBe(false);
    expect(isSubjectJobKind('face', 'pets_recluster')).toBe(false);
  });
});
