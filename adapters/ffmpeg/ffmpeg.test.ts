import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { appError, ok, type AppError, type Result } from '@core/domain/index.js';

import { scaledTimeout } from '../../test/helpers/gate-timeout.js';

import {
  anchoredBundledBinaryPath,
  FfmpegMediaAdapter,
  frameOutputPath,
  framesDirectoryForVideo,
  packagedFfmpegBinaryPath,
  parseIso6709Location,
  resolveFfmpegBinaries,
  tempAudioPathForVideo,
  THUMBNAIL_CONCURRENCY,
  thumbnailPathForVideo,
  thumbnailScaleFilter,
  thumbnailCoverFilter,
  type BinaryResolver,
  type CommandProbe,
  type FfmpegCommand,
  type FfmpegMetadata,
  type FfmpegRuntime,
  type SupervisionOptions,
} from './index.js';
import { DEFAULT_PROCESS_LIMITS, supervise, type ProcessLimits } from './supervise.js';

const tempRoots: string[] = [];

describe('resolveFfmpegBinaries', () => {
  it('prefers bundled ffmpeg and ffprobe paths before probing system commands', async () => {
    const probe = new FakeCommandProbe();
    const resolved = await resolveFfmpegBinaries(
      {
        bundledFfmpegPath: () => '/bundled/ffmpeg',
        bundledFfprobePath: () => '/bundled/ffprobe',
      },
      probe,
    );

    expect(resolved).toEqual({
      ffmpeg: { path: '/bundled/ffmpeg', source: 'bundled', available: true },
      ffprobe: { path: '/bundled/ffprobe', source: 'bundled', available: true },
    });
    expect(probe.commands).toEqual([]);
  });

  it('falls back to system commands when bundled paths are unavailable', async () => {
    const probe = new FakeCommandProbe({
      ffmpeg: 'ffmpeg version 6.1',
      ffprobe: 'ffprobe version 6.1',
    });

    const resolved = await resolveFfmpegBinaries(emptyResolver, probe);

    expect(resolved).toEqual({
      ffmpeg: { path: 'ffmpeg', source: 'system', available: true },
      ffprobe: { path: 'ffprobe', source: 'system', available: true },
    });
    expect(probe.commands).toEqual([
      { command: 'ffmpeg', args: ['-version'] },
      { command: 'ffprobe', args: ['-version'] },
    ]);
  });
});

describe('anchoredBundledBinaryPath and packagedFfmpegBinaryPath', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('finds bundled ffmpeg and ffprobe inside Contents/Resources/ffmpeg for the packaged app and CLI', async () => {
    const resources = await tempRoot();
    const ffmpegDir = path.join(resources, 'ffmpeg');
    await mkdir(ffmpegDir, { recursive: true });
    await writeFile(path.join(ffmpegDir, 'ffmpeg'), 'binary');
    await writeFile(path.join(ffmpegDir, 'ffprobe'), 'binary');
    const cli = path.join(resources, 'cli');
    await mkdir(cli, { recursive: true });

    expect(packagedFfmpegBinaryPath('ffmpeg', resources)).toBe(path.join(ffmpegDir, 'ffmpeg'));
    expect(packagedFfmpegBinaryPath('ffprobe', resources)).toBe(path.join(ffmpegDir, 'ffprobe'));
    expect(anchoredBundledBinaryPath(cli, 'ffmpeg')).toBe(path.join(ffmpegDir, 'ffmpeg'));
    expect(anchoredBundledBinaryPath(cli, 'ffprobe')).toBe(path.join(ffmpegDir, 'ffprobe'));
  });

  it('walks upward to find vendor/ffmpeg/<platform>-<arch> binaries in dev and tests', async () => {
    const root = await tempRoot();
    const vendorDir = path.join(root, 'vendor', 'ffmpeg', 'darwin-arm64');
    await mkdir(vendorDir, { recursive: true });
    await writeFile(path.join(vendorDir, 'ffmpeg'), 'binary');
    await writeFile(path.join(vendorDir, 'ffprobe'), 'binary');
    const nested = path.join(root, 'adapters', 'ffmpeg');
    await mkdir(nested, { recursive: true });

    expect(anchoredBundledBinaryPath(nested, 'ffmpeg', 'darwin-arm64')).toBe(path.join(vendorDir, 'ffmpeg'));
    expect(anchoredBundledBinaryPath(nested, 'ffprobe', 'darwin-arm64')).toBe(path.join(vendorDir, 'ffprobe'));
  });

  it('returns null when no packaged or vendor binary exists', async () => {
    const root = await tempRoot();
    const nested = path.join(root, 'a', 'b');
    await mkdir(nested, { recursive: true });

    expect(packagedFfmpegBinaryPath('ffmpeg', root)).toBeNull();
    expect(packagedFfmpegBinaryPath('ffmpeg', undefined)).toBeNull();
    expect(anchoredBundledBinaryPath(nested, 'ffprobe', 'nowhere-arch')).toBeNull();
  });
});

