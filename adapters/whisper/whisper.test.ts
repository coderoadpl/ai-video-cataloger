import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ReadStream } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

import { FILE_ARTIFACTS, appError, ok, type AppError, type FileArtifact, type Result, type WhisperModelName } from '@core/domain/index.js';
import type { WhisperRuntimePort, WhisperRuntimeStatus } from '@core/server/index.js';

import {
  HuggingFaceWhisperModelDownloader,
  WhisperTranscriberAdapter,
  directModelPath,
  legacyModelPath,
  openAiWhisperClientOptions,
  primaryModelPath,
  resolveWhisperBinary,
  whisperModelDownloadUrl,
  type CommandRunner,
  type WhisperApiClient,
} from './index.js';

const tempRoots: string[] = [];

const requiredArg = (args: readonly string[], index: number): string => {
  const value = args[index];
  if (value === undefined) throw new Error(`Missing argument at index ${String(index)}`);
  return value;
};

const writeWhisperOutput = async (args: readonly string[], content: string): Promise<void> => {
  const outputPrefix = requiredArg(args, args.indexOf('-of') + 1);
  await mkdir(path.dirname(outputPrefix), { recursive: true });
  await writeFile(`${outputPrefix}.txt`, content, 'utf8');
};

const writeWhisperJsonOutput = async (args: readonly string[], content: unknown): Promise<void> => {
  const outputPrefix = requiredArg(args, args.indexOf('-of') + 1);
  await mkdir(path.dirname(outputPrefix), { recursive: true });
  await writeFile(`${outputPrefix}.json`, JSON.stringify(content), 'utf8');
};

const writeOpenAiWhisperOutput = async (args: readonly string[], content: string): Promise<void> => {
  const audioPath = requiredArg(args, 0);
  const outputDirectory = requiredArg(args, args.indexOf('--output_dir') + 1);
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(path.join(outputDirectory, `${path.basename(audioPath, path.extname(audioPath))}.txt`), content, 'utf8');
};

