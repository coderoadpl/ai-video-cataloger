import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { findEvent } from '../helpers/cli-runner.js';
import { createPetCliHome } from '../helpers/pet-cli.js';
import { cleanupTestDir } from '../setup.js';

let home: Awaited<ReturnType<typeof createPetCliHome>>;

beforeEach(async () => {
  home = await createPetCliHome();
});
afterEach(() => cleanupTestDir(home.root));

describe('models pets commands', () => {
  const modelFiles = ['pet-detector/dfine-s-coco/dfine_s_coco.onnx', 'pet-embedder/dinov2-small/dinov2_small.onnx'];
  const seedModels = async () => {
    for (const file of modelFiles) {
      await mkdir(join(home.root, '.ai-video-cataloger', 'models', file, '..'), { recursive: true });
      await writeFile(join(home.root, '.ai-video-cataloger', 'models', file), 'model');
    }
  };
  const storedModels = async () => (await readdir(join(home.root, '.ai-video-cataloger', 'models'), { recursive: true })).filter((file) => file.endsWith('.onnx')).sort();

  it('reports a missing pack', async () => {
    const status = await home.events(['models', 'pets', 'status']);
    expect(status.exitCode).toBe(0);
    expect(findEvent(status.events, 'started')).toMatchObject({ command: 'models_pets_status' });
    expect(findEvent(status.events, 'completed')).toMatchObject({ data: { ready: false, artifacts: [
      { artifactId: 'pet-detector/dfine-s-coco' }, { artifactId: 'pet-embedder/dinov2-small' },
    ] } });
    expect((await home.run(['models', 'pets', 'status'])).stdout).toContain('Pet models: not installed');
  });

  it('removes the pack only with --force and never while another process holds the catalog', async () => {
    await seedModels();
    await home.expectRefusal(['models', 'pets', 'remove'], 'confirmation_required');
    const lockPath = join(home.root, '.ai-video-cataloger', 'catalog.lock');
    await writeFile(lockPath, JSON.stringify({ pid: process.pid, processName: 'gui', startedAt: '2026-01-01T00:00:00.000Z', hostname: hostname() }));
    await home.expectRefusal(['models', 'pets', 'remove', '--force'], 'conflict');
    expect(await storedModels()).toEqual(modelFiles);

    await writeFile(lockPath, '');
    const removed = await home.events(['models', 'pets', 'remove', '--force']);
    expect(removed.exitCode).toBe(0);
    expect(findEvent(removed.events, 'started')).toMatchObject({ command: 'models_pets_remove', data: { force: true } });
    expect(findEvent(removed.events, 'completed')).toMatchObject({ data: { removed: ['pet-detector/dfine-s-coco', 'pet-embedder/dinov2-small'] } });
    expect(await storedModels()).toEqual([]);
  });
});
