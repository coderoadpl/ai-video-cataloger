/**
 * Tests for the `process` command
 * Processes a single video file
 */

import { chmodSync, copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { API_USAGE_CHARGE_NOTICE, estimateApiTokens } from '@core/domain/index.js';
import { framesKey } from '@core/server/index.js';

import { runCli, parseJsonEvents, findEvent, getProjectRoot } from '../helpers/cli-runner.js';
import { createTestDir, cleanupTestDir } from '../setup.js';
import {
  createFailingClaudeBinary,
  createFakeVideoFile,
  createNonVideoFile,
  createSubDir,
} from '../helpers/fixtures.js';

const storedFramesDirectory = (catalogDirectory: string, count: number): string => {
  const fingerprintRoot = join(catalogDirectory, 'artifacts', 'frames');
  const fingerprint = readdirSync(fingerprintRoot)[0];
  if (fingerprint === undefined) throw new Error('Expected a fingerprint artifact directory');
  return join(fingerprintRoot, fingerprint, framesKey(count));
};

describe('process command', () => {
  let testDir: string;

  beforeEach(() => {
    testDir = createTestDir();
  });

  afterEach(() => {
    cleanupTestDir(testDir);
  });

  it('should error on file not found', async () => {
    const nonExistentPath = join(testDir, 'nonexistent.mp4');
    const result = await runCli(['process', nonExistentPath, '--json'], { cwd: testDir });

    expect(result.exitCode).toBeGreaterThan(0);

    const events = parseJsonEvents(result.stdout);
    const errorEvent = findEvent(events, 'error');

    expect(errorEvent).toBeDefined();
    expect(errorEvent?.code).toBe('FILE_NOT_FOUND');
    expect(errorEvent?.data).toEqual({ path: nonExistentPath });
    expect(events[0]?.type).toBe('error');
  });

  it('resolves a relative video path from AVC_WORKING_DIRECTORY', async () => {
    createFakeVideoFile(testDir, 'relative.mp4');

    const result = await runCli(['process', 'relative.mp4', '--json'], {
      cwd: testDir,
      env: { PATH: '/nonexistent' },
    });
    const events = parseJsonEvents(result.stdout);

    expect(findEvent(events, 'started')).toMatchObject({
      data: { videoPath: join(testDir, 'relative.mp4') },
    });
    expect(findEvent(events, 'error')?.code).not.toBe('FILE_NOT_FOUND');
  });

  it('should error on non-video file', async () => {
    const textFile = createNonVideoFile(testDir, 'test.txt');

    const result = await runCli(['process', textFile, '--json'], { cwd: testDir });

    expect(result.exitCode).toBeGreaterThan(0);

    const events = parseJsonEvents(result.stdout);
    const errorEvent = findEvent(events, 'error');

    expect(errorEvent).toBeDefined();
    expect(errorEvent?.code).toBe('INVALID_FILE_TYPE');
    expect(errorEvent?.data).toEqual({
      path: textFile,
      extension: '.txt',
      supportedExtensions: ['.mp4', '.mov', '.avi', '.mkv', '.webm'],
    });
    expect(events[0]?.type).toBe('error');
  });

  it('should error when path is a directory', async () => {
    const subDir = createSubDir(testDir, 'subdir.mp4');

    const result = await runCli(['process', subDir, '--json'], { cwd: testDir });

    expect(result.exitCode).toBeGreaterThan(0);

    const events = parseJsonEvents(result.stdout);
    const errorEvent = findEvent(events, 'error');

    expect(errorEvent).toBeDefined();
    expect(errorEvent?.code).toBe('NOT_A_FILE');
    expect(errorEvent?.data).toEqual({ path: subDir });
    expect(events[0]?.type).toBe('error');
  });

  it('should error when prerequisites fail (no claude)', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '--json'], {
      cwd: testDir,
      env: { PATH: '/nonexistent' },
    });

    expect(result.exitCode).toBeGreaterThan(0);

    const events = parseJsonEvents(result.stdout);
    const errorEvent = findEvent(events, 'error');

    expect(errorEvent?.code).toBe('PREREQUISITES_FAILED');
  });

  it('should error on missing API key when using whisper api mode', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '--whisper', 'api', '--json'], {
      cwd: testDir,
      env: { OPENAI_API_KEY: '' },
    });

    expect(result.exitCode).toBeGreaterThan(0);

    const events = parseJsonEvents(result.stdout);
    const errorEvent = findEvent(events, 'error');

    expect(errorEvent).toBeDefined();
    expect(errorEvent?.code).toBe('MISSING_API_KEY');
    expect(errorEvent?.message).toContain('OPENAI_API_KEY');
  });

  it('should have proper JSON output structure', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '--json'], { cwd: testDir });

    // Will fail at some point, but should have proper JSON structure
    const events = parseJsonEvents(result.stdout);
    const startedEvent = findEvent(events, 'started');

    expect(startedEvent).toBeDefined();
    expect(startedEvent?.command).toBe('process_single');

    const startData = startedEvent?.data as Record<string, unknown>;
    expect(startData).toHaveProperty('videoPath');
    expect(startData.options).toEqual({
      frames: 3,
      skipRename: false,
      timeout: 120,
      whisper: 'local',
      whisperModel: 'base',
      whisperLanguage: 'auto',
    });
  });

  it('rejects an invalid whisper mode during option parsing with exit 1', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '-w', 'bogus', '--json'], { cwd: testDir });

    expect(result.exitCode).toBe(1);
    expect(parseJsonEvents(result.stdout)).toEqual([]);
    expect(result.stderr).toContain('Invalid whisper mode: bogus');
  });

  it('rejects an unknown analyzer provider id and names the accepted ones', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '--provider', 'bogus', '--json'], { cwd: testDir });

    expect(result.exitCode).toBe(1);
    expect(parseJsonEvents(result.stdout)).toEqual([]);
    expect(result.stderr).toContain('Invalid analyzer provider: bogus');
    expect(result.stderr).toContain('claude-code, codex, cursor-agent');
  });

  it('rejects an unknown analyzer backend and names the accepted ones', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '--analyzer', 'codex', '--json'], { cwd: testDir });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Invalid analyzer backend: codex');
    expect(result.stderr).toContain('claude, local, api');
  });

  it('refuses a run that sets both --analyzer and --provider', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(
      ['process', videoPath, '--analyzer', 'local', '--provider', 'codex', '--json'],
      { cwd: testDir },
    );
    const errorEvent = findEvent(parseJsonEvents(result.stdout), 'error');

    expect(result.exitCode).toBeGreaterThan(0);
    expect(errorEvent?.code).toBe('VALIDATION');
    expect(errorEvent?.message).toContain('--analyzer or --provider');
  });

  it('accepts a harness provider id by flag', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '--provider', 'codex', '--json'], {
      cwd: testDir,
      env: { PATH: '/nonexistent' },
    });
    const events = parseJsonEvents(result.stdout);

    expect(findEvent(events, 'started')?.command).toBe('process_single');
    expect(findEvent(events, 'error')?.code).not.toBe('VALIDATION');
  });

  it('accepts a legacy --frames value outside the stored-config range', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '--frames', '12', '--timeout', '30', '--json'], {
      cwd: testDir,
      env: { PATH: '/nonexistent' },
    });
    const started = findEvent(parseJsonEvents(result.stdout), 'started');

    expect(started).toMatchObject({ data: { options: { frames: 12, timeout: 30 } } });
    expect(findEvent(parseJsonEvents(result.stdout), 'error')?.code).not.toBe('VALIDATION');
  });

  it.each([
    { name: 'fixed mode', flags: ['--frames-mode', 'fixed'], options: { frames: 3, framesMode: 'fixed' } },
    { name: 'fixed mode with legacy count', flags: ['--frames-mode', 'fixed', '-f', '2'], options: { frames: 2, framesMode: 'fixed' } },
    { name: 'rate with inherited profile', flags: ['--frames-mode', 'rate'], options: { frames: 3, framesMode: 'rate' } },
    {
      name: 'rate with full profile at the bounds',
      flags: ['--frames-mode', 'rate', '--frames-interval-seconds', '3600', '--frames-min', '24', '--frames-max', '24'],
      options: { frames: 3, framesMode: 'rate', framesRate: { interval_seconds: 3600, min: 24, max: 24 } },
    },
  ])('accepts $name without adding unpassed options to started', async ({ flags, options }) => {
    const videoPath = createFakeVideoFile(testDir, 'clip.mp4');
    const result = await runCli(['process', videoPath, ...flags, '--json'], { cwd: testDir, env: { PATH: '/nonexistent' } });
    const events = parseJsonEvents(result.stdout);
    expect(findEvent(events, 'started')).toMatchObject({
      data: { options: { skipRename: false, timeout: 120, whisper: 'local', whisperModel: 'base', whisperLanguage: 'auto', ...options } },
    });
    if (!('framesRate' in options)) expect(findEvent(events, 'started')).not.toHaveProperty('data.options.framesRate');
    expect(findEvent(events, 'error')?.code).not.toBe('VALIDATION');
  });

  it.each([
    { name: 'unknown mode', flags: ['--frames-mode', 'auto'] },
    { name: 'incomplete profile', flags: ['--frames-mode', 'rate', '--frames-min', '1'] },
    { name: 'profile with no explicit mode', flags: ['--frames-interval-seconds', '30', '--frames-min', '1', '--frames-max', '2'] },
    { name: 'profile in fixed mode', flags: ['--frames-mode', 'fixed', '--frames-interval-seconds', '30', '--frames-min', '1', '--frames-max', '2'] },
    { name: 'conflicting legacy count', flags: ['--frames-mode', 'rate', '--frames', '2'] },
    ...[
      ['1.5', '1', '2'], ['1e2', '1', '2'], ['10s', '1', '2'], ['0', '1', '2'],
      ['3601', '1', '2'], ['30\n', '1', '2'], ['30', '-1', '2'], ['30', '3', '2'], ['30', '1', '25'],
    ].map(([interval, min, max]) => ({
      name: `invalid profile ${interval}/${min}/${max}`,
      flags: ['--frames-mode', 'rate', `--frames-interval-seconds=${interval}`, `--frames-min=${min}`, `--frames-max=${max}`],
    })),
  ])('rejects $name with exit 2 before started', async ({ flags }) => {
    const videoPath = createFakeVideoFile(testDir, 'clip.mp4');
    const result = await runCli(['process', videoPath, ...flags, '--json'], { cwd: testDir, env: { PATH: '/nonexistent' } });
    expect(result.exitCode).toBe(2);
    expect(parseJsonEvents(result.stdout)).toEqual([expect.objectContaining({ type: 'error', code: 'VALIDATION' })]);
  });

  it('does not emit a cost notice for an API provider stored only at home', async () => {
    const home = createTestDir();
    try {
      const env = { HOME: home, PATH: '/nonexistent' };
      const provider = JSON.stringify({
        family: 'api', providerId: 'openai', baseUrl: 'https://api.openai.com/v1',
        apiKeyRef: 'openai', model: 'gpt-4.1-mini', maxImageDetail: 'auto',
      });
      const saved = await runCli(['config', 'set', 'analyzer_provider', provider, '--json'], { cwd: home, env });
      expect(saved.exitCode).toBe(0);
      expect(findEvent(parseJsonEvents(saved.stdout), 'completed')).toMatchObject({ data: { scope: 'home' } });

      const videoPath = createFakeVideoFile(testDir, 'clip.mp4');
      for (const flags of [[], ['--frames-mode', 'rate']]) {
        const result = await runCli(['process', videoPath, '--whisper', 'skip', '--json', ...flags], { cwd: testDir, env });
        const events = parseJsonEvents(result.stdout);
        expect(findEvent(events, 'started')?.command).toBe('process_single');
        expect(events.filter((event) => event.step === 'api_cost_notice')).toEqual([]);
      }
    } finally {
      cleanupTestDir(home);
    }
  });

  it('uses the clip folder rate maximum in the cost notice and honors a legacy count override', async () => {
    const home = createTestDir();
    try {
      const folder = createSubDir(testDir, 'clips');
      const binDir = createFailingClaudeBinary(home);
      const env = { HOME: home, PATH: binDir };
      const videoPath = join(folder, 'clip.mp4');
      copyFileSync(join(getProjectRoot(), 'test', 'BigBuckBunny480p30s.mp4'), videoPath);
      const profile = { interval_seconds: 3600, min: 1, max: 17 };
      for (const [key, value] of [['frames_mode', 'rate'], ['frames_rate', JSON.stringify(profile)]]) {
        expect((await runCli(['config', 'set', String(key), String(value), '--json'], { cwd: folder, env })).exitCode).toBe(0);
      }
      const args = ['process', videoPath, '--whisper', 'skip', '--json'];
      const run = (flags: string[]) => runCli([...args, ...flags], { cwd: testDir, env });
      const inherited = await run(['--analyzer', 'api']);
      const events = parseJsonEvents(inherited.stdout);
      expect(findEvent(events, 'started')).not.toHaveProperty('data.options.framesMode');
      expect(findEvent(events, 'started')).not.toHaveProperty('data.options.framesRate');
      expect(events.find((event) => event.step === 'api_cost_notice')).toMatchObject({ data: {
        message: expect.stringContaining('profile maximum of 17 frames'),
        estimate: estimateApiTokens({ transcriptCharacters: 0, frameCount: 17 }),
      } });
      const fixed = await run(['-f', '2', '--analyzer', 'api']);
      expect(parseJsonEvents(fixed.stdout).find((event) => event.step === 'api_cost_notice')).toMatchObject({ data: {
        message: API_USAGE_CHARGE_NOTICE,
        estimate: estimateApiTokens({ transcriptCharacters: 0, frameCount: 2 }),
      } });

      const catalogDirectory = join(folder, '.ai-video-cataloger');
      const inheritedExtraction = await run([]);
      expect(inheritedExtraction.exitCode).toBeGreaterThan(0);
      expect(readdirSync(storedFramesDirectory(catalogDirectory, 1))).toHaveLength(1);
      const fixedExtraction = await run(['-f', '2']);
      expect(fixedExtraction.exitCode).toBeGreaterThan(0);
      expect(readdirSync(storedFramesDirectory(catalogDirectory, 2))).toHaveLength(2);
    } finally {
      cleanupTestDir(home);
    }
  });

  it('rejects a --timeout outside the config schema range as a CLI usage error', async () => {
    const videoPath = createFakeVideoFile(testDir, 'test.mp4');

    const result = await runCli(['process', videoPath, '--timeout', '20', '--json'], {
      cwd: testDir,
      env: { PATH: '/nonexistent' },
    });

    expect(result.exitCode).toBeGreaterThan(0);
    expect(parseJsonEvents(result.stdout)).toEqual([]);
    expect(result.stderr).toContain('Expected an integer in the range 30..600');
  });

  it('defers unpassed --frames to config and lets explicit --frames win', async () => {
    const home = createTestDir();
    const videoPath = join(testDir, 'clip.mp4');
    const binDir = createFailingClaudeBinary(home);
    const env = { HOME: home, PATH: binDir };
    copyFileSync(join(getProjectRoot(), 'test', 'BigBuckBunny480p30s.mp4'), videoPath);
    await runCli(['config', 'set', 'frames', '1', '--json'], { cwd: home, env });
    await runCli(['config', 'set', 'whisper_mode', 'skip', '--json'], { cwd: home, env });

    const configured = await runCli(['process', videoPath, '--json'], { cwd: testDir, env });

    expect(configured.exitCode).toBeGreaterThan(0);
    expect(readdirSync(storedFramesDirectory(join(testDir, '.ai-video-cataloger'), 1))).toHaveLength(1);

    const overridden = await runCli(['process', videoPath, '--frames', '2', '--json'], { cwd: testDir, env });

    expect(overridden.exitCode).toBeGreaterThan(0);
    expect(readdirSync(storedFramesDirectory(join(testDir, '.ai-video-cataloger'), 2))).toHaveLength(2);
    cleanupTestDir(home);
  });

  it('defers unpassed --whisper-language to config and lets explicit --whisper-language win', async () => {
    const home = createTestDir();
    const binDir = createFailingClaudeBinary(home);
    const whisperPath = join(binDir, 'whisper-test');
    const languageLog = join(home, 'whisper-language.log');
    const modelDirectory = join(home, '.ai-video-cataloger', 'models', 'whisper');
    mkdirSync(modelDirectory, { recursive: true });
    writeFileSync(join(modelDirectory, 'ggml-base.bin'), 'model');
    writeFileSync(whisperPath, `#!/bin/sh
if [ "$1" = "--help" ]; then
  printf "whisper.cpp 1.9.1\\n"
  exit 0
fi
language=""
prefix=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -l) language="$2"; shift 2 ;;
    -of) prefix="$2"; shift 2 ;;
    *) shift ;;
  esac
done
printf "%s" "$language" > "$HOME/whisper-language.log"
mkdir -p "$(dirname "$prefix")"
printf "transcript" > "\${prefix}.txt"
`);
    chmodSync(whisperPath, 0o755);
    const env = { HOME: home, PATH: `${binDir}:${process.env.PATH ?? ''}` };
    const configDirectory = join(home, '.ai-video-cataloger');
    mkdirSync(configDirectory, { recursive: true });
    writeFileSync(join(configDirectory, 'config.json'), JSON.stringify({
      whisper_binary_path: whisperPath,
      whisper_language: 'en',
      frames: '1',
    }));
    const configuredVideo = join(testDir, 'configured.mp4');
    const overriddenVideo = join(testDir, 'overridden.mp4');
    copyFileSync(join(getProjectRoot(), 'test', 'BigBuckBunny480p30s.mp4'), configuredVideo);
    copyFileSync(join(getProjectRoot(), 'test', 'BigBuckBunny480p30s.mp4'), overriddenVideo);
    writeFileSync(overriddenVideo, Buffer.from([0]), { flag: 'a' });

    await runCli(['process', configuredVideo, '--json'], { cwd: testDir, env });
    expect(readFileSync(languageLog, 'utf8')).toBe('en');

    await runCli(['process', overriddenVideo, '--whisper-language', 'pl', '--json'], { cwd: testDir, env });
    expect(readFileSync(languageLog, 'utf8')).toBe('pl');
    cleanupTestDir(home);
  });
});
