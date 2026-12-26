import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { openFolderDatabase, openReadOnlyDatabase } from '../../adapters/db/sqlite-client.js';
import { checkInstalledRuntime } from '../../scripts/installed-runtime.js';

import type { SampleSource, VideoSample } from './samples.js';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURES_DIR = join(REPO_ROOT, 'test', 'e2e', 'fixtures');
export const CLI_DIST = process.env.E2E_CLI_DIST ?? join(REPO_ROOT, 'dist', 'cli', 'index.js');
export const ELECTRON_MAIN = process.env.E2E_ELECTRON_MAIN ?? join(REPO_ROOT, 'dist-electron', 'main.js');
export const RENDERER_HTML = process.env.E2E_RENDERER_HTML ?? join(REPO_ROOT, 'dist', 'web', 'index.html');

const jsonEventSchema = z.object({
  type: z.enum(['started', 'progress', 'completed', 'error']),
  message: z.string().optional(),
  step: z.string().optional(),
  error: z.string().optional(),
  code: z.string().optional(),
  data: z.unknown().optional(),
});

const statusOutputSchema = z.object({
  videos: z.array(z.object({
    originalName: z.string(),
    newName: z.string().nullable(),
    status: z.string(),
  })),
  summary: z.object({
    total: z.number(),
    completed: z.number(),
    inProgress: z.number(),
    pending: z.number(),
    error: z.number(),
  }),
});

const scanOutputSchema = z.object({
  videos: z.array(z.object({
    filename: z.string(),
    status: z.string(),
    artifacts: z.object({
      framePaths: z.array(z.string()).nullable(),
      transcriptPath: z.string().nullable(),
      summaryPath: z.string().nullable(),
      newFilename: z.string().nullable(),
    }),
  })),
  summary: z.object({
    total: z.number(),
    tracked: z.number(),
    completed: z.number(),
    error: z.number(),
  }),
});

export type JsonEvent = z.output<typeof jsonEventSchema>;
export type StatusOutput = z.output<typeof statusOutputSchema>;
export type ScanOutput = z.output<typeof scanOutputSchema>;

export interface CliResult {
  code: number | null;
  events: JsonEvent[];
  jsonValues: unknown[];
  stdout: string;
  stderr: string;
}

export const E2E_WHISPER_MODELS = ['base'] as const;

export function scratchDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return environment.AVC_SCRATCH_DIR ?? join(homedir(), '.ai-video-cataloger-scratch');
}

export function cachedWhisperModelPath(
  model: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return join(scratchDirectory(environment), 'whisper-models', `ggml-${model}.bin`);
}

export function isolatedHome(workdir: string): string {
  const home = join(workdir, '.avc-home');
  const appDir = join(home, '.ai-video-cataloger');
  mkdirSync(join(appDir, 'models'), { recursive: true });
  stageCachedWhisperModels(appDir);
  return home;
}

function stageCachedWhisperModels(appDir: string): void {
  for (const model of E2E_WHISPER_MODELS) {
    const cached = cachedWhisperModelPath(model);
    if (!existsSync(cached)) continue;
    const whisperDir = join(appDir, 'models', 'whisper');
    mkdirSync(whisperDir, { recursive: true });
    const staged = join(whisperDir, `ggml-${model}.bin`);
    rmSync(staged, { force: true });
    symlinkSync(cached, staged);
  }
}

export function desktopLaunchEnv(
  userDataDir: string,
  overrides: NodeJS.ProcessEnv,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const environment = { ...base, NODE_ENV: 'production', ...overrides, AVC_WINDOW_INACTIVE: '1', AI_VIDEO_CATALOGER_USER_DATA_DIR: userDataDir };
  return z.record(z.string(), z.string()).parse(Object.fromEntries(Object.entries(environment).filter((entry) => entry[1] !== undefined)));
}

