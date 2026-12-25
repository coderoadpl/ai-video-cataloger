import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { appError } from '@core/domain/index.js';

import { InMemoryFileSystem } from '../../../test/server/usecases/test-fakes.js';

import {
  artifactPaths,
  classifyOfflineFolder,
  gridThumbnailArtifactPath,
  isNonEmptyFile,
  parseSummary,
  summaryDataSchema,
  thumbnailArtifactPath,
} from './shared.js';
import { folderArtifactRoot } from './artifact-root.js';

const summary = {
  schemaVersion: 1,
  description: 'A useful description',
  suggestedFilename: 'useful-description',
  fullAnalysis: 'DESCRIPTION: A useful description\nFILENAME: useful-description',
  analyzedAt: '2026-07-14T12:00:00.000Z',
} as const;

describe('isNonEmptyFile', () => {
  it('accepts only a file with content', async () => {
    const fs = new InMemoryFileSystem('/work');
    fs.addFile('/work/full.jpg', { size: 1 });
    fs.addFile('/work/empty.jpg', { size: 0 });

    expect(await isNonEmptyFile(fs, '/work/full.jpg')).toEqual({ ok: true, value: true });
    expect(await isNonEmptyFile(fs, '/work/empty.jpg')).toEqual({ ok: true, value: false });
    expect(await isNonEmptyFile(fs, '/work/absent.jpg')).toEqual({ ok: true, value: false });
  });

  it('passes on any error other than a missing file', async () => {
    const fs = new InMemoryFileSystem('/work');
    const failure = { ok: false, error: appError('read_error', 'EIO') } as const;
    vi.spyOn(fs, 'stat').mockResolvedValue(failure);

    expect(await isNonEmptyFile(fs, '/work/full.jpg')).toEqual(failure);
  });
});

describe('shared summary data contract', () => {
  it('validates and parses the persisted summary shape through the same contract', () => {
    expect(summaryDataSchema.parse(summary)).toEqual({ ...summary, tags: [] });
    expect(parseSummary(JSON.stringify(summary))).toEqual({ ...summary, tags: [] });
  });

  it('rejects malformed persisted summaries', () => {
    const malformed = { ...summary, suggestedFilename: 42 };

    expect(summaryDataSchema.safeParse(malformed).success).toBe(false);
    expect(parseSummary(JSON.stringify(malformed))).toBeNull();
  });
});

describe('grid thumbnail artifact path', () => {
  const fs = new InMemoryFileSystem('/videos/folder');
  const root = folderArtifactRoot(fs, '/videos/folder');

  it('is the .grid sibling of the small thumbnail path', () => {
    expect(gridThumbnailArtifactPath(fs, root, '/videos/folder/clip.mp4')).toBe(
      path.join(root.catalogDirectory, 'thumbnails', 'clip.grid.jpg'),
    );
    expect(thumbnailArtifactPath(fs, root, '/videos/folder/clip.mp4')).toBe(
      path.join(root.catalogDirectory, 'thumbnails', 'clip.jpg'),
    );
  });

  it('is included alongside thumbnailPath in artifactPaths', () => {
    const paths = artifactPaths(fs, root, '/videos/folder/clip.mp4', null);
    expect(paths.gridThumbnailPath).toBe(path.join(root.catalogDirectory, 'thumbnails', 'clip.grid.jpg'));
  });

  it('keeps same-named files in different folders on separate artifacts', () => {
    const nested = folderArtifactRoot(fs, '/videos/folder/sub');

    expect(thumbnailArtifactPath(fs, nested, '/videos/folder/sub/clip.mp4'))
      .not.toBe(thumbnailArtifactPath(fs, root, '/videos/folder/clip.mp4'));
    expect(gridThumbnailArtifactPath(fs, nested, '/videos/folder/sub/clip.mp4'))
      .not.toBe(gridThumbnailArtifactPath(fs, root, '/videos/folder/clip.mp4'));
  });
});

describe('classifyOfflineFolder', () => {
  it('is drive-disconnected when a /Volumes/<name> root is missing entirely', async () => {
    const fs = new InMemoryFileSystem('/work');

    const result = await classifyOfflineFolder(fs, '/Volumes/AvcBench/clips');

    expect(result).toEqual({ ok: true, value: 'drive-disconnected' });
  });

  it('is file-missing when the /Volumes/<name> root is mounted but the folder itself is gone', async () => {
    const fs = new InMemoryFileSystem('/work');
    fs.addDirectory('/Volumes/AvcBench');

    const result = await classifyOfflineFolder(fs, '/Volumes/AvcBench/clips');

    expect(result).toEqual({ ok: true, value: 'file-missing' });
  });

  it('is file-missing for a deleted folder on the system volume, which this darwin-only product treats as always mounted', async () => {
    const fs = new InMemoryFileSystem('/work');

    const result = await classifyOfflineFolder(fs, '/Users/owner/videos');

    expect(result).toEqual({ ok: true, value: 'file-missing' });
  });
});
