import { describe, expect, it } from 'vitest';

import { driveFacesSummaryLine, drivePetsSummaryLine } from './drive-subject-summary.js';

const ranFaces = {
  ran: true,
  skippedReason: null,
  filesIndexed: 3,
  observationsAdded: 12,
  peopleCreated: 2,
  error: null,
};

const skipped = (skippedReason: string, error: { code: string; message: string } | null = null) => ({
  ran: false,
  skippedReason,
  filesIndexed: 0,
  observationsAdded: 0,
  peopleCreated: 0,
  error,
});

describe('driveFacesSummaryLine', () => {
  it('reports the counts of a completed pass', () => {
    expect(driveFacesSummaryLine(ranFaces)).toBe('faces: indexed 3 file(s), 12 observation(s), 2 new person(s)');
  });

  it('reports low-quality rejection counts when present', () => {
    expect(driveFacesSummaryLine({ ...ranFaces, rejectedLowQuality: 4 }))
      .toBe('faces: indexed 3 file(s), 12 observation(s), 2 new person(s), 4 low-quality detection(s) rejected');
  });

  it('appends the failure breakdown when files failed', () => {
    expect(driveFacesSummaryLine({
      ...ranFaces,
      filesFailed: 4,
      failureCodes: [{ code: 'processing_error', count: 3 }, { code: 'read_error', count: 1 }],
    })).toBe('faces: indexed 3 file(s), 12 observation(s), 2 new person(s), 4 file(s) failed (processing_error×3, read_error×1)');
  });

  it('appends the abort suffix when the pass gave up after a streak', () => {
    expect(driveFacesSummaryLine({
      ...ranFaces,
      filesFailed: 5,
      failureCodes: [{ code: 'processing_error', count: 5 }],
      aborted: true,
    })).toBe(
      'faces: indexed 3 file(s), 12 observation(s), 2 new person(s), 5 file(s) failed (processing_error×5)'
        + ' — faces pass aborted after 5 consecutive failures; re-run "ai-video-cataloger faces index <root>"',
    );
  });

  it('names --skip-faces as the reason and the recovery command', () => {
    expect(driveFacesSummaryLine(skipped('flag')))
      .toBe('faces: NOT indexed (--skip-faces) — run "ai-video-cataloger faces index <root>" to build them');
  });

  it('points at the install command when the models are missing', () => {
    expect(driveFacesSummaryLine(skipped('artifacts_missing'))).toBe(
      'faces: NOT indexed (face models are not installed) — run "ai-video-cataloger models faces install", '
        + 'then "ai-video-cataloger faces index <root>"',
    );
  });

  it('reports an unavailable engine without a recovery command', () => {
    expect(driveFacesSummaryLine(skipped('unavailable')))
      .toBe('faces: NOT indexed (the face engine is unavailable in this build)');
  });

  it('tells a cancelled run to re-run the same root', () => {
    expect(driveFacesSummaryLine(skipped('cancelled')))
      .toBe('faces: NOT indexed (run cancelled) — re-run the same root to finish');
  });

  it('surfaces the failing pass error message', () => {
    expect(driveFacesSummaryLine(skipped('failed', { code: 'provider_error', message: 'engine crashed' }))).toBe(
      'faces: NOT indexed (engine crashed) — run "ai-video-cataloger faces index <root>"',
    );
  });

  it('falls back to a generic message when a failed pass carries no error', () => {
    expect(driveFacesSummaryLine(skipped('failed'))).toBe(
      'faces: NOT indexed (the faces pass failed) — run "ai-video-cataloger faces index <root>"',
    );
  });

  it('returns null when faces is absent from the run summary', () => {
    expect(driveFacesSummaryLine(undefined)).toBeNull();
  });

  it('returns null for a malformed value', () => {
    expect(driveFacesSummaryLine({ ran: 'yes' })).toBeNull();
  });
});

describe('drivePetsSummaryLine', () => {
  const ranPets = { ran: true, skippedReason: null, filesIndexed: 3, observationsAdded: 12, petsCreated: 2, error: null };
  const skippedPets = (skippedReason: string, error: { code: string; message: string } | null = null) => ({
    ...ranPets, ran: false, skippedReason, filesIndexed: 0, observationsAdded: 0, petsCreated: 0, error,
  });

  it('reports the counts and the failures of a completed pass', () => {
    expect(drivePetsSummaryLine(ranPets)).toBe('pets: indexed 3 file(s), 12 observation(s), 2 new pet(s)');
    expect(drivePetsSummaryLine({
      ...ranPets, rejectedLowQuality: 1, filesFailed: 5, failureCodes: [{ code: 'processing_error', count: 5 }], aborted: true,
    })).toBe(
      'pets: indexed 3 file(s), 12 observation(s), 2 new pet(s), 1 low-quality detection(s) rejected, 5 file(s) failed (processing_error×5)'
        + ' — pets pass aborted after 5 consecutive failures; re-run "ai-video-cataloger pets index <root>"',
    );
  });

  it.each([
    ['flag', 'pets: NOT indexed (--skip-pets) — run "ai-video-cataloger pets index <root>" to build them'],
    ['artifacts_missing', 'pets: NOT indexed (pet models are not installed) — run "ai-video-cataloger models pets install", then "ai-video-cataloger pets index <root>"'],
    ['unavailable', 'pets: NOT indexed (the pet engine is unavailable in this build)'],
    ['cancelled', 'pets: NOT indexed (run cancelled) — re-run the same root to finish'],
    ['failed', 'pets: NOT indexed (the pets pass failed) — run "ai-video-cataloger pets index <root>"'],
  ])('explains a pass skipped with %s', (reason, line) => {
    expect(drivePetsSummaryLine(skippedPets(reason))).toBe(line);
  });

  it('surfaces the failing pass error message', () => {
    expect(drivePetsSummaryLine(skippedPets('failed', { code: 'provider_error', message: 'engine crashed' })))
      .toBe('pets: NOT indexed (engine crashed) — run "ai-video-cataloger pets index <root>"');
  });

  it('returns null when pets are absent from the run summary', () => {
    expect(drivePetsSummaryLine(undefined)).toBeNull();
    expect(drivePetsSummaryLine(ranFaces)).toBeNull();
  });
});
