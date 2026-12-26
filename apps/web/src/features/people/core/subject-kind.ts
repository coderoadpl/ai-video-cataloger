import { z } from 'zod';

import { SUBJECT_KINDS, type SubjectKind } from '@core/domain/index.js';

export const SUBJECT_INVALIDATION = { face: 'faces', pet: 'pets' } as const;

const SUBJECT_JOB_KINDS: Record<SubjectKind, readonly string[]> = {
  face: ['faces_index', 'faces_recluster', 'faces_exemplars'],
  pet: ['pets_index', 'pets_recluster'],
};

export const isSubjectJobKind = (kind: SubjectKind, jobKind: string): boolean =>
  SUBJECT_JOB_KINDS[kind].includes(jobKind);

export const isReclusterJobKind = (jobKind: string): boolean => jobKind.endsWith('_recluster');

const subjectKindChoiceSchema = z.object({ kind: z.enum(SUBJECT_KINDS), facesEnabled: z.boolean() });

export type SubjectKindChoice = z.output<typeof subjectKindChoiceSchema>;

export const parseSubjectKindChoice = (raw: string | null): SubjectKindChoice | null => {
  if (raw === null) return null;
  try {
    const parsed = subjectKindChoiceSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export const resolveSubjectKind = ({ choice, facesEnabled, petsAvailable }: {
  choice: SubjectKindChoice | null;
  facesEnabled: boolean;
  petsAvailable: boolean;
}): SubjectKind => {
  if (!petsAvailable) return 'face';
  if (choice?.kind === 'pet') return 'pet';
  if (facesEnabled) return 'face';
  // A People choice made while faces were on would land on a page that is off now.
  return choice === null || choice.facesEnabled ? 'pet' : 'face';
};