export async function expectInactiveWindow(app: ElectronApplication): Promise<void> {
  const runtime = await app.evaluate(() => process.versions.electron);
  const expected = checkInstalledRuntime(REPO_ROOT);
  if (!expected.ok) throw new Error(expected.error.message);
  await test.info().attach('electron-runtime', { body: JSON.stringify({ expected: expected.value, exercised: runtime }), contentType: 'application/json' });
  expect(runtime, 'Electron runtime must match the lockfile; run pnpm install --frozen-lockfile --force').toBe(expected.value);
  const presentation = await app.evaluate(({ BrowserWindow, app: electronApp }) => ({
    focused: BrowserWindow.getAllWindows().some((window) => window.isFocused()),
    dock: process.platform === 'darwin' ? electronApp.dock?.isVisible() === true : false,
  }));
  expect(presentation).toEqual({ focused: false, dock: false });
}

export function cliEnv(workdir: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...base, AVC_HOME_DIRECTORY: isolatedHome(workdir) };
}

export function runCli(
  args: string[],
  cwd: string,
  timeoutMs = 300_000,
  env: NodeJS.ProcessEnv = cliEnv(cwd),
): Promise<CliResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [CLI_DIST, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectPromise(new Error(`CLI timed out after ${String(timeoutMs)}ms: ${args.join(' ')}\n${stdout}\n${stderr}`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const jsonValues: unknown[] = [];
      const events: JsonEvent[] = [];
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const parsed: unknown = JSON.parse(trimmed);
          jsonValues.push(parsed);
          const event = jsonEventSchema.safeParse(parsed);
          if (event.success) events.push(event.data);
        } catch {
          continue;
        }
      }
      resolvePromise({ code, events, jsonValues, stdout, stderr });
    });
  });
}

export function completedData(result: CliResult): unknown {
  const completed = result.events.find((event) => event.type === 'completed');
  return completed?.data;
}

export function parseStatusOutput(value: unknown): StatusOutput {
  return statusOutputSchema.parse(value);
}

export function parseScanOutput(value: unknown): ScanOutput {
  return scanOutputSchema.parse(value);
}

function sha256Of(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

async function downloadTo(url: string, dest: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed (${String(response.status)}) for ${url}`);
  if (response.body === null) throw new Error(`Download returned no body for ${url}`);
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${String(process.pid)}-${String(Date.now())}`;
  try {
    await response.body.pipeTo(Writable.toWeb(createWriteStream(tmp)));
    renameSync(tmp, dest);
  } finally {
    if (existsSync(tmp)) rmSync(tmp);
  }
}

function ffmpegBinary(): string {
  const require = createRequire(import.meta.url);
  const resolved: unknown = require('ffmpeg-static');
  if (typeof resolved !== 'string' || !existsSync(resolved)) {
    throw new Error('ffmpeg-static binary not found - run pnpm install');
  }
  return resolved;
}

function ffprobeBinary(): string {
  const require = createRequire(import.meta.url);
  const installer: unknown = require('@ffprobe-installer/ffprobe');
  const parsed = z.object({ path: z.string() }).safeParse(installer);
  const resolved = parsed.success ? parsed.data.path : null;
  if (resolved === null || !existsSync(resolved)) {
    throw new Error('@ffprobe-installer/ffprobe binary not found - run pnpm install');
  }
  return resolved;
}

function mediaIsPlayable(path: string): boolean {
  if (!existsSync(path)) return false;
  const probe = spawnSync(
    ffprobeBinary(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path],
    { timeout: 30_000, encoding: 'utf-8' },
  );
  if (probe.status !== 0) return false;
  const duration = Number.parseFloat((probe.stdout ?? '').trim());
  return Number.isFinite(duration) && duration > 0;
}

function generateSpeechVideo(dest: string, speech: string): void {
  mkdirSync(dirname(dest), { recursive: true });
  const base = `${dest}.tmp-${String(process.pid)}-${String(Date.now())}`;
  const aiff = `${base}.aiff`;
  const tmp = `${base}.mp4`;
  const cleanup = (): void => {
    if (existsSync(aiff)) unlinkSync(aiff);
    if (existsSync(tmp)) rmSync(tmp);
  };
  try {
    const say = spawnSync('say', ['-o', aiff, speech], { timeout: 60_000 });
    if (say.status !== 0) {
      throw new Error(`macOS 'say' failed (status ${String(say.status)}): ${String(say.stderr)}`);
    }
    const ffmpeg = spawnSync(
      ffmpegBinary(),
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=640x360:rate=25',
        '-i',
        aiff,
        '-shortest',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        tmp,
      ],
      { timeout: 120_000 },
    );
    if (ffmpeg.status !== 0) {
      throw new Error(`ffmpeg failed generating ${dest}: ${String(ffmpeg.stderr).slice(-2000)}`);
    }
    if (!mediaIsPlayable(tmp)) {
      throw new Error(`ffmpeg produced an unplayable ${dest} (no readable moov/duration)`);
    }
    renameSync(tmp, dest);
  } finally {
    cleanup();
  }
}

