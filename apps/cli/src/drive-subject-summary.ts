import type { z } from 'zod';

import { driveRunFacesSchema, driveRunPetsSchema } from '@core/contract/index.js';

interface SubjectWords {
  subjects: 'faces' | 'pets';
  adjective: 'face' | 'pet';
  identity: 'person' | 'pet';
}

type SubjectSummary = Omit<z.output<typeof driveRunFacesSchema>, 'peopleCreated'> & { created: number };

export const driveFacesSummaryLine = (value: unknown): string | null => {
  const parsed = driveRunFacesSchema.safeParse(value);
  if (!parsed.success) return null;
  const { peopleCreated, ...summary } = parsed.data;
  return subjectSummaryLine({ subjects: 'faces', adjective: 'face', identity: 'person' }, { ...summary, created: peopleCreated });
};

export const drivePetsSummaryLine = (value: unknown): string | null => {
  const parsed = driveRunPetsSchema.safeParse(value);
  if (!parsed.success) return null;
  const { petsCreated, ...summary } = parsed.data;
  return subjectSummaryLine({ subjects: 'pets', adjective: 'pet', identity: 'pet' }, { ...summary, created: petsCreated });
};

const subjectSummaryLine = ({ subjects, adjective, identity }: SubjectWords, summary: SubjectSummary): string | null => {
  const indexCommand = `"ai-video-cataloger ${subjects} index <root>"`;
  if (summary.ran) {
    const failedSuffix = summary.filesFailed > 0
      ? `, ${String(summary.filesFailed)} file(s) failed (${summary.failureCodes.map((entry) => `${entry.code}×${String(entry.count)}`).join(', ')})`
      : '';
    const abortedSuffix = summary.aborted
      ? ` — ${subjects} pass aborted after 5 consecutive failures; re-run ${indexCommand}`
      : '';
    const rejectedSuffix = summary.rejectedLowQuality > 0
      ? `, ${String(summary.rejectedLowQuality)} low-quality detection(s) rejected`
      : '';
    return `${subjects}: indexed ${String(summary.filesIndexed)} file(s), ${String(summary.observationsAdded)} observation(s), `
      + `${String(summary.created)} new ${identity}(s)${rejectedSuffix}${failedSuffix}${abortedSuffix}`;
  }
  switch (summary.skippedReason) {
    case 'flag':
      return `${subjects}: NOT indexed (--skip-${subjects}) — run ${indexCommand} to build them`;
    case 'artifacts_missing':
      return `${subjects}: NOT indexed (${adjective} models are not installed) — run "ai-video-cataloger models ${subjects} install", `
        + `then ${indexCommand}`;
    case 'unavailable':
      return `${subjects}: NOT indexed (the ${adjective} engine is unavailable in this build)`;
    case 'cancelled':
      return `${subjects}: NOT indexed (run cancelled) — re-run the same root to finish`;
    case 'failed':
      return `${subjects}: NOT indexed (${summary.error?.message ?? `the ${subjects} pass failed`}) — run ${indexCommand}`;
    case null:
      return null;
  }
};