describe('FfmpegMediaAdapter', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('configures fluent-ffmpeg once per runtime and exposes dependency status', async () => {
    const runtime = new FakeFfmpegRuntime();
    const probe = new FakeCommandProbe({
      '/bundled/ffmpeg': 'ffmpeg version n7.1.1-static',
      '/bundled/ffprobe': 'ffprobe version n7.1.1-static',
    });
    const adapter = new FfmpegMediaAdapter({
      runtime,
      binaryResolver: {
        bundledFfmpegPath: () => '/bundled/ffmpeg',
        bundledFfprobePath: () => '/bundled/ffprobe',
      },
      commandProbe: probe,
    });

    const first = await adapter.probe({ videoPath: '/video/clip.mp4' });
    const second = await adapter.probe({ videoPath: '/video/clip.mp4' });
    const dependencies = await adapter.dependencies();

    expect(first).toEqual(ok({ duration: 100, width: null, height: null, rotation: null, gpsLat: null, gpsLon: null, createdAtUtc: null }));
    expect(second).toEqual(ok({ duration: 100, width: null, height: null, rotation: null, gpsLat: null, gpsLon: null, createdAtUtc: null }));
    expect(runtime.configurations).toEqual([{ ffmpegPath: '/bundled/ffmpeg', ffprobePath: '/bundled/ffprobe' }]);
    expect(dependencies).toEqual(ok([
      {
        name: 'ffmpeg',
        available: true,
        version: 'n7.1.1-static',
        source: 'bundled',
        path: '/bundled/ffmpeg',
        installHint: '',
      },
      {
        name: 'ffprobe',
        available: true,
        version: 'n7.1.1-static',
        source: 'bundled',
        path: '/bundled/ffprobe',
        installHint: '',
      },
    ]));
  });

  it('extracts frames at even offsets to frame-NNN jpg paths', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const outputDirectory = path.join(root, 'frames', 'clip');

    const extracted = await adapter.extractFrames({
      videoPath: path.join(root, 'clip.mp4'),
      outputDirectory,
      frameCount: 3,
    });

    expect(extracted).toEqual(ok({
      framePaths: [
        path.join(outputDirectory, 'frame-001.jpg'),
        path.join(outputDirectory, 'frame-002.jpg'),
        path.join(outputDirectory, 'frame-003.jpg'),
      ],
    }));
    expect(runtime.commands.map((command) => command.operations)).toEqual([
      [
        { name: 'seekInput', value: 25 },
        { name: 'frames', value: 1 },
        { name: 'output', value: path.join(outputDirectory, 'frame-001.jpg') },
        { name: 'run' },
      ],
      [
        { name: 'seekInput', value: 50 },
        { name: 'frames', value: 1 },
        { name: 'output', value: path.join(outputDirectory, 'frame-002.jpg') },
        { name: 'run' },
      ],
      [
        { name: 'seekInput', value: 75 },
        { name: 'frames', value: 1 },
        { name: 'output', value: path.join(outputDirectory, 'frame-003.jpg') },
        { name: 'run' },
      ],
    ]);
  });

  it('uses an already-probed duration without changing placement or probing again', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.metadata = { format: { duration: 120 }, streams: [] };
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const videoPath = path.join(root, 'clip.mp4');
    const probed = await adapter.probe({ videoPath });
    if (!probed.ok) throw new Error(probed.error.message);
    const frames = await adapter.extractFrames({
      videoPath, outputDirectory: path.join(root, 'frames'), frameCount: 4, durationSeconds: probed.value.duration,
    });
    expect(frames.ok && frames.value.framePaths).toHaveLength(4);
    expect(runtime.probes).toEqual([videoPath]);
    expect(runtime.commands.map((command) => command.operations.find((operation) => operation.name === 'seekInput')?.value))
      .toEqual([24, 48, 72, 96]);
  });

  it('rejects a supplied null duration without probing or running ffmpeg', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    const adapter = adapterWithFakeRuntime(runtime);
    const result = await adapter.extractFrames({
      videoPath: path.join(root, 'clip.mp4'),
      outputDirectory: path.join(root, 'frames'),
      frameCount: 3,
      durationSeconds: null,
    });

    expect(result).toEqual({ ok: false, error: appError('processing_error', 'Could not determine video duration') });
    expect(runtime.probes).toEqual([]);
    expect(runtime.commands).toEqual([]);
  });

  it('returns only the frames ffmpeg actually wrote', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const outputDirectory = path.join(root, 'frames', 'clip');
    runtime.suppressedOutputs.add(path.join(outputDirectory, 'frame-005.jpg'));
    runtime.suppressedOutputs.add(path.join(outputDirectory, 'frame-006.jpg'));
    const adapter = adapterWithFakeRuntime(runtime);

    const extracted = await adapter.extractFrames({
      videoPath: path.join(root, 'clip.mp4'),
      outputDirectory,
      frameCount: 6,
    });

    expect(extracted).toEqual(ok({
      framePaths: [
        path.join(outputDirectory, 'frame-001.jpg'),
        path.join(outputDirectory, 'frame-002.jpg'),
        path.join(outputDirectory, 'frame-003.jpg'),
        path.join(outputDirectory, 'frame-004.jpg'),
      ],
      missingFrames: [
        { frame: 5, reason: 'FFmpeg wrote no picture at 71.429 s' },
        { frame: 6, reason: 'FFmpeg wrote no picture at 85.714 s' },
      ],
    }));
  });

  it('names the ffmpeg error of a frame it had to leave out', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const outputDirectory = path.join(root, 'frames', 'clip');
    runtime.failedOutputs.add(path.join(outputDirectory, 'frame-002.jpg'));
    const adapter = adapterWithFakeRuntime(runtime);

    const extracted = await adapter.extractFrames({
      videoPath: path.join(root, 'clip.mp4'),
      outputDirectory,
      frameCount: 3,
    });

    expect(extracted).toEqual(ok({
      framePaths: [path.join(outputDirectory, 'frame-001.jpg'), path.join(outputDirectory, 'frame-003.jpg')],
      missingFrames: [{ frame: 2, reason: 'corrupt packet' }],
    }));
  });

  it('clears stale frame files a previous, larger extraction left behind', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const outputDirectory = path.join(root, 'frames', 'clip');
    mkdirSync(outputDirectory, { recursive: true });
    writeFileSync(path.join(outputDirectory, 'frame-004.jpg'), 'stale');
    writeFileSync(path.join(outputDirectory, 'frame-005.jpg'), 'stale');
    writeFileSync(path.join(outputDirectory, 'frame-006.jpg'), 'stale');

    const extracted = await adapter.extractFrames({
      videoPath: path.join(root, 'clip.mp4'),
      outputDirectory,
      frameCount: 3,
    });

    expect(extracted).toEqual(ok({
      framePaths: [
        path.join(outputDirectory, 'frame-001.jpg'),
        path.join(outputDirectory, 'frame-002.jpg'),
        path.join(outputDirectory, 'frame-003.jpg'),
      ],
    }));
    expect(existsSync(path.join(outputDirectory, 'frame-004.jpg'))).toBe(false);
    expect(existsSync(path.join(outputDirectory, 'frame-005.jpg'))).toBe(false);
    expect(existsSync(path.join(outputDirectory, 'frame-006.jpg'))).toBe(false);
  });

  it('fails typed when no frame materializes', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = false;
    const adapter = adapterWithFakeRuntime(runtime);
    const videoPath = path.join(root, 'clip.mp4');

    const extracted = await adapter.extractFrames({
      videoPath,
      outputDirectory: path.join(root, 'frames', 'clip'),
      frameCount: 3,
    });

    expect(extracted).toMatchObject({
      ok: false,
      error: { code: 'processing_error', message: expect.stringContaining(videoPath) },
    });
  });

  it('extracts mono 16k WAV audio to the requested temp path', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    const adapter = adapterWithFakeRuntime(runtime);
    const audioPath = path.join(root, 'ai-video-cataloger', 'audio', 'clip.wav');

    const extracted = await adapter.extractAudio({
      videoPath: path.join(root, 'clip.mp4'),
      outputPath: audioPath,
    });

    expect(extracted).toEqual(ok({ hasAudio: true, audioPath }));
    expect(runtime.commands[0]?.operations).toEqual([
      { name: 'noVideo' },
      { name: 'audioCodec', value: 'pcm_s16le' },
      { name: 'audioFrequency', value: 16000 },
      { name: 'audioChannels', value: 1 },
      { name: 'output', value: audioPath },
      { name: 'run' },
    ]);
  });

  it('probes audio streams and skips ffmpeg extraction for a silent video', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.metadata = { format: { duration: 100 }, streams: [{ codec_type: 'video' }] };
    const adapter = adapterWithFakeRuntime(runtime);

    const extracted = await adapter.extractAudio({
      videoPath: path.join(root, 'silent.mp4'),
      outputPath: path.join(root, 'silent.wav'),
    });

    expect(extracted).toEqual(ok({ hasAudio: false, audioPath: null }));
    expect(runtime.commands).toEqual([]);
  });

  it('kills an active ffmpeg command when extraction is aborted', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    const adapter = adapterWithFakeRuntime(runtime);
    const controller = new AbortController();
    const extracting = adapter.extractAudio({
      videoPath: path.join(root, 'clip.mp4'),
      outputPath: path.join(root, 'clip.wav'),
      signal: controller.signal,
    });
    await expect.poll(() => runtime.commands.length).toBe(1);

    controller.abort();
    const result = await extracting;

    expect(result).toMatchObject({ ok: false, error: { code: 'processing_error' } });
    expect(runtime.commands[0]?.operations).toContainEqual({ name: 'kill', value: 'SIGTERM' });
  });

  it('kills ffmpeg once it has spawned when the abort came before that', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    runtime.autoStart = false;
    const adapter = adapterWithFakeRuntime(runtime);
    const controller = new AbortController();
    const extracting = adapter.extractFrames({
      videoPath: path.join(root, 'clip.mp4'),
      outputDirectory: path.join(root, 'frames'),
      frameCount: 4,
      signal: controller.signal,
    });
    await expect.poll(() => runtime.commands.length).toBe(1);

    controller.abort();
    runtime.commands[0]?.spawned();
    const result = await extracting;

    expect(result).toMatchObject({ ok: false, error: { code: 'processing_error', message: 'FFmpeg was cancelled' } });
    expect(runtime.commands).toHaveLength(1);
    expect(runtime.commands[0]?.operations).toContainEqual({ name: 'kill', value: 'SIGTERM' });
  });

  it('escalates to SIGKILL and gives up on a command that never exits', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    runtime.diesOnKill = false;
    const adapter = adapterWithFakeRuntime(runtime, { frameTimeoutMs: 20, terminateGraceMs: 20, killGraceMs: 20 });

    const result = await adapter.extractFrames({
      videoPath: path.join(root, 'clip.mp4'),
      outputDirectory: path.join(root, 'frames'),
      frameCount: 4,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'processing_error', message: 'FFmpeg did not respond within 0.02 s and was stopped' },
    });
    expect(runtime.commands).toHaveLength(2);
    for (const command of runtime.commands) {
      expect(command.operations.filter((operation) => operation.name === 'kill')).toEqual([
        { name: 'kill', value: 'SIGTERM' },
        { name: 'kill', value: 'SIGKILL' },
      ]);
      expect(command.child.released).toEqual(['stdin', 'stdout', 'stderr', 'unref']);
    }
  });

  it('kills and releases a child that spawns only after its command was given up', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    runtime.autoStart = false;
    runtime.diesOnKill = false;
    const adapter = adapterWithFakeRuntime(runtime, { frameTimeoutMs: 20, terminateGraceMs: 20, killGraceMs: 20 });

    const result = await adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath: path.join(root, 'clip.jpg'),
      width: 128,
      height: 72,
      force: false,
    });
    const command = runtime.commands[0];
    if (command === undefined) throw new Error('Expected an ffmpeg command');
    const killsBeforeSpawn = command.operations.filter((operation) => operation.name === 'kill');
    command.spawned();

    expect(result).toMatchObject({ ok: false, error: { message: 'FFmpeg did not respond within 0.02 s and was stopped' } });
    expect(killsBeforeSpawn).toEqual([]);
    expect(command.operations.at(-1)).toEqual({ name: 'kill', value: 'SIGKILL' });
    expect(command.child.released).toEqual(['stdin', 'stdout', 'stderr', 'unref']);
  });

  it('hands its limits and the abort signal to the probes for system binaries', async () => {
    const probe = new FakeCommandProbe({ ffmpeg: 'ffmpeg version 6.1', ffprobe: 'ffprobe version 6.1' });
    const adapter = new FfmpegMediaAdapter({
      runtime: new FakeFfmpegRuntime(),
      binaryResolver: emptyResolver,
      commandProbe: probe,
      limits: { versionTimeoutMs: 7 },
    });
    const { signal } = new AbortController();

    await adapter.probe({ videoPath: '/work/clip.mp4', signal });

    expect(probe.options).toHaveLength(2);
    for (const options of probe.options) {
      expect(options?.limits.versionTimeoutMs).toBe(7);
      expect(options?.signal).toBe(signal);
    }
  });

  it('reports a cancelled version probe as a cancellation, not as a missing binary', async () => {
    const controller = new AbortController();
    const runtime = new FakeFfmpegRuntime();
    const adapter = new FfmpegMediaAdapter({
      runtime,
      binaryResolver: emptyResolver,
      commandProbe: {
        run: () => {
          controller.abort();
          return Promise.resolve({ ok: false, error: appError('processing_error', 'ffmpeg was cancelled') });
        },
      },
    });

    const decoded = await adapter.decodeFrameRgb({ kind: 'image-path', imagePath: '/work/frame.jpg' }, controller.signal);

    expect(decoded).toMatchObject({ ok: false, error: { code: 'processing_error', message: 'FFmpeg was cancelled' } });
    expect(runtime.configurations).toEqual([]);
  });

  it('reports a single timed-out frame as missing, removes its partial file and keeps the rest', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const outputDirectory = path.join(root, 'frames');
    const frame = (index: number): string => frameOutputPath(outputDirectory, index);
    runtime.hangingOutputs.add(frame(1)).add(frame(3));
    const adapter = adapterWithFakeRuntime(runtime, { frameTimeoutMs: 100 });

    const result = await adapter.extractFrames({ videoPath: path.join(root, 'clip.mp4'), outputDirectory, frameCount: 4 });

    const reason = 'FFmpeg did not respond within 0.1 s and was stopped';
    expect(result).toEqual(ok({
      framePaths: [frame(2), frame(4)],
      missingFrames: [{ frame: 1, reason }, { frame: 3, reason }],
    }));
    expect(readdirSync(outputDirectory).sort()).toEqual(['frame-002.jpg', 'frame-004.jpg']);
  });

  it('fails the extraction after two timed-out frames in a row', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const outputDirectory = path.join(root, 'frames');
    runtime.hangingOutputs.add(frameOutputPath(outputDirectory, 2)).add(frameOutputPath(outputDirectory, 3));
    const adapter = adapterWithFakeRuntime(runtime, { frameTimeoutMs: 100 });

    const result = await adapter.extractFrames({ videoPath: path.join(root, 'clip.mp4'), outputDirectory, frameCount: 6 });

    expect(result).toMatchObject({ ok: false, error: { message: 'FFmpeg did not respond within 0.1 s and was stopped' } });
    expect(runtime.commands).toHaveLength(3);
  });

  it('releases a queued thumbnail as soon as it is cancelled, without waiting for a slot', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    const adapter = adapterWithFakeRuntime(runtime);
    const request = (name: string, signal?: AbortSignal): Parameters<FfmpegMediaAdapter['thumbnail']>[0] => ({
      videoPath: path.join(root, `${name}.mp4`),
      thumbnailPath: path.join(root, `${name}.jpg`),
      seekPercent: 0.25,
      width: 128,
      height: 72,
      force: true,
      signal,
    });
    const running = Array.from({ length: THUMBNAIL_CONCURRENCY }, (_value, index) => adapter.thumbnail(request(`running-${String(index)}`)));
    await expect.poll(() => runtime.commands.length).toBe(THUMBNAIL_CONCURRENCY);
    const controller = new AbortController();
    const queued = adapter.thumbnail(request('queued', controller.signal));
    const next = adapter.thumbnail(request('next'));

    controller.abort();
    const cancelled = await Promise.race([queued, new Promise((resolve) => setTimeout(() => resolve('still queued'), 500))]);

    expect(cancelled).toMatchObject({ ok: false, error: { message: 'Thumbnail generation was cancelled' } });
    runtime.commands[0]?.complete();
    await expect.poll(() => runtime.commands.length).toBe(THUMBNAIL_CONCURRENCY + 1);
    expect(runtime.commands[THUMBNAIL_CONCURRENCY]?.videoPath).toBe(path.join(root, 'next.mp4'));
    for (const command of runtime.commands.slice(1)) command.complete();
    await Promise.all([...running, next]);
  });

  it.skipIf(process.platform === 'win32')('keeps the original failure when the temporary thumbnail cannot be removed', async () => {
    const root = await tempRoot();
    const thumbnailsDirectory = path.join(root, 'thumbnails');
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const generation = adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath: path.join(thumbnailsDirectory, 'clip.jpg'),
      width: 128,
      height: 72,
      force: true,
    });
    await expect.poll(() => runtime.commands.length).toBe(1);

    chmodSync(thumbnailsDirectory, 0o500);
    runtime.commands[0]?.fail(new Error('drive went away'));
    const result = await generation.finally(() => chmodSync(thumbnailsDirectory, 0o700));

    expect(result).toMatchObject({ ok: false, error: { message: 'drive went away' } });
  });

  it('settles a stopped process even when killing and abandoning it throw', async () => {
    const refuse = (): never => {
      throw new Error('kill EPERM');
    };

    const result = await supervise({
      label: 'FFmpeg',
      timeoutMs: 10,
      limits: { ...DEFAULT_PROCESS_LIMITS, terminateGraceMs: 10, killGraceMs: 10 },
      start: () => ({ kill: refuse, abandon: refuse }),
    });

    expect(result).toMatchObject({ ok: false, error: { message: 'FFmpeg did not respond within 0.01 s and was stopped' } });
  });

  it('lets a long audio extraction run while its output grows, and stops it once the status only repeats', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    const stallMs = 400;
    const adapter = adapterWithFakeRuntime(runtime, { audioStallTimeoutMs: stallMs });
    let settled = false;
    const extracting = adapter.extractAudio({
      videoPath: path.join(root, 'clip.mp4'),
      outputPath: path.join(root, 'clip.wav'),
    }).finally(() => {
      settled = true;
    });
    await expect.poll(() => runtime.commands.length).toBe(1);
    const reportFor = async (durationMs: number, statusAt: (tick: number) => string): Promise<void> => {
      const startedAt = Date.now();
      for (let tick = 0; !settled && Date.now() - startedAt < durationMs; tick += 1) {
        runtime.commands[0]?.stderr(statusAt(tick));
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    await reportFor(stallMs * 2, (tick) => ffmpegStatus(tick));
    expect(settled).toBe(false);

    await reportFor(stallMs * 5, () => ffmpegStatus(0));

    expect(settled).toBe(true);
    expect(await extracting).toMatchObject({ ok: false, error: { code: 'processing_error' } });
    expect(runtime.commands[0]?.operations).toContainEqual({ name: 'kill', value: 'SIGTERM' });
  });

  it('resolves a queued thumbnail without starting ffmpeg once its signal is aborted', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    const adapter = adapterWithFakeRuntime(runtime);
    const controller = new AbortController();
    controller.abort();

    const result = await adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath: path.join(root, 'clip.jpg'),
      width: 128,
      height: 72,
      force: false,
      signal: controller.signal,
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'processing_error' } });
    expect(runtime.commands).toEqual([]);
  });

  it('regenerates an empty thumbnail an interrupted run left behind', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const thumbnailPath = path.join(root, 'clip.jpg');
    await writeFile(thumbnailPath, '');

    const result = await adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath,
      width: 128,
      height: 72,
      force: false,
    });

    expect(result).toEqual(ok({ path: thumbnailPath, generated: true, skipped: false }));
    expect(statSync(thumbnailPath).size).toBeGreaterThan(0);
  });

  it('keeps the previous thumbnail and no partial file when ffmpeg fails after writing', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const thumbnailPath = path.join(root, 'clip.jpg');
    await writeFile(thumbnailPath, 'previous');

    const generating = adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath,
      width: 128,
      height: 72,
      force: true,
    });
    await expect.poll(() => runtime.commands.length).toBe(1);
    expect(readFileSync(thumbnailPath, 'utf8')).toBe('previous');
    runtime.commands[0]?.fail(new Error('interrupted'));

    expect(await generating).toMatchObject({ ok: false, error: { message: 'interrupted' } });
    expect(readFileSync(thumbnailPath, 'utf8')).toBe('previous');
    expect(readdirSync(root)).toEqual(['clip.jpg']);
  });

  it('fails when ffmpeg succeeds without writing a thumbnail', async () => {
    const root = await tempRoot();
    const adapter = adapterWithFakeRuntime(new FakeFfmpegRuntime());
    const thumbnailPath = path.join(root, 'clip.jpg');

    const result = await adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath,
      width: 128,
      height: 72,
      force: false,
    });

    expect(result).toMatchObject({ ok: false, error: { code: 'processing_error' } });
    expect(readdirSync(root)).toEqual([]);
  });

  it('generates a 128x72 thumbnail at 25 percent duration and skips existing thumbnails without force', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const videoPath = path.join(root, 'clip.mp4');
    const thumbnailPath = path.join(root, '.ai-video-cataloger', 'thumbnails', 'clip.jpg');

    const generated = await adapter.thumbnail({
      videoPath,
      thumbnailPath,
      seekPercent: 0.25,
      width: 128,
      height: 72,
      force: false,
    });
    const skipped = await adapter.thumbnail({
      videoPath,
      thumbnailPath,
      seekPercent: 0.25,
      width: 128,
      height: 72,
      force: false,
    });

    expect(generated).toEqual(ok({ path: thumbnailPath, generated: true, skipped: false }));
    expect(skipped).toEqual(ok({ path: thumbnailPath, generated: false, skipped: true }));
    expect(runtime.commands[0]?.operations).toEqual([
      { name: 'seekInput', value: 25 },
      { name: 'frames', value: 1 },
      { name: 'videoFilters', value: thumbnailScaleFilter(128, 72) },
      { name: 'output', value: expect.stringMatching(/\/\.thumbnail-[0-9a-f-]+\.jpg$/) },
      { name: 'run' },
    ]);
    expect(runtime.commands).toHaveLength(1);
  });

  it('generates a thumbnail from a stored frame without seeking, and skips existing thumbnails without force', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const framePath = path.join(root, 'frames', 'clip', 'frame-001.jpg');
    const thumbnailPath = path.join(root, '.ai-video-cataloger', 'thumbnails', 'clip.jpg');

    const generated = await adapter.thumbnailFromFrame({
      framePath,
      thumbnailPath,
      width: 128,
      height: 72,
      force: false,
    });
    const skipped = await adapter.thumbnailFromFrame({
      framePath,
      thumbnailPath,
      width: 128,
      height: 72,
      force: false,
    });

    expect(generated).toEqual(ok({ path: thumbnailPath, generated: true, skipped: false }));
    expect(skipped).toEqual(ok({ path: thumbnailPath, generated: false, skipped: true }));
    expect(runtime.commands[0]?.operations).toEqual([
      { name: 'frames', value: 1 },
      { name: 'videoFilters', value: thumbnailScaleFilter(128, 72) },
      { name: 'output', value: expect.stringMatching(/\/\.thumbnail-[0-9a-f-]+\.jpg$/) },
      { name: 'run' },
    ]);
    expect(runtime.commands).toHaveLength(1);
    expect(runtime.commands[0]?.videoPath).toBe(framePath);
  });

  it('generates a cover-fit thumbnail from a stored frame with a center crop', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.writesOutputs = true;
    const adapter = adapterWithFakeRuntime(runtime);
    const framePath = path.join(root, 'frames', 'clip', 'frame-001.jpg');
    const thumbnailPath = path.join(root, '.ai-video-cataloger', 'thumbnails', 'clip.grid.jpg');

    const generated = await adapter.thumbnailFromFrame({
      framePath,
      thumbnailPath,
      width: 512,
      height: 512,
      force: false,
      fit: 'cover',
    });

    expect(generated).toEqual(ok({ path: thumbnailPath, generated: true, skipped: false }));
    expect(runtime.commands[0]?.operations).toEqual([
      { name: 'frames', value: 1 },
      { name: 'videoFilters', value: "scale=w=512:h=512:force_original_aspect_ratio=increase,crop=512:512" },
      { name: 'output', value: expect.stringMatching(/\/\.thumbnail-[0-9a-f-]+\.jpg$/) },
      { name: 'run' },
    ]);
  });

  it('reproduces the current inside-fit filtergraph byte-for-byte when fit is omitted', () => {
    expect(thumbnailScaleFilter(128, 72)).toBe(
      "scale=w='trunc(min(128/iw\\,72/ih)*iw/2)*2':h='trunc(min(128/iw\\,72/ih)*ih/2)*2'",
    );
  });

  it('reproduces the current cover-fit filtergraph byte-for-byte', () => {
    expect(thumbnailCoverFilter(512, 512)).toBe(
      'scale=w=512:h=512:force_original_aspect_ratio=increase,crop=512:512',
    );
  });

  it('bounds concurrent thumbnail generation to the worker-pool size', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    const adapter = adapterWithFakeRuntime(runtime);
    const count = THUMBNAIL_CONCURRENCY * 2 + 1;
    const thumbnails = Array.from({ length: count }, (_value, index) => adapter.thumbnail({
      videoPath: path.join(root, `${String(index)}.mp4`),
      thumbnailPath: path.join(root, `${String(index)}.jpg`),
      seekPercent: 0.25,
      width: 128,
      height: 72,
      force: true,
      priority: 'background',
    }));

    await expect.poll(() => runtime.commands.length).toBe(THUMBNAIL_CONCURRENCY);
    expect(runtime.maxActiveCommands).toBe(THUMBNAIL_CONCURRENCY);
    for (let index = 0; index < count; index += 1) {
      const command = runtime.commands[index];
      if (command === undefined) throw new Error(`missing thumbnail command ${String(index)}`);
      command.complete();
      if (index + THUMBNAIL_CONCURRENCY < count) {
        await expect.poll(() => runtime.commands.length).toBe(index + THUMBNAIL_CONCURRENCY + 1);
      }
    }
    await Promise.all(thumbnails);

    expect(runtime.maxActiveCommands).toBeLessThanOrEqual(THUMBNAIL_CONCURRENCY);
  });

  it('starts a queued foreground thumbnail before background backfill', async () => {
    const root = await tempRoot();
    const runtime = new FakeFfmpegRuntime();
    runtime.autoComplete = false;
    const adapter = adapterWithFakeRuntime(runtime);
    const background = Array.from({ length: THUMBNAIL_CONCURRENCY + 2 }, (_value, index) => adapter.thumbnail({
      videoPath: path.join(root, `background-${String(index)}.mp4`),
      thumbnailPath: path.join(root, `background-${String(index)}.jpg`),
      seekPercent: 0.25,
      width: 128,
      height: 72,
      force: true,
      priority: 'background',
    }));
    await expect.poll(() => runtime.commands.length).toBe(THUMBNAIL_CONCURRENCY);
    const foreground = adapter.thumbnail({
      videoPath: path.join(root, 'visible.mp4'),
      thumbnailPath: path.join(root, 'visible.jpg'),
      seekPercent: 0.25,
      width: 128,
      height: 72,
      force: true,
      priority: 'foreground',
    });

    runtime.commands[0]?.complete();
    await expect.poll(() => runtime.commands.length).toBe(THUMBNAIL_CONCURRENCY + 1);
    expect(runtime.commands[THUMBNAIL_CONCURRENCY]?.videoPath).toBe(path.join(root, 'visible.mp4'));

    const count = THUMBNAIL_CONCURRENCY + 3;
    for (let index = 1; index < count; index += 1) {
      const command = runtime.commands[index];
      if (command === undefined) throw new Error(`missing thumbnail command ${String(index)}`);
      command.complete();
      if (index + THUMBNAIL_CONCURRENCY < count) {
        await expect.poll(() => runtime.commands.length).toBe(index + THUMBNAIL_CONCURRENCY + 1);
      }
    }
    await Promise.all([...background, foreground]);
  });

  it('builds an aspect-preserving even-dimension scale filter bounded by the requested box', () => {
    const filter = thumbnailScaleFilter(128, 72);

    expect(filter).toBe(
      "scale=w='trunc(min(128/iw\\,72/ih)*iw/2)*2':h='trunc(min(128/iw\\,72/ih)*ih/2)*2'",
    );
    expect(filter).toContain('min(');
    expect(filter).toContain('/2)*2');
  });

  it('constructs parity output paths for frames, temp audio, and thumbnails', () => {
    const videoPath = path.join('/work', 'Clip One.mp4');

    expect(framesDirectoryForVideo(videoPath)).toBe(path.join('/work', 'frames', 'Clip One'));
    expect(frameOutputPath(path.join('/work', 'frames', 'Clip One'), 7)).toBe(path.join('/work', 'frames', 'Clip One', 'frame-007.jpg'));
    expect(tempAudioPathForVideo(videoPath, '/tmp')).toBe(path.join('/tmp', 'ai-video-cataloger', 'audio', '1903b0a3-Clip One.wav'));
    expect(thumbnailPathForVideo(videoPath)).toBe(path.join('/work', '.ai-video-cataloger', 'thumbnails', 'Clip One.jpg'));
  });

  it('extracts GPS coordinates from QuickTime ISO6709 metadata', async () => {
    const runtime = new FakeFfmpegRuntime();
    runtime.metadata = {
      format: {
        duration: 100,
        tags: { 'com.apple.quicktime.location.ISO6709': '+69.6492+018.9553+010.500/' },
      },
      streams: [{ codec_type: 'video' }],
    };
    const adapter = adapterWithFakeRuntime(runtime);

    const result = await adapter.probe({ videoPath: '/video/clip.mov' });

    expect(result).toEqual(ok({
      duration: 100,
      width: null,
      height: null,
      rotation: null,
      gpsLat: 69.6492,
      gpsLon: 18.9553,
      createdAtUtc: null,
    }));
  });

  it('extracts video dimensions and rotation metadata', async () => {
    const runtime = new FakeFfmpegRuntime();
    runtime.metadata = {
      format: { duration: 100 },
      streams: [{
        codec_type: 'video',
        width: 1920,
        height: 1080,
        tags: { rotate: '90' },
      }],
    };
    const adapter = adapterWithFakeRuntime(runtime);

    const result = await adapter.probe({ videoPath: '/video/portrait.mov' });

    expect(result).toEqual(ok({
      duration: 100,
      width: 1920,
      height: 1080,
      rotation: 90,
      gpsLat: null,
      gpsLon: null,
      createdAtUtc: null,
    }));
  });

  it('reads the rotation from the display matrix when there is no rotate tag', async () => {
    const runtime = new FakeFfmpegRuntime();
    runtime.metadata = {
      format: { duration: 100 },
      streams: [{ codec_type: 'video', width: 1920, height: 1080, side_data_list: [{}, { rotation: -90 }] }],
    };

    const result = await adapterWithFakeRuntime(runtime).probe({ videoPath: '/video/portrait.mov' });

    expect(result.ok && result.value.rotation).toBe(90);
  });

  it('extracts creation_time from the container tags and normalises it to UTC', async () => {
    const runtime = new FakeFfmpegRuntime();
    runtime.metadata = {
      format: { duration: 100, tags: { creation_time: '2025-09-01T09:35:11.000000Z' } },
      streams: [{ codec_type: 'video' }],
    };
    const adapter = adapterWithFakeRuntime(runtime);

    const result = await adapter.probe({ videoPath: '/video/clip.mp4' });

    expect(result.ok && result.value.createdAtUtc).toBe('2025-09-01T09:35:11.000Z');
  });

  it('falls back to a stream tag when the format has no creation_time', async () => {
    const runtime = new FakeFfmpegRuntime();
    runtime.metadata = {
      format: { duration: 100 },
      streams: [{ codec_type: 'video', tags: { creation_time: '2025-09-01T09:35:11Z' } }],
    };
    const adapter = adapterWithFakeRuntime(runtime);

    const result = await adapter.probe({ videoPath: '/video/clip.mp4' });

    expect(result.ok && result.value.createdAtUtc).toBe('2025-09-01T09:35:11.000Z');
  });

  it('normalises a non-Z offset creation_time to the same UTC instant', async () => {
    const runtime = new FakeFfmpegRuntime();
    runtime.metadata = {
      format: { duration: 100, tags: { creation_time: '2025-09-01T11:35:11+02:00' } },
      streams: [{ codec_type: 'video' }],
    };
    const adapter = adapterWithFakeRuntime(runtime);

    const result = await adapter.probe({ videoPath: '/video/clip.mp4' });

    expect(result.ok && result.value.createdAtUtc).toBe('2025-09-01T09:35:11.000Z');
  });

  it('returns null for absent, unparseable, and pre-2000 sentinel creation_time values', async () => {
    const cases = [undefined, 'not-a-date', '1904-01-01T00:00:00Z', '1970-01-01T00:00:00Z'];
    for (const creationTime of cases) {
      const runtime = new FakeFfmpegRuntime();
      runtime.metadata = {
        format: { duration: 100, tags: creationTime === undefined ? undefined : { creation_time: creationTime } },
        streams: [{ codec_type: 'video' }],
      };
      const adapter = adapterWithFakeRuntime(runtime);

      const result = await adapter.probe({ videoPath: '/video/clip.mp4' });

      expect(result.ok && result.value.createdAtUtc).toBeNull();
    }
  });
});