describe('WhisperTranscriberAdapter', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('prefers bundled whisper before probing system whisper', async () => {
    const runner = new FakeCommandRunner();
    const resolved = await resolveWhisperBinary({ bundledWhisperPath: () => '/home/.ai-video-cataloger/bin/whisper' }, runner);

    expect(resolved).toEqual({
      path: '/home/.ai-video-cataloger/bin/whisper',
      source: 'bundled',
      available: true,
    });
    expect(runner.commands).toEqual([]);
  });

  it('prefers system whisper-cli over the python whisper CLI when bundled whisper is absent', async () => {
    const runner = new FakeCommandRunner({ 'whisper-cli': 'whisper.cpp 1.9.1', whisper: 'whisper 1.2.3' });
    const resolved = await resolveWhisperBinary({ bundledWhisperPath: () => null }, runner);

    expect(resolved).toEqual({ path: 'whisper-cli', source: 'system', available: true });
    expect(runner.commands).toEqual([{ command: 'whisper-cli', args: ['--help'] }]);
  });

  it('falls back to the python whisper CLI when whisper-cli is absent', async () => {
    const runner = new FakeCommandRunner({ whisper: 'whisper 1.2.3' });
    const resolved = await resolveWhisperBinary({ bundledWhisperPath: () => null }, runner);

    expect(resolved).toEqual({ path: 'whisper', source: 'system', available: true });
    expect(runner.commands).toEqual([
      { command: 'whisper-cli', args: ['--help'] },
      { command: 'whisper', args: ['--help'] },
    ]);
  });

  it('constructs the local whisper command and reads the transcript file', async () => {
    const root = await tempRoot();
    const transcriptPath = path.join(root, 'transcripts', 'Clip One.txt');
    const runner = new FakeCommandRunner({ '/bundled/whisper': 'whisper installed' });
    runner.onRun = async (command, args) => {
      if (command === '/bundled/whisper' && args[0] !== '--help') {
        await writeWhisperOutput(args, ' hello transcript \n');
      }
      return ok({ stdout: '', stderr: '' });
    };
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => '/bundled/whisper' },
    });

    const result = await adapter.transcribe({
      audioPath: path.join(root, 'audio', 'Clip One.wav'),
      transcriptPath,
      mode: 'local',
      model: 'base',
      language: 'auto',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'hello transcript', filteredSegments: 0 }));
    const run = runner.commands.find((entry) => entry.command === '/bundled/whisper' && entry.args[0] !== '--help');
    expect(run?.args.slice(0, 9)).toEqual([
      '-m',
      path.join(root, '.ai-video-cataloger', 'models', 'whisper', 'ggml-base.bin'),
      '-f',
      path.join(root, 'audio', 'Clip One.wav'),
      '-l',
      'auto',
      '-otxt',
      '-of',
      expect.stringContaining(`${path.sep}.whisper-`),
    ]);
    expect(run?.args.at(-1)).toBe('--no-prints');
  });

  it('filters whisper.cpp metadata output before persisting the transcript', async () => {
    const root = await tempRoot();
    const transcriptPath = path.join(root, 'transcripts', 'music.txt');
    const transcriptJsonPath = path.join(root, 'transcripts', 'music.json');
    const runner = new FakeCommandRunner({ '/bundled/whisper': 'whisper installed' });
    runner.onRun = async (command, args) => {
      if (command === '/bundled/whisper' && args[0] !== '--help') {
        await writeWhisperOutput(args, 'A person opens the door. Shaya molen treska.');
        await writeWhisperJsonOutput(args, {
          transcription: [
            { offsets: { from: 0, to: 2000 }, text: 'A person opens the door.', no_speech_prob: 0.02, avg_logprob: -0.2 },
            { offsets: { from: 2000, to: 4000 }, text: 'Shaya molen treska.', no_speech_prob: 0.94, avg_logprob: -1.7 },
          ],
        });
      }
      return ok({ stdout: '', stderr: '' });
    };
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => '/bundled/whisper' },
    });

    const result = await adapter.transcribe({
      audioPath: path.join(root, 'music.wav'),
      transcriptPath,
      transcriptJsonPath,
      mode: 'local',
      model: 'base',
      language: 'auto',
    });

    expect(result).toEqual(ok({
      transcriptPath,
      content: 'A person opens the door.',
      filteredSegments: 1,
    }));
    expect(await readFile(transcriptPath, 'utf8')).toBe('A person opens the door.');
    expect(await readFile(transcriptJsonPath, 'utf8')).not.toContain('Shaya molen treska');
  });

  it('transcribes with a direct-layout whisper.cpp model when the GGML-prefixed path is absent', async () => {
    const root = await tempRoot();
    const transcriptPath = path.join(root, 'transcripts', 'Clip One.txt');
    const directPath = directModelPath(root, 'small');
    await mkdir(path.dirname(directPath), { recursive: true });
    await writeFile(directPath, 'model', 'utf8');
    const runner = new FakeCommandRunner({ '/bundled/whisper': 'whisper installed' });
    runner.onRun = async (command, args) => {
      if (command === '/bundled/whisper' && args[0] !== '--help') await writeWhisperOutput(args, 'direct model transcript\n');
      return ok({ stdout: '', stderr: '' });
    };
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => '/bundled/whisper' },
    });

    const result = await adapter.transcribe({
      audioPath: path.join(root, 'audio.wav'),
      transcriptPath,
      mode: 'local',
      model: 'small',
      language: 'auto',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'direct model transcript', filteredSegments: 0 }));
    const run = runner.commands.find((entry) => entry.command === '/bundled/whisper' && entry.args[0] !== '--help');
    expect(run?.args[run.args.indexOf('-m') + 1]).toBe(directPath);
  });

  it('relocates the whisper output when the temp audio name differs from the transcript name', async () => {
    const root = await tempRoot();
    const transcriptPath = path.join(root, 'transcripts', 'Clip One.txt');
    const runner = new FakeCommandRunner({ '/bundled/whisper': 'whisper installed' });
    runner.onRun = async (command, args) => {
      if (command === '/bundled/whisper' && args[0] !== '--help') {
        await writeWhisperOutput(args, 'hashed audio transcript\n');
      }
      return ok({ stdout: '', stderr: '' });
    };
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => '/bundled/whisper' },
    });

    const result = await adapter.transcribe({
      audioPath: path.join(root, 'audio', 'f1abec7d-Clip One.wav'),
      transcriptPath,
      mode: 'local',
      model: 'base',
      language: 'auto',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'hashed audio transcript', filteredSegments: 0 }));
    expect(existsSync(path.join(root, 'transcripts', 'f1abec7d-Clip One.txt'))).toBe(false);
    expect(existsSync(transcriptPath)).toBe(true);
  });

  it('uses the OpenAI Whisper CLI dialect for the system fallback', async () => {
    const root = await tempRoot();
    const audioPath = path.join(root, 'audio', 'f1abec7d-Clip One.wav');
    const transcriptPath = path.join(root, 'transcripts', 'Clip One.txt');
    const runner = new FakeCommandRunner({ whisper: 'usage: whisper [--model MODEL] audio [audio ...]' });
    runner.onRun = async (command, args) => {
      if (command === 'whisper-cli') return { ok: false, error: appError('processing_error', 'whisper-cli not found') };
      if (command === 'whisper' && args[0] !== '--help') {
        await writeOpenAiWhisperOutput(args, ' system transcript \n');
      }
      return ok({ stdout: '', stderr: '' });
    };
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => null },
    });

    const result = await adapter.transcribe({
      audioPath,
      transcriptPath,
      mode: 'local',
      model: 'base',
      language: 'auto',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'system transcript', filteredSegments: 0 }));
    const run = runner.commands.find((entry) => entry.command === 'whisper' && entry.args[0] !== '--help');
    expect(run?.args).toEqual([
      audioPath,
      '--model',
      'base',
      '--output_dir',
      expect.stringContaining(`${path.sep}.whisper-`),
      '--output_format',
      'txt',
    ]);
    expect(existsSync(path.join(root, 'transcripts', 'f1abec7d-Clip One.txt'))).toBe(false);
  });

  it('passes an explicit language to the OpenAI Whisper CLI', async () => {
    const root = await tempRoot();
    const audioPath = path.join(root, 'audio.wav');
    const transcriptPath = path.join(root, 'transcripts', 'audio.txt');
    const runner = new FakeCommandRunner({ whisper: 'usage: whisper [--model MODEL] audio [audio ...]' });
    runner.onRun = async (command, args) => {
      if (command === 'whisper-cli') return { ok: false, error: appError('processing_error', 'whisper-cli not found') };
      if (command === 'whisper' && args[0] !== '--help') await writeOpenAiWhisperOutput(args, 'polish transcript');
      return ok({ stdout: '', stderr: '' });
    };
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => null },
    });

    const result = await adapter.transcribe({
      audioPath,
      transcriptPath,
      mode: 'local',
      model: 'base',
      language: 'pl',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'polish transcript', filteredSegments: 0 }));
    const run = runner.commands.find((entry) => entry.command === 'whisper' && entry.args[0] !== '--help');
    expect(run?.args).toContain('--language');
    expect(run?.args[run.args.indexOf('--language') + 1]).toBe('pl');
  });

  it('passes an explicit language to whisper.cpp', async () => {
    const root = await tempRoot();
    const transcriptPath = path.join(root, 'transcripts', 'audio.txt');
    const runner = new FakeCommandRunner({ '/bundled/whisper': 'whisper installed' });
    runner.onRun = async (command, args) => {
      if (command === '/bundled/whisper' && args[0] !== '--help') await writeWhisperOutput(args, 'polish transcript');
      return ok({ stdout: '', stderr: '' });
    };
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => '/bundled/whisper' },
    });

    const result = await adapter.transcribe({
      audioPath: path.join(root, 'audio.wav'),
      transcriptPath,
      mode: 'local',
      model: 'base',
      language: 'pl',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'polish transcript', filteredSegments: 0 }));
    const run = runner.commands.find((entry) => entry.command === '/bundled/whisper' && entry.args[0] !== '--help');
    expect(run?.args[run.args.indexOf('-l') + 1]).toBe('pl');
  });

  it('does not accept an OpenAI Whisper cache file for a whisper.cpp runtime', async () => {
    const root = await tempRoot();
    const cachedPath = legacyModelPath(root, 'medium');
    await mkdir(path.dirname(cachedPath), { recursive: true });
    await writeFile(cachedPath, 'model', 'utf8');
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      binaryResolver: { bundledWhisperPath: () => '/bundled/whisper' },
    });

    const result = await adapter.dependency({ mode: 'local', model: 'medium' });

    expect(result).toMatchObject({
      ok: true,
      value: { name: 'whisper-medium', available: false, path: primaryModelPath(root, 'medium') },
    });
  });

  it('accepts a system Whisper runtime without a downloaded GGML model', async () => {
    const root = await tempRoot();
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      runtime: runtimeWithSource('system'),
    });

    const result = await adapter.dependency({ mode: 'local', model: 'base' });

    expect(result).toMatchObject({
      ok: true,
      value: { name: 'whisper', available: true, source: 'system', path: 'whisper' },
    });
  });

  it('names the resolved binary and engine for each system whisper implementation', async () => {
    const root = await tempRoot();
    const cliAdapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: new FakeCommandRunner({ 'whisper-cli': 'whisper.cpp 1.9.1', whisper: 'whisper 1.2.3' }),
      binaryResolver: { bundledWhisperPath: () => null },
    });
    const pythonAdapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: new FakeCommandRunner({ whisper: 'whisper 1.2.3' }),
      binaryResolver: { bundledWhisperPath: () => null },
    });

    const cli = await cliAdapter.dependency();
    const python = await pythonAdapter.dependency();

    expect(cli).toMatchObject({
      ok: true,
      value: { available: true, source: 'system', path: 'whisper-cli', engine: 'whisper-cli' },
    });
    expect(python).toMatchObject({
      ok: true,
      value: { available: true, source: 'system', path: 'whisper', engine: 'openai-whisper' },
    });
  });

  it('passes the runtime engine through to the dependency status', async () => {
    const root = await tempRoot();
    const runtime = runtimeWithSource('system');
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      runtime: {
        status: () => Promise.resolve(ok({
          available: true,
          path: '/opt/homebrew/bin/whisper',
          source: 'system',
          version: '1.2.3',
          managedInstalled: false,
          buildToolsAvailable: true,
          missingBuildTools: [],
          engine: 'openai-whisper',
        })),
        install: runtime.install.bind(runtime),
      },
    });

    const result = await adapter.dependency({ mode: 'local', model: 'base' });

    expect(result).toMatchObject({
      ok: true,
      value: { available: true, path: '/opt/homebrew/bin/whisper', engine: 'openai-whisper' },
    });
  });

  it('requires a downloaded GGML model for a managed Whisper runtime', async () => {
    const root = await tempRoot();
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      runtime: runtimeWithSource('managed'),
    });

    const missing = await adapter.dependency({ mode: 'local', model: 'base' });
    await mkdir(path.dirname(primaryModelPath(root, 'base')), { recursive: true });
    await writeFile(primaryModelPath(root, 'base'), 'model', 'utf8');
    const available = await adapter.dependency({ mode: 'local', model: 'base' });

    expect(missing).toMatchObject({
      ok: true,
      value: { name: 'whisper-base', available: false, path: primaryModelPath(root, 'base') },
    });
    expect(available).toMatchObject({
      ok: true,
      value: { name: 'whisper', available: true, source: 'managed', path: '/managed/whisper' },
    });
  });

  it('retries a failed whisper.cpp run once with --no-gpu', async () => {
    const root = await tempRoot();
    const transcriptPath = path.join(root, 'transcripts', 'Clip One.txt');
    const runner = new FakeCommandRunner({ '/bundled/whisper': 'whisper installed' });
    runner.onRun = async (command, args) => {
      if (command !== '/bundled/whisper' || args[0] === '--help') return ok({ stdout: '', stderr: '' });
      if (!args.includes('--no-gpu')) {
        return { ok: false, error: appError('processing_error', 'ggml_metal_buffer_init: failed to allocate buffer') };
      }
      await writeWhisperOutput(args, 'cpu transcript\n');
      return ok({ stdout: '', stderr: '' });
    };
    const adapter = new WhisperTranscriberAdapter({
      homeDirectory: root,
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => '/bundled/whisper' },
    });

    const result = await adapter.transcribe({
      audioPath: path.join(root, 'audio', 'Clip One.wav'),
      transcriptPath,
      mode: 'local',
      model: 'base',
      language: 'auto',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'cpu transcript', filteredSegments: 0 }));
    const whisperRuns = runner.commands.filter((entry) => entry.command === '/bundled/whisper' && entry.args[0] !== '--help');
    expect(whisperRuns).toHaveLength(2);
    expect(whisperRuns[1]?.args).toContain('--no-gpu');
  });

  it('passes cancellation to the local whisper process', async () => {
    const root = await tempRoot();
    const runner = new FakeCommandRunner({ '/bundled/whisper': 'whisper installed' });
    const controller = new AbortController();
    runner.onRun = () => Promise.resolve({
      ok: false,
      error: appError('processing_error', 'cancelled'),
    });
    const adapter = new WhisperTranscriberAdapter({
      commandRunner: runner,
      binaryResolver: { bundledWhisperPath: () => '/bundled/whisper' },
    });

    await adapter.transcribe({
      audioPath: path.join(root, 'audio.wav'),
      transcriptPath: path.join(root, 'transcript.txt'),
      mode: 'local',
      model: 'base',
      language: 'auto',
      signal: controller.signal,
    });

    expect(runner.signals.at(-1)).toBe(controller.signal);
  });

  it('uses OpenAI whisper-1 and writes trimmed API transcripts', async () => {
    const root = await tempRoot();
    const audioPath = path.join(root, 'audio.wav');
    const transcriptPath = path.join(root, 'transcripts', 'audio.txt');
    await writeFile(audioPath, 'audio', 'utf8');
    const apiClient = new FakeWhisperApiClient(' api transcript \n');
    const adapter = new WhisperTranscriberAdapter({ apiKey: 'key', apiClient });

    const result = await adapter.transcribe({ audioPath, transcriptPath, mode: 'api', model: 'small', language: 'auto' });

    expect(result).toEqual(ok({ transcriptPath, content: 'api transcript', filteredSegments: 0 }));
    expect(await readFile(transcriptPath, 'utf8')).toBe('api transcript');
    expect(apiClient.calls).toHaveLength(1);
    expect(apiClient.calls[0]?.model).toBe('whisper-1');
    expect(apiClient.calls[0]?.file).toBeInstanceOf(ReadStream);
    expect(apiClient.calls[0]).not.toHaveProperty('language');
  });

  it('filters API output before persisting the transcript', async () => {
    const root = await tempRoot();
    const audioPath = path.join(root, 'audio.wav');
    const transcriptPath = path.join(root, 'transcripts', 'audio.txt');
    const transcriptJsonPath = path.join(root, 'transcripts', 'audio.json');
    await writeFile(audioPath, 'audio', 'utf8');
    const apiClient = new FakeWhisperApiClient('Wracamy już do domu. Mamo, mamo, predko!', [
      { start: 0, end: 2, text: 'Wracamy już do domu.' },
      { start: 2, end: 4, text: 'Mamo, mamo, predko!' },
    ]);
    const adapter = new WhisperTranscriberAdapter({ apiKey: 'key', apiClient });

    const result = await adapter.transcribe({
      audioPath,
      transcriptPath,
      transcriptJsonPath,
      mode: 'api',
      model: 'small',
      language: 'pl',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'Wracamy już do domu.', filteredSegments: 1 }));
    expect(await readFile(transcriptPath, 'utf8')).toBe('Wracamy już do domu.');
    expect(await readFile(transcriptJsonPath, 'utf8')).not.toContain('Mamo');
  });

  it('passes an explicit language to the OpenAI Whisper API', async () => {
    const root = await tempRoot();
    const audioPath = path.join(root, 'audio.wav');
    const transcriptPath = path.join(root, 'transcripts', 'audio.txt');
    await writeFile(audioPath, 'audio', 'utf8');
    const apiClient = new FakeWhisperApiClient('polish transcript');
    const adapter = new WhisperTranscriberAdapter({ apiKey: 'key', apiClient });

    const result = await adapter.transcribe({
      audioPath,
      transcriptPath,
      mode: 'api',
      model: 'small',
      language: 'pl',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'polish transcript', filteredSegments: 0 }));
    expect(apiClient.calls[0]?.language).toBe('pl');
  });

  it('uses custom Whisper API model and base URL credential host', async () => {
    const root = await tempRoot();
    const audioPath = path.join(root, 'audio.wav');
    const transcriptPath = path.join(root, 'transcripts', 'audio.txt');
    await writeFile(audioPath, 'audio', 'utf8');
    const apiClient = new FakeWhisperApiClient('custom transcript');
    const credentialLookups: string[] = [];
    const credentials = {
      get: (providerId: string) => {
        credentialLookups.push(providerId);
        return Promise.resolve(ok(providerId === 'transcribe.example.com' ? 'stored-key' : null));
      },
      set: () => Promise.resolve(ok(undefined)),
    };
    const adapter = new WhisperTranscriberAdapter({ apiKey: '', apiClient, credentials });

    const result = await adapter.transcribe({
      audioPath,
      transcriptPath,
      mode: 'api',
      model: 'base',
      language: 'auto',
      apiBaseUrl: 'https://transcribe.example.com/v1',
      apiModel: 'whisper-large-v3',
    });

    expect(result).toEqual(ok({ transcriptPath, content: 'custom transcript', filteredSegments: 0 }));
    expect(credentialLookups).toEqual(['transcribe.example.com']);
    expect(apiClient.calls[0]?.model).toBe('whisper-large-v3');
  });

  it('constructs OpenAI Whisper client options with optional baseURL', () => {
    expect(openAiWhisperClientOptions('key', 'https://api.openai.com/v1')).toEqual({ apiKey: 'key' });
    expect(openAiWhisperClientOptions('key', 'https://transcribe.example.com/v1')).toEqual({
      apiKey: 'key',
      baseURL: 'https://transcribe.example.com/v1',
    });
  });

  it('uses the stored OpenAI credential when the environment key is absent', async () => {
    const root = await tempRoot();
    const audioPath = path.join(root, 'audio.wav');
    const transcriptPath = path.join(root, 'transcripts', 'audio.txt');
    await writeFile(audioPath, 'audio', 'utf8');
    const apiClient = new FakeWhisperApiClient('stored credential transcript');
    const credentials = {
      get: (providerId: string) => Promise.resolve(ok(providerId === 'openai' ? 'stored-key' : null)),
      set: () => Promise.resolve(ok(undefined)),
    };
    const adapter = new WhisperTranscriberAdapter({ apiKey: '', apiClient, credentials });

    const dependency = await adapter.dependency({ mode: 'api', model: 'base' });
    const result = await adapter.transcribe({ audioPath, transcriptPath, mode: 'api', model: 'base', language: 'auto' });

    expect(dependency).toMatchObject({ ok: true, value: { available: true } });
    expect(result).toEqual(ok({ transcriptPath, content: 'stored credential transcript', filteredSegments: 0 }));
  });

  it('maps OpenAI API status errors to the app taxonomy', async () => {
    const root = await tempRoot();
    const audioPath = path.join(root, 'audio.wav');
    await writeFile(audioPath, 'audio', 'utf8');

    await expect(apiFailureStatus(audioPath, 401)).resolves.toMatchObject({ ok: false, error: { code: 'missing_api_key' } });
    await expect(apiFailureStatus(audioPath, 429)).resolves.toMatchObject({ ok: false, error: { code: 'processing_error' } });
    await expect(apiFailureStatus(audioPath, 413)).resolves.toMatchObject({ ok: false, error: { code: 'processing_error' } });
  });

  it('implements skip mode without touching command or API dependencies', async () => {
    const runner = new FakeCommandRunner();
    const apiClient = new FakeWhisperApiClient('unused');
    const adapter = new WhisperTranscriberAdapter({ commandRunner: runner, apiClient });

    const result = await adapter.transcribe({
      audioPath: '/tmp/audio.wav',
      transcriptPath: '/tmp/transcript.txt',
      mode: 'skip',
      model: 'tiny',
      language: 'auto',
    });

    expect(result).toEqual(ok({ transcriptPath: '/tmp/transcript.txt', content: '', filteredSegments: 0 }));
    expect(runner.commands).toEqual([]);
    expect(apiClient.calls).toEqual([]);
  });
});

