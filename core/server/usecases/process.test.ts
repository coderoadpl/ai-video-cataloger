import { describe, expect, it, vi } from 'vitest';

import {
  appError,
  defaultGeminiNativeProvider,
  geminiUsageAccounting,
  normalizeTagName,
  ok,
  type AppError,
  type Result,
  type VideoStatus,
} from '@core/domain/index.js';

import { legacyReadOnlyArtifactRoot, readOnlyArtifactRoot } from './artifact-root.js';
import { exportFolderSnapshot, folderSnapshotPath, importFolderSnapshot } from './catalog-snapshot.js';
import type { JobProgress } from '../ports.js';
import { normalizeKebabSlug } from './final-name.js';
import { enqueueProcess } from './jobs.js';
import { parseAnalysisResponse, parseTagsLine, processVideoPipeline, tempAudioPath, type ProcessDeps } from './process.js';
import { scanFolder } from './scan.js';
import {
  InMemoryAnalyzer,
  InMemoryCatalogs,
  InMemoryConfig,
  InMemoryFileSystem,
  InMemoryGlobalCatalogStore,
  InMemoryJobs,
  InMemoryMedia,
  InMemorySpendLedger,
  InMemoryTranscriber,
  videoFixture,
} from '../../../test/server/usecases/test-fakes.js';

const videoPath = '/work/Clip One.mp4';
const idleSignal = new AbortController().signal;
const baseInput = {
  videoPath,
  frames: 3,
  skipRename: false,
  verbose: false,
  timeout: 120,
  whisper: 'local',
  whisperModel: 'base',
} as const;

class ThirdArtifactRenameFailureFileSystem extends InMemoryFileSystem {
  private artifactRenames = 0;

  override renamePath(from: string, to: string): Promise<Result<void, AppError>> {
    if (from !== videoPath && !from.endsWith('.tmp')) {
      this.artifactRenames += 1;
      if (this.artifactRenames === 3) {
        return Promise.resolve({ ok: false, error: appError('internal', 'Third artifact rename failed') });
      }
    }
    return super.renamePath(from, to);
  }
}

class RenamedFingerprintUnavailableFileSystem extends InMemoryFileSystem {
  constructor(private readonly originalVideoPath: string) {
    super();
  }

  override partialContentHash(value: string): Promise<Result<string | null, AppError>> {
    if (this.resolve(value) !== this.resolve(this.originalVideoPath)) return Promise.resolve({ ok: true, value: null });
    return super.partialContentHash(value);
  }
}

const makeDeps = (status: VideoStatus = 'pending', fs = new InMemoryFileSystem('/work')): ProcessDeps & {
  fs: InMemoryFileSystem;
  catalogs: InMemoryCatalogs;
  config: InMemoryConfig;
  media: InMemoryMedia;
  transcriber: InMemoryTranscriber;
  analyzer: InMemoryAnalyzer;
  spendLedger: InMemorySpendLedger;
} => {
  fs.addFile(videoPath, {
    size: 1000,
    mtimeMs: new Date('2024-05-06T12:00:00.000Z').getTime(),
    hash: 'hash-clip',
  });
  const catalogs = new InMemoryCatalogs([
    {
      folder: '/work',
      videos: [videoFixture({ originalPath: videoPath, originalName: 'Clip One.mp4', fileHash: 'hash-clip', status })],
    },
  ]);
  return {
    catalogs,
    config: new InMemoryConfig(),
    fs,
    media: new InMemoryMedia(fs),
    transcriber: new InMemoryTranscriber(fs),
    analyzer: new InMemoryAnalyzer(),
    spendLedger: new InMemorySpendLedger(),
  };
};

const seedFrames = (fs: InMemoryFileSystem): void => {
  fs.addFile('/work/frames/Clip One/frame-001.jpg');
  fs.addFile('/work/frames/Clip One/frame-002.jpg');
  fs.addFile('/work/frames/Clip One/frame-003.jpg');
};

const seedTranscript = (fs: InMemoryFileSystem): void => {
  fs.addFile('/work/transcripts/Clip One.txt', { content: 'existing transcript' });
};

const seedSummary = (fs: InMemoryFileSystem): void => {
  fs.addFile('/work/summaries/Clip One.json', {
    content: JSON.stringify({
      schemaVersion: 1,
      description: 'Done',
      suggestedFilename: 'existing-summary',
      fullAnalysis: 'DESCRIPTION: Done\nFILENAME: existing-summary',
      analyzedAt: '2026-01-01T00:00:00.000Z',
    }),
  });
};

describe('analysis response parser', () => {
  it('captures multi-line descriptions and normalizes filenames', () => {
    const result = parseAnalysisResponse(`DESCRIPTION: First line
second line
FILENAME: My Nice_Clip!!!
TAGS: Red Car, City Street, Wide Shot, red-car`);

    expect(result).toEqual({
      ok: true,
      value: {
        description: 'First line second line',
        suggestedFilename: 'my-niceclip',
        fullAnalysis: 'DESCRIPTION: First line\nsecond line\nFILENAME: My Nice_Clip!!!\nTAGS: Red Car, City Street, Wide Shot, red-car',
        tags: ['red-car', 'city-street', 'wide-shot'],
      },
    });
  });

  it('transliterates diacritics in suggested filenames with the tag normalization policy', () => {
    expect(normalizeKebabSlug('Jeżowak Warszawa Oceanografic')).toBe('jezowak-warszawa-oceanografic');
    expect(normalizeKebabSlug('Morskiego jeżowaka')).toBe('morskiego-jezowaka');
    expect(normalizeKebabSlug('Ł Đ ø æ ß')).toBe('l-d-o-ae-ss');
  });

  it('shares transliteration behavior between tag and suggested-filename sanitizers', () => {
    const value = 'Morskiego Jeżowaka Łódź Đ ø æ ß';
    expect(normalizeKebabSlug(value)).toBe(normalizeTagName(value));
  });

  it('fails on missing filename and falls back description when only filename exists', () => {
    expect(parseAnalysisResponse('DESCRIPTION: only description')).toMatchObject({
      ok: false,
      error: { code: 'analysis_parse_failed' },
    });

    const fallback = parseAnalysisResponse(`Some long analysis
FILENAME: !!!`);

    expect(fallback).toMatchObject({
      ok: true,
      value: { description: 'Some long analysis\nFILENAME: !!!', suggestedFilename: 'video', tags: [] },
    });
    expect(normalizeKebabSlug('!!!')).toBe('video');
  });

  it('tolerates missing and malformed tags without failing analysis', () => {
    const missing = parseAnalysisResponse('DESCRIPTION: A clip\nFILENAME: a-clip');
    const malformed = parseAnalysisResponse('DESCRIPTION: A clip\nFILENAME: a-clip\nTAGS: !!!, Drone Shot, @@@');

    expect(missing).toMatchObject({ ok: true, value: { tags: [] } });
    expect(malformed).toMatchObject({ ok: true, value: { tags: ['drone-shot'] } });
  });

  it('normalizes, dedupes, truncates and caps parsed tags', () => {
    expect(parseTagsLine('One Tag, one-tag, TWO_TAG, tag-4, tag-5, tag-6, tag-7, tag-8, tag-9, tag-10, tag-11, tag-12, tag-13'))
      .toEqual(['one-tag', 'two-tag', 'tag-4', 'tag-5', 'tag-6', 'tag-7', 'tag-8', 'tag-9', 'tag-10', 'tag-11', 'tag-12', 'tag-13']);
    expect(parseTagsLine('abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz')).toEqual(['abcdefghijklmnopqrstuvwxyzabcdefghijklmn']);
  });
});