describe('parseIso6709Location', () => {
  it('parses both hemispheres and optional altitude', () => {
    expect(parseIso6709Location('+69.6492+018.9553+010.500/')).toEqual({ lat: 69.6492, lon: 18.9553 });
    expect(parseIso6709Location('-33.8568+151.2153/')).toEqual({ lat: -33.8568, lon: 151.2153 });
    expect(parseIso6709Location('+37.3317-122.0307/')).toEqual({ lat: 37.3317, lon: -122.0307 });
  });

  it('rejects garbage and out-of-range coordinates', () => {
    expect(parseIso6709Location('not a location')).toBeNull();
    expect(parseIso6709Location('+91.0000+018.0000/')).toBeNull();
    expect(parseIso6709Location('+69.0000+181.0000/')).toBeNull();
  });
});

const realBinaries = await resolveFfmpegBinaries();
const realSample = path.resolve('test/BigBuckBunny480p30s.mp4');
const canRunRealBinaries = realBinaries.ffmpeg.available && realBinaries.ffprobe.available;
const canRunRealSmoke = canRunRealBinaries && existsSync(realSample);

const probeDimensions = (videoPath: string): { width: number; height: number } => {
  const csv = execFileSync(realBinaries.ffprobe.path, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'csv=p=0',
    videoPath,
  ]).toString().trim();
  const [width, height] = csv.split(',').map((value) => Number.parseInt(value, 10));
  return { width: width ?? 0, height: height ?? 0 };
};