describe('HuggingFaceWhisperModelDownloader', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
    tempRoots.length = 0;
  });

  it('constructs Hugging Face GGML model URLs and local parity paths', async () => {
    const home = await tempRoot();
    const downloader = new HuggingFaceWhisperModelDownloader({ homeDirectory: home });

    expect(whisperModelDownloadUrl('large-v3')).toBe('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin');
    expect(whisperModelDownloadUrl('large-v3-turbo')).toBe(
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin',
    );
    expect(downloader.whisperModelPath('base')).toBe(path.join(home, '.ai-video-cataloger', 'models', 'whisper', 'ggml-base.bin'));
    expect(downloader.whisperModelPath('large-v3-turbo')).toBe(
      path.join(home, '.ai-video-cataloger', 'models', 'whisper', 'ggml-large-v3-turbo.bin'),
    );
  });

  it('downloads through a temp file, verifies sha256, then renames to the final model path', async () => {
    const home = await tempRoot();
    const body = Buffer.from('model-data');
    const checksum = createHash('sha256').update(body).digest('hex');
    const fake = await startFakeModelServer(body, checksum);
    const progress: Array<{ downloadedBytes: number; percentage: number | null }> = [];
    let now = 0;
    const downloader = new HuggingFaceWhisperModelDownloader({
      homeDirectory: home,
      urlForModel: (model) => `${fake.origin}/ggml-${model}.bin`,
      fetchImpl: fake.fetchImpl,
      nowMs: () => {
        now += 500;
        return now;
      },
      onProgress: (event) => progress.push({ downloadedBytes: event.downloadedBytes, percentage: event.percentage }),
    });

    try {
      const result = await downloader.downloadWhisperModel('base', { force: false });

      expect(result).toEqual(ok({
        model: 'base',
        path: primaryModelPath(home, 'base'),
        downloaded: true,
        skipped: false,
        sizeBytes: body.length,
      }));
      expect(await readFile(primaryModelPath(home, 'base'), 'utf8')).toBe('model-data');
      expect(existsSync(`${primaryModelPath(home, 'base')}.tmp`)).toBe(false);
      expect(fake.requests).toEqual([
        { method: 'HEAD', url: '/ggml-base.bin' },
        { method: 'GET', url: '/ggml-base.bin' },
      ]);
      expect(progress.at(-1)).toEqual({ downloadedBytes: body.length, percentage: 100 });
    } finally {
      await fake.close();
    }
  });

  it('deletes the temp file and keeps the final path absent on checksum mismatch', async () => {
    const home = await tempRoot();
    const fake = await startFakeModelServer(Buffer.from('model-data'), '0'.repeat(64));
    const downloader = new HuggingFaceWhisperModelDownloader({
      homeDirectory: home,
      urlForModel: (model) => `${fake.origin}/ggml-${model}.bin`,
      fetchImpl: fake.fetchImpl,
    });

    try {
      const result = await downloader.downloadWhisperModel('small', { force: false });

      expect(result).toMatchObject({ ok: false, error: { code: 'download_error' } });
      expect(existsSync(primaryModelPath(home, 'small'))).toBe(false);
      expect(existsSync(`${primaryModelPath(home, 'small')}.tmp`)).toBe(false);
    } finally {
      await fake.close();
    }
  });

  it('skips existing downloads unless force is requested', async () => {
    const home = await tempRoot();
    await mkdir(path.dirname(primaryModelPath(home, 'tiny')), { recursive: true });
    await writeFile(primaryModelPath(home, 'tiny'), 'existing', 'utf8');
    const fake = await startFakeModelServer(Buffer.from('new'), createHash('sha256').update('new').digest('hex'));
    const downloader = new HuggingFaceWhisperModelDownloader({
      homeDirectory: home,
      urlForModel: (model) => `${fake.origin}/ggml-${model}.bin`,
      fetchImpl: fake.fetchImpl,
    });

    try {
      const skipped = await downloader.downloadWhisperModel('tiny', { force: false });
      const forced = await downloader.downloadWhisperModel('tiny', { force: true });

      expect(skipped).toEqual(ok({ model: 'tiny', path: primaryModelPath(home, 'tiny'), downloaded: false, skipped: true }));
      expect(forced).toMatchObject({ ok: true, value: { downloaded: true, skipped: false, sizeBytes: 3 } });
      expect(await readFile(primaryModelPath(home, 'tiny'), 'utf8')).toBe('new');
    } finally {
      await fake.close();
    }
  });

  it('downloads a face artifact through a temp file and verifies its pinned sha256', async () => {
    const home = await tempRoot();
    const body = Buffer.from('yunet-onnx-bytes');
    const checksum = createHash('sha256').update(body).digest('hex');
    const fake = await startFakeModelServer(body, checksum);
    const downloader = new HuggingFaceWhisperModelDownloader({ homeDirectory: home, fetchImpl: fake.fetchImpl });
    const artifact: FileArtifact = {
      id: 'face-detector/yunet-2023mar',
      filename: 'face_detection_yunet_2023mar.onnx',
      bytes: body.length,
      sha256: checksum,
      url: 'https://models.test/yunet.onnx',
      license: 'MIT',
    };

    try {
      const result = await downloader.downloadFileArtifact(artifact, { force: false });
      expect(result).toMatchObject({ ok: true, value: { downloaded: true, skipped: false } });
      expect(existsSync(downloader.fileArtifactPath(artifact))).toBe(true);
    } finally {
      await fake.close();
    }
  });

  it('rejects a face artifact whose bytes do not match the pinned sha256', async () => {
    const home = await tempRoot();
    const fake = await startFakeModelServer(Buffer.from('tampered-bytes'), '0'.repeat(64));
    const downloader = new HuggingFaceWhisperModelDownloader({ homeDirectory: home, fetchImpl: fake.fetchImpl });
    const artifact: FileArtifact = {
      id: 'face-embedder/sface-2021dec',
      filename: 'face_recognition_sface_2021dec.onnx',
      bytes: null,
      sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
      url: 'https://models.test/sface.onnx',
      license: 'Apache-2.0',
    };

    try {
      const result = await downloader.downloadFileArtifact(artifact, { force: false });
      expect(result).toMatchObject({ ok: false, error: { code: 'download_error' } });
      expect(existsSync(downloader.fileArtifactPath(artifact))).toBe(false);
      expect(existsSync(`${downloader.fileArtifactPath(artifact)}.tmp`)).toBe(false);
    } finally {
      await fake.close();
    }
  });

  it('deletes an artifact, forgets its cached checksum and accepts a file that is already gone', async () => {
    const home = await tempRoot();
    const body = Buffer.from('dfine-onnx-bytes');
    const checksum = createHash('sha256').update(body).digest('hex');
    const downloader = new HuggingFaceWhisperModelDownloader({ homeDirectory: home });
    const artifact: FileArtifact = { ...FILE_ARTIFACTS['pet-detector/dfine-s-coco'], bytes: body.length, sha256: checksum };
    const artifactPath = downloader.fileArtifactPath(artifact);
    await mkdir(path.dirname(artifactPath), { recursive: true });
    await writeFile(artifactPath, body);
    expect(await downloader.fileArtifactStatus(artifact)).toMatchObject({ ok: true, value: { valid: true } });

    expect(await downloader.deleteFileArtifact(artifact)).toEqual({ ok: true, value: { deleted: true } });
    expect(existsSync(artifactPath)).toBe(false);
    expect(await downloader.deleteFileArtifact(artifact)).toEqual({ ok: true, value: { deleted: false } });
  });

  it('points a missing or damaged pet model at the pets installer', async () => {
    const home = await tempRoot();
    const downloader = new HuggingFaceWhisperModelDownloader({ homeDirectory: home });
    const artifact: FileArtifact = { ...FILE_ARTIFACTS['pet-embedder/dinov2-small'], bytes: null };
    const remedy = 'Run: ai-video-cataloger models pets install --force';
    expect(await downloader.fileArtifactStatus(artifact)).toMatchObject({ ok: true, value: { downloaded: false, remedy } });

    await mkdir(path.dirname(downloader.fileArtifactPath(artifact)), { recursive: true });
    await writeFile(downloader.fileArtifactPath(artifact), 'damaged');
    expect(await downloader.fileArtifactStatus(artifact)).toMatchObject({
      ok: true,
      value: { valid: false, reason: 'SHA-256 checksum does not match the pet model manifest.', remedy },
    });
  });

  it('detects primary, direct, and legacy model locations in temp homes', async () => {
    await expect(statusForPath(primaryModelPath, 'base')).resolves.toBe(true);
    await expect(statusForPath(directModelPath, 'small')).resolves.toBe(true);
    await expect(statusForPath(legacyModelPath, 'medium')).resolves.toBe(true);

    const home = await tempRoot();
    const downloader = new HuggingFaceWhisperModelDownloader({ homeDirectory: home });
    await expect(downloader.isWhisperModelDownloaded('large-v3')).resolves.toEqual(ok(false));
  });

  it('deletes only the primary GGML model path', async () => {
    const home = await tempRoot();
    await mkdir(path.dirname(primaryModelPath(home, 'base')), { recursive: true });
    await writeFile(primaryModelPath(home, 'base'), 'model', 'utf8');
    const downloader = new HuggingFaceWhisperModelDownloader({ homeDirectory: home });

    const deleted = await downloader.deleteWhisperModel('base', { force: true });

    expect(deleted).toEqual(ok({ model: 'base', path: primaryModelPath(home, 'base'), deleted: true }));
    expect(existsSync(primaryModelPath(home, 'base'))).toBe(false);
  });
});