describe('process pipeline resume behavior', () => {
  const cases: ReadonlyArray<{ status: VideoStatus; expectedStep: string | null; seed: (fs: InMemoryFileSystem) => void }> = [
    { status: 'pending', expectedStep: 'extracting_frames', seed: () => undefined },
    { status: 'frames_extracted', expectedStep: 'extracting_audio', seed: seedFrames },
    {
      status: 'audio_extracted',
      expectedStep: 'transcribing_audio',
      seed: (fs) => {
        seedFrames(fs);
        fs.addFile(tempAudioPath(fs, videoPath), { content: 'audio' });
      },
    },
    {
      status: 'transcribed',
      expectedStep: 'analyzing_with_claude',
      seed: (fs) => {
        seedFrames(fs);
        seedTranscript(fs);
      },
    },
    {
      status: 'analyzed',
      expectedStep: 'renaming_video',
      seed: (fs) => {
        seedFrames(fs);
        seedSummary(fs);
      },
    },
    { status: 'completed', expectedStep: null, seed: () => undefined },
  ];

  for (const entry of cases) {
    it(`resumes from ${entry.status}`, async () => {
      const deps = makeDeps(entry.status);
      const progress: string[] = [];
      entry.seed(deps.fs);

      const result = await processVideoPipeline(deps, baseInput, {
        signal: idleSignal,
        reportProgress: (event) => {
          progress.push(event.step);
          return Promise.resolve({ ok: true, value: undefined });
        },
      });

      expect(result).toMatchObject({ ok: true, value: { status: 'completed' } });
      expect(progress[0] ?? null).toBe(entry.expectedStep);
    });
  }

  it('inspects error artifacts and resumes at analysis when frames and transcript are present', async () => {
    const deps = makeDeps('error');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);

    const events: string[] = [];
    const result = await processVideoPipeline(deps, baseInput, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push(event.step);
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(result).toMatchObject({ ok: true });
    expect(events[0]).toBe('analyzing_with_claude');
    expect(deps.media.audioInputs).toHaveLength(0);
    expect(deps.transcriber.inputs).toHaveLength(0);
    expect(deps.analyzer.inputs[0]?.transcript).toBe('existing transcript');
  });

  it('passes a freshly transcribed local transcript to the analyzer', async () => {
    const deps = makeDeps('pending');

    const result = await processVideoPipeline(deps, { ...baseInput, skipRename: true, skipRenameExplicit: true });

    expect(result).toMatchObject({ ok: true });
    expect(deps.analyzer.inputs[0]?.transcript).toBe('transcript');
  });

  it('runs the native gemini path: skips frames and whisper, stores transcript and surfaces usage', async () => {
    const deps = makeDeps('pending');
    await deps.config.set(
      { kind: 'folder', folder: '/work' },
      'analyzer_provider',
      JSON.stringify(defaultGeminiNativeProvider('gemini-3.6-flash')),
    );
    deps.analyzer.rawResponse = 'DESCRIPTION: A boat museum hall.\nFILENAME: boat-museum-hall\nTAGS: boat, museum\nTRANSCRIPT:\n[00:00] czesc';
    deps.analyzer.usage = geminiUsageAccounting(
      { promptTokens: 1700, candidatesTokens: 800, thoughtsTokens: 100 },
      'gemini-3.6-flash',
    );
    deps.analyzer.transcript = { text: 'czesc', segments: [{ start: 0, end: 1, text: 'czesc' }] };

    const events: Array<{ step: string; data?: Record<string, unknown> | undefined }> = [];
    const result = await processVideoPipeline(deps, { ...baseInput, skipRename: true, skipRenameExplicit: true }, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push({ step: event.step, data: event.data });
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        status: 'completed',
        costEstimate: { kind: 'estimate', model: 'gemini-3.6-flash', estimatedCostUsd: 0.0093 },
      },
    });
    expect(deps.media.frameInputs).toHaveLength(0);
    expect(deps.media.audioInputs).toHaveLength(0);
    expect(deps.transcriber.inputs).toHaveLength(0);
    expect(deps.analyzer.inputs[0]?.framePaths).toEqual([]);
    expect(deps.analyzer.inputs[0]?.transcript).toBeNull();
    const usageEvent = events.find((event) => event.data?.usage !== undefined);
    expect(usageEvent?.data?.model).toBe('gemini-3.6-flash');
    const txt = await deps.fs.readTextFile('/work/transcripts/Clip One.txt');
    expect(txt.ok && txt.value).toContain('czesc');
    const json = await deps.fs.readTextFile('/work/transcripts/Clip One.json');
    expect(json.ok && json.value).toContain('"start": 0');
    expect(deps.spendLedger.entries).toHaveLength(1);
    expect(deps.spendLedger.entries[0]).toMatchObject({
      provider: 'gemini',
      model: 'gemini-3.6-flash',
      videoPath,
      runId: null,
      estimatedCostUsd: 0.0093,
    });
    const summary = await deps.fs.readTextFile('/work/summaries/Clip One.json');
    expect(summary.ok && summary.value).toContain('"costEstimate"');
  });

  it('runs the native gemini path with rename and no transcript or usage', async () => {
    const deps = makeDeps('pending');
    await deps.config.set(
      { kind: 'folder', folder: '/work' },
      'analyzer_provider',
      JSON.stringify(defaultGeminiNativeProvider('gemini-flash-lite-latest')),
    );
    deps.analyzer.rawResponse = 'DESCRIPTION: A litter bin.\nFILENAME: litter-bin\nTAGS: bin';

    const result = await processVideoPipeline(deps, baseInput);

    expect(result).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(deps.media.frameInputs).toHaveLength(0);
    expect(deps.transcriber.inputs).toHaveLength(0);
    if (!result.ok) return;
    expect(result.value.video).toContain('litter-bin');
  });

  it('still produces a grid thumbnail for the native gemini path by seeking the source video, even without an extracted frame', async () => {
    const deps = makeDeps('pending');
    await deps.config.set(
      { kind: 'folder', folder: '/work' },
      'analyzer_provider',
      JSON.stringify(defaultGeminiNativeProvider('gemini-3.6-flash')),
    );
    deps.analyzer.rawResponse = 'DESCRIPTION: A boat museum hall.\nFILENAME: boat-museum-hall\nTAGS: boat, museum';

    const result = await processVideoPipeline(deps, { ...baseInput, skipRename: true, skipRenameExplicit: true });

    expect(result).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(deps.media.frameInputs).toHaveLength(0);
    expect(deps.media.thumbnailInputs).toContainEqual(expect.objectContaining({
      videoPath,
      thumbnailPath: '/work/.ai-video-cataloger/thumbnails/Clip One.grid.jpg',
      seekPercent: 0.25,
      width: 512,
      height: 512,
      fit: 'cover',
    }));
  });

  it('does not extract audio when whisper is skipped', async () => {
    const deps = makeDeps('pending');

    const events: string[] = [];
    const result = await processVideoPipeline(deps, { ...baseInput, whisper: 'skip', whisperExplicit: true }, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push(event.step);
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(result).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(events).toEqual([
      'extracting_frames',
      'extracting_audio',
      'transcribing_audio',
      'analyzing_with_claude',
      'renaming_video',
    ]);
    expect(deps.media.audioInputs).toHaveLength(0);
    expect(deps.transcriber.inputs).toHaveLength(0);
    expect(deps.analyzer.inputs[0]?.transcript).toBeNull();
  });

  it('advances a silent video without transcription and analyzes with the no-transcript branch', async () => {
    const deps = makeDeps('pending');
    deps.media.hasAudio = false;

    const result = await processVideoPipeline(deps, { ...baseInput, skipRename: true, skipRenameExplicit: true });
    const videos = await deps.catalogs.repo('/work').listVideos();

    expect(result).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(deps.media.audioInputs).toHaveLength(1);
    expect(deps.transcriber.inputs).toHaveLength(0);
    expect(deps.analyzer.inputs[0]?.transcript).toBeNull();
    expect(videos).toMatchObject({ ok: true, value: [{ status: 'completed' }] });
  });

  it('resumes errored frame-only rows without audio extraction when whisper is skipped', async () => {
    const deps = makeDeps('error');
    seedFrames(deps.fs);

    const events: string[] = [];
    const result = await processVideoPipeline(deps, { ...baseInput, whisper: 'skip', whisperExplicit: true }, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push(event.step);
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(result).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(events[0]).toBe('extracting_audio');
    expect(deps.media.frameInputs).toHaveLength(0);
    expect(deps.media.audioInputs).toHaveLength(0);
    expect(deps.transcriber.inputs).toHaveLength(0);
  });

  it('inspects error artifacts and resumes at audio when frames are complete', async () => {
    const deps = makeDeps('error');
    seedFrames(deps.fs);

    const events: string[] = [];
    await processVideoPipeline(deps, baseInput, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push(event.step);
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(events[0]).toBe('extracting_audio');
    expect(deps.media.frameInputs).toHaveLength(0);
    expect(deps.media.audioInputs).toHaveLength(1);
  });

  it('re-extracts frames when retry artifacts are partial', async () => {
    const deps = makeDeps('error');
    deps.fs.addFile('/work/frames/Clip One/frame-001.jpg');

    const events: string[] = [];
    await processVideoPipeline(deps, baseInput, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push(event.step);
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(events[0]).toBe('extracting_frames');
    expect(deps.media.frameInputs).toHaveLength(1);
  });

  it('updates a hash-matched stale path before pipeline steps run', async () => {
    const deps = makeDeps('pending');
    deps.catalogs.repo('/work').setVideos([
      videoFixture({
        originalPath: '/work/dead-original.mp4',
        originalName: 'dead-original.mp4',
        fileHash: 'hash-clip',
        status: 'pending',
      }),
    ]);

    const result = await processVideoPipeline(deps, {
      ...baseInput,
      whisper: 'skip',
      whisperExplicit: true,
      skipRename: true,
      skipRenameExplicit: true,
    });
    const videos = await deps.catalogs.repo('/work').listVideos();

    expect(result).toMatchObject({ ok: true, value: { path: videoPath, status: 'completed' } });
    expect(deps.media.frameInputs[0]?.videoPath).toBe(videoPath);
    expect(videos).toMatchObject({ ok: true, value: [{ originalPath: videoPath, status: 'completed' }] });
  });

  it('skips existing transcripts and cleans up temp audio after transcription', async () => {
    const deps = makeDeps('frames_extracted');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);

    await processVideoPipeline(deps, baseInput);

    expect(deps.media.audioInputs).toHaveLength(0);
    expect(deps.transcriber.inputs).toHaveLength(0);

    const audioDeps = makeDeps('frames_extracted');
    seedFrames(audioDeps.fs);
    await processVideoPipeline(audioDeps, baseInput);

    const audioPath = tempAudioPath(audioDeps.fs, videoPath);
    expect(audioDeps.transcriber.inputs[0]?.audioPath).toBe(audioPath);
    await expect(audioDeps.fs.exists(audioPath)).resolves.toEqual({
      ok: true,
      value: false,
    });
  });

  it('writes debug logs before parse failures and stores error status', async () => {
    const deps = makeDeps('transcribed');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);
    deps.analyzer.rawResponse = 'DESCRIPTION: no filename here';

    const result = await processVideoPipeline(deps, baseInput);
    const videos = await deps.catalogs.repo('/work').listVideos();
    const debug = await deps.fs.readTextFile('/work/summaries/Clip One-debug.log');
    const summary = await deps.fs.exists('/work/summaries/Clip One.json');

    expect(result).toMatchObject({ ok: false, error: { code: 'analysis_parse_failed' } });
    expect(videos).toMatchObject({ ok: true, value: [{ status: 'error' }] });
    expect(debug).toMatchObject({ ok: true, value: expect.stringContaining('DESCRIPTION: no filename here') });
    expect(summary).toEqual({ ok: true, value: false });
  });

  it('returns analysis_parse_failed when resuming analyzed without valid summary JSON', async () => {
    const missingDeps = makeDeps('analyzed');
    const missing = await processVideoPipeline(missingDeps, baseInput);

    expect(missing).toMatchObject({ ok: false, error: { code: 'analysis_parse_failed' } });

    const invalidDeps = makeDeps('analyzed');
    invalidDeps.fs.addFile('/work/summaries/Clip One.json', { content: '{"suggestedFilename": 42}' });
    const invalid = await processVideoPipeline(invalidDeps, baseInput);

    expect(invalid).toMatchObject({ ok: false, error: { code: 'analysis_parse_failed' } });
  });

  it('deletes temp audio when whisper mode skips transcription', async () => {
    const deps = makeDeps('audio_extracted');
    seedFrames(deps.fs);
    const audioPath = tempAudioPath(deps.fs, videoPath);
    deps.fs.addFile(audioPath, { content: 'audio' });

    await processVideoPipeline(deps, { ...baseInput, whisper: 'skip', whisperExplicit: true });

    expect(deps.transcriber.inputs).toHaveLength(0);
    await expect(deps.fs.exists(audioPath)).resolves.toEqual({
      ok: true,
      value: false,
    });
  });

  it('re-extracts a missing temp WAV when resuming from audio_extracted', async () => {
    const deps = makeDeps('audio_extracted');
    seedFrames(deps.fs);

    await processVideoPipeline(deps, baseInput);

    expect(deps.media.audioInputs).toHaveLength(1);
    expect(deps.transcriber.inputs[0]?.audioPath).toBe(tempAudioPath(deps.fs, videoPath));
  });

  it('uses distinct temp WAV paths for same-named videos in different folders', () => {
    const fs = new InMemoryFileSystem('/work');

    const first = tempAudioPath(fs, '/work/one/clip.mp4');
    const second = tempAudioPath(fs, '/work/two/clip.mp4');

    expect(first).not.toBe(second);
    expect(first).toMatch(/-clip\.wav$/);
    expect(second).toMatch(/-clip\.wav$/);
  });
});