const synthesizeVideo = (outputPath: string, size: string, options: { rate?: number; duration?: number } = {}): void => {
  const rate = options.rate ?? 30;
  const duration = options.duration ?? 2;
  execFileSync(realBinaries.ffmpeg.path, [
    '-y', '-v', 'error',
    '-f', 'lavfi',
    '-i', `testsrc=size=${size}:rate=${String(rate)}:duration=${String(duration)}`,
    '-pix_fmt', 'yuv420p',
    outputPath,
  ]);
};

describe('FfmpegMediaAdapter optional real-binary smoke', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it.skipIf(!canRunRealSmoke)('probes, decodes RGB, encodes JPEG, and generates one thumbnail with real binaries', async () => {
    const root = await tempRoot();
    const adapter = new FfmpegMediaAdapter();
    const thumbnailPath = path.join(root, 'thumb.jpg');
    const cropPath = path.join(root, 'crop.jpg');

    const probe = await adapter.probe({ videoPath: realSample });
    const decoded = await adapter.decodeFrameRgb({ kind: 'video-timestamp', videoPath: realSample, timestampS: 1 });
    const thumbnail = await adapter.thumbnail({
      videoPath: realSample,
      thumbnailPath,
      seekPercent: 0.25,
      width: 128,
      height: 72,
      force: true,
    });

    if (!probe.ok) throw new Error(probe.error.message);
    if (!decoded.ok) throw new Error(decoded.error.message);
    const encoded = await adapter.encodeRgbJpeg({
      width: 2,
      height: 2,
      data: new Uint8Array([
        255, 0, 0,
        0, 255, 0,
        0, 0, 255,
        255, 255, 255,
      ]),
    }, cropPath);
    if (!encoded.ok) throw new Error(encoded.error.message);
    if (!thumbnail.ok) throw new Error(thumbnail.error.message);
    expect(probe.value.duration).toBeGreaterThan(0);
    expect(decoded.value.width).toBeGreaterThan(0);
    expect(decoded.value.height).toBeGreaterThan(0);
    expect(decoded.value.data).toHaveLength(decoded.value.width * decoded.value.height * 3);
    expect(decoded.value.data.some((value) => value !== 0)).toBe(true);
    expect(existsSync(cropPath)).toBe(true);
    expect(existsSync(thumbnailPath)).toBe(true);
  }, scaledTimeout(30_000));

  it.skipIf(!canRunRealBinaries)('preserves source orientation and even dimensions when generating thumbnails', async () => {
    const root = await tempRoot();
    const adapter = new FfmpegMediaAdapter();
    const landscapeVideo = path.join(root, 'landscape.mp4');
    const portraitVideo = path.join(root, 'portrait.mp4');
    synthesizeVideo(landscapeVideo, '64x36');
    synthesizeVideo(portraitVideo, '36x64');
    const landscapeThumb = path.join(root, 'landscape.jpg');
    const portraitThumb = path.join(root, 'portrait.jpg');

    const landscape = await adapter.thumbnail({
      videoPath: landscapeVideo,
      thumbnailPath: landscapeThumb,
      seekPercent: 0.5,
      width: 128,
      height: 72,
      force: true,
    });
    const portrait = await adapter.thumbnail({
      videoPath: portraitVideo,
      thumbnailPath: portraitThumb,
      seekPercent: 0.5,
      width: 128,
      height: 72,
      force: true,
    });

    if (!landscape.ok) throw new Error(landscape.error.message);
    if (!portrait.ok) throw new Error(portrait.error.message);

    const landscapeDims = probeDimensions(landscapeThumb);
    const portraitDims = probeDimensions(portraitThumb);

    expect(landscapeDims.width).toBeGreaterThan(landscapeDims.height);
    expect(portraitDims.height).toBeGreaterThan(portraitDims.width);
    expect(landscapeDims.width).toBeLessThanOrEqual(128);
    expect(landscapeDims.height).toBeLessThanOrEqual(72);
    expect(portraitDims.width).toBeLessThanOrEqual(128);
    expect(portraitDims.height).toBeLessThanOrEqual(72);
    for (const dimension of [landscapeDims.width, landscapeDims.height, portraitDims.width, portraitDims.height]) {
      expect(dimension % 2).toBe(0);
    }
  }, scaledTimeout(30_000));

  it.skipIf(!canRunRealBinaries)('downscales a stored frame image to an aspect-preserving even-dimension thumbnail', async () => {
    const root = await tempRoot();
    const adapter = new FfmpegMediaAdapter();
    const framePath = path.join(root, 'frame-001.jpg');
    execFileSync(realBinaries.ffmpeg.path, [
      '-y', '-v', 'error',
      '-f', 'lavfi',
      '-i', 'testsrc=size=64x36:rate=1',
      '-frames:v', '1',
      framePath,
    ]);
    const thumbnailPath = path.join(root, 'from-frame.jpg');

    const result = await adapter.thumbnailFromFrame({
      framePath,
      thumbnailPath,
      width: 128,
      height: 72,
      force: true,
    });

    if (!result.ok) throw new Error(result.error.message);
    const dims = probeDimensions(thumbnailPath);
    expect(dims.width).toBeLessThanOrEqual(128);
    expect(dims.height).toBeLessThanOrEqual(72);
    expect(dims.width % 2).toBe(0);
    expect(dims.height % 2).toBe(0);
  }, scaledTimeout(30_000));

  it.skipIf(!canRunRealBinaries)('extracts only the frames a short real clip actually contains', async () => {
    const root = await tempRoot();
    const clip = path.join(root, 'short.mp4');
    synthesizeVideo(clip, '64x36', { rate: 30, duration: 0.1 });
    const adapter = new FfmpegMediaAdapter();

    const extracted = await adapter.extractFrames({
      videoPath: clip,
      outputDirectory: path.join(root, 'frames', 'short'),
      frameCount: 6,
    });

    if (!extracted.ok) throw new Error(extracted.error.message);
    expect(extracted.value.framePaths.length).toBeLessThan(6);
    expect(extracted.value.framePaths.length).toBeGreaterThan(0);
    for (const framePath of extracted.value.framePaths) expect(existsSync(framePath)).toBe(true);
  }, scaledTimeout(30_000));

  it.skipIf(!canRunRealBinaries)('falls back to the extracted frame image when a timestamp seeks past the last frame', async () => {
    const root = await tempRoot();
    const clip = path.join(root, 'short.mp4');
    synthesizeVideo(clip, '64x36', { rate: 30, duration: 0.1 });
    const adapter = new FfmpegMediaAdapter();
    const outputDirectory = path.join(root, 'frames', 'short');

    const extracted = await adapter.extractFrames({ videoPath: clip, outputDirectory, frameCount: 6 });
    if (!extracted.ok) throw new Error(extracted.error.message);
    const fallbackImagePath = extracted.value.framePaths[0];
    if (fallbackImagePath === undefined) throw new Error('expected at least one extracted frame');

    const withoutFallback = await adapter.decodeFrameRgb({ kind: 'video-timestamp', videoPath: clip, timestampS: 0.0715 });
    expect(withoutFallback).toMatchObject({ ok: false, error: { code: 'processing_error' } });

    const withFallback = await adapter.decodeFrameRgb({
      kind: 'video-timestamp',
      videoPath: clip,
      timestampS: 0.0715,
      fallbackImagePath,
    });
    if (!withFallback.ok) throw new Error(withFallback.error.message);
    expect(withFallback.value.data).toHaveLength(withFallback.value.width * withFallback.value.height * 3);
  }, scaledTimeout(30_000));
});

