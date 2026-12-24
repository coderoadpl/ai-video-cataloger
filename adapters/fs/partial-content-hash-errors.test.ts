import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FileSystemPromisesModule = Record<string, unknown> & { open: typeof open };

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<FileSystemPromisesModule>();
  return { ...actual, open: vi.fn(actual.open) };
});

import { NodeFileSystemPort } from './index.js';

const mockedOpen = vi.mocked(open);
const CHUNK = 1024 * 1024;

const fill = (size: number): Buffer => {
  const buffer = Buffer.alloc(size);
  for (let index = 0; index < size; index += 1) buffer[index] = (index * 31 + 5) % 251;
  return buffer;
};

describe('NodeFileSystemPort.partialContentHash read errors', () => {
  let dir: string;
  let filePath: string;
  const fs = new NodeFileSystemPort();

  beforeEach(async () => {
    mockedOpen.mockClear();
    dir = await mkdtemp(path.join(tmpdir(), 'avc-hash-errors-'));
    filePath = path.join(dir, 'clip.mp4');
    await writeFile(filePath, fill(3 * CHUNK));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const openWithFirstRead = (
    firstRead: (handle: Awaited<ReturnType<typeof open>>) => void,
  ): void => {
    mockedOpen.mockImplementationOnce(async (target, flags) => {
      const handle = await vi.importActual<FileSystemPromisesModule>('node:fs/promises')
        .then((actual) => actual.open(target, flags));
      firstRead(handle);
      return handle;
    });
  };

  const rejectCloseAfterReleasing = (handle: Awaited<ReturnType<typeof open>>): void => {
    const close = handle.close.bind(handle);
    vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
      await close();
      throw Object.assign(new Error('ENXIO: device not configured, close'), { code: 'ENXIO' });
    });
  };

  it('completes a short read instead of hashing a zero-filled tail', async () => {
    const shortReadBytes = 4096;
    const content = fill(3 * CHUNK);
    content.fill(0, 0, shortReadBytes);
    await writeFile(filePath, content);
    const expected = await fs.partialContentHash(filePath);
    openWithFirstRead((handle) => {
      vi.spyOn(handle, 'read').mockResolvedValueOnce({ bytesRead: shortReadBytes, buffer: Buffer.alloc(0) });
    });

    const result = await fs.partialContentHash(filePath);

    expect(expected.ok && expected.value).toMatch(/^[0-9a-f]{16}$/);
    expect(result).toEqual(expected);
  });

  it('fails read_error when the file ends before its stat size', async () => {
    openWithFirstRead((handle) => {
      vi.spyOn(handle, 'read').mockResolvedValueOnce({ bytesRead: 0, buffer: Buffer.alloc(0) });
    });

    const result = await fs.partialContentHash(filePath);

    expect(result).toMatchObject({ ok: false, error: { code: 'read_error' } });
  });

  it('fails read_error on an I/O error instead of reporting the file as missing', async () => {
    openWithFirstRead((handle) => {
      vi.spyOn(handle, 'read').mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }));
    });

    const result = await fs.partialContentHash(filePath);

    expect(result).toMatchObject({ ok: false, error: { code: 'read_error', details: { code: 'EIO' } } });
  });

  it('keeps the computed hash when closing the file rejects', async () => {
    const expected = await fs.partialContentHash(filePath);
    openWithFirstRead(rejectCloseAfterReleasing);

    const result = await fs.partialContentHash(filePath);

    expect(expected.ok && expected.value).toMatch(/^[0-9a-f]{16}$/);
    expect(result).toEqual(expected);
  });

  it('keeps the earlier read_error when closing the file also rejects', async () => {
    openWithFirstRead((handle) => {
      vi.spyOn(handle, 'read').mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }));
      rejectCloseAfterReleasing(handle);
    });

    const result = await fs.partialContentHash(filePath);

    expect(result).toMatchObject({ ok: false, error: { code: 'read_error', details: { code: 'EIO' } } });
  });

  it('still reports a missing file as null', async () => {
    expect(await fs.partialContentHash(path.join(dir, 'gone.mp4'))).toEqual({ ok: true, value: null });
    expect(await fs.partialContentHash(path.join(filePath, 'not-a-dir.mp4'))).toEqual({ ok: true, value: null });
  });
});