const apiFailureStatus = async (audioPath: string, status: number): Promise<Result<{ transcriptPath: string; content: string }, AppError>> => {
  const adapter = new WhisperTranscriberAdapter({
    apiKey: 'key',
    apiClient: {
      createTranscription: () => Promise.reject(new ApiStatusError(status)),
    },
  });
  return adapter.transcribe({
    audioPath,
    transcriptPath: path.join(path.dirname(audioPath), `${status}.txt`),
    mode: 'api',
    model: 'base',
    language: 'auto',
  });
};

const statusForPath = async (
  pathForModel: (homeDirectory: string, model: WhisperModelName) => string,
  model: WhisperModelName,
): Promise<boolean> => {
  const home = await tempRoot();
  await mkdir(path.dirname(pathForModel(home, model)), { recursive: true });
  await writeFile(pathForModel(home, model), 'model', 'utf8');
  const downloader = new HuggingFaceWhisperModelDownloader({ homeDirectory: home });
  const result = await downloader.isWhisperModelDownloaded(model);
  return result.ok ? result.value : false;
};

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'whisper-adapter-'));
  tempRoots.push(root);
  return root;
};

const runtimeWithSource = (source: 'managed' | 'system'): WhisperRuntimePort => {
  const status: WhisperRuntimeStatus = {
    available: true,
    path: source === 'system' ? 'whisper' : '/managed/whisper',
    source,
    version: '1.0.0',
    managedInstalled: source === 'managed',
    buildToolsAvailable: true,
    missingBuildTools: [],
  };
  return {
    status: () => Promise.resolve(ok(status)),
    install: () => Promise.resolve(ok({ path: status.path ?? 'whisper', version: '1.0.0', installed: false })),
  };
};