describe.skipIf(process.platform === 'win32')('FfmpegMediaAdapter with misbehaving binaries', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('kills an ffprobe that hangs and ignores SIGTERM', async () => {
    const root = await tempRoot();
    const pidPath = path.join(root, 'pid');
    const ffprobe = script(root, 'ffprobe', `trap '' TERM\necho $$ > '${pidPath}'\nwhile :; do sleep 0.05; done`);
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: { bundledFfmpegPath: () => '/usr/bin/false', bundledFfprobePath: () => ffprobe },
      limits: { probeTimeoutMs: 1_000, terminateGraceMs: 100, killGraceMs: 5_000 },
    });

    const result = await adapter.probe({ videoPath: path.join(root, 'clip.mp4') });

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'processing_error',
        message: 'ffprobe did not respond within 1 s and was stopped',
        details: expect.any(Error),
      },
    });
    const pid = Number(readFileSync(pidPath, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow('ESRCH');
  }, scaledTimeout(15_000));

  it('stops a running ffprobe when the probe is aborted', async () => {
    const root = await tempRoot();
    const ffprobe = script(root, 'ffprobe', 'exec sleep 30');
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: { bundledFfmpegPath: () => '/usr/bin/false', bundledFfprobePath: () => ffprobe },
    });

    const result = await adapter.probe({ videoPath: path.join(root, 'clip.mp4'), signal: AbortSignal.timeout(100) });

    expect(result).toMatchObject({ ok: false, error: { code: 'processing_error', message: 'ffprobe was cancelled' } });
  }, scaledTimeout(15_000));

  it('stops a running RGB decode without falling back to the stored frame when it is aborted', async () => {
    const root = await tempRoot();
    const logPath = path.join(root, 'decodes');
    const fallbackImagePath = path.join(root, 'frame-001.jpg');
    writeFileSync(fallbackImagePath, 'f');
    const controller = new AbortController();
    const ffmpeg = script(root, 'ffmpeg', `echo "$*" >> '${logPath}'\nexec sleep 30`);
    const ffprobe = script(root, 'ffprobe', `echo '{"streams":[{"codec_type":"video","width":2,"height":2}]}'`);
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: { bundledFfmpegPath: () => ffmpeg, bundledFfprobePath: () => ffprobe },
    });

    const decoding = adapter.decodeFrameRgb({
      kind: 'video-timestamp',
      videoPath: path.join(root, 'clip.mp4'),
      timestampS: 1,
      fallbackImagePath,
    }, controller.signal);
    await vi.waitFor(() => expect(existsSync(logPath)).toBe(true), { timeout: scaledTimeout(10_000) });
    controller.abort();

    expect(await decoding).toMatchObject({ ok: false, error: { message: 'ffmpeg was cancelled' } });
    expect(readFileSync(logPath, 'utf8').trim().split('\n')).toHaveLength(1);
  }, scaledTimeout(15_000));

  it.each([
    { name: 'no earlier crop', earlierCrop: null },
    { name: 'an earlier valid crop', earlierCrop: 'earlier crop' },
  ])('leaves $name as it was when a JPEG encode is aborted after partial output', async ({ earlierCrop }) => {
    const root = await tempRoot();
    const cropDirectory = path.join(root, 'faces', 'obs', 'fp-a');
    const cropPath = path.join(cropDirectory, '1-1.jpg');
    mkdirSync(cropDirectory, { recursive: true });
    if (earlierCrop !== null) writeFileSync(cropPath, earlierCrop);
    const startedPath = path.join(root, 'started');
    const controller = new AbortController();
    const adapter = encoderAdapter(root, `printf partial > "$output"\ntouch '${startedPath}'\nexec sleep 30`);

    const encoding = adapter.encodeRgbJpeg(onePixel, cropPath, controller.signal);
    await vi.waitFor(() => expect(existsSync(startedPath)).toBe(true), { timeout: scaledTimeout(10_000) });
    const filesWhileEncoding = readdirSync(cropDirectory);
    controller.abort();

    expect(await encoding).toMatchObject({ ok: false, error: { message: 'ffmpeg was cancelled' } });
    expect(filesWhileEncoding).toHaveLength(earlierCrop === null ? 1 : 2);
    expect(readdirSync(cropDirectory)).toEqual(earlierCrop === null ? [] : ['1-1.jpg']);
    if (earlierCrop !== null) expect(readFileSync(cropPath, 'utf8')).toBe(earlierCrop);
  }, scaledTimeout(15_000));

  it.each([
    { name: 'fails after partial output', body: 'printf partial > "$output"\necho broken >&2\nexit 1', message: 'broken' },
    { name: 'reports success with an empty file', body: ': > "$output"', message: 'FFmpeg wrote no crop' },
  ])('keeps the earlier crop when the encoder $name', async ({ body, message }) => {
    const root = await tempRoot();
    const cropDirectory = path.join(root, 'crops');
    const cropPath = path.join(cropDirectory, '1-1.jpg');
    mkdirSync(cropDirectory);
    writeFileSync(cropPath, 'earlier crop');

    const result = await encoderAdapter(root, body).encodeRgbJpeg(onePixel, cropPath);

    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining(message) } });
    expect(readdirSync(cropDirectory)).toEqual(['1-1.jpg']);
    expect(readFileSync(cropPath, 'utf8')).toBe('earlier crop');
  }, scaledTimeout(15_000));

  it('replaces an earlier crop once the encoder has finished', async () => {
    const root = await tempRoot();
    const cropDirectory = path.join(root, 'crops');
    const cropPath = path.join(cropDirectory, '1-1.jpg');
    mkdirSync(cropDirectory);
    writeFileSync(cropPath, 'earlier crop');

    const result = await encoderAdapter(root, 'printf complete > "$output"').encodeRgbJpeg(onePixel, cropPath);

    expect(result.ok).toBe(true);
    expect(readdirSync(cropDirectory)).toEqual(['1-1.jpg']);
    expect(readFileSync(cropPath, 'utf8')).toBe('complete');
  }, scaledTimeout(15_000));

  it.skipIf(!canRunRealBinaries)('closes the pipes of a real ffmpeg that a surviving process still holds open', async () => {
    const root = await tempRoot();
    const pidPath = path.join(root, 'pid');
    const ffmpeg = script(root, 'ffmpeg', [
      `case "$*" in *-i*) ;; *) exec '${realBinaries.ffmpeg.path}' "$@";; esac`,
      '(while echo tick >&2; do sleep 0.05; done) &',
      `echo $! > '${pidPath}'`,
      'exec sleep 30',
    ].join('\n'));
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: { bundledFfmpegPath: () => ffmpeg, bundledFfprobePath: () => realBinaries.ffprobe.path },
      limits: { frameTimeoutMs: 3_000, terminateGraceMs: 100, killGraceMs: 100 },
    });

    const result = await adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath: path.join(root, 'thumbnails', 'clip.jpg'),
      width: 128,
      height: 72,
      force: false,
    });

    expect(result).toMatchObject({ ok: false, error: { message: 'FFmpeg did not respond within 3 s and was stopped' } });
    const survivor = Number(readFileSync(pidPath, 'utf8'));
    try {
      await vi.waitFor(() => expect(() => process.kill(survivor, 0)).toThrow('ESRCH'), { timeout: scaledTimeout(5_000) });
    } finally {
      try {
        process.kill(survivor, 'SIGKILL');
      } catch (cause) {
        expect(cause).toMatchObject({ code: 'ESRCH' });
      }
    }
  }, scaledTimeout(20_000));

  it.skipIf(!canRunRealBinaries)('kills a real ffmpeg process that hangs', async () => {
    const root = await tempRoot();
    const pidPath = path.join(root, 'pid');
    const ffmpeg = script(root, 'ffmpeg', [
      `case "$*" in *-i*) ;; *) exec '${realBinaries.ffmpeg.path}' "$@";; esac`,
      `echo $$ > '${pidPath}'`,
      'exec sleep 30',
    ].join('\n'));
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: { bundledFfmpegPath: () => ffmpeg, bundledFfprobePath: () => realBinaries.ffprobe.path },
      limits: { frameTimeoutMs: 3_000 },
    });
    const thumbnailPath = path.join(root, 'thumbnails', 'clip.jpg');

    const result = await adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath,
      width: 128,
      height: 72,
      force: false,
    });

    expect(result).toMatchObject({ ok: false, error: { message: 'FFmpeg did not respond within 3 s and was stopped' } });
    expect(readdirSync(path.dirname(thumbnailPath))).toEqual([]);
    const pid = Number(readFileSync(pidPath, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow('ESRCH');
  }, scaledTimeout(30_000));

  it.skipIf(!canRunRealBinaries)('stops a frame command on time however much it reports, without a second ffprobe', async () => {
    const root = await tempRoot();
    const probeLogPath = path.join(root, 'probes');
    const ffmpeg = script(root, 'ffmpeg', [
      `case "$*" in *-i*) ;; *) exec '${realBinaries.ffmpeg.path}' "$@";; esac`,
      'tick=0',
      'while :; do',
      '  tick=$((tick + 1))',
      '  echo "frame=$tick fps=25 q=1.0 size=${tick}KiB time=00:00:01.$tick bitrate=1.0kbits/s speed=1x" >&2',
      '  sleep 0.05',
      'done',
    ].join('\n'));
    const ffprobe = script(root, 'ffprobe', `echo "$*" >> '${probeLogPath}'\nexit 1`);
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: { bundledFfmpegPath: () => ffmpeg, bundledFfprobePath: () => ffprobe },
      limits: { frameTimeoutMs: 3_000 },
    });

    const result = await adapter.thumbnailFromFrame({
      framePath: path.join(root, 'frame-001.jpg'),
      thumbnailPath: path.join(root, 'thumbnails', 'clip.jpg'),
      width: 128,
      height: 72,
      force: false,
    });

    expect(result).toMatchObject({ ok: false, error: { message: 'FFmpeg did not respond within 3 s and was stopped' } });
    expect(existsSync(probeLogPath)).toBe(false);
  }, scaledTimeout(15_000));

  it.skipIf(!canRunRealBinaries)('starts no ffprobe of its own while extracting frames from a clip of known length', async () => {
    const root = await tempRoot();
    const clip = path.join(root, 'clip.mp4');
    synthesizeVideo(clip, '64x36');
    const probeLogPath = path.join(root, 'probes');
    const ffprobe = script(root, 'ffprobe', `echo "$*" >> '${probeLogPath}'\nexec '${realBinaries.ffprobe.path}' "$@"`);
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: { bundledFfmpegPath: () => realBinaries.ffmpeg.path, bundledFfprobePath: () => ffprobe },
    });

    const extracted = await adapter.extractFrames({
      videoPath: clip,
      outputDirectory: path.join(root, 'frames'),
      frameCount: 3,
      durationSeconds: 2,
    });
    const requested = await adapter.probe({ videoPath: clip });

    expect(extracted.ok && extracted.value.framePaths.length).toBe(3);
    expect(requested.ok).toBe(true);
    expect(readFileSync(probeLogPath, 'utf8').trim().split('\n')).toHaveLength(1);
  }, scaledTimeout(30_000));

  it.each([
    { rotation: '"-90"', expected: 90 },
    { rotation: 'null', expected: null },
  ])('accepts ffprobe output that reports the rotation as $rotation', async ({ rotation, expected }) => {
    const root = await tempRoot();
    const metadata = `{"format":{"duration":"2.0"},"streams":[{"codec_type":"video","width":64,"height":36,"side_data_list":[{"rotation":${rotation}}]}]}`;
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: {
        bundledFfmpegPath: () => '/usr/bin/false',
        bundledFfprobePath: () => script(root, 'ffprobe', `echo '${metadata}'`),
      },
    });

    const result = await adapter.probe({ videoPath: path.join(root, 'clip.mp4') });

    expect(result).toMatchObject({ ok: true, value: { duration: 2, width: 64, height: 36, rotation: expected } });
  });

  it('survives a child that closes stdin before reading its input', async () => {
    const root = await tempRoot();
    const ffmpeg = script(root, 'ffmpeg', 'exec 0<&-\necho rejected >&2\nexit 1');
    const adapter = new FfmpegMediaAdapter({
      binaryResolver: { bundledFfmpegPath: () => ffmpeg, bundledFfprobePath: () => '/usr/bin/false' },
    });

    const result = await adapter.encodeRgbJpeg(
      { width: 1_500, height: 1_500, data: new Uint8Array(1_500 * 1_500 * 3) },
      path.join(root, 'crop.jpg'),
    );

    expect(result).toEqual({ ok: false, error: appError('processing_error', 'rejected') });
  }, scaledTimeout(15_000));

  it.skipIf(!canRunRealBinaries)('reads duration, rotation, location and creation time from real ffprobe output', async () => {
    const root = await tempRoot();
    const upright = path.join(root, 'upright.mp4');
    const rotated = path.join(root, 'rotated.mp4');
    synthesizeVideo(upright, '64x36');
    execFileSync(realBinaries.ffmpeg.path, [
      '-y', '-v', 'error',
      '-display_rotation', '90',
      '-i', upright,
      '-c', 'copy',
      '-metadata', 'creation_time=2025-09-01T09:35:11Z',
      '-metadata', 'location=+10.0000+020.0000/',
      rotated,
    ]);

    const result = await new FfmpegMediaAdapter().probe({ videoPath: rotated });

    expect(result).toEqual(ok({
      duration: 2,
      width: 64,
      height: 36,
      rotation: 270,
      gpsLat: 10,
      gpsLon: 20,
      createdAtUtc: '2025-09-01T09:35:11.000Z',
    }));
  }, scaledTimeout(30_000));
});