export async function ensureFixture(sample: VideoSample): Promise<string> {
  const source: SampleSource = sample.source;
  if (source.kind === 'repo') {
    const path = join(REPO_ROOT, source.path);
    if (!existsSync(path)) throw new Error(`Repo fixture missing: ${path}`);
    if (!mediaIsPlayable(path)) throw new Error(`Repo fixture is corrupt (unplayable): ${path}`);
    return path;
  }

  const dest = join(FIXTURES_DIR, sample.file);
  if (source.kind === 'url') {
    if (existsSync(dest) && sha256Of(dest) !== source.sha256) rmSync(dest);
    if (!existsSync(dest)) await downloadTo(source.url, dest);
    const actual = sha256Of(dest);
    if (actual !== source.sha256) {
      rmSync(dest);
      throw new Error(`Checksum mismatch for ${sample.file}: expected ${source.sha256}, got ${actual}`);
    }
    return dest;
  }

  if (existsSync(dest) && !mediaIsPlayable(dest)) rmSync(dest);
  if (!existsSync(dest)) generateSpeechVideo(dest, source.speech);
  return dest;
}

export async function makeWorkdir(sample: VideoSample): Promise<{ dir: string; videoPath: string }> {
  const fixture = await ensureFixture(sample);
  const dir = join(tmpdir(), `avc-e2e-${sample.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  const videoPath = join(dir, sample.file);
  copyFileSync(fixture, videoPath);
  return { dir, videoPath };
}

export interface CatalogRow {
  original_name: string;
  new_name: string | null;
  status: string;
}

export async function readCatalog(workdir: string): Promise<CatalogRow[]> {
  const dbPath = join(workdir, '.ai-video-cataloger', 'catalog.db');
  if (!existsSync(dbPath)) throw new Error(`catalog.db not found in ${workdir}`);
  const db = openReadOnlyDatabase(dbPath);
  try {
    const result = db.exec('SELECT original_name, new_name, status FROM videos');
    return z.array(z.tuple([z.string(), z.string().nullable(), z.string()]))
      .parse(result[0]?.values ?? [])
      .map(([original_name, new_name, status]) => ({ original_name, new_name, status }));
  } finally {
    db.close();
  }
}

export async function revertRenames(workdir: string): Promise<number> {
  const rows = await readCatalog(workdir);
  let reverted = 0;
  for (const row of rows) {
    if (!row.new_name || row.new_name === row.original_name) continue;
    const from = join(workdir, row.new_name);
    const to = join(workdir, row.original_name);
    if (existsSync(from)) {
      renameSync(from, to);
      reverted += 1;
    }
  }
  return reverted;
}

export function listVideos(dir: string): string[] {
  const extensions = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm']);
  return readdirSync(dir).filter((name) => {
    const dot = name.lastIndexOf('.');
    return dot > 0 && extensions.has(name.slice(dot).toLowerCase());
  }).sort();
}

export function findKeyword(haystack: string, keywords: string[]): string | null {
  const lower = haystack.toLowerCase();
  return keywords.find((keyword) => lower.includes(keyword.toLowerCase())) ?? null;
}

export async function stubOpenDialog(app: ElectronApplication, folderPath: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, folderPath);
}

export async function dismissSetupWizard(page: Page): Promise<void> {
  const wizard = page.getByTestId('setup-wizard');
  try {
    await wizard.waitFor({ state: 'visible', timeout: 5_000 });
  } catch {
    return;
  }
  await page.getByTestId('wizard-configure-later').click();
  await wizard.waitFor({ state: 'hidden', timeout: 10_000 });
}

export async function removeTempDir(dir: string): Promise<void> {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    await delay(500);
    rmSync(dir, { recursive: true, force: true });
  }
}

export function makeEmptyWorkdir(tag: string): string {
  const dir = join(tmpdir(), `avc-e2e-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function copyPhotoFixtures(source: string, target: string): number {
  const files = readdirSync(source).filter((name) => statSync(join(source, name)).isFile() && !name.startsWith('.'));
  for (const name of files) copyFileSync(join(source, name), join(target, name));
  return files.length;
}

export async function addSampleTo(dir: string, sample: VideoSample): Promise<string> {
  const fixture = await ensureFixture(sample);
  copyFileSync(fixture, join(dir, sample.file));
  return sample.file;
}

export function addCorruptVideoTo(dir: string, name = 'corrupt-video.mp4'): string {
  const garbage = Buffer.alloc(256 * 1024);
  garbage.fill('THIS IS NOT A REAL MP4 FILE. ');
  writeFileSync(join(dir, name), garbage);
  return name;
}

function writeMinimalVideo(dest: string, color = 'gray'): void {
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${String(process.pid)}-${String(Date.now())}`;
  try {
    const ffmpeg = spawnSync(
      ffmpegBinary(),
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${color}:size=320x240:rate=5:duration=1`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        tmp,
      ],
      { timeout: 60_000 },
    );
    if (ffmpeg.status !== 0) {
      throw new Error(`ffmpeg failed generating ${dest}: ${String(ffmpeg.stderr).slice(-2000)}`);
    }
    if (!mediaIsPlayable(tmp)) {
      throw new Error(`ffmpeg produced an unplayable ${dest} (no readable moov/duration)`);
    }
    renameSync(tmp, dest);
  } finally {
    if (existsSync(tmp)) rmSync(tmp);
  }
}

