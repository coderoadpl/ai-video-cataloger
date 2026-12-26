import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { findEvent } from '../helpers/cli-runner.js';
import { createFakeVideoFile } from '../helpers/fixtures.js';
import { createPetCliHome } from '../helpers/pet-cli.js';
import { cleanupTestDir } from '../setup.js';

let home: Awaited<ReturnType<typeof createPetCliHome>>;

beforeEach(async () => {
  home = await createPetCliHome();
});
afterEach(() => cleanupTestDir(home.root));

describe('--skip-pets', () => {
  it('reaches a drive run, and the summary has no pets line while pets are off', async () => {
    const videos = join(home.root, 'videos');
    await mkdir(videos);
    createFakeVideoFile(videos, 'clip.mp4');
    const drive = ['process-drive', videos, '--whisper', 'skip', '--skip-rename'];
    expect((await home.run(drive)).stdout).not.toContain('pets:');

    await home.configure({ pets_enabled: 'true' });
    const missing = await home.run(drive);
    expect(missing.exitCode).toBe(0);
    expect(missing.stdout).toContain('pets: NOT indexed (pet models are not installed) — run "ai-video-cataloger models pets install"');

    const skipped = await home.events([...drive, '--skip-pets']);
    expect(skipped.exitCode).toBe(0);
    expect(findEvent(skipped.events, 'pets_pass_skipped')).toMatchObject({ reason: 'flag' });
    expect(findEvent(skipped.events, 'run-summary')).toMatchObject({ pets: { ran: false, skippedReason: 'flag' } });
  });

  it('reaches a photos run', async () => {
    const photos = join(home.root, 'photos');
    await mkdir(photos);
    await home.configure({ pets_enabled: 'true' });
    const reasonOf = (list: Array<Record<string, unknown>>) => list.find((event) => event.step === 'photo-pets-skipped')?.data;
    const plain = await home.events(['photos', 'process', photos]);
    expect(reasonOf(plain.events)).toMatchObject({ reason: 'artifacts_missing' });
    const skipped = await home.events(['photos', 'process', photos, '--skip-pets']);
    expect(skipped.exitCode).toBe(0);
    expect(reasonOf(skipped.events)).toMatchObject({ reason: 'flag' });
  });
});