const script = (root: string, name: string, body: string): string => {
  const scriptPath = path.join(root, name);
  writeFileSync(scriptPath, `#!/bin/sh\n${body}\n`);
  chmodSync(scriptPath, 0o755);
  return scriptPath;
};

const onePixel = { width: 1, height: 1, data: new Uint8Array(3) };

const encoderAdapter = (root: string, body: string): FfmpegMediaAdapter => {
  const ffmpeg = script(root, 'ffmpeg', [
    'case "$*" in *-i*) ;; *) exit 0;; esac',
    'for output; do :; done',
    body,
  ].join('\n'));
  return new FfmpegMediaAdapter({
    binaryResolver: { bundledFfmpegPath: () => ffmpeg, bundledFfprobePath: () => '/usr/bin/false' },
  });
};

const emptyResolver: BinaryResolver = {
  bundledFfmpegPath: () => null,
  bundledFfprobePath: () => null,
};

const ffmpegStatus = (tick: number): string =>
  `size=${String(tick * 32).padStart(8)}KiB time=00:00:${String(tick).padStart(2, '0')}.00 bitrate= 256.0kbits/s speed= 100x`;

const adapterWithFakeRuntime = (
  runtime: FakeFfmpegRuntime,
  limits: Partial<ProcessLimits> = DEFAULT_PROCESS_LIMITS,
): FfmpegMediaAdapter =>
  new FfmpegMediaAdapter({
    runtime,
    limits,
    binaryResolver: emptyResolver,
    commandProbe: new FakeCommandProbe({
      ffmpeg: 'ffmpeg version 6.1',
      ffprobe: 'ffprobe version 6.1',
    }),
  });

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'avc-ffmpeg-'));
  tempRoots.push(root);
  return root;
};

