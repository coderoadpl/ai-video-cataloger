import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OllamaAnalyzerAdapter } from '@adapters/analyzers/index.js';
import { FfmpegMediaAdapter } from '@adapters/ffmpeg/index.js';
import { NodeFileSystemPort } from '@adapters/fs/index.js';
import { API_ROUTES, looseEnvelopeSchema, processCompletedOutputSchema } from '@core/contract/index.js';

import { scaledTimeout } from '../../../test/helpers/gate-timeout.js';
import { InMemoryAnalyzer, InMemoryMedia } from '../../../test/server/usecases/test-fakes.js';
import { createApp } from './create-app.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const responsePayload = async (response: Response): Promise<unknown> => {
  const envelope = looseEnvelopeSchema.parse(await response.json());
  if (!envelope.ok) throw new Error(envelope.error.message);
  return envelope.data;
};

describe('a single-file GUI analyze is findable in the same session, over the real global catalog', () => {
  it('updates Library browse and text search right after the job settles, with no restart', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'avc-gui-catalog-visibility-home-'));
    const folder = await mkdtemp(path.join(tmpdir(), 'avc-gui-catalog-visibility-folder-'));
    const originalPath = path.join(folder, 'scratch.mp4');
    await writeFile(originalPath, Buffer.alloc(2048, 1));
    const fs = new NodeFileSystemPort({ workingDirectory: home, homeDirectory: home });
    const media = new InMemoryMedia(fs);
    const analyzer = new InMemoryAnalyzer();
    analyzer.rawResponse = 'DESCRIPTION: A lighthouse at sunset.\nFILENAME: coastal-scene';
    vi.spyOn(FfmpegMediaAdapter.prototype, 'dependencies').mockImplementation(() => media.dependencies());
    vi.spyOn(FfmpegMediaAdapter.prototype, 'probe').mockImplementation((input) => media.probe(input));
    vi.spyOn(FfmpegMediaAdapter.prototype, 'extractFrames').mockImplementation((input) => media.extractFrames(input));
    vi.spyOn(FfmpegMediaAdapter.prototype, 'thumbnail').mockImplementation((input) => media.thumbnail(input));
    vi.spyOn(FfmpegMediaAdapter.prototype, 'thumbnailFromFrame').mockImplementation((input) => media.thumbnailFromFrame(input));
    vi.spyOn(OllamaAnalyzerAdapter.prototype, 'dependency').mockImplementation(() => analyzer.dependency());
    vi.spyOn(OllamaAnalyzerAdapter.prototype, 'analyze').mockImplementation((input) => analyzer.analyze(input));
    vi.stubEnv('AI_VIDEO_CATALOGER_DISABLE_KEYCHAIN', '1');
    const app = createApp({ dbDriver: 'sqlite', workingDirectory: home, homeDirectory: home, processName: 'gui' });

    const collection = async (query?: string) => {
      const url = query === undefined
        ? API_ROUTES.libraryCollection.path
        : `${API_ROUTES.libraryCollection.path}?${new URLSearchParams({ query })}`;
      return API_ROUTES.libraryCollection.output.parse(await responsePayload(await app.honoApp.request(url)));
    };

    try {
      expect((await collection()).items).toEqual([]);
      expect((await collection('lighthouse')).items).toEqual([]);
      for (const [key, value] of [['analyzer_backend', 'local'], ['whisper_mode', 'skip']]) {
        await responsePayload(await app.honoApp.request(API_ROUTES.configSet.path, {
          method: API_ROUTES.configSet.method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key, value }),
        }));
      }
      const scanned = API_ROUTES.scan.output.parse(
        await responsePayload(await app.honoApp.request(`${API_ROUTES.scan.path}?${new URLSearchParams({ folder })}`)),
      );
      const fingerprint = scanned.videos.find((video) => video.path === originalPath)?.contentHash;
      if (fingerprint == null) throw new Error('Expected the scanned video fingerprint');
      const acceptedResponse = await app.honoApp.request(API_ROUTES.process.path, {
        method: API_ROUTES.process.method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ videoPath: originalPath }),
      });
      const accepted = API_ROUTES.process.output.parse(await responsePayload(acceptedResponse));

      const job = await vi.waitFor(async () => {
        const snapshot = API_ROUTES.jobStatus.output.parse(
          await responsePayload(
            await app.honoApp.request(`${API_ROUTES.jobStatus.path}?jobId=${encodeURIComponent(accepted.jobId)}`),
          ),
        );
        expect(snapshot.status).not.toMatch(/^(queued|running)$/);
        return snapshot;
      }, { timeout: scaledTimeout(10_000), interval: 10 });

      if (job.status !== 'completed') throw new Error(JSON.stringify(job.error));
      const completed = processCompletedOutputSchema.parse(job.result);

      const searchResponse = await app.honoApp.request(`${API_ROUTES.searchQuery.path}?sort=captured_desc`);
      const search = API_ROUTES.searchQuery.output.parse(await responsePayload(searchResponse));

      expect(search.results.map((row) => row.finalName ?? row.fileName)).toContain(path.basename(completed.path));
      const item = expect.objectContaining({ media: 'video', fingerprint, fileName: path.basename(completed.path) });
      expect((await collection()).items).toContainEqual(item);
      expect((await collection('lighthouse')).items).toContainEqual(item);
      expect((await collection('coastal')).items).toContainEqual(item);
      const preview = API_ROUTES.libraryPreview.output.parse(await responsePayload(await app.honoApp.request(
        `${API_ROUTES.libraryPreview.path}?${new URLSearchParams({ fingerprint })}`,
      )));
      expect(preview.path).toBe(completed.path);
    } finally {
      await app.dispose();
      await Promise.all([
        rm(home, { recursive: true, force: true }),
        rm(folder, { recursive: true, force: true }),
      ]);
    }
  }, scaledTimeout(30_000));
});
