import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FileSystemPromisesModule = Record<string, unknown> & { stat: typeof stat };

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<FileSystemPromisesModule>();
  return { ...actual, stat: vi.fn(actual.stat) };
});

import { NodeFileSystemPort } from './index.js';

const mockedStat = vi.mocked(stat);

describe('NodeFileSystemPort.isVolumeMounted', () => {
  let volumes: string;
  let fs: NodeFileSystemPort;

  beforeEach(async () => {
    mockedStat.mockClear();
    volumes = await mkdtemp(path.join(tmpdir(), 'avc-volumes-'));
    fs = new NodeFileSystemPort({ volumesDirectory: volumes });
  });

  afterEach(async () => {
    await rm(volumes, { recursive: true, force: true });
  });

  it('treats a path outside the volumes directory as always mounted', async () => {
    expect(await fs.isVolumeMounted(path.join(tmpdir(), 'photos'))).toEqual({ ok: true, value: true });
    expect(await fs.isVolumeMounted(volumes)).toEqual({ ok: true, value: true });
    expect(mockedStat).not.toHaveBeenCalled();
  });

  it('reports a missing mount point as unmounted', async () => {
    expect(await fs.isVolumeMounted(path.join(volumes, 'Card', 'DCIM'))).toEqual({ ok: true, value: false });
  });

  it('reports a stub directory on the same device as the volumes directory as unmounted', async () => {
    await mkdir(path.join(volumes, 'Card', 'DCIM'), { recursive: true });

    expect(await fs.isVolumeMounted(path.join(volumes, 'Card', 'DCIM'))).toEqual({ ok: true, value: false });
  });

  it('reports a mount point on its own device as mounted', async () => {
    const mountPoint = path.join(volumes, 'Card');
    await mkdir(mountPoint);
    const real = await stat(mountPoint);
    mockedStat.mockResolvedValueOnce(Object.assign(real, { dev: real.dev + 1 }));

    expect(await fs.isVolumeMounted(path.join(mountPoint, 'DCIM'))).toEqual({ ok: true, value: true });
    expect(mockedStat).toHaveBeenNthCalledWith(2, mountPoint);
  });

  it('fails read_error when the mount point cannot be inspected', async () => {
    mockedStat.mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }));

    const result = await fs.isVolumeMounted(path.join(volumes, 'Card'));

    expect(result).toMatchObject({ ok: false, error: { code: 'read_error' } });
  });
});