interface ProbeCommand {
  command: string;
  args: string[];
}

class FakeCommandProbe implements CommandProbe {
  readonly commands: ProbeCommand[] = [];
  readonly options: Array<SupervisionOptions | undefined> = [];

  constructor(private readonly stdoutByCommand: Record<string, string> = {}) {}

  run(
    command: string,
    args: readonly string[],
    options?: SupervisionOptions,
  ): Promise<Result<{ stdout: string }, AppError>> {
    this.commands.push({ command, args: [...args] });
    this.options.push(options);
    const stdout = this.stdoutByCommand[command];
    if (stdout === undefined) return Promise.resolve({ ok: false, error: appError('processing_error', `missing ${command}`) });
    return Promise.resolve(ok({ stdout }));
  }
}

interface RuntimeConfiguration {
  ffmpegPath: string;
  ffprobePath: string;
}

class FakeFfmpegRuntime implements FfmpegRuntime {
  readonly configurations: RuntimeConfiguration[] = [];
  readonly commands: FakeFfmpegCommand[] = [];
  readonly probes: string[] = [];
  metadata: FfmpegMetadata = {
    format: { duration: 100 },
    streams: [{ codec_type: 'video' }, { codec_type: 'audio' }],
  };
  autoComplete = true;
  autoStart = true;
  diesOnKill = true;
  activeCommands = 0;
  maxActiveCommands = 0;
  writesOutputs = false;
  readonly suppressedOutputs = new Set<string>();
  readonly failedOutputs = new Set<string>();
  readonly hangingOutputs = new Set<string>();