export interface PreFeatureInstallationFixture {
  analyzedName: string;
  analyzedPath: string;
  analysisDescription: string;
  analysisTranscript: string;
  fingerprint: string;
  resumeName: string;
}

export async function createPreFeatureInstallationFixture(dir: string): Promise<PreFeatureInstallationFixture> {
  const resumeName = 'legacy-resume.mp4';
  const resumePath = join(dir, resumeName);
  const baseName = 'legacy-resume';
  const analyzedName = 'legacy-catalog.mp4';
  const analyzedPath = join(dir, analyzedName);
  const analyzedBaseName = 'legacy-catalog';
  const analysisDescription = 'A blue-hour skyline preserved by the pre-feature catalog.';
  const analysisTranscript = 'First line from the legacy transcript. Second line mentions Warsaw.';
  const folderId = '88888888-8888-4888-8888-888888888888';
  writeMinimalVideo(resumePath);
  writeMinimalVideo(analyzedPath, 'blue');
  const fingerprint = partialContentFingerprint(analyzedPath);

  mkdirSync(join(dir, 'frames', baseName), { recursive: true });
  mkdirSync(join(dir, 'frames', analyzedBaseName), { recursive: true });
  mkdirSync(join(dir, 'transcripts'), { recursive: true });
  mkdirSync(join(dir, 'summaries'), { recursive: true });
  writeFileSync(join(dir, 'frames', baseName, 'frame-001.jpg'), legacyJpeg());
  writeFileSync(join(dir, 'frames', analyzedBaseName, 'frame-001.jpg'), legacyJpeg());
  writeFileSync(
    join(dir, 'transcripts', `${baseName}.txt`),
    'A legacy compatibility clip about pasta, tomato sauce, and a kitchen workflow.',
    'utf8',
  );
  writeFileSync(join(dir, 'transcripts', `${analyzedBaseName}.txt`), analysisTranscript, 'utf8');
  writeFileSync(join(dir, 'summaries', `${analyzedBaseName}.txt`), analysisDescription, 'utf8');
  writeFileSync(join(dir, 'summaries', `${analyzedBaseName}.json`), JSON.stringify({
    schemaVersion: 1,
    description: analysisDescription,
    suggestedFilename: analyzedBaseName,
    fullAnalysis: analysisDescription,
    tags: ['night-sky', 'warsaw'],
    analyzedAt: '2026-01-02T03:04:05.678Z',
  }, null, 2), 'utf8');
  writeFileSync(join(dir, 'summaries', `${analyzedBaseName}-debug.log`), 'legacy debug output', 'utf8');

  const dbDir = join(dir, '.ai-video-cataloger');
  mkdirSync(dbDir, { recursive: true });
  writeFileSync(join(dbDir, 'config.json'), JSON.stringify({ frames: '1', whisper_mode: 'skip' }, null, 2), 'utf8');
  writeFileSync(join(dbDir, 'folder-id'), JSON.stringify({
    folderId,
    schemaVersion: 8,
    createdAt: '2026-01-01T00:00:00.000Z',
  }, null, 2), 'utf8');

  const db = openFolderDatabase(join(dbDir, 'catalog.db'));
  try {
    for (const statement of oldSchemaStatements()) db.run(statement);
    const insertVideo = `INSERT INTO videos (
      original_path,
      original_name,
      new_name,
      file_hash,
      status,
      created_at,
      updated_at,
      error_message
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
    db.run(insertVideo, [
      resumePath,
      resumeName,
      null,
      'legacy-resume-hash',
      'error',
      '2026-07-12 10:11:12',
      '2026-07-12 10:12:13',
      'Legacy interrupted run',
    ]);
    db.run(insertVideo, [
      analyzedPath,
      'legacy-catalog-source.mp4',
      analyzedName,
      fingerprint,
      'completed',
      '2026-01-02 03:04:05',
      '2026-01-02 03:04:05',
      null,
    ]);
  } finally {
    db.close();
  }

  const globalPath = join(isolatedHome(dir), '.ai-video-cataloger', 'catalog.db');
  const globalDb = openFolderDatabase(globalPath);
  try {
    globalDb.run(readFileSync(join(REPO_ROOT, 'adapters', 'db', 'fixtures', 'global-catalog-v8.sql'), 'utf8'));
    globalDb.run('DELETE FROM files WHERE fingerprint = ?', ['fixture-v8-unprocessed']);
    globalDb.run('UPDATE folders SET current_path = ?, display_name = ? WHERE folder_id = ?', [dir, 'pre-feature fixture', folderId]);
    globalDb.run(
      `UPDATE files
        SET fingerprint = ?, file_name = ?, size = ?, processed_at = ?
        WHERE fingerprint = ?`,
      [fingerprint, analyzedName, statSync(analyzedPath).size, '2026-01-02T03:04:05.678Z', 'fixture-v8-analysis'],
    );
    globalDb.run(
      `UPDATE analyses
        SET fingerprint = ?, final_name = ?, description = ?, transcript = ?
        WHERE fingerprint = ?`,
      [fingerprint, analyzedName, analysisDescription, analysisTranscript, 'fixture-v8-analysis'],
    );
    globalDb.run('UPDATE file_tags SET fingerprint = ? WHERE fingerprint = ?', [fingerprint, 'fixture-v8-analysis']);
    globalDb.run(
      `UPDATE search_documents
        SET fingerprint = ?, file_name = ?, final_name = ?, description = ?, transcript = ?
        WHERE fingerprint = ?`,
      [fingerprint, analyzedName, analyzedName, analysisDescription, analysisTranscript, 'fixture-v8-analysis'],
    );
    globalDb.run("INSERT INTO search_documents_fts(search_documents_fts) VALUES('rebuild')");
    const integrity = globalDb.exec('PRAGMA integrity_check')[0]?.values[0]?.[0];
    if (integrity !== 'ok') {
      throw new Error(`Pre-feature fixture failed PRAGMA integrity_check: ${String(integrity)}`);
    }
  } finally {
    globalDb.close();
  }

  const snapshot = [
    {
      type: 'header',
      version: 1,
      folder: {
        folderId,
        currentPath: dir,
        displayName: 'pre-feature fixture',
        firstSeenAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: '2026-01-02T03:04:05.678Z',
      },
      exportedAt: '2026-01-03T00:00:00.000Z',
    },
    {
      type: 'record',
      file: {
        fingerprint,
        folderId,
        fileName: analyzedName,
        size: statSync(analyzedPath).size,
        durationS: 1,
        gpsLat: null,
        gpsLon: null,
        processedAt: '2026-01-03T00:00:00.000Z',
        analyzer: 'harness:claude-code',
        model: 'claude-sonnet-4',
        missingAt: null,
      },
      analysis: {
        fingerprint,
        finalName: analyzedName,
        description: analysisDescription,
        transcript: analysisTranscript,
        language: 'en',
        tags: ['night-sky', 'warsaw'],
      },
    },
  ];
  writeFileSync(join(dbDir, 'catalog.ndjson'), `${snapshot.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

  return { analyzedName, analyzedPath, analysisDescription, analysisTranscript, fingerprint, resumeName };
}

function partialContentFingerprint(filePath: string): string {
  const content = readFileSync(filePath);
  return createHash('sha256')
    .update(Buffer.from(String(content.length)))
    .update(content)
    .digest('hex')
    .substring(0, 16);
}

function oldSchemaStatements(): string[] {
  const source = readFileSync(join(FIXTURES_DIR, 'old-schema.sql'), 'utf8');
  const statements = source
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  if (statements.length !== 2) throw new Error(`Expected 2 old schema statements, found ${String(statements.length)}`);
  return statements;
}

function legacyJpeg(): Buffer {
  return Buffer.from(
    '/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYwLjMuMTAwAP/bAEMACAoKCwoLDQ0NDQ0NEA8QEBAQEBAQEBAQEBISEhUVFRISEhAQEhIUFBUVFxcXFRUVFRcXGRkZHh4cHCMjJCsrM//EAEoAAQAAAAAAAAAAAAAAAAAAAAABAQAAAAAAAAAAAAAAAAAAAAAQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCABAAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/2Q==',
    'base64',
  );
}

export async function awaitPhotosScanned(page: Page, timeoutMs: number): Promise<void> {
  await page.getByTestId('photos-sidebar-row').first().waitFor({ state: 'visible', timeout: timeoutMs });
  await page.getByTestId('photos-analyze-status-label').waitFor({ state: 'hidden', timeout: timeoutMs });
}

export async function awaitPeopleGridUnfolded(page: Page, timeoutMs: number): Promise<void> {
  const card = page.getByTestId('people-card');
  const otherTile = page.getByTestId('people-other-tile');
  await card.or(otherTile).first().waitFor({ state: 'visible', timeout: timeoutMs });
  await page.getByTestId('people-threshold-button').click();
  await page.getByTestId('people-threshold-slider').locator('input').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Escape');
  await page.getByTestId('people-threshold-slider').waitFor({ state: 'detached', timeout: 15_000 });
  await otherTile.first().waitFor({ state: 'detached', timeout: 15_000 });
  await card.first().waitFor({ state: 'visible', timeout: 15_000 });
}
