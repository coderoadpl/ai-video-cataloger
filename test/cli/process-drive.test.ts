import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { estimateApiTokens } from '@core/domain/index.js';
import { framesKey } from '@core/server/index.js';

import { createFailingClaudeBinary, createFakeVideoFile } from '../helpers/fixtures.js';
import { findEvent, getProjectRoot, parseJsonEvents, runCli } from '../helpers/cli-runner.js';
import { scaledTimeout } from '../helpers/gate-timeout.js';
import { cleanupTestDir, createTestDir } from '../setup.js';

const storedFramesDirectory = (catalogDirectory: string, count: number): string => {
  const fingerprintRoot = join(catalogDirectory, 'artifacts', 'frames');
  const fingerprint = readdirSync(fingerprintRoot)[0];
  if (fingerprint === undefined) throw new Error('Expected a fingerprint artifact directory');
  return join(fingerprintRoot, fingerprint, framesKey(count));
};

describe('process-drive command', () => {
  let testDir: string;

  beforeEach(() => {
    testDir = createTestDir();
  });

  afterEach(() => {
    cleanupTestDir(testDir);
  });

  it('errors with the folder taxonomy when the root does not exist', async () => {
    const missing = join(testDir, 'missing');
    const result = await runCli(['process-drive', missing, '--json'], { cwd: testDir });
    const events = parseJsonEvents(result.stdout);

    expect(result.exitCode).toBe(26);
    expect(findEvent(events, 'error')).toMatchObject({ code: 'FOLDER_NOT_FOUND', data: { path: missing } });
  });

  it('uses the drive-empty taxonomy for a root with no catalog folders', async () => {
    const result = await runCli(['process-drive', testDir, '--json'], { cwd: testDir });
    const events = parseJsonEvents(result.stdout);

    expect(result.exitCode).toBe(39);
    expect(findEvent(events, 'error')).toMatchObject({ code: 'DRIVE_ROOT_EMPTY' });
  });

  it('emits drive NDJSON events and exits zero when a file failure is recorded but the run completes', async () => {
    createFakeVideoFile(testDir, 'clip.mp4');

    const result = await runCli(['process-drive', testDir, '--whisper', 'skip', '--skip-rename', '--json'], {
      cwd: testDir,
      env: { PATH: '/nonexistent' },
    });
    const events = parseJsonEvents(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(findEvent(events, 'started')).toMatchObject({ command: 'process_drive' });
    expect(findEvent(events, 'run-started')).toMatchObject({ root: testDir, foldersTotal: 1, filesTotal: 1 });
    expect(findEvent(events, 'folder-started')).toMatchObject({ path: testDir, filesTotal: 1 });
    expect(findEvent(events, 'folder-done')).toMatchObject({ path: testDir, filesFailed: 1 });
    expect(findEvent(events, 'run-summary')).toMatchObject({ root: testDir, filesFailed: 1 });
    expect(findEvent(events, 'completed')).toBeDefined();
  });

  it('keeps a write-protected folder in the run and mirrors its artifacts into the home scope', async () => {
    const home = createTestDir();
    const folder = join(testDir, 'ro');
    mkdirSync(folder);
    copyFileSync(join(getProjectRoot(), 'test', 'BigBuckBunny480p30s.mp4'), join(folder, 'clip.mp4'));
    chmodSync(folder, 0o555);

    try {
      const result = await runCli(
        ['process-drive', testDir, '--whisper', 'skip', '--skip-rename', '--frames', '1', '--analyzer', 'api', '--json'],
        { cwd: testDir, env: { HOME: home } },
      );
      const summary = findEvent(parseJsonEvents(result.stdout), 'run-summary');

      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(summary).toMatchObject({ foldersTotal: 1, filesTotal: 1 });
      expect(JSON.stringify(summary?.failures)).not.toContain('EACCES');
      expect(readdirSync(folder)).toEqual(['clip.mp4']);
      const mirrors = readdirSync(join(home, '.ai-video-cataloger', 'read-only-folders'));
      expect(mirrors).toHaveLength(1);
      const mirror = join(home, '.ai-video-cataloger', 'read-only-folders', mirrors[0] ?? '');
      expect(existsSync(join(storedFramesDirectory(mirror, 1), 'frame-001.jpg'))).toBe(true);
    } finally {
      chmodSync(folder, 0o755);
      cleanupTestDir(home);
    }
  });

  it('reports faces artifacts_missing when faces_enabled is on but the models are never downloaded', async () => {
    const home = createTestDir();
    const env = { HOME: home, PATH: '/nonexistent' };
    createFakeVideoFile(testDir, 'clip.mp4');

    await runCli(['config', 'set', 'faces_enabled', 'true', '--json'], { cwd: home, env });
    const result = await runCli(['process-drive', testDir, '--whisper', 'skip', '--skip-rename', '--json'], {
      cwd: testDir,
      env,
    });
    const events = parseJsonEvents(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(findEvent(events, 'faces_pass_skipped')).toMatchObject({ reason: 'artifacts_missing' });
    expect(findEvent(events, 'run-summary')).toMatchObject({
      faces: { ran: false, skippedReason: 'artifacts_missing' },
    });
    cleanupTestDir(home);
  });

  it('carries --skip-faces through to the run summary', async () => {
    const home = createTestDir();
    const env = { HOME: home, PATH: '/nonexistent' };
    createFakeVideoFile(testDir, 'clip.mp4');

    await runCli(['config', 'set', 'faces_enabled', 'true', '--json'], { cwd: home, env });
    const result = await runCli(
      ['process-drive', testDir, '--whisper', 'skip', '--skip-rename', '--skip-faces', '--json'],
      { cwd: testDir, env },
    );
    const events = parseJsonEvents(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(findEvent(events, 'run-summary')).toMatchObject({ faces: { ran: false, skippedReason: 'flag' } });
    cleanupTestDir(home);
  });

  it.each([
    ['--frames-mode=rate', '--frames-min=1'],
    ['--frames-mode=rate', '--frames=2'],
    ['--frames-mode=fixed', '--frames-max=2'],
  ].map((flags) => ({ flags })))('rejects invalid rate flags $flags before starting', async ({ flags }) => {
    const result = await runCli(['process-drive', testDir, ...flags, '--json'], { cwd: testDir });
    expect(result.exitCode).toBe(2);
    expect(parseJsonEvents(result.stdout)).toEqual([expect.objectContaining({ type: 'error', code: 'VALIDATION' })]);
  });

  it('carries the full rate override to extraction and estimates using its maximum', async () => {
    const home = createTestDir();
    try {
      const folder = join(testDir, 'clips');
      mkdirSync(folder);
      copyFileSync(join(getProjectRoot(), 'test', 'BigBuckBunny480p30s.mp4'), join(folder, 'clip.mp4'));
      const result = await runCli([
        'process-drive', testDir, '--whisper', 'skip', '--analyzer', 'api', '--skip-faces', '--frames-mode', 'rate',
        '--frames-interval-seconds', '12', '--frames-min', '1', '--frames-max', '16', '--json',
      ], { cwd: testDir, env: { HOME: home } });
      const events = parseJsonEvents(result.stdout);
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(findEvent(events, 'started')).toMatchObject({ data: { options: {
        framesMode: 'rate', framesRate: { interval_seconds: 12, min: 1, max: 16 },
      } } });
      expect(events.find((event) => event.step === 'api_cost_notice')).toMatchObject({ data: {
        message: expect.stringContaining('profile maximum of 16 frames'),
        estimate: estimateApiTokens({ transcriptCharacters: 0, frameCount: 16 }),
      } });
      expect(readdirSync(storedFramesDirectory(join(folder, '.ai-video-cataloger'), 3))).toHaveLength(3);
    } finally {
      cleanupTestDir(home);
    }
  }, scaledTimeout(30_000));

  it('defers unpassed --frames to config and lets explicit --frames win', async () => {
    const home = createTestDir();
    const binDir = createFailingClaudeBinary(home);
    const env = { HOME: home, PATH: binDir };
    copyFileSync(join(getProjectRoot(), 'test', 'BigBuckBunny480p30s.mp4'), join(testDir, 'clip.mp4'));
    await runCli(['config', 'set', 'frames', '1', '--json'], { cwd: home, env });
    await runCli(['config', 'set', 'whisper_mode', 'skip', '--json'], { cwd: home, env });

    const configured = await runCli(['process-drive', testDir, '--json'], { cwd: testDir, env });

    expect(configured.exitCode).toBe(0);
    expect(readdirSync(storedFramesDirectory(join(testDir, '.ai-video-cataloger'), 1))).toHaveLength(1);

    const overridden = await runCli(['process-drive', testDir, '--frames', '2', '--json'], { cwd: testDir, env });

    expect(overridden.exitCode).toBe(0);
    expect(readdirSync(storedFramesDirectory(join(testDir, '.ai-video-cataloger'), 2))).toHaveLength(2);
    cleanupTestDir(home);
  }, scaledTimeout(30_000));
});