describe('duration-based frame sampling', () => {
  const input = { ...baseInput, skipRename: true, skipRenameExplicit: true, whisper: 'skip', whisperExplicit: true } as const;
  const sourceProbes = (media: InMemoryMedia) => media.mediaProbeInputs.filter(({ videoPath: source }) => !source.endsWith('.jpg'));
  const summaryPath = (configId: string): string => `/work/.ai-video-cataloger/variants/hash-clip/${configId}/summary.json`;

  it.each([[120, 4], [24_000, 24]] as const)('uses the right count for duration %s with one probe', async (duration, count) => {
    const deps = makeDeps();
    const globalCatalog = new InMemoryGlobalCatalogStore();
    deps.media.durations.set(videoPath, duration);
    const result = await processVideoPipeline({ ...deps, globalCatalog }, { ...input, framesMode: 'rate' });
    if (!result.ok) throw new Error(result.error.message);
    expect(sourceProbes(deps.media)).toEqual([{ videoPath }]);
    expect(deps.media.frameInputs).toMatchObject([{ videoPath, frameCount: count, durationSeconds: duration }]);
    expect(deps.analyzer.inputs[0]?.framePaths).toHaveLength(count);
    expect(await globalCatalog.getFile('hash-clip')).toMatchObject({ ok: true, value: { durationS: duration } });
    const summary = await deps.fs.readTextFile(summaryPath(result.value.configId));
    expect(summary.ok && summary.value !== null && JSON.parse(summary.value)).toHaveProperty('frameCount', count);
  });

  it('records a failed rate probe on a new clip without extracting frames', async () => {
    const deps = { ...makeDeps(), catalogs: new InMemoryCatalogs() };
    const failure = appError('processing_error', 'Could not probe source');
    deps.media.probeFailures.set(videoPath, failure);

    expect(await processVideoPipeline(deps, { ...input, framesMode: 'rate' })).toEqual({ ok: false, error: failure });
    expect(await deps.catalogs.repo('/work').findVideoByPath(videoPath)).toMatchObject({
      ok: true, value: { status: 'error', errorMessage: failure.message },
    });
    expect(deps.media.frameInputs).toEqual([]);
  });

  it('records the extraction error when the rate probe cannot determine a duration', async () => {
    const deps = { ...makeDeps(), catalogs: new InMemoryCatalogs() };
    const failure = appError('processing_error', 'Could not determine video duration');
    deps.media.durations.set(videoPath, null);
    deps.media.frameFailures.set(videoPath, failure);

    expect(await processVideoPipeline(deps, { ...input, framesMode: 'rate' })).toEqual({ ok: false, error: failure });
    expect(sourceProbes(deps.media)).toEqual([{ videoPath }]);
    expect(deps.media.frameInputs).toMatchObject([{ videoPath, durationSeconds: null }]);
    expect(await deps.catalogs.repo('/work').findVideoByPath(videoPath)).toMatchObject({
      ok: true, value: { status: 'error', errorMessage: failure.message },
    });
    expect(deps.analyzer.inputs).toEqual([]);
  });

  it('reuses the sampling probe after renaming the source to index its metadata', async () => {
    const deps = { ...makeDeps(), globalCatalog: new InMemoryGlobalCatalogStore() };
    deps.media.durations.set(videoPath, 120);
    deps.media.dimensions.set(videoPath, { width: 1920, height: 1080 });
    const result = await processVideoPipeline(deps, { ...input, skipRename: false, framesMode: 'rate' });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.path).not.toBe(videoPath);
    expect(sourceProbes(deps.media)).toEqual([{ videoPath }]);
    expect(await deps.globalCatalog.getFile('hash-clip')).toMatchObject({
      ok: true, value: { durationS: 120, width: 1920, height: 1080 },
    });
  });

  it('adds a rate variant, shares the fixed sample by count, and skips before probing', async () => {
    const deps = { ...makeDeps(), globalCatalog: new InMemoryGlobalCatalogStore() };
    await deps.config.set({ kind: 'home' }, 'frames_mode', 'rate');
    deps.media.durations.set(videoPath, 120);
    const fixed = await processVideoPipeline(deps, { ...input, frames: 4, framesExplicit: true });
    if (!fixed.ok) throw new Error(fixed.error.message);
    const fixedSummary = await deps.fs.readTextFile(summaryPath(fixed.value.configId));
    expect(fixedSummary.ok && fixedSummary.value !== null && JSON.parse(fixedSummary.value)).not.toHaveProperty('frameCount');
    expect(sourceProbes(deps.media)).toEqual([{ videoPath }]);
    expect(deps.media.frameInputs[0]).not.toHaveProperty('durationSeconds');

    const rate = await processVideoPipeline(deps, input);
    if (!rate.ok) throw new Error(rate.error.message);
    expect(rate.value.configId).not.toBe(fixed.value.configId);
    expect(rate.value.selectedConfigId).toBe(fixed.value.configId);
    expect(deps.analyzer.inputs.map((call) => call.framePaths.length)).toEqual([4, 4]);
    expect(deps.media.frameInputs).toHaveLength(1);
    expect(sourceProbes(deps.media)).toHaveLength(2);
    expect(await deps.globalCatalog.listVariants('hash-clip')).toMatchObject({ ok: true, value: expect.arrayContaining([
      expect.objectContaining({ configId: fixed.value.configId, descriptor: expect.objectContaining({ frames: 4 }) }),
      expect.objectContaining({ configId: rate.value.configId, descriptor: expect.objectContaining({ frames_mode: 'rate' }) }),
    ]) });

    const probeFailure = appError('processing_error', 'Could not probe source');
    deps.media.probeFailures.set(videoPath, probeFailure);
    expect(await processVideoPipeline(deps, input)).toMatchObject({ ok: true, value: { configId: rate.value.configId } });
    expect(sourceProbes(deps.media)).toHaveLength(2);
    expect(await processVideoPipeline(deps, { ...input, force: true })).toEqual({ ok: false, error: probeFailure });
    expect(sourceProbes(deps.media)).toHaveLength(3);
    expect(deps.analyzer.inputs).toHaveLength(2);
  });

  it.each([false, true])('uses name-based outputs without variant addressing (global store: %s)', async (hasGlobal) => {
    const deps = makeDeps();
    deps.fs.addFile(videoPath, { size: 1000 });
    deps.media.durations.set(videoPath, 120);
    deps.media.frameLimits.set(videoPath, 2);
    const processingDeps = hasGlobal ? { ...deps, globalCatalog: new InMemoryGlobalCatalogStore() } : deps;
    const rateInput = { ...input, framesMode: 'rate' } as const;
    const result = await processVideoPipeline(processingDeps, rateInput);
    expect(result).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(deps.media.frameInputs).toMatchObject([{ outputDirectory: '/work/frames/Clip One', frameCount: 4 }]);
    expect(deps.analyzer.inputs[0]?.framePaths).toHaveLength(2);
    expect(await deps.fs.isFile('/work/summaries/Clip One.json')).toEqual({ ok: true, value: true });
    expect(await processVideoPipeline(processingDeps, rateInput)).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(sourceProbes(deps.media)).toEqual([{ videoPath }]);
    expect(deps.media.frameInputs).toHaveLength(1);
  });
});