class FakeCommandRunner implements CommandRunner {
  readonly commands: Array<{ command: string; args: string[] }> = [];
  readonly signals: Array<AbortSignal | undefined> = [];
  onRun: ((command: string, args: readonly string[]) => Promise<Result<{ stdout: string; stderr: string }, AppError>>) | null = null;

  constructor(private readonly stdoutByCommand: Record<string, string> = {}) {}

  async run(
    command: string,
    args: readonly string[],
    options?: { signal?: AbortSignal | undefined },
  ): Promise<Result<{ stdout: string; stderr: string }, AppError>> {
    this.commands.push({ command, args: [...args] });
    this.signals.push(options?.signal);
    if (this.onRun !== null) return this.onRun(command, args);
    const stdout = this.stdoutByCommand[command];
    if (stdout === undefined) return { ok: false, error: appError('processing_error', `Command not found: ${command}`) };
    return ok({ stdout, stderr: '' });
  }
}

class FakeWhisperApiClient implements WhisperApiClient {
  readonly calls: Array<{ file: ReadStream; model: string; language?: string }> = [];

  constructor(
    private readonly text: string,
    private readonly segments?: Array<Record<string, unknown>>,
  ) {}

  createTranscription(input: { file: ReadStream; model: string; language?: string }): Promise<unknown> {
    this.calls.push(input);
    return Promise.resolve({ text: this.text, ...(this.segments === undefined ? {} : { segments: this.segments }) });
  }
}

class ApiStatusError extends Error {
  constructor(readonly status: number) {
    super(`OpenAI status ${status}`);
  }
}

const startFakeModelServer = async (
  body: Buffer,
  checksum: string,
): Promise<{
  origin: string;
  requests: Array<{ method: string; url: string }>;
  fetchImpl: typeof fetch;
  close: () => Promise<void>;
}> => {
  const requests: Array<{ method: string; url: string }> = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const request = new Request(input, init);
    const requestUrl = new URL(request.url);
    requests.push({ method: request.method, url: requestUrl.pathname });
    const headers = {
      'content-length': body.length.toString(),
      'x-linked-etag': checksum,
    };
    const responseBody = request.method === 'HEAD'
      ? null
      : Uint8Array.from(body).buffer;
    return Promise.resolve(new Response(responseBody, { headers }));
  };
  return {
    origin: 'https://models.test',
    requests,
    fetchImpl,
    close: () => Promise.resolve(),
  };
};