  setFfmpegPath(ffmpegPath: string): void {
    const last = this.configurations[this.configurations.length - 1];
    if (last === undefined || last.ffmpegPath !== ffmpegPath) {
      this.configurations.push({ ffmpegPath, ffprobePath: '' });
      return;
    }
  }

  setFfprobePath(ffprobePath: string): void {
    const last = this.configurations[this.configurations.length - 1];
    if (last === undefined) {
      this.configurations.push({ ffmpegPath: '', ffprobePath });
      return;
    }
    last.ffprobePath = ffprobePath;
  }

  ffprobe(videoPath: string): Promise<Result<FfmpegMetadata, AppError>> {
    this.probes.push(videoPath);
    return Promise.resolve(ok(this.metadata));
  }

  command(videoPath: string): FfmpegCommand {
    const command = new FakeFfmpegCommand(
      videoPath,
      this,
      () => {
        this.activeCommands += 1;
        this.maxActiveCommands = Math.max(this.maxActiveCommands, this.activeCommands);
      },
      () => {
        this.activeCommands -= 1;
      },
      (outputPath) => {
        if (!this.writesOutputs || this.suppressedOutputs.has(outputPath)) return;
        mkdirSync(path.dirname(outputPath), { recursive: true });
        writeFileSync(outputPath, 'f');
      },
    );
    this.commands.push(command);
    return command;
  }
}

type CommandOperation =
  | { name: 'seekInput'; value: number }
  | { name: 'frames'; value: number }
  | { name: 'size'; value: string }
  | { name: 'videoFilters'; value: string }
  | { name: 'noVideo' }
  | { name: 'audioCodec'; value: string }
  | { name: 'audioFrequency'; value: number }
  | { name: 'audioChannels'; value: number }
  | { name: 'output'; value: string }
  | { name: 'kill'; value: string | undefined }
  | { name: 'run' };

type FfmpegCommandListener =
  | [event: 'start' | 'end', listener: () => void]
  | [event: 'stderr', listener: (line: string) => void]
  | [event: 'error', listener: (error: Error) => void];

class FakeChild {
  readonly released: string[] = [];
  readonly stdin = this.stream('stdin');
  readonly stdout = this.stream('stdout');
  readonly stderr = this.stream('stderr');

  unref(): void {
    this.released.push('unref');
  }

  private stream(name: string): { destroy(): void } {
    return { destroy: () => void this.released.push(name) };
  }
}

class FakeFfmpegCommand implements FfmpegCommand {
  readonly child = new FakeChild();
  ffmpegProc: FakeChild | undefined;
  readonly operations: CommandOperation[] = [];
  private readonly listeners = new Map<string, () => void>();
  private stderrListener: ((line: string) => void) | null = null;
  private errorListener: ((error: Error) => void) | null = null;
  private finished = false;

  constructor(
    readonly videoPath: string,
    private readonly behaviour: Pick<FakeFfmpegRuntime, 'autoComplete' | 'autoStart' | 'diesOnKill' | 'failedOutputs' | 'hangingOutputs'>,
    private readonly onStart: () => void,
    private readonly onFinish: () => void,
    private readonly onWriteOutput: (outputPath: string) => void,
  ) {}

  seekInput(seconds: number): FfmpegCommand {
    this.operations.push({ name: 'seekInput', value: seconds });
    return this;
  }

  frames(count: number): FfmpegCommand {
    this.operations.push({ name: 'frames', value: count });
    return this;
  }

  size(size: string): FfmpegCommand {
    this.operations.push({ name: 'size', value: size });
    return this;
  }

  videoFilters(filters: string | string[]): FfmpegCommand {
    this.operations.push({ name: 'videoFilters', value: Array.isArray(filters) ? filters.join(',') : filters });
    return this;
  }

  noVideo(): FfmpegCommand {
    this.operations.push({ name: 'noVideo' });
    return this;
  }

  audioCodec(codec: string): FfmpegCommand {
    this.operations.push({ name: 'audioCodec', value: codec });
    return this;
  }

  audioFrequency(frequency: number): FfmpegCommand {
    this.operations.push({ name: 'audioFrequency', value: frequency });
    return this;
  }

  audioChannels(channels: number): FfmpegCommand {
    this.operations.push({ name: 'audioChannels', value: channels });
    return this;
  }

  output(outputPath: string): FfmpegCommand {
    this.operations.push({ name: 'output', value: outputPath });
    return this;
  }

  on(...[event, listener]: FfmpegCommandListener): FfmpegCommand {
    if (event === 'error') this.errorListener = listener;
    else if (event === 'stderr') this.stderrListener = listener;
    else this.listeners.set(event, listener);
    return this;
  }

  kill(signal?: string): FfmpegCommand {
    this.operations.push({ name: 'kill', value: signal });
    if (this.behaviour.diesOnKill) this.fail(new Error('killed'));
    return this;
  }

  spawned(): void {
    this.ffmpegProc = this.child;
    this.listeners.get('start')?.();
  }

  stderr(line: string): void {
    this.stderrListener?.(line);
  }

  run(): void {
    this.operations.push({ name: 'run' });
    this.onStart();
    if (this.behaviour.autoStart) this.spawned();
    const output = this.operations.find((operation) => operation.name === 'output');
    if (output !== undefined && this.behaviour.failedOutputs.has(output.value)) {
      this.fail(new Error('corrupt packet'));
      return;
    }
    if (output !== undefined) this.onWriteOutput(output.value);
    if (output !== undefined && this.behaviour.hangingOutputs.has(output.value)) return;
    if (this.behaviour.autoComplete) this.complete();
  }

  fail(error: Error): void {
    this.finish();
    if (this.errorListener !== null) this.errorListener(error);
  }

  complete(): void {
    this.finish();
    this.listeners.get('end')?.();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.onFinish();
  }
}