describe('process pipeline global catalog idempotency', () => {
  const folderId = '33333333-3333-4333-8333-333333333333';

  const seedForeignDriveArtifacts = (fs: InMemoryFileSystem): void => {
    fs.addFile('/work/.ai-video-cataloger/folder-id', {
      content: JSON.stringify({ folderId, schemaVersion: 1, createdAt: '2026-01-01T00:00:00.000Z' }),
    });
    const header = JSON.stringify({
      type: 'header',
      version: 1,
      folder: {
        folderId,
        currentPath: '/work',
        displayName: 'work',
        firstSeenAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: '2026-01-02T00:00:00.000Z',
      },
      exportedAt: '2026-01-02T00:00:00.000Z',
    });
    const record = JSON.stringify({
      type: 'record',
      file: {
        fingerprint: 'hash-clip',
        folderId,
        fileName: 'Clip One.mp4',
        size: 1000,
        durationS: null,
        gpsLat: null,
        gpsLon: null,
        processedAt: '2026-01-02T00:00:00.000Z',
        analyzer: 'claude',
        model: null,
      },
      analysis: {
        fingerprint: 'hash-clip',
        finalName: null,
        description: 'Done elsewhere',
        transcript: null,
        language: null,
        tags: [],
      },
    });
    fs.addFile('/work/.ai-video-cataloger/catalog.ndjson', { content: `${header}\n${record}\n` });
  };

  it('imports a legacy folder snapshot and selects it over the index-only legacy record', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    seedForeignDriveArtifacts(deps.fs);

    const result = await processVideoPipeline({ ...deps, globalCatalog }, baseInput);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      status: 'completed',
      configId: expect.stringMatching(/^cfg_/),
      selectedConfigId: result.value.configId,
    });
    expect(deps.analyzer.inputs).toHaveLength(1);
    expect(deps.transcriber.inputs).toHaveLength(1);
    const analysis = await globalCatalog.getAnalysis('hash-clip');
    expect(analysis.ok && analysis.value?.description).toBe('A useful clip.');
    const variants = await globalCatalog.listVariants('hash-clip');
    expect(variants.ok && variants.value).toHaveLength(2);
    const legacyVariant = variants.ok ? variants.value.find((variant) => variant.configId === 'legacy') : undefined;
    expect(legacyVariant?.description).toBe('Done elsewhere');
  });

  it.each([
    { mode: 'a single file', batch: undefined },
    { mode: 'a drive run', batch: { current: 1, total: 2 } },
  ])('ends as cancelled but keeps the finished analysis when $mode is cancelled during its thumbnail', async ({ batch }) => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const controller = new AbortController();
    vi.spyOn(deps.media, 'thumbnailFromFrame').mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({ ok: false, error: appError('processing_error', 'FFmpeg was cancelled') });
    });
    const flushesBefore = globalCatalog.flushCount;

    const result = await processVideoPipeline({ ...deps, globalCatalog }, { ...baseInput, batch }, {
      signal: controller.signal,
      reportProgress: () => Promise.resolve(ok(undefined)),
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'processing_error', message: 'Job cancelled' } });
    expect(await deps.catalogs.repo('/work').listVideos()).toMatchObject({ ok: true, value: [{ status: 'completed' }] });
    expect(await globalCatalog.getAnalysis('hash-clip')).toMatchObject({ ok: true, value: { description: 'A useful clip.' } });
    expect(globalCatalog.flushCount).toBe(flushesBefore + 1);
  });

  it('stores the container creation time as the catalog capture instant', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    deps.media.createdAtUtc.set(videoPath, '2025-09-01T09:35:11.000Z');

    const result = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
    );

    expect(result.ok).toBe(true);
    const stored = await globalCatalog.getFile('hash-clip');
    expect(stored.ok && stored.value?.capturedAt).toBe('2025-09-01T09:35:11.000Z');
    expect(stored.ok && stored.value?.capturedAtSource).toBe('container');
  });

  it('leaves the capture instant empty when the container carries no creation time', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();

    const result = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
    );

    expect(result.ok).toBe(true);
    const stored = await globalCatalog.getFile('hash-clip');
    expect(stored.ok && stored.value?.capturedAt).toBeNull();
    expect(stored.ok && stored.value?.capturedAtSource).toBeNull();
  });

  it('materializes the legacy folder layout when a pre-variant legacy record is selected', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    seedForeignDriveArtifacts(deps.fs);

    const result = await processVideoPipeline({ ...deps, globalCatalog }, baseInput);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.selectedConfigId).toBe(result.value.configId);
    const newBase = deps.fs.basenameWithoutExtension(result.value.path);
    const summaryTxt = await deps.fs.isFile(`/work/summaries/${newBase}.txt`);
    const summaryJson = await deps.fs.isFile(`/work/summaries/${newBase}.json`);
    const framesDir = await deps.fs.isDirectory(`/work/frames/${newBase}`);
    const transcriptTxt = await deps.fs.isFile(`/work/transcripts/${newBase}.txt`);
    expect(summaryTxt).toMatchObject({ ok: true, value: true });
    expect(summaryJson).toMatchObject({ ok: true, value: true });
    expect(framesDir).toMatchObject({ ok: true, value: true });
    expect(transcriptTxt).toMatchObject({ ok: true, value: true });
  });

  it('projects the run\'s variant when the fingerprint has no catalog fingerprint', async () => {
    const fs = new RenamedFingerprintUnavailableFileSystem(videoPath);
    const deps = makeDeps('pending', fs);
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const events: Array<{ step: string; data: Record<string, unknown> | undefined }> = [];

    const result = await processVideoPipeline({ ...deps, globalCatalog }, baseInput, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push({ step: event.step, data: event.data });
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const newBase = deps.fs.basenameWithoutExtension(result.value.path);
    const summaryJson = await deps.fs.isFile(`/work/summaries/${newBase}.json`);
    expect(summaryJson).toMatchObject({ ok: true, value: true });
    expect(events).toContainEqual({
      step: 'catalog_index_skipped',
      data: { video: result.value.path, reason: 'fingerprint_unavailable', configId: result.value.configId },
    });
  });

  it('leaves an explicitly selected variant projected when a later configuration is processed', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    const first = await processVideoPipeline({ ...deps, globalCatalog }, input);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await processVideoPipeline({ ...deps, globalCatalog }, { ...input, provider: 'codex' });
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    expect(second.value.selectedConfigId).toBe(first.value.configId);
    const legacySummary = await deps.fs.readTextFile('/work/summaries/Clip One.json');
    const variantSummary = await deps.fs.readTextFile(
      `/work/.ai-video-cataloger/variants/hash-clip/${first.value.configId}/summary.json`,
    );
    expect(legacySummary.ok && legacySummary.value).not.toBeNull();
    expect(legacySummary).toEqual(variantSummary);
  });

  it('re-materializes a lost projection for the selected variant', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    const first = await processVideoPipeline({ ...deps, globalCatalog }, input);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const variantSummary = await deps.fs.readTextFile(
      `/work/.ai-video-cataloger/variants/hash-clip/${first.value.configId}/summary.json`,
    );
    await deps.fs.deletePath('/work/summaries');
    await deps.fs.deletePath('/work/frames');

    const second = await processVideoPipeline({ ...deps, globalCatalog }, { ...input, provider: 'codex' });

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.selectedConfigId).toBe(first.value.configId);
    const healedSummary = await deps.fs.readTextFile('/work/summaries/Clip One.json');
    expect(healedSummary).toEqual(variantSummary);
    const healedFrames = await deps.fs.isDirectory('/work/frames/Clip One');
    expect(healedFrames).toMatchObject({ ok: true, value: true });
  });

  it.each([false, true])('6hCrvVvrqp4FQV6m heals a legacy mirror on analysis write, canonical already exists: %s', async (split) => {
    const deps = makeDeps();
    const folder = '/work/Å-ring';
    const path = `${folder}/clip.mp4`;
    deps.fs.addFile(path, { hash: 'legacy-video', size: 1000 });
    deps.fs.markReadOnly(folder);
    deps.catalogs.repo(folder).markReadOnly();
    const legacy = legacyReadOnlyArtifactRoot(deps.fs, folder);
    const canonical = readOnlyArtifactRoot(deps.fs, folder);
    deps.fs.addFile(`${legacy.path}/summaries/previous.json`, { content: 'legacy-analysis' });
    deps.fs.addFile(`${legacy.path}/config.json`, { content: 'legacy-config' });
    if (split) deps.fs.addFile(`${canonical.path}/config.json`, { content: 'canonical-config' });
    const result = await processVideoPipeline({ ...deps, globalCatalog: new InMemoryGlobalCatalogStore() }, { ...baseInput, videoPath: path });
    expect(result).toMatchObject({ ok: true });
    expect(await deps.fs.exists(legacy.path)).toEqual({ ok: true, value: false });
    expect(await deps.fs.readTextFile(`${canonical.path}/summaries/previous.json`)).toEqual({ ok: true, value: 'legacy-analysis' });
    expect(await deps.fs.readTextFile(`${canonical.path}/config.json`)).toEqual({ ok: true, value: split ? 'canonical-config' : 'legacy-config' });
    const mirrors = await deps.fs.listDirectory(deps.fs.dirname(canonical.path));
    expect(mirrors.ok && mirrors.value.map((entry) => entry.name)).toEqual([deps.fs.basename(canonical.path)]);
  });

  it('keeps the source folder artifact-free in index-only mode', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    seedForeignDriveArtifacts(deps.fs);
    deps.catalogs.repo('/work').markReadOnly();

    const result = await processVideoPipeline({ ...deps, globalCatalog }, baseInput);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const newBase = deps.fs.basenameWithoutExtension(result.value.path);
    const legacySummary = await deps.fs.exists(`/work/summaries/${newBase}.json`);
    expect(legacySummary).toMatchObject({ ok: true, value: false });
    const mirror = readOnlyArtifactRoot(deps.fs, '/work').path;
    const mirroredSummary = await deps.fs.isFile(`${mirror}/summaries/${newBase}.json`);
    expect(mirroredSummary).toMatchObject({ ok: true, value: true });
  });

  it('skips only an existing configuration pair and reports its configId', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    const first = await processVideoPipeline({ ...deps, globalCatalog }, input);
    const events: Array<{ step: string; data: Record<string, unknown> | undefined }> = [];
    const second = await processVideoPipeline({ ...deps, globalCatalog }, input, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push({ step: event.step, data: event.data });
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(first).toMatchObject({
      ok: true,
      value: { configId: expect.stringMatching(/^cfg_/), selectedConfigId: expect.stringMatching(/^cfg_/) },
    });
    expect(second).toMatchObject({ ok: true, value: { configId: first.ok ? first.value.configId : '' } });
    expect(deps.analyzer.inputs).toHaveLength(1);
    const variants = await globalCatalog.listVariants('hash-clip');
    expect(variants.ok && variants.value).toHaveLength(1);
    expect(events).toContainEqual({
      step: 'catalog_index_skipped',
      data: {
        video: videoPath,
        reason: 'variant_exists',
        configId: first.ok ? first.value.configId : '',
      },
    });
  });

  it('does not skip an existing configuration whose canonical source and artifacts are gone', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    const first = await processVideoPipeline({ ...deps, globalCatalog }, input);
    expect(first.ok).toBe(true);

    await deps.fs.renamePath('/work', '/removed/work');
    deps.fs.addFile('/copy/Clip One.mp4', { size: 1000, hash: 'hash-clip' });
    const second = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...input, videoPath: '/copy/Clip One.mp4' },
    );
    const variants = await globalCatalog.listVariants('hash-clip');
    const indexed = await globalCatalog.getFile('hash-clip');
    const folders = await globalCatalog.listFolders();
    const copyFolder = folders.ok ? folders.value.find((entry) => entry.currentPath === '/copy') : undefined;

    expect(second).toMatchObject({ ok: true, value: { status: 'completed', configId: first.ok ? first.value.configId : '' } });
    expect(deps.analyzer.inputs).toHaveLength(2);
    expect(variants.ok && variants.value).toHaveLength(1);
    expect(indexed.ok && indexed.value?.folderId).toBe(copyFolder?.folderId);
  });

  it('keeps two configurations intact, reuses shared inputs, and does not select the later variant', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    deps.analyzer.rawResponse = 'DESCRIPTION: First variant\nFILENAME: first-variant\nTAGS: first';
    const first = await processVideoPipeline({ ...deps, globalCatalog }, input);
    deps.analyzer.rawResponse = 'DESCRIPTION: Second variant\nFILENAME: second-variant\nTAGS: second';
    const second = await processVideoPipeline({ ...deps, globalCatalog }, { ...input, provider: 'codex' });

    expect(first.ok && second.ok && first.value.configId).not.toBe(second.ok ? second.value.configId : '');
    expect(second).toMatchObject({
      ok: true,
      value: { selectedConfigId: first.ok ? first.value.configId : '' },
    });
    expect(deps.media.frameInputs).toHaveLength(1);
    expect(deps.transcriber.inputs).toHaveLength(1);
    const variants = await globalCatalog.listVariants('hash-clip');
    expect(variants.ok && variants.value.map((variant) => variant.description).sort()).toEqual([
      'First variant',
      'Second variant',
    ]);
  });

  it('reports cross-variant artifact reuse only for verbose processing', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    const first = await processVideoPipeline({ ...deps, globalCatalog }, input);
    const quietEvents: Array<{ step: string; data: Record<string, unknown> | undefined }> = [];
    await processVideoPipeline({ ...deps, globalCatalog }, { ...input, provider: 'codex' }, {
      signal: idleSignal,
      reportProgress: (event) => {
        quietEvents.push({ step: event.step, data: event.data });
        return Promise.resolve({ ok: true, value: undefined });
      },
    });
    const verboseEvents: Array<{ step: string; data: Record<string, unknown> | undefined }> = [];
    const third = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...input, provider: 'cursor-agent', verbose: true },
      {
        signal: idleSignal,
        reportProgress: (event) => {
          verboseEvents.push({ step: event.step, data: event.data });
          return Promise.resolve({ ok: true, value: undefined });
        },
      },
    );

    expect(quietEvents.some((event) => event.step === 'artifact_reused')).toBe(false);
    expect(verboseEvents.filter((event) => event.step === 'artifact_reused')).toEqual([
      {
        step: 'artifact_reused',
        data: {
          kind: 'frames',
          configId: third.ok ? third.value.configId : '',
          sourceConfigId: first.ok ? first.value.configId : '',
        },
      },
      {
        step: 'artifact_reused',
        data: {
          kind: 'transcript',
          configId: third.ok ? third.value.configId : '',
          sourceConfigId: first.ok ? first.value.configId : '',
        },
      },
    ]);
  });

  it('force replaces only the addressed configuration variant', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    deps.analyzer.rawResponse = 'DESCRIPTION: Selected bytes\nFILENAME: selected-bytes';
    const selected = await processVideoPipeline({ ...deps, globalCatalog }, input);
    deps.analyzer.rawResponse = 'DESCRIPTION: Replace me\nFILENAME: replace-me';
    const replaceable = await processVideoPipeline({ ...deps, globalCatalog }, { ...input, provider: 'codex' });
    const before = selected.ok ? await globalCatalog.getVariant('hash-clip', selected.value.configId) : null;
    deps.analyzer.rawResponse = 'DESCRIPTION: Replaced\nFILENAME: replaced';
    const forced = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...input, provider: 'codex', force: true },
    );
    const after = selected.ok ? await globalCatalog.getVariant('hash-clip', selected.value.configId) : null;
    const replaced = replaceable.ok
      ? await globalCatalog.getVariant('hash-clip', replaceable.value.configId)
      : null;

    expect(forced).toMatchObject({
      ok: true,
      value: {
        configId: replaceable.ok ? replaceable.value.configId : '',
        selectedConfigId: selected.ok ? selected.value.configId : '',
      },
    });
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(replaced !== null && replaced.ok && replaced.value?.description).toBe('Replaced');
    const variants = await globalCatalog.listVariants('hash-clip');
    expect(variants.ok && variants.value).toHaveLength(2);
  });

  it('does not resume from frames or transcripts keyed to another configuration', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    deps.analyzer.rawResponse = 'DESCRIPTION: missing filename';
    const failed = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
    );
    deps.analyzer.rawResponse = 'DESCRIPTION: Clean resume\nFILENAME: clean-resume';
    deps.transcriber.transcript = 'second transcript';
    const resumed = await processVideoPipeline(
      { ...deps, globalCatalog },
      {
        ...baseInput,
        frames: 4,
        framesExplicit: true,
        whisperModel: 'small',
        whisperModelExplicit: true,
        skipRename: true,
        skipRenameExplicit: true,
      },
    );

    expect(failed).toMatchObject({ ok: false, error: { code: 'analysis_parse_failed' } });
    expect(resumed).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(deps.media.frameInputs.map((entry) => entry.frameCount)).toEqual([3, 4]);
    expect(deps.transcriber.inputs).toHaveLength(2);
    expect(deps.analyzer.inputs[1]?.framePaths).toHaveLength(4);
    expect(deps.analyzer.inputs[1]?.transcript).toBe('second transcript');
  });

  it('stores reported analyzer usage on the variant', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    await deps.config.set(
      { kind: 'folder', folder: '/work' },
      'analyzer_provider',
      JSON.stringify(defaultGeminiNativeProvider('gemini-3.6-flash')),
    );
    deps.analyzer.rawResponse = 'DESCRIPTION: Native usage\nFILENAME: native-usage';
    deps.analyzer.usage = geminiUsageAccounting(
      { promptTokens: 100, candidatesTokens: 20, thoughtsTokens: 5 },
      'gemini-3.6-flash',
    );
    const result = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
    );
    const variant = result.ok ? await globalCatalog.getVariant('hash-clip', result.value.configId) : null;

    expect(result).toMatchObject({ ok: true });
    expect(variant !== null && variant.ok && variant.value?.usage).toMatchObject({
      promptTokens: 100,
      billedOutputTokens: 25,
      totalTokens: 125,
    });
  });

  it('treats output language and prompt version changes as new configurations', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    const first = await processVideoPipeline({ ...deps, globalCatalog }, input);
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'output_language', 'pl');
    const languageChanged = await processVideoPipeline({ ...deps, globalCatalog }, input);
    deps.analyzer.analysisPromptVersion = 2;
    const promptChanged = await processVideoPipeline({ ...deps, globalCatalog }, input);
    const variants = await globalCatalog.listVariants('hash-clip');

    const ids = [first, languageChanged, promptChanged].map((result) => result.ok ? result.value.configId : '');
    expect(new Set(ids).size).toBe(3);
    expect(variants.ok && variants.value).toHaveLength(3);
    expect(deps.analyzer.inputs).toHaveLength(3);
    expect(deps.media.frameInputs).toHaveLength(1);
    expect(deps.transcriber.inputs).toHaveLength(1);
  });

  it('resolves tag_language from output_language, passes it to the analyzer, and separates configIds when it diverges', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'output_language', 'pl');
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    const inherited = await processVideoPipeline({ ...deps, globalCatalog }, input);

    expect(deps.analyzer.inputs[0]?.outputLanguage).toBe('pl');
    expect(deps.analyzer.inputs[0]?.tagLanguage).toBe('pl');

    await deps.config.set({ kind: 'folder', folder: '/work' }, 'tag_language', 'en');
    const pinned = await processVideoPipeline({ ...deps, globalCatalog }, input);

    expect(deps.analyzer.inputs[1]?.outputLanguage).toBe('pl');
    expect(deps.analyzer.inputs[1]?.tagLanguage).toBe('en');
    expect(inherited.ok && pinned.ok && inherited.value.configId).not.toBe(pinned.ok ? pinned.value.configId : '');
  });

  it('passes the home-scoped UI language to the analyzer without resolving the stored auto token', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    await deps.config.set({ kind: 'home' }, 'ui_language', 'pl');

    const result = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
    );
    const variant = result.ok ? await globalCatalog.getVariant('hash-clip', result.value.configId) : null;

    expect(deps.analyzer.inputs[0]?.uiLanguage).toBe('pl');
    expect(variant !== null && variant.ok && variant.value?.descriptor).toMatchObject({ output_language: 'auto' });
  });

  it('reprocesses an auto-language video after the UI language changes without changing config identity', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    await deps.config.set({ kind: 'home' }, 'ui_language', 'en');

    const english = await processVideoPipeline({ ...deps, globalCatalog }, input);
    await deps.config.set({ kind: 'home' }, 'ui_language', 'pl');
    const polish = await processVideoPipeline({ ...deps, globalCatalog }, input);

    expect(english.ok && polish.ok && polish.value.configId).toBe(english.ok ? english.value.configId : '');
    expect(deps.analyzer.inputs.map((entry) => entry.uiLanguage)).toEqual(['en', 'pl']);
  });

  it('reprocesses recovered auto-language analysis after the UI language changes', async () => {
    const deps = makeDeps('pending');
    const source = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    await deps.config.set({ kind: 'home' }, 'ui_language', 'en');

    const english = await processVideoPipeline({ ...deps, globalCatalog: source }, input);
    const folders = await source.listFolders();
    expect(english.ok).toBe(true);
    expect(folders.ok && folders.value).toHaveLength(1);
    if (!folders.ok || folders.value[0] === undefined) return;
    const sourceResolution = english.ok
      ? await source.getVariantLanguageResolution('hash-clip', english.value.configId)
      : null;
    expect(sourceResolution).toEqual({ ok: true, value: { outputLanguage: 'en', tagLanguage: 'en' } });
    expect(await exportFolderSnapshot({ globalCatalog: source, fs: deps.fs }, folders.value[0])).toMatchObject({ ok: true });
    const snapshot = await deps.fs.readTextFile(folderSnapshotPath(deps.fs, '/work'));
    expect(snapshot.ok && snapshot.value).toContain('"resolvedOutputLanguage":"en"');
    expect(snapshot.ok && snapshot.value).toContain('"resolvedTagLanguage":"en"');

    const recovered = new InMemoryGlobalCatalogStore();
    expect(await importFolderSnapshot({ globalCatalog: recovered, fs: deps.fs }, '/work')).toMatchObject({ ok: true });
    const recoveredResolution = english.ok
      ? await recovered.getVariantLanguageResolution('hash-clip', english.value.configId)
      : null;
    expect(recoveredResolution).toEqual({ ok: true, value: { outputLanguage: 'en', tagLanguage: 'en' } });
    await deps.config.set({ kind: 'home' }, 'ui_language', 'pl');
    const polish = await processVideoPipeline({ ...deps, globalCatalog: recovered }, input);

    expect(polish.ok && english.ok && polish.value.configId).toBe(english.ok ? english.value.configId : '');
    expect(deps.analyzer.inputs.map((entry) => entry.uiLanguage)).toEqual(['en', 'pl']);
  });

  it('reprocesses a video when only tag_language is auto after the UI language changes', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'output_language', 'en');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'tag_language', 'auto');
    await deps.config.set({ kind: 'home' }, 'ui_language', 'en');

    const english = await processVideoPipeline({ ...deps, globalCatalog }, input);
    await deps.config.set({ kind: 'home' }, 'ui_language', 'pl');
    const polish = await processVideoPipeline({ ...deps, globalCatalog }, input);

    expect(english.ok && polish.ok && polish.value.configId).toBe(english.ok ? english.value.configId : '');
    expect(deps.analyzer.inputs.map((entry) => entry.uiLanguage)).toEqual(['en', 'pl']);
    expect(deps.analyzer.inputs.map((entry) => entry.outputLanguage)).toEqual(['en', 'en']);
    expect(deps.analyzer.inputs.map((entry) => entry.tagLanguage)).toEqual(['auto', 'auto']);
  });

  it('keeps an explicitly pinned video output and tag language satisfied after a UI language change', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    const input = { ...baseInput, skipRename: true, skipRenameExplicit: true };
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'output_language', 'en');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'tag_language', 'pl');
    await deps.config.set({ kind: 'home' }, 'ui_language', 'en');

    await processVideoPipeline({ ...deps, globalCatalog }, input);
    await deps.config.set({ kind: 'home' }, 'ui_language', 'pl');
    await processVideoPipeline({ ...deps, globalCatalog }, input);

    expect(deps.analyzer.inputs).toHaveLength(1);
  });

  it('reprocesses an already indexed fingerprint when force is set', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    await globalCatalog.upsertAnalysis({
      fingerprint: 'hash-clip',
      finalName: null,
      description: 'old',
      transcript: null,
      language: null,
      tags: [],
    });

    const result = await processVideoPipeline({ ...deps, globalCatalog }, { ...baseInput, force: true });

    expect(result.ok).toBe(true);
    expect(deps.analyzer.inputs).toHaveLength(1);
  });

  it('records analyzer tags and GPS coordinates in the global catalog', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    deps.analyzer.rawResponse = 'DESCRIPTION: A clip.\nFILENAME: gps-clip\nTAGS: DJI Drone, Coastal Cliff, Wide Shot';
    deps.media.durations.set('/work/Clip One.mp4', 42);
    deps.media.locations.set('/work/Clip One.mp4', { gpsLat: 69.6492, gpsLon: 18.9553 });

    const result = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
    );

    const file = await globalCatalog.getFile('hash-clip');
    const analysis = await globalCatalog.getAnalysis('hash-clip');
    expect(result.ok).toBe(true);
    expect(file.ok && file.value).toMatchObject({ durationS: 42, gpsLat: 69.6492, gpsLon: 18.9553 });
    expect(analysis.ok && analysis.value?.tags).toEqual(['dji-drone', 'coastal-cliff', 'wide-shot']);
  });

  it('flushes the global catalog to disk when a single-file job completes', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();

    const result = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
    );

    expect(result.ok).toBe(true);
    expect(globalCatalog.flushCount).toBeGreaterThan(0);
  });

  it('warns about frames that could not be extracted and still completes the analysis', async () => {
    const deps = makeDeps('pending');
    deps.media.missingFrames.set(videoPath, [{ frame: 4, reason: 'no output' }, { frame: 6, reason: 'late' }]);
    const events: JobProgress[] = [];

    const result = await processVideoPipeline(deps, baseInput, {
      signal: idleSignal,
      reportProgress: (event) => {
        events.push(event);
        return Promise.resolve({ ok: true, value: undefined });
      },
    });

    expect(result.ok).toBe(true);
    expect(events).toContainEqual({
      step: 'extracting_frames',
      current: 1,
      total: 1,
      data: { video: videoPath, warning: 'Extracted 3 of 5 frames; missing 4, 6: no output' },
    });
  });

  it('leaves the video status alone when the sampling probe is cancelled', async () => {
    const deps = makeDeps('pending');
    const controller = new AbortController();
    const probe = vi.spyOn(deps.media, 'probe').mockImplementation((input) => {
      expect(input.signal).toBe(controller.signal);
      controller.abort();
      return Promise.resolve({ ok: false, error: appError('processing_error', 'ffprobe was cancelled') });
    });

    const result = await processVideoPipeline(
      deps,
      { ...baseInput, framesMode: 'rate' },
      { signal: controller.signal, reportProgress: () => Promise.resolve({ ok: true, value: undefined }) },
    );

    expect(result).toMatchObject({ ok: false, error: { message: 'Job cancelled' } });
    expect(probe).toHaveBeenCalledOnce();
    probe.mockRestore();
    expect(await scanFolder(deps, { folder: '/work' })).toMatchObject({ ok: true, value: { videos: [{ status: 'pending' }] } });
  });

  it('emits a warning event and does not index when the fingerprint cannot be computed', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    deps.fs.addFile('/work/Clip One.mp4', { size: 1000, mtimeMs: new Date('2024-05-06T12:00:00.000Z').getTime() });

    const events: string[] = [];
    const result = await processVideoPipeline(
      { ...deps, globalCatalog },
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
      {
        signal: idleSignal,
        reportProgress: (event) => {
          events.push(event.step);
          return Promise.resolve({ ok: true, value: undefined });
        },
      },
    );

    expect(result.ok).toBe(true);
    expect(events).toContain('catalog_index_skipped');
    const counts = await globalCatalog.counts();
    expect(counts.ok && counts.value.files).toBe(0);
  });
});

describe('process pipeline thumbnail generation', () => {
  it('writes the completed file\'s cover from the projected analysis frame', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();

    const result = await processVideoPipeline({ ...deps, globalCatalog }, {
      ...baseInput,
      skipRename: true,
      skipRenameExplicit: true,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const finalBase = deps.fs.basenameWithoutExtension(result.value.path);
    expect(deps.media.thumbnailFromFrameInputs).toEqual([
      expect.objectContaining({
        framePath: `/work/frames/${finalBase}/frame-001.jpg`,
        thumbnailPath: `/work/.ai-video-cataloger/thumbnails/${finalBase}.jpg`,
      }),
      expect.objectContaining({
        framePath: `/work/frames/${finalBase}/frame-001.jpg`,
        thumbnailPath: `/work/.ai-video-cataloger/thumbnails/${finalBase}.grid.jpg`,
        width: 512,
        height: 512,
        fit: 'cover',
      }),
    ]);
  });

  it('does not fail the pipeline when the best-effort thumbnail write fails', async () => {
    const deps = makeDeps('pending');
    const globalCatalog = new InMemoryGlobalCatalogStore();
    deps.media.failFromFrame = true;

    const result = await processVideoPipeline({ ...deps, globalCatalog }, {
      ...baseInput,
      skipRename: true,
      skipRenameExplicit: true,
    });

    expect(result.ok).toBe(true);
  });
});

describe('process pipeline rename and jobs', () => {
  it('rejects a concurrent process job for the same resolved video path', async () => {
    const deps = makeDeps('pending');
    const jobs = new InMemoryJobs();
    jobs.addJob({
      jobId: 'existing',
      kind: 'process',
      status: 'running',
      progress: null,
      progressEvents: [],
      error: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      resourceKey: videoPath,
    });

    const result = await enqueueProcess({ ...deps, jobs }, { ...baseInput, videoPath: './Clip One.mp4' });
    const records = await jobs.list();

    expect(result).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(records).toMatchObject({ ok: true, value: [{ jobId: 'existing' }] });
  });

  it('fails prerequisites before enqueueing or opening a catalog', async () => {
    const deps = makeDeps('pending');
    const jobs = new InMemoryJobs();
    deps.media.dependenciesValue = [
      { name: 'ffmpeg', available: false, version: null, source: null, path: null, installHint: 'Install ffmpeg' },
    ];

    const result = await enqueueProcess({ ...deps, jobs }, baseInput);
    const records = await jobs.list();

    expect(result).toMatchObject({ ok: false, error: { code: 'prerequisites_failed' } });
    expect(deps.catalogs.openInputs).toEqual([]);
    expect(records).toEqual({ ok: true, value: [] });
  });

  it('checks only the configured analyzer and skips Whisper unless local mode is selected', async () => {
    const deps = makeDeps('pending');
    const jobs = new InMemoryJobs();
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'analyzer_backend', 'local');

    await enqueueProcess({ ...deps, jobs }, {
      ...baseInput,
      whisper: 'skip',
      whisperExplicit: true,
      skipRename: true,
      skipRenameExplicit: true,
    });

    expect(deps.analyzer.dependencyInputs).toEqual(['local']);
  });

  it('reports a configured missing local model with the parity error code before enqueueing', async () => {
    const deps = makeDeps('pending');
    const jobs = new InMemoryJobs();
    deps.analyzer.dependencyValue = {
      name: 'gemma3:4b',
      available: false,
      version: '0.11.0',
      source: null,
      path: null,
      installHint: 'Download the model',
    };
    await deps.config.set(
      { kind: 'folder', folder: '/work' },
      'analyzer_provider',
      JSON.stringify({ family: 'local', providerId: 'local', modelTag: 'gemma3:4b' }),
    );

    const result = await enqueueProcess({ ...deps, jobs }, {
      ...baseInput,
      whisper: 'skip',
      whisperExplicit: true,
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'model_not_installed' } });
    expect(await jobs.list()).toEqual({ ok: true, value: [] });
  });

  it('preserves an analyzer error code instead of laundering it into processing_error', async () => {
    const deps = makeDeps('transcribed');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);
    deps.analyzer.analyzeError = appError('model_not_installed', 'Configured model is missing');

    const result = await processVideoPipeline(deps, baseInput);

    expect(result).toMatchObject({ ok: false, error: { code: 'model_not_installed' } });
  });

  it('passes the verbose process flag to the selected analyzer', async () => {
    const deps = makeDeps('transcribed');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);

    await processVideoPipeline(deps, { ...baseInput, verbose: true });

    expect(deps.analyzer.inputs[0]?.verbose).toBe(true);
  });

  it('renames with date prefix, conflict suffix, and artifact co-rename set', async () => {
    const deps = makeDeps('analyzed');
    seedSummary(deps.fs);
    deps.fs.addFile('/work/2024-05-06_existing-summary.mp4');
    deps.fs.addFile('/work/frames/Clip One/frame-001.jpg');
    deps.fs.addFile('/work/transcripts/Clip One.txt', { content: 'transcript' });
    deps.fs.addFile('/work/summaries/Clip One.txt', { content: 'summary txt' });
    deps.fs.addFile('/work/summaries/Clip One-debug.log', { content: 'debug' });
    deps.fs.addFile('/work/.ai-video-cataloger/thumbnails/Clip One.jpg');
    deps.fs.addFile('/work/.ai-video-cataloger/thumbnails/Clip One.grid.jpg');
    deps.fs.addFile('/work/.ai-video-cataloger/artifacts/frames/hash-clip/frm_key/frame-001.jpg');
    deps.fs.addFile('/work/.ai-video-cataloger/variants/hash-clip/cfg_0123456789ab/summary.json', { content: '{}' });

    const result = await processVideoPipeline(deps, baseInput);
    const repo = deps.catalogs.repo('/work');
    const videos = await repo.listVideos();
    const scan = await scanFolder(deps, { folder: '/work' });

    expect(result).toMatchObject({
      ok: true,
      value: { video: '2024-05-06_existing-summary-2.mp4', path: '/work/2024-05-06_existing-summary-2.mp4' },
    });
    expect(videos).toMatchObject({
      ok: true,
      value: [
        {
          originalPath: '/work/2024-05-06_existing-summary-2.mp4',
          newName: '2024-05-06_existing-summary-2.mp4',
          status: 'completed',
        },
      ],
    });
    expect(scan).toMatchObject({
      ok: true,
      value: {
        videos: expect.arrayContaining([
          expect.objectContaining({
            path: '/work/2024-05-06_existing-summary-2.mp4',
            status: 'completed',
            contentHash: 'hash-clip',
          }),
        ]),
      },
    });
    await expect(deps.fs.exists('/work/frames/2024-05-06_existing-summary-2')).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/transcripts/2024-05-06_existing-summary-2.txt')).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/summaries/2024-05-06_existing-summary-2.txt')).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/summaries/2024-05-06_existing-summary-2.json')).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/summaries/2024-05-06_existing-summary-2-debug.log')).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/.ai-video-cataloger/thumbnails/2024-05-06_existing-summary-2.jpg')).resolves.toEqual({
      ok: true,
      value: true,
    });
    await expect(deps.fs.exists('/work/.ai-video-cataloger/thumbnails/2024-05-06_existing-summary-2.grid.jpg')).resolves.toEqual({
      ok: true,
      value: true,
    });
    await expect(deps.fs.exists('/work/.ai-video-cataloger/artifacts/frames/hash-clip/frm_key/frame-001.jpg')).resolves.toEqual({
      ok: true,
      value: true,
    });
    await expect(deps.fs.exists('/work/.ai-video-cataloger/variants/hash-clip/cfg_0123456789ab/summary.json')).resolves.toEqual({
      ok: true,
      value: true,
    });
  });

  it('rolls back the video and prior artifacts when the third artifact rename fails', async () => {
    const fs = new ThirdArtifactRenameFailureFileSystem('/work');
    const deps = makeDeps('analyzed', fs);
    seedSummary(deps.fs);
    deps.fs.addFile('/work/frames/Clip One/frame-001.jpg');
    deps.fs.addFile('/work/transcripts/Clip One.txt', { content: 'transcript' });
    deps.fs.addFile('/work/summaries/Clip One.txt', { content: 'summary txt' });
    deps.fs.addFile('/work/.ai-video-cataloger/thumbnails/Clip One.jpg');

    const result = await processVideoPipeline(deps, baseInput);
    const videos = await deps.catalogs.repo('/work').listVideos();

    expect(result).toMatchObject({ ok: false, error: { message: 'Third artifact rename failed' } });
    expect(videos).toMatchObject({
      ok: true,
      value: [{ originalPath: videoPath, newName: null, status: 'analyzed', errorMessage: null }],
    });
    await expect(deps.fs.exists(videoPath)).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/frames/Clip One')).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/transcripts/Clip One.txt')).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/summaries/Clip One.txt')).resolves.toEqual({ ok: true, value: true });
    await expect(deps.fs.exists('/work/2024-05-06_existing-summary.mp4')).resolves.toEqual({ ok: true, value: false });
  });

  it('runs through JobsPort with typed progress sequence and supports skip rename', async () => {
    const deps = makeDeps('pending');
    deps.transcriber.filteredSegments = 2;
    const jobs = new InMemoryJobs();
    const result = await enqueueProcess({ ...deps, jobs }, { ...baseInput, skipRename: true, skipRenameExplicit: true });
    const record = await jobs.get('job-1');

    expect(result).toEqual({ ok: true, value: { jobId: 'job-1' } });
    expect(jobs.progressEvents.map((event) => event.step)).toEqual([
      'extracting_frames',
      'extracting_audio',
      'transcribing_audio',
      'transcribing_audio',
      'analyzing_with_claude',
      'skipping_rename',
    ]);
    expect(jobs.progressEvents.map((event) => event.percentage)).toEqual([20, 40, 60, undefined, 80, 100]);
    expect(jobs.progressEvents[0]).toMatchObject({
      current: 1,
      total: 1,
      stepNumber: 1,
      totalSteps: 5,
      data: { video: videoPath, stepNumber: 1, totalSteps: 5 },
    });
    expect(jobs.progressEvents[3]).toMatchObject({
      step: 'transcribing_audio',
      data: { video: videoPath, filteredSegments: 2 },
    });
    expect(record).toMatchObject({ ok: true, value: { status: 'completed', progress: { step: 'skipping_rename' } } });
  });

  it('does not mark the catalog completed when cancellation arrives during the final step', async () => {
    const deps = makeDeps('analyzed');
    seedSummary(deps.fs);
    const controller = new AbortController();

    const result = await processVideoPipeline(
      deps,
      { ...baseInput, skipRename: true, skipRenameExplicit: true },
      {
        signal: controller.signal,
        reportProgress: (event) => {
          if (event.step === 'skipping_rename') controller.abort();
          return Promise.resolve({ ok: true, value: undefined });
        },
      },
    );
    const videos = await deps.catalogs.repo('/work').listVideos();

    expect(result).toMatchObject({ ok: false, error: { message: 'Job cancelled' } });
    expect(videos).toMatchObject({ ok: true, value: [{ status: 'analyzed' }] });
  });

  it('honors analyzer flag over config and bumps local timeout only when not explicit', async () => {
    const deps = makeDeps('transcribed');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'analyzer_backend', 'local');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'local_model', 'configured:model');

    await processVideoPipeline(deps, { ...baseInput, analyzer: 'claude', localModel: 'flag:model' });

    expect(deps.analyzer.inputs[0]).toMatchObject({
      backend: 'claude',
      localModel: 'flag:model',
      timeoutSeconds: 120,
    });

    const localDeps = makeDeps('transcribed');
    seedFrames(localDeps.fs);
    seedTranscript(localDeps.fs);
    await localDeps.config.set({ kind: 'folder', folder: '/work' }, 'analyzer_backend', 'local');
    await processVideoPipeline(localDeps, { ...baseInput });

    expect(localDeps.analyzer.inputs[0]?.timeoutSeconds).toBe(300);

    const explicitDeps = makeDeps('transcribed');
    seedFrames(explicitDeps.fs);
    seedTranscript(explicitDeps.fs);
    await explicitDeps.config.set({ kind: 'folder', folder: '/work' }, 'analyzer_backend', 'local');
    await processVideoPipeline(explicitDeps, { ...baseInput, timeout: 180, timeoutExplicit: true });

    expect(explicitDeps.analyzer.inputs[0]?.timeoutSeconds).toBe(180);
  });

  it('runs a harness provider selected by id over the configured provider', async () => {
    const deps = makeDeps('transcribed');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'analyzer_provider', JSON.stringify({
      family: 'local',
      providerId: 'local',
      modelTag: 'configured:model',
    }));

    await processVideoPipeline(deps, { ...baseInput, provider: 'codex' });

    expect(deps.analyzer.inputs[0]).toMatchObject({
      backend: 'claude',
      provider: {
        family: 'harness',
        providerId: 'codex',
        command: 'codex',
        promptStyle: 'dir-access',
      },
    });
  });

  it('keeps the configured model and effort when the selected id matches the configured harness', async () => {
    const deps = makeDeps('transcribed');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'analyzer_provider', JSON.stringify({
      family: 'harness',
      providerId: 'codex',
      command: 'codex',
      argsTemplate: ['exec', '{prompt}'],
      promptStyle: 'dir-access',
      model: 'gpt-5.5',
      reasoningEffort: 'high',
    }));

    await processVideoPipeline(deps, { ...baseInput, provider: 'codex' });

    expect(deps.analyzer.inputs[0]).toMatchObject({
      provider: { providerId: 'codex', model: 'gpt-5.5', reasoningEffort: 'high' },
    });
  });

  it('lets an explicit local model override the persisted local provider model', async () => {
    const deps = makeDeps('transcribed');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'analyzer_provider', JSON.stringify({
      family: 'local',
      providerId: 'local',
      modelTag: 'configured:model',
    }));
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'local_model', 'configured:model');

    await processVideoPipeline(deps, { ...baseInput, localModel: 'flag:model' });

    expect(deps.analyzer.inputs[0]).toMatchObject({
      backend: 'local',
      localModel: 'flag:model',
      provider: { family: 'local', modelTag: 'flag:model' },
    });
  });

  it('lets a folder local model override a home local provider model', async () => {
    const deps = makeDeps('transcribed');
    seedFrames(deps.fs);
    seedTranscript(deps.fs);
    await deps.config.set({ kind: 'home' }, 'analyzer_provider', JSON.stringify({
      family: 'local',
      providerId: 'local',
      modelTag: 'home:model',
    }));
    await deps.config.set({ kind: 'home' }, 'local_model', 'home:model');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'local_model', 'folder:model');

    await processVideoPipeline(deps, baseInput);

    expect(deps.analyzer.inputs[0]).toMatchObject({
      backend: 'local',
      localModel: 'folder:model',
      provider: { family: 'local', modelTag: 'folder:model' },
    });
  });

  it('resolves process keys from folder config when flags are absent', async () => {
    const deps = makeDeps('pending');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'frames', '5');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'whisper_mode', 'api');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'whisper_model', 'small');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'whisper_language', 'pl');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'skip_rename', 'true');

    await processVideoPipeline(deps, baseInput);

    expect(deps.media.frameInputs[0]?.frameCount).toBe(5);
    expect(deps.transcriber.inputs[0]).toMatchObject({ mode: 'api', model: 'small', language: 'pl' });
    expect(await deps.fs.exists('/work/Clip One.mp4')).toEqual({ ok: true, value: true });
  });

  it('falls back to home config for every processing key when the folder is silent', async () => {
    const deps = makeDeps('pending');
    await deps.config.set({ kind: 'home' }, 'frames', '4');
    await deps.config.set({ kind: 'home' }, 'whisper_mode', 'api');
    await deps.config.set({ kind: 'home' }, 'whisper_model', 'small');
    await deps.config.set({ kind: 'home' }, 'whisper_language', 'pl');
    await deps.config.set({ kind: 'home' }, 'whisper_binary_path', '/home/whisper');
    await deps.config.set({ kind: 'home' }, 'skip_rename', 'true');
    await deps.config.set({ kind: 'home' }, 'analyzer_backend', 'local');
    await deps.config.set({ kind: 'home' }, 'local_model', 'home:model');
    await deps.config.set({ kind: 'home' }, 'timeout', '180');

    await processVideoPipeline(deps, baseInput);

    expect(deps.media.frameInputs[0]?.frameCount).toBe(4);
    expect(deps.transcriber.inputs[0]).toMatchObject({
      mode: 'api',
      model: 'small',
      language: 'pl',
      binaryPath: '/home/whisper',
    });
    expect(deps.analyzer.inputs[0]).toMatchObject({
      backend: 'local',
      localModel: 'home:model',
      timeoutSeconds: 180,
    });
    expect(await deps.fs.exists(videoPath)).toEqual({ ok: true, value: true });
  });

  it('lets folder config override home config for every processing key', async () => {
    const deps = makeDeps('pending');
    for (const scope of [{ kind: 'home' } as const, { kind: 'folder', folder: '/work' } as const]) {
      const folder = scope.kind === 'folder';
      await deps.config.set(scope, 'frames', folder ? '6' : '4');
      await deps.config.set(scope, 'whisper_mode', folder ? 'local' : 'api');
      await deps.config.set(scope, 'whisper_model', folder ? 'tiny' : 'small');
      await deps.config.set(scope, 'whisper_language', folder ? 'pl' : 'en');
      await deps.config.set(scope, 'whisper_binary_path', folder ? '/folder/whisper' : '/home/whisper');
      await deps.config.set(scope, 'skip_rename', folder ? 'false' : 'true');
      await deps.config.set(scope, 'analyzer_backend', folder ? 'claude' : 'local');
      await deps.config.set(scope, 'local_model', folder ? 'folder:model' : 'home:model');
      await deps.config.set(scope, 'timeout', folder ? '210' : '180');
    }

    await processVideoPipeline(deps, baseInput);

    expect(deps.media.frameInputs[0]?.frameCount).toBe(6);
    expect(deps.transcriber.inputs[0]).toMatchObject({
      mode: 'local',
      model: 'tiny',
      language: 'pl',
      binaryPath: '/folder/whisper',
    });
    expect(deps.analyzer.inputs[0]).toMatchObject({
      backend: 'claude',
      localModel: 'folder:model',
      timeoutSeconds: 210,
    });
    expect(await deps.fs.exists('/work/2024-05-06_useful-clip.mp4')).toEqual({ ok: true, value: true });
  });

  it('lets explicit process flags override folder config', async () => {
    const deps = makeDeps('pending');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'frames', '5');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'whisper_mode', 'api');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'whisper_model', 'small');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'whisper_language', 'en');
    await deps.config.set({ kind: 'folder', folder: '/work' }, 'skip_rename', 'true');

    await processVideoPipeline(deps, {
      ...baseInput,
      frames: 2,
      framesExplicit: true,
      skipRename: false,
      skipRenameExplicit: true,
      whisper: 'local',
      whisperExplicit: true,
      whisperModel: 'base',
      whisperModelExplicit: true,
      whisperLanguage: 'pl',
      whisperLanguageExplicit: true,
    });

    expect(deps.media.frameInputs[0]?.frameCount).toBe(2);
    expect(deps.transcriber.inputs[0]).toMatchObject({ mode: 'local', model: 'base', language: 'pl' });
    expect(await deps.fs.exists('/work/2024-05-06_useful-clip.mp4')).toEqual({ ok: true, value: true });
  });
});
