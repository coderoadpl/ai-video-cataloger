import { normalizePeoplePairDecision, orderObservationPair, type PeoplePairDecision } from '@core/domain/index.js';
import path from 'node:path';

import { sha256Hex } from '@core/domain/sha256.js';
import {
  FACE_ENGINE_VERSION,
  SUBJECT_ENGINE_VERSION,
  updateCentroid,
  type GridThumbnailState,
  GLOBAL_CATALOG_SCHEMA_VERSION,
  LEGACY_CONFIG_ID,
  acceptsGpsWrite,
  appError,
  canonicalPath,
  compareUtf8Bytes,
  rebasePath,
  rebasePathByPrefixes,
  normalizeEmbedding,
  fileArtifactChecksumReason,
  fileArtifactRemedy,
  ok,
  type AppConfig,
  type AppError,
  type AnalyzerProviderConfig,
  type AnalysisLanguageResolution,
  type CatalogAnalysis,
  type CatalogFile,
  type CatalogFolder,
  type CatalogPlace,
  type CatalogVariant,
  type ConfigKey,
  type ExifSummary,
  type FaceObservation,
  type FaceObservationSummary,
  type FileArtifact,
  type GeminiUsageAccounting,
  type GpsSource,
  type MachineProfile,
  type Person,
  type PhotoExtension,
  type Result,
  type SpendLedgerEntry,
  type SubjectKind,
  type TimelineIntervalKind,
  type Video,
  type WhisperModelName,
} from '@core/domain/index.js';

import type {
  AnalyzedFileLocation,
  ApplyGeoBackfillInput,
  ApplyGeoBackfillResult,
  ApplyPhotoGeoBackfillInput,
  CatalogFileRecord,
  CatalogLockSnapshot,
  CatalogLocationRow,
  CatalogLocationsSnapshot,
  CatalogSearchInput,
  CatalogSearchResults,
  CollectionRowAnchor,
  CatalogSearchRow,
  CatalogFilePerson,
  CatalogRootRelocationResult,
  CatalogRootRelocationStats,
  CatalogRepository,
  CatalogRepositoryFactory,
  CatalogResetSingleResult,
  CatalogTagAlias,
  CatalogTagAliasResult,
  CatalogTagSummary,
  FaceIndexCandidate,
  FaceIndexScope,
  FaceDetection,
  FaceEnginePort,
  FaceFrameInput,
  FaceStatusCounts,
  AlignedFaceCrop,
  FileArtifactStatus,
  FileArtifactDownloadProgress,
  ForgetEntryResult,
  GeoBackfillCandidate,
  GlobalCatalogCounts,
  GlobalCatalogStore,
  LibraryFacets,
  ReconcileFolderInput,
  ReconcileFolderResult,
  SpendLedgerPort,
  SpendLedgerTotal,
  TagTermExpansion,
  AnalyzerPort,
  AnalysisOutput,
  AnalyzePhotosInput,
  AnalyzePhotosOutput,
  AnalysisLanguageCandidateRule,
  AnalyzerTranscript,
  ConfigScope,
  ConfigStore,
  DependencyStatus,
  DirectoryEntry,
  DriveRunRecord,
  FileStat,
  FileSystemPort,
  JobExecutionContext,
  JobKind,
  JobProgress,
  JobRecord,
  JobsPort,
  LocalAiPullProgress,
  LocalAiRuntimePort,
  LocalAiRuntimeStatus,
  MediaPort,
  MediaProbe,
  MediaProbeInput,
  MissingFrame,
  FrameExtraction,
  ModelDownloadPort,
  ProvidersPort,
  ProviderTestResult,
  ExifPort,
  PhotoAnalysisCandidate,
  PhotoAnalysisCandidates,
  PhotoAnalysisError,
  PhotoCollectionFolderFacet,
  PhotoDetail,
  PhotoFaceIndexCandidate,
  PhotoFolderRecord,
  PhotoFolderTreeEntry,
  PhotoGeoBackfillCandidate,
  PhotoListItem,
  PhotoLocationRow,
  PhotoMediaPort,
  PhotoProxyCandidate,
  PhotoProxyOutcome,
  PhotoRecord,
  PhotoRootSummary,
  PhotoRunRecord,
  PhotoSearchRow,
  PhotoSightingRecord,
  PhotosCounts,
  PhotosRootRelocationResult,
  PhotosRootRelocationStats,
  PhotosStore,
  PhotoVariantRecord,
  RecordPhotoAnalysisInput,
  RecordPhotoAnalysisFailureInput,
  RootRelocationInput,
  ThumbnailFromFrameInput,
  ThumbnailGeneration,
  ThumbnailInput,
  TranscribeInput,
  TranscriptionOutput,
  TranscriberPort,
  SubjectKindFilter,
} from '../../../core/server/ports.js';
import { JOB_CANCELLED_ERROR_MESSAGE, SQLITE_SIDECAR_SUFFIXES } from '../../../core/server/ports.js';
import { isReadOnlyWriteError } from '../../../core/server/usecases/folder-identity.js';
import { isNonEmptyFile } from '../../../core/server/usecases/shared.js';

export const matchesKind = (row: { kind: SubjectKind }, kind: SubjectKindFilter): boolean => kind === 'all' || row.kind === kind;

export interface FakeFile {
  content: string | null;
  size: number;
  mtimeMs: number;
  hash: string | null;
}

export class InMemoryFileSystem implements FileSystemPort {
  private readonly files = new Map<string, FakeFile>();
  private readonly directories = new Set<string>();
  private readonly symlinks = new Set<string>();
  private readonly readOnlyPaths = new Set<string>();
  private readonly onDiskForms = new Map<string, string>();
  private readonly unreadableDirectories = new Set<string>();
  private readonly unmountedVolumes = new Set<string>();

  constructor(private readonly workingDirectory = '/work') {
    this.addDirectory(workingDirectory);
  }

  addDirectory(value: string): void {
    const literal = path.normalize(value);
    const canonical = this.normalize(literal);
    const parentLiteral = path.dirname(literal);
    const parentCanonical = this.normalize(parentLiteral);
    if (parentCanonical !== canonical && !this.directories.has(parentCanonical)) this.addDirectory(parentLiteral);
    this.directories.add(canonical);
    this.onDiskForms.set(canonical, literal);
  }

  markReadOnly(value: string): void {
    this.readOnlyPaths.add(this.normalize(value));
  }

  markUnreadable(value: string): void {
    this.unreadableDirectories.add(this.normalize(value));
  }

  markVolumeUnmounted(value: string): void {
    this.unmountedVolumes.add(this.normalize(value));
  }

  snapshot(): { files: [string, FakeFile][]; directories: string[]; symlinks: string[] } {
    return {
      files: [...this.files.entries()].map(([value, file]): [string, FakeFile] => [value, { ...file }]).sort(),
      directories: [...this.directories].sort(),
      symlinks: [...this.symlinks].sort(),
    };
  }

  addFile(
    value: string,
    options: { content?: string; size?: number; mtimeMs?: number; hash?: string } = {},
  ): void {
    const literal = path.normalize(value);
    const canonical = this.normalize(literal);
    this.addDirectory(path.dirname(literal));
    this.files.set(canonical, {
      content: options.content ?? null,
      size: options.size ?? options.content?.length ?? 0,
      mtimeMs: options.mtimeMs ?? 0,
      hash: options.hash ?? null,
    });
    this.onDiskForms.set(canonical, literal);
  }

  addSymlink(value: string): void {
    const literal = path.normalize(value);
    const canonical = this.normalize(literal);
    this.addDirectory(path.dirname(literal));
    this.symlinks.add(canonical);
    this.onDiskForms.set(canonical, literal);
  }

  cwd(): string {
    return this.workingDirectory;
  }

  resolve(value: string): string {
    return this.normalize(path.isAbsolute(value) ? value : path.resolve(this.workingDirectory, value));
  }

  dirname(value: string): string {
    return path.dirname(value);
  }

  basename(value: string): string {
    return path.basename(value);
  }

  basenameWithoutExtension(value: string): string {
    return path.basename(value, path.extname(value));
  }

  extname(value: string): string {
    return path.extname(value);
  }

  join(...segments: string[]): string {
    return path.join(...segments);
  }

  isDirectory(value: string): Promise<Result<boolean, AppError>> {
    return Promise.resolve(ok(this.directories.has(this.normalize(value))));
  }

  isFile(value: string): Promise<Result<boolean, AppError>> {
    return Promise.resolve(ok(this.files.has(this.normalize(value))));
  }

  exists(value: string): Promise<Result<boolean, AppError>> {
    const normalized = this.normalize(value);
    return Promise.resolve(ok(this.directories.has(normalized) || this.files.has(normalized)));
  }

  listDirectory(value: string): Promise<Result<DirectoryEntry[], AppError>> {
    const normalized = this.normalize(value);
    if (this.unreadableDirectories.has(normalized)) {
      return Promise.resolve({ ok: false, error: appError('read_error', `Cannot read directory: ${normalized}`) });
    }
    if (!this.directories.has(normalized)) {
      return Promise.resolve({ ok: false, error: appError('not_a_directory', `Not a directory: ${normalized}`) });
    }
    const entries: DirectoryEntry[] = [];
    for (const directory of this.directories) {
      if (directory === normalized || path.dirname(directory) !== normalized) continue;
      const onDisk = this.onDiskForms.get(directory) ?? directory;
      entries.push({ name: path.basename(onDisk), path: onDisk, kind: 'directory' });
    }
    for (const filePath of this.files.keys()) {
      if (path.dirname(filePath) !== normalized) continue;
      const onDisk = this.onDiskForms.get(filePath) ?? filePath;
      entries.push({ name: path.basename(onDisk), path: onDisk, kind: 'file' });
    }
    for (const linkPath of this.symlinks) {
      if (path.dirname(linkPath) !== normalized) continue;
      const onDisk = this.onDiskForms.get(linkPath) ?? linkPath;
      entries.push({ name: path.basename(onDisk), path: onDisk, kind: 'symlink' });
    }
    return Promise.resolve(ok(entries));
  }

  stat(value: string): Promise<Result<FileStat, AppError>> {
    const normalized = this.normalize(value);
    const file = this.files.get(normalized);
    if (file !== undefined) return Promise.resolve(ok({ size: file.size, mtimeMs: file.mtimeMs }));
    if (this.directories.has(normalized)) return Promise.resolve(ok({ size: 0, mtimeMs: 0 }));
    return Promise.resolve({ ok: false, error: appError('file_not_found', `File not found: ${normalized}`) });
  }

  readTextFile(value: string): Promise<Result<string | null, AppError>> {
    return Promise.resolve(ok(this.files.get(this.normalize(value))?.content ?? null));
  }

  writeTextFile(value: string, content: string): Promise<Result<void, AppError>> {
    const normalized = this.normalize(value);
    if (this.isUnderReadOnly(normalized)) return Promise.resolve(this.readOnlyFailure(normalized));
    this.addFile(value, { content, size: content.length });
    return Promise.resolve(ok(undefined));
  }

  ensureDirectory(value: string): Promise<Result<void, AppError>> {
    const normalized = this.normalize(value);
    if (this.isUnderReadOnly(normalized)) return Promise.resolve(this.readOnlyFailure(normalized));
    this.addDirectory(value);
    return Promise.resolve(ok(undefined));
  }

  linkFile(from: string, to: string): Promise<Result<void, AppError>> {
    const normalizedTo = this.normalize(to);
    if (this.isUnderReadOnly(normalizedTo)) return Promise.resolve(this.readOnlyFailure(normalizedTo));
    const source = this.files.get(this.normalize(from));
    if (source === undefined) {
      return Promise.resolve({ ok: false, error: appError('file_not_found', `File not found: ${from}`) });
    }
    this.addDirectory(path.dirname(normalizedTo));
    this.files.set(normalizedTo, source);
    return Promise.resolve(ok(undefined));
  }

  copyFile(from: string, to: string): Promise<Result<void, AppError>> {
    const normalizedTo = this.normalize(to);
    if (this.isUnderReadOnly(normalizedTo)) return Promise.resolve(this.readOnlyFailure(normalizedTo));
    const source = this.files.get(this.normalize(from));
    if (source === undefined) {
      return Promise.resolve({ ok: false, error: appError('file_not_found', `File not found: ${from}`) });
    }
    this.addDirectory(path.dirname(normalizedTo));
    this.files.set(normalizedTo, { ...source });
    this.onDiskForms.set(normalizedTo, path.normalize(to));
    return Promise.resolve(ok(undefined));
  }

  renamePath(from: string, to: string): Promise<Result<void, AppError>> {
    return Promise.resolve(this.rename(from, to));
  }

  replaceSqliteDatabase(stagedPath: string, livePath: string): Result<void, AppError> {
    for (const suffix of SQLITE_SIDECAR_SUFFIXES) this.files.delete(this.normalize(`${livePath}${suffix}`));
    return this.rename(stagedPath, livePath);
  }

  private rename(from: string, to: string): Result<void, AppError> {
    const normalizedFrom = this.normalize(from);
    const normalizedTo = this.normalize(to);
    if (this.isUnderReadOnly(normalizedFrom) || this.isUnderReadOnly(normalizedTo)) {
      return this.readOnlyFailure(normalizedTo);
    }
    if (this.directories.has(normalizedTo)) {
      return { ok: false, error: appError('conflict', `Path already exists: ${normalizedTo}`) };
    }
    const file = this.files.get(normalizedFrom);
    if (file !== undefined) {
      this.addDirectory(path.dirname(normalizedTo));
      this.files.delete(normalizedFrom);
      this.files.set(normalizedTo, file);
      this.onDiskForms.set(normalizedTo, path.normalize(to));
      return ok(undefined);
    }
    if (this.directories.has(normalizedFrom)) {
      this.addDirectory(path.dirname(normalizedTo));
      const movedDirectories = [...this.directories].filter(
        (directory) => directory === normalizedFrom || directory.startsWith(`${normalizedFrom}/`),
      );
      const movedFiles = [...this.files.entries()].filter(([filePath]) => filePath.startsWith(`${normalizedFrom}/`));
      for (const directory of movedDirectories) this.directories.delete(directory);
      for (const [filePath] of movedFiles) this.files.delete(filePath);
      for (const directory of movedDirectories) {
        const movedKey = `${normalizedTo}${directory.slice(normalizedFrom.length)}`;
        this.directories.add(movedKey);
        this.onDiskForms.set(movedKey, movedKey);
      }
      for (const [filePath, movedFile] of movedFiles) {
        const movedKey = `${normalizedTo}${filePath.slice(normalizedFrom.length)}`;
        this.files.set(movedKey, movedFile);
        this.onDiskForms.set(movedKey, movedKey);
      }
      return ok(undefined);
    }
    return { ok: false, error: appError('file_not_found', `File not found: ${normalizedFrom}`) };
  }

  syncFile(value: string): Promise<Result<void, AppError>> {
    const normalized = this.normalize(value);
    return Promise.resolve(this.files.has(normalized)
      ? ok(undefined)
      : { ok: false, error: appError('file_not_found', `File not found: ${normalized}`) });
  }

  syncDirectory(value: string): Promise<Result<void, AppError>> {
    const normalized = this.normalize(value);
    return Promise.resolve(this.directories.has(normalized)
      ? ok(undefined)
      : { ok: false, error: appError('not_a_directory', `Not a directory: ${normalized}`) });
  }

  deleteFile(value: string): Promise<Result<void, AppError>> {
    this.files.delete(this.normalize(value));
    return Promise.resolve(ok(undefined));
  }

  deletePath(value: string): Promise<Result<void, AppError>> {
    const normalized = this.normalize(value);
    this.files.delete(normalized);
    this.symlinks.delete(normalized);
    this.onDiskForms.delete(normalized);
    for (const filePath of [...this.files.keys()]) {
      if (filePath.startsWith(`${normalized}/`)) {
        this.files.delete(filePath);
        this.onDiskForms.delete(filePath);
      }
    }
    for (const directory of [...this.directories]) {
      if (directory === normalized || directory.startsWith(`${normalized}/`)) {
        this.directories.delete(directory);
        this.onDiskForms.delete(directory);
      }
    }
    for (const linkPath of [...this.symlinks]) {
      if (linkPath.startsWith(`${normalized}/`)) {
        this.symlinks.delete(linkPath);
        this.onDiskForms.delete(linkPath);
      }
    }
    return Promise.resolve(ok(undefined));
  }

  partialContentHash(value: string): Promise<Result<string | null, AppError>> {
    return Promise.resolve(ok(this.files.get(this.normalize(value))?.hash ?? null));
  }

  fullContentHash(value: string): Promise<Result<string | null, AppError>> {
    const file = this.files.get(this.normalize(value));
    if (file === undefined || file.content === null) return Promise.resolve(ok(null));
    return Promise.resolve(ok(sha256Hex(file.content)));
  }

  isWritable(value: string): Promise<Result<boolean, AppError>> {
    const normalized = this.normalize(value);
    if (!this.directories.has(normalized) && !this.files.has(normalized)) return Promise.resolve(ok(false));
    return Promise.resolve(ok(!this.isUnderReadOnly(normalized)));
  }

  isVolumeMounted(value: string): Promise<Result<boolean, AppError>> {
    const normalized = this.normalize(value);
    return Promise.resolve(ok(![...this.unmountedVolumes].some(
      (volume) => normalized === volume || normalized.startsWith(`${volume}/`),
    )));
  }

  tempDirectory(): string {
    return '/tmp';
  }

  homeDirectory(): string {
    return '/home';
  }

  private normalize(value: string): string {
    return canonicalPath(path.normalize(value));
  }

  private isUnderReadOnly(normalized: string): boolean {
    for (const readOnlyPath of this.readOnlyPaths) {
      if (normalized === readOnlyPath || normalized.startsWith(`${readOnlyPath}/`)) return true;
    }
    return false;
  }

  private readOnlyFailure<T>(value: string): Result<T, AppError> {
    return { ok: false, error: appError('internal', `Read-only mount: ${value}`, { code: 'EROFS' }) };
  }
}

export class InMemoryCatalogRepository implements CatalogRepository {
  close(): Promise<Result<void, AppError>> { return Promise.resolve(ok(undefined)); }

  private records: Video[];
  private persistent = true;

  constructor(
    private readonly folder: string,
    videos: Video[] = [],
  ) {
    this.records = [...videos];
  }

  databasePath(): string | null {
    return path.join(this.folder, '.ai-video-cataloger', 'catalog.db');
  }

  writable(): boolean {
    return this.persistent;
  }

  markReadOnly(): void {
    this.persistent = false;
  }

  setVideos(videos: Video[]): void {
    this.records = [...videos];
  }

  listVideos(): Promise<Result<Video[], AppError>> {
    return Promise.resolve(ok([...this.records]));
  }

  findVideoByPath(videoPath: string): Promise<Result<Video | null, AppError>> {
    return Promise.resolve(ok(this.records.find((video) => video.originalPath === videoPath) ?? null));
  }

  findVideoByHash(fileHash: string): Promise<Result<Video | null, AppError>> {
    return Promise.resolve(ok(this.records.find((video) => video.fileHash === fileHash) ?? null));
  }

  createVideo(input: Omit<Video, 'id'>): Promise<Result<Video, AppError>> {
    const nextId = this.records.reduce((max, video) => Math.max(max, video.id), 0) + 1;
    const video = { ...input, id: nextId };
    this.records = [...this.records, video];
    return Promise.resolve(ok(video));
  }

  updateVideoStatus(id: number, status: Video['status'], errorMessage: string | null): Promise<Result<Video, AppError>> {
    const current = this.records.find((video) => video.id === id);
    if (current === undefined) return Promise.resolve({ ok: false, error: appError('video_not_found', `Video not found: ${id}`) });
    const updated: Video = {
      ...current,
      status,
      errorMessage,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    this.records = this.records.map((video) => (video.id === id ? updated : video));
    return Promise.resolve(ok(updated));
  }

  updateVideoPath(id: number, originalPath: string): Promise<Result<Video, AppError>> {
    const current = this.records.find((video) => video.id === id);
    if (current === undefined) return Promise.resolve({ ok: false, error: appError('video_not_found', `Video not found: ${id}`) });
    const updated: Video = {
      ...current,
      originalPath,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    this.records = this.records.map((video) => (video.id === id ? updated : video));
    return Promise.resolve(ok(updated));
  }

  updateVideoNewName(id: number, newName: string): Promise<Result<Video, AppError>> {
    const current = this.records.find((video) => video.id === id);
    if (current === undefined) return Promise.resolve({ ok: false, error: appError('video_not_found', `Video not found: ${id}`) });
    const updated: Video = {
      ...current,
      newName,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    this.records = this.records.map((video) => (video.id === id ? updated : video));
    return Promise.resolve(ok(updated));
  }

  clearVideos(): Promise<Result<{ cleared: number }, AppError>> {
    const cleared = this.records.length;
    this.records = [];
    return Promise.resolve(ok({ cleared }));
  }

  resetVideoByOriginalName(filename: string): Promise<Result<CatalogResetSingleResult | null, AppError>> {
    const before = this.records.find((video) => video.originalName === filename) ?? null;
    if (before === null) return Promise.resolve(ok(null));
    const after: Video = {
      ...before,
      newName: null,
      status: 'pending',
      errorMessage: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    this.records = this.records.map((video) => (video.id === before.id ? after : video));
    return Promise.resolve(ok({ before, after }));
  }
}

export class InMemoryCatalogs implements CatalogRepositoryFactory {
  dispose(): Promise<Result<void, AppError>> { return Promise.resolve(ok(undefined)); }

  private readonly repositories = new Map<string, InMemoryCatalogRepository>();
  readonly openInputs: string[] = [];

  constructor(
    initial: ReadonlyArray<{ folder: string; videos: Video[] }> = [],
    private readonly fs?: FileSystemPort,
  ) {
    for (const entry of initial) {
      this.repositories.set(path.normalize(entry.folder), new InMemoryCatalogRepository(entry.folder, entry.videos));
    }
  }

  repo(folder: string): InMemoryCatalogRepository {
    const normalized = path.normalize(folder);
    const existing = this.repositories.get(normalized);
    if (existing !== undefined) return existing;
    const created = new InMemoryCatalogRepository(normalized);
    this.repositories.set(normalized, created);
    return created;
  }

  async open(folder: string): Promise<Result<CatalogRepository, AppError>> {
    this.openInputs.push(folder);
    const repository = this.repo(folder);
    if (this.fs === undefined) return ok(repository);
    const ensured = await this.fs.ensureDirectory(this.fs.join(folder, '.ai-video-cataloger'));
    if (ensured.ok) return ok(repository);
    if (!isReadOnlyWriteError(ensured.error)) return ensured;
    repository.markReadOnly();
    return ok(repository);
  }

  async openIfExists(folder: string): Promise<Result<CatalogRepository | null, AppError>> {
    if (!this.repositories.has(path.normalize(folder))) return ok(null);
    return this.open(folder);
  }
}

export class InMemorySpendLedger implements SpendLedgerPort {
  readonly entries: SpendLedgerEntry[] = [];

  append(entry: SpendLedgerEntry): Promise<Result<void, AppError>> {
    this.entries.push(structuredClone(entry));
    return Promise.resolve(ok(undefined));
  }

  total(input: {
    provider: 'gemini';
    month?: string | undefined;
    runId?: string | undefined;
  }): Promise<Result<SpendLedgerTotal, AppError>> {
    const matching = this.entries.filter((entry) =>
      entry.provider === input.provider
      && (input.month === undefined || entry.month === input.month)
      && (input.runId === undefined || entry.runId === input.runId));
    return Promise.resolve(ok({
      entries: matching.length,
      estimatedCostUsd: matching.reduce((total, entry) => total + entry.estimatedCostUsd, 0),
    }));
  }
}

export class InMemoryConfig implements ConfigStore {
  private readonly scopes = new Map<string, Map<ConfigKey, string>>();

  get(scope: ConfigScope, key: ConfigKey): Promise<Result<string | null, AppError>> {
    return Promise.resolve(ok(this.scopeValues(scope).get(key) ?? null));
  }

  getAll(scope: ConfigScope): Promise<Result<Partial<Record<ConfigKey, string>>, AppError>> {
    const values: Partial<Record<ConfigKey, string>> = {};
    for (const [key, value] of this.scopeValues(scope)) values[key] = value;
    return Promise.resolve(ok(values));
  }

  set(scope: ConfigScope, key: ConfigKey, value: string): Promise<Result<{ previousValue: string | null }, AppError>> {
    const values = this.scopeValues(scope);
    const previousValue = values.get(key) ?? null;
    values.set(key, value);
    return Promise.resolve(ok({ previousValue }));
  }

  delete(scope: ConfigScope, key: ConfigKey): Promise<Result<{ previousValue: string | null }, AppError>> {
    const values = this.scopeValues(scope);
    const previousValue = values.get(key) ?? null;
    values.delete(key);
    return Promise.resolve(ok({ previousValue }));
  }

  private scopeValues(scope: ConfigScope): Map<ConfigKey, string> {
    const key = scope.kind === 'home' ? 'home' : `folder:${scope.folder}`;
    const existing = this.scopes.get(key);
    if (existing !== undefined) return existing;
    const created = new Map<ConfigKey, string>();
    this.scopes.set(key, created);
    return created;
  }
}

export class InMemoryMedia implements MediaPort {
  private readonly thumbnails = new Set<string>();
  constructor(private readonly fs?: FileSystemPort) {}

  readonly thumbnailInputs: ThumbnailInput[] = [];
  readonly thumbnailFromFrameInputs: ThumbnailFromFrameInput[] = [];
  readonly frameInputs: Parameters<MediaPort['extractFrames']>[0][] = [];
  readonly mediaProbeInputs: Parameters<MediaPort['probe']>[0][] = [];
  readonly probeFailures = new Map<string, AppError>();
  readonly audioInputs: Array<{ videoPath: string; outputPath: string }> = [];
  readonly durations = new Map<string, number | null>();
  readonly locations = new Map<string, { gpsLat: number; gpsLon: number }>();
  readonly createdAtUtc = new Map<string, string>();
  readonly dimensions = new Map<string, { width: number | null; height: number | null }>();
  readonly frameFailures = new Map<string, AppError>();
  readonly frameFailureMinFrameCount = new Map<string, number>();
  readonly frameLimits = new Map<string, number>();
  readonly missingFrames = new Map<string, MissingFrame[]>();
  dependenciesValue: DependencyStatus[] = [dependency('ffmpeg', true), dependency('ffprobe', true)];
  hasAudio = true;
  failFromFrame = false;

  probe(input: MediaProbeInput): Promise<Result<MediaProbe, AppError>> {
    this.mediaProbeInputs.push(input);
    const failure = this.probeFailures.get(input.videoPath);
    if (failure !== undefined) return Promise.resolve({ ok: false, error: failure });
    const location = this.locations.get(input.videoPath);
    const dims = this.dimensions.get(input.videoPath);
    return Promise.resolve(ok({
      duration: this.durations.get(input.videoPath) ?? null,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      rotation: null,
      gpsLat: location?.gpsLat ?? null,
      gpsLon: location?.gpsLon ?? null,
      createdAtUtc: this.createdAtUtc.get(input.videoPath) ?? null,
    }));
  }

  async extractFrames(input: Parameters<MediaPort['extractFrames']>[0]): Promise<Result<FrameExtraction, AppError>> {
    this.frameInputs.push(input);
    const failure = this.frameFailures.get(input.videoPath);
    if (failure !== undefined && input.frameCount >= (this.frameFailureMinFrameCount.get(input.videoPath) ?? 0)) {
      return { ok: false, error: failure };
    }
    const framesAvailable = Math.min(input.frameCount, this.frameLimits.get(input.videoPath) ?? input.frameCount);
    const paths = Array.from({ length: framesAvailable }, (_value, index) =>
      path.join(input.outputDirectory, `frame-${String(index + 1).padStart(3, '0')}.jpg`),
    );
    const missingFrames = this.missingFrames.get(input.videoPath);
    const extraction = missingFrames === undefined ? { framePaths: paths } : { framePaths: paths, missingFrames };
    if (this.fs === undefined) return ok(extraction);
    const ensured = await this.fs.ensureDirectory(input.outputDirectory);
    if (!ensured.ok) return ensured;
    for (const framePath of paths) {
      const written = await this.fs.writeTextFile(framePath, 'frame');
      if (!written.ok) return written;
    }
    return ok(extraction);
  }

  extractAudio(input: { videoPath: string; outputPath: string }): Promise<Result<{ hasAudio: boolean; audioPath: string | null }, AppError>> {
    this.audioInputs.push(input);
    return Promise.resolve(ok({ hasAudio: this.hasAudio, audioPath: this.hasAudio ? input.outputPath : null }));
  }

  async thumbnail(input: ThumbnailInput): Promise<Result<ThumbnailGeneration, AppError>> {
    this.thumbnailInputs.push(input);
    if (this.fs === undefined) {
      const skipped = this.thumbnails.has(input.thumbnailPath) && !input.force;
      this.thumbnails.add(input.thumbnailPath);
      return ok({ path: input.thumbnailPath, generated: !skipped, skipped });
    }
    const existing = await isNonEmptyFile(this.fs, input.thumbnailPath);
    if (existing.ok && existing.value && !input.force) {
      return ok({ path: input.thumbnailPath, generated: false, skipped: true });
    }
    const written = await this.fs.writeTextFile(input.thumbnailPath, 'thumbnail');
    if (!written.ok) return written;
    return ok({ path: input.thumbnailPath, generated: true, skipped: false });
  }

  async thumbnailFromFrame(input: ThumbnailFromFrameInput): Promise<Result<ThumbnailGeneration, AppError>> {
    this.thumbnailFromFrameInputs.push(input);
    if (this.failFromFrame) {
      return { ok: false, error: appError('processing_error', 'Failed to generate thumbnail from frame') };
    }
    if (this.fs !== undefined) {
      const existing = await isNonEmptyFile(this.fs, input.thumbnailPath);
      if (existing.ok && existing.value && !input.force) {
        return ok({ path: input.thumbnailPath, generated: false, skipped: true });
      }
      const written = await this.fs.writeTextFile(input.thumbnailPath, 'thumbnail');
      if (!written.ok) return written;
      return ok({ path: input.thumbnailPath, generated: true, skipped: false });
    }
    return ok({ path: input.thumbnailPath, generated: true, skipped: false });
  }

  dependencies(): Promise<Result<DependencyStatus[], AppError>> {
    return Promise.resolve(ok(this.dependenciesValue));
  }
}

export class InMemoryFaceEngine implements FaceEnginePort {
  dependencyValue: DependencyStatus = dependency('faces', true);
  readonly cropWrites: string[] = [];
  loadCalls = 0;
  detectCalls = 0;

  load(): Promise<Result<void, AppError>> {
    this.loadCalls += 1;
    return Promise.resolve(ok(undefined));
  }

  detect(): Promise<Result<FaceDetection[], AppError>> {
    this.detectCalls += 1;
    return Promise.resolve(ok([]));
  }

  align(frame: FaceFrameInput | string, detection: FaceDetection): Promise<Result<AlignedFaceCrop, AppError>> {
    const normalized: FaceFrameInput = typeof frame === 'string' ? { kind: 'image-path', frameJpegPath: frame } : frame;
    return Promise.resolve(ok({ frame: normalized, detection, width: 112, height: 112, data: new Uint8Array(112 * 112 * 3) }));
  }

  embed(): Promise<Result<Float32Array, AppError>> {
    return Promise.resolve(ok(new Float32Array(128)));
  }

  writeCrop(_alignedCrop: AlignedFaceCrop, outputPath: string): Promise<Result<void, AppError>> {
    this.cropWrites.push(outputPath);
    return Promise.resolve(ok(undefined));
  }

  dispose(): Promise<Result<void, AppError>> {
    return Promise.resolve(ok(undefined));
  }

  dependency(): Promise<Result<DependencyStatus, AppError>> {
    return Promise.resolve(ok(this.dependencyValue));
  }
}

export class InMemoryTranscriber implements TranscriberPort {
  dependencyValue: DependencyStatus = dependency('whisper', true);
  readonly inputs: TranscribeInput[] = [];
  readonly dependencyInputs: Array<{
    mode: AppConfig['whisper_mode'];
    model: WhisperModelName;
    binaryPath?: string | undefined;
  } | undefined> = [];
  transcript = 'transcript';
  filteredSegments = 0;

  constructor(private readonly fs: FileSystemPort = new InMemoryFileSystem()) {}

  async transcribe(input: TranscribeInput): Promise<Result<TranscriptionOutput, AppError>> {
    this.inputs.push(input);
    const written = await this.fs.writeTextFile(input.transcriptPath, this.transcript);
    if (!written.ok) return written;
    return ok({ transcriptPath: input.transcriptPath, content: this.transcript, filteredSegments: this.filteredSegments });
  }

  dependency(input?: {
    mode: AppConfig['whisper_mode'];
    model: WhisperModelName;
    binaryPath?: string | undefined;
  }): Promise<Result<DependencyStatus, AppError>> {
    this.dependencyInputs.push(input);
    return Promise.resolve(ok(this.dependencyValue));
  }
}

export class InMemoryAnalyzer implements AnalyzerPort {
  analysisPromptVersion = 1;

  promptVersion(): number {
    return this.analysisPromptVersion;
  }

  dependencyValue: DependencyStatus = dependency('claude', true);
  analyzeError: AppError | null = null;
  readonly dependencyInputs: Array<AppConfig['analyzer_backend'] | null> = [];
  readonly dependencyProviders: Array<AnalyzerProviderConfig | null> = [];
  readonly inputs: Array<{
    videoPath: string;
    framePaths: string[];
    transcript: string | null;
    backend: AppConfig['analyzer_backend'];
    localModel: string;
    timeoutSeconds: number;
    verbose: boolean;
    outputLanguage: AppConfig['output_language'];
    tagLanguage: AppConfig['tag_language'];
    uiLanguage?: AppConfig['ui_language'] | undefined;
  }> = [];
  rawResponse = 'DESCRIPTION: A useful clip.\nFILENAME: useful-clip';
  usage: GeminiUsageAccounting | undefined = undefined;
  transcript: AnalyzerTranscript | null | undefined = undefined;

  analyze(input: {
    videoPath: string;
    framePaths: string[];
    transcript: string | null;
    backend: AppConfig['analyzer_backend'];
    localModel: string;
    timeoutSeconds: number;
    verbose: boolean;
    outputLanguage: AppConfig['output_language'];
    tagLanguage: AppConfig['tag_language'];
    uiLanguage?: AppConfig['ui_language'] | undefined;
  }): Promise<Result<AnalysisOutput, AppError>> {
    this.inputs.push(input);
    if (this.analyzeError !== null) return Promise.resolve({ ok: false, error: this.analyzeError });
    return Promise.resolve(ok({ rawResponse: this.rawResponse, usage: this.usage, transcript: this.transcript }));
  }

  readonly analyzePhotosCalls: AnalyzePhotosInput[] = [];
  photoCallScripts: readonly (
    | { kind: 'ok'; rawResponse: string; usage?: GeminiUsageAccounting | undefined }
    | { kind: 'error'; error: AppError }
    | undefined
  )[] = [];

  analyzePhotos(input: AnalyzePhotosInput): Promise<Result<AnalyzePhotosOutput, AppError>> {
    const callNumber = this.analyzePhotosCalls.length;
    this.analyzePhotosCalls.push(input);
    const script = this.photoCallScripts[callNumber];
    if (script?.kind === 'error') return Promise.resolve({ ok: false, error: script.error });
    if (script?.kind === 'ok') return Promise.resolve(ok({ rawResponse: script.rawResponse, usage: script.usage }));
    const elements = input.items.map((item, index) => ({
      index: index + 1,
      description: `photo:${item.fingerprint}`,
      tags: ['tag'],
      scene: 'other',
      quality: 'good',
    }));
    return Promise.resolve(ok({ rawResponse: JSON.stringify(elements) }));
  }

  dependency(input?: {
    backend: AppConfig['analyzer_backend'];
    provider?: AnalyzerProviderConfig | undefined;
  }): Promise<Result<DependencyStatus, AppError>> {
    this.dependencyInputs.push(input?.backend ?? null);
    this.dependencyProviders.push(input?.provider ?? null);
    return Promise.resolve(ok(this.dependencyValue));
  }
}

export class InMemoryProviders implements ProvidersPort {
  readonly tested: AnalyzerProviderConfig[] = [];

  test(config: AnalyzerProviderConfig): Promise<Result<ProviderTestResult, AppError>> {
    this.tested.push(config);
    if (config.family !== 'harness') {
      return Promise.resolve({ ok: false, error: appError('invalid_config_value', 'Expected harness provider') });
    }
    return Promise.resolve(ok({
      family: 'harness',
      providerId: config.providerId,
      available: true,
      version: '1.0.0',
      latencyMs: 1,
      message: 'Available',
    }));
  }
}

export class InMemoryLocalAi implements LocalAiRuntimePort {
  machineValue: MachineProfile = { platform: 'darwin', arch: 'arm64', ramGb: 16 };
  statusValue: LocalAiRuntimeStatus = { runtimeUp: true, runtimeVersion: '1.0.0', installedModels: [] };
  dependencyValue: DependencyStatus = dependency('ollama', true);
  pulled: string[] = [];
  removed: string[] = [];
  stopped = false;
  beforeRuntimeReady: (() => void) | null = null;

  machine(): Promise<Result<MachineProfile, AppError>> {
    return Promise.resolve(ok(this.machineValue));
  }

  status(): Promise<Result<LocalAiRuntimeStatus, AppError>> {
    return Promise.resolve(ok(this.statusValue));
  }

  ensure(): Promise<Result<{ baseUrl: string }, AppError>> {
    return Promise.resolve(ok({ baseUrl: 'http://127.0.0.1:11434' }));
  }

  async pull(
    tag: string,
    options?: {
      onRuntimeReady?: (() => Promise<Result<void, AppError>>) | undefined;
      onProgress?: ((progress: LocalAiPullProgress) => void) | undefined;
    },
  ): Promise<Result<{ tag: string; status: 'installed' }, AppError>> {
    this.pulled.push(tag);
    this.beforeRuntimeReady?.();
    const ready = await options?.onRuntimeReady?.();
    if (ready !== undefined && !ready.ok) return ready;
    options?.onProgress?.({ tag, status: 'success', completed: 1, total: 1, percentage: 100 });
    return ok({ tag, status: 'installed' });
  }

  rm(tag: string): Promise<Result<{ tag: string; status: 'removed' }, AppError>> {
    this.removed.push(tag);
    return Promise.resolve(ok({ tag, status: 'removed' }));
  }

  stopManagedDaemon(): Promise<Result<{ stopped: boolean }, AppError>> {
    this.stopped = true;
    return Promise.resolve(ok({ stopped: true }));
  }

  dependency(): Promise<Result<DependencyStatus, AppError>> {
    return Promise.resolve(ok(this.dependencyValue));
  }
}

export class InMemoryDownloads implements ModelDownloadPort {
  readonly downloaded = new Set<WhisperModelName>();
  readonly downloadedArtifacts = new Set<string>();
  readonly fileArtifactSizes = new Map<string, number>();
  readonly fileArtifactHashes = new Map<string, string>();

  whisperModelPath(model: WhisperModelName): string {
    return `/models/${model}.bin`;
  }

  fileArtifactPath(artifact: FileArtifact): string {
    return `/models/artifacts/${artifact.filename}`;
  }

  async isFileArtifactDownloaded(artifact: FileArtifact): Promise<Result<boolean, AppError>> {
    const status = await this.fileArtifactStatus(artifact);
    if (!status.ok) return status;
    return ok(status.value.valid);
  }

  fileArtifactStatus(artifact: FileArtifact): Promise<Result<FileArtifactStatus, AppError>> {
    if (!this.downloadedArtifacts.has(artifact.id)) {
      return Promise.resolve(ok({
        downloaded: false,
        valid: false,
        sizeBytes: null,
        sha256: null,
        reason: 'File is missing.',
        remedy: fileArtifactRemedy(artifact),
      }));
    }
    const sizeBytes = this.fileArtifactSizes.get(artifact.id) ?? artifact.bytes;
    if (artifact.bytes !== null && sizeBytes !== artifact.bytes) {
      return Promise.resolve(ok({
        downloaded: true,
        valid: false,
        sizeBytes,
        sha256: null,
        reason: `Expected ${String(artifact.bytes)} bytes but found ${String(sizeBytes)}.`,
        remedy: fileArtifactRemedy(artifact),
      }));
    }
    const sha256 = this.fileArtifactHashes.get(artifact.id) ?? artifact.sha256;
    if (sha256 !== artifact.sha256) {
      return Promise.resolve(ok({
        downloaded: true,
        valid: false,
        sizeBytes,
        sha256,
        reason: fileArtifactChecksumReason(artifact),
        remedy: fileArtifactRemedy(artifact),
      }));
    }
    return Promise.resolve(ok({
      downloaded: true,
      valid: true,
      sizeBytes,
      sha256,
      reason: null,
      remedy: null,
    }));
  }

  deleteFileArtifact(artifact: FileArtifact): Promise<Result<{ deleted: boolean }, AppError>> {
    return Promise.resolve(ok({ deleted: this.downloadedArtifacts.delete(artifact.id) }));
  }

  downloadFileArtifact(
    artifact: FileArtifact,
    options: { force: boolean; onProgress?: (progress: FileArtifactDownloadProgress) => void; signal?: AbortSignal | undefined },
  ): Promise<Result<{ artifactId: FileArtifact['id']; path: string; downloaded: boolean; skipped: boolean; sizeBytes?: number }, AppError>> {
    const artifactPath = this.fileArtifactPath(artifact);
    if (this.downloadedArtifacts.has(artifact.id) && !options.force) {
      return Promise.resolve(ok({ artifactId: artifact.id, path: artifactPath, downloaded: false, skipped: true }));
    }
    this.downloadedArtifacts.add(artifact.id);
    if (artifact.bytes !== null) this.fileArtifactSizes.set(artifact.id, artifact.bytes);
    this.fileArtifactHashes.set(artifact.id, artifact.sha256);
    options.onProgress?.({ artifactId: artifact.id, downloadedBytes: artifact.bytes ?? 0, totalBytes: artifact.bytes, percentage: 100, speed: 0 });
    return Promise.resolve(ok({ artifactId: artifact.id, path: artifactPath, downloaded: true, skipped: false }));
  }

  isWhisperModelDownloaded(model: WhisperModelName): Promise<Result<boolean, AppError>> {
    return Promise.resolve(ok(this.downloaded.has(model)));
  }

  downloadWhisperModel(
    model: WhisperModelName,
    options: { force: boolean },
  ): Promise<Result<{ model: WhisperModelName; path: string; downloaded: boolean; skipped: boolean; sizeBytes?: number }, AppError>> {
    if (this.downloaded.has(model) && !options.force) {
      return Promise.resolve(ok({ model, path: this.whisperModelPath(model), downloaded: false, skipped: true }));
    }
    this.downloaded.add(model);
    return Promise.resolve(ok({ model, path: this.whisperModelPath(model), downloaded: true, skipped: false }));
  }

  deleteWhisperModel(
    model: WhisperModelName,
    options: { force: boolean },
  ): Promise<Result<{ model: WhisperModelName; path: string; deleted: boolean }, AppError>> {
    if (!options.force) return Promise.resolve({ ok: false, error: appError('confirmation_required', 'Force required') });
    if (!this.downloaded.has(model)) {
      return Promise.resolve({ ok: false, error: appError('model_not_found', `Model not found: ${model}`) });
    }
    this.downloaded.delete(model);
    return Promise.resolve(ok({ model, path: this.whisperModelPath(model), deleted: true }));
  }
}

export class InMemoryJobs implements JobsPort {
  private readonly records = new Map<string, JobRecord>();
  private nextId = 1;
  private readonly heldClaims = new Set<string>();
  private readonly waiters = new Map<string, Array<() => void>>();
  readonly progressEvents: JobProgress[] = [];

  addJob(record: JobRecord): void {
    this.records.set(record.jobId, record);
  }

  async enqueue(input: {
    kind: JobKind;
    payload: unknown;
    resourceKey?: string | undefined;
    run?: (context: JobExecutionContext) => Promise<Result<unknown, AppError>>;
  }): Promise<Result<{ jobId: string }, AppError>> {
    if (input.resourceKey !== undefined && this.isResourceBusy(input.resourceKey)) {
      return {
        ok: false,
        error: appError('conflict', `A ${input.kind} job is already running for ${input.resourceKey}`),
      };
    }
    const jobId = `job-${this.nextId}`;
    this.nextId += 1;
    this.records.set(jobId, {
      jobId,
      kind: input.kind,
      status: 'queued',
      progress: null,
      progressEvents: [],
      error: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      resourceKey: input.resourceKey,
    });
    if (input.run !== undefined) {
      const queued = this.records.get(jobId);
      if (queued === undefined) return ok({ jobId });
      this.records.set(jobId, {
        ...queued,
        jobId,
        kind: input.kind,
        status: 'running',
        progress: null,
        error: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      const result = await input.run({
        signal: new AbortController().signal,
        reportProgress: (progress) => {
          this.progressEvents.push(progress);
          const record = this.records.get(jobId);
          if (record !== undefined) {
            const sequence = record.progressEvents.length + 1;
            this.records.set(jobId, {
              ...record,
              progress,
              progressEvents: [...record.progressEvents, { sequence, progress }],
              updatedAt: '2026-01-01T00:00:00.000Z',
            });
          }
          return Promise.resolve(ok(undefined));
        },
      });
      const record = this.records.get(jobId);
      if (record !== undefined) {
        this.records.set(jobId, {
          ...record,
          status: result.ok ? 'completed' : 'failed',
          result: result.ok ? result.value : undefined,
          error: result.ok ? null : result.error,
          updatedAt: '2026-01-01T00:00:00.000Z',
        });
        if (record.resourceKey !== undefined) this.wakeNextWaiter(record.resourceKey);
      }
    }
    return ok({ jobId });
  }

  get(jobId: string): Promise<Result<JobRecord | null, AppError>> {
    return Promise.resolve(ok(this.records.get(jobId) ?? null));
  }

  waitForJob(jobId: string): Promise<Result<JobRecord | null, AppError>> {
    return this.get(jobId);
  }

  list(): Promise<Result<JobRecord[], AppError>> {
    return Promise.resolve(ok([...this.records.values()]));
  }

  cancel(jobId: string): Promise<Result<{ jobId: string; cancelled: boolean }, AppError>> {
    const record = this.records.get(jobId);
    if (record === undefined) return Promise.resolve(ok({ jobId, cancelled: false }));
    this.records.set(jobId, { ...record, status: 'cancelled', updatedAt: '2026-01-01T00:00:01.000Z' });
    if (record.resourceKey !== undefined) this.wakeNextWaiter(record.resourceKey);
    return Promise.resolve(ok({ jobId, cancelled: true }));
  }

  onSettled(jobId: string, callback: () => void | Promise<void>): void {
    const record = this.records.get(jobId);
    const terminal = record !== undefined
      && (record.status === 'completed' || record.status === 'failed' || record.status === 'cancelled');
    if (terminal) void callback();
  }

  async acquireResource(key: string, signal?: AbortSignal | undefined, onWait?: () => Promise<Result<void, AppError>>): Promise<Result<() => void, AppError>> {
    if (signal?.aborted === true) {
      return Promise.resolve({ ok: false, error: appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE) });
    }
    if (!this.isResourceBusy(key)) {
      this.heldClaims.add(key);
      return Promise.resolve(ok(this.claimRelease(key)));
    }
    if (onWait !== undefined) {
      const reported = await onWait();
      if (!reported.ok) return reported;
      return this.acquireResource(key, signal);
    }
    return new Promise((resolve) => {
      const waiter = (): void => {
        this.heldClaims.add(key);
        resolve(ok(this.claimRelease(key)));
      };
      const queue = this.waiters.get(key) ?? [];
      queue.push(waiter);
      this.waiters.set(key, queue);
      if (signal !== undefined) {
        signal.addEventListener('abort', () => {
          const pending = this.waiters.get(key);
          if (pending === undefined) return;
          const index = pending.indexOf(waiter);
          if (index === -1) return;
          pending.splice(index, 1);
          resolve({ ok: false, error: appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE) });
        }, { once: true });
      }
    });
  }

  private isResourceBusy(key: string): boolean {
    if (this.heldClaims.has(key)) return true;
    return [...this.records.values()].some((record) =>
      record.resourceKey === key && (record.status === 'queued' || record.status === 'running'));
  }

  private claimRelease(key: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.heldClaims.delete(key);
      this.wakeNextWaiter(key);
    };
  }

  private wakeNextWaiter(key: string): void {
    const queue = this.waiters.get(key);
    if (queue === undefined || queue.length === 0) return;
    const next = queue.shift();
    if (queue.length === 0) this.waiters.delete(key);
    next?.();
  }
}

export const videoFixture = (overrides: Partial<Video> = {}): Video => ({
  id: overrides.id ?? 1,
  originalPath: overrides.originalPath ?? '/work/clip.mp4',
  originalName: overrides.originalName ?? 'clip.mp4',
  newName: overrides.newName ?? null,
  fileHash: overrides.fileHash ?? 'hash-1',
  status: overrides.status ?? 'pending',
  createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
  updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00.000Z',
  errorMessage: overrides.errorMessage ?? null,
});

export class InMemoryGlobalCatalogStore implements GlobalCatalogStore {
  private readonly folders = new Map<string, CatalogFolder>();
  private readonly files = new Map<string, CatalogFile>();
  private readonly analyses = new Map<string, CatalogAnalysis>();
  private readonly variants = new Map<string, CatalogVariant>();
  private readonly variantLanguageResolutions = new Map<string, AnalysisLanguageResolution>();
  private readonly selectedConfigIds = new Map<string, string>();
  private readonly folderDefaultVariants = new Map<string, string>();
  private readonly aliases = new Map<string, string>();
  private readonly people = new Map<string, Person>();
  private readonly faceObservations = new Map<string, FaceObservation>();
  readonly faceIndexState = new Map<string, { completedAt: string; engineVersion: number }>();
  readonly petIndexState = new Map<string, { completedAt: string; engineVersion: number }>();
  readonly driveRuns = new Map<string, DriveRunRecord>();
  deleteFaceObservationsForFileCalls = 0;

  constructor(private readonly path = '/home/.ai-video-cataloger/catalog.db') {}

  flushCount = 0;

  databasePath(): string {
    return this.path;
  }

  durabilityStatus(): ReturnType<GlobalCatalogStore['durabilityStatus']> {
    return { degraded: false, pendingWrites: false, lastErrorCode: null };
  }

  snapshotTo(): Promise<Result<{ sizeBytes: number; schemaVersion: number }, AppError>> {
    return Promise.resolve(ok({ sizeBytes: 0, schemaVersion: GLOBAL_CATALOG_SCHEMA_VERSION }));
  }

  flush(): Promise<Result<void, AppError>> {
    if (this.batchDepth > 0) return Promise.resolve({ ok: false, error: appError('internal', 'Flush inside batch') });
    this.flushCount += 1;
    return Promise.resolve(ok(undefined));
  }

  dispose(): Promise<Result<void, AppError>> {
    return Promise.resolve(ok(undefined));
  }

  batchDepth = 0;

  async withBatch<T>(operation: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> {
    const people = new Map(this.people);
    const observations = new Map(this.faceObservations);
    const decisions = [...this.peoplePairDecisions];
    this.batchDepth += 1;
    try {
      const result = await operation();
      if (!result.ok) {
        this.people.clear();
        for (const [id, person] of people) this.people.set(id, person);
        this.faceObservations.clear();
        for (const [id, observation] of observations) this.faceObservations.set(id, observation);
        this.peoplePairDecisions = decisions;
      }
      return result;
    } finally { this.batchDepth -= 1; }
  }

  lockStatus(): Promise<Result<CatalogLockSnapshot, AppError>> {
    return Promise.resolve(ok({ writable: true, owner: null, blockedBy: null, warnings: [] }));
  }

  acquireWriteLock(): Promise<Result<CatalogLockSnapshot, AppError>> {
    return Promise.resolve(ok({ writable: true, owner: null, blockedBy: null, warnings: [] }));
  }

  leaseCount = 0;

  acquireLease(): Promise<Result<void, AppError>> {
    this.leaseCount += 1;
    return Promise.resolve(ok(undefined));
  }

  releaseLease(): Promise<Result<void, AppError>> {
    if (this.leaseCount > 0) this.leaseCount -= 1;
    return Promise.resolve(ok(undefined));
  }

  listFolders(): Promise<Result<CatalogFolder[], AppError>> {
    return Promise.resolve(ok([...this.folders.values()]));
  }

  getFolder(folderId: string): Promise<Result<CatalogFolder | null, AppError>> {
    return Promise.resolve(ok(this.folders.get(folderId) ?? null));
  }

  upsertFolder(folder: CatalogFolder): Promise<Result<void, AppError>> {
    this.folders.set(folder.folderId, { ...folder, currentPath: canonicalPath(folder.currentPath) });
    return Promise.resolve(ok(undefined));
  }

  getFile(fingerprint: string): Promise<Result<CatalogFile | null, AppError>> {
    return Promise.resolve(ok(this.files.get(fingerprint) ?? null));
  }

  upsertFile(file: CatalogFile): Promise<Result<void, AppError>> {
    this.files.set(file.fingerprint, { ...file, fileName: canonicalPath(file.fileName), hiddenAt: file.hiddenAt ?? null });
    return Promise.resolve(ok(undefined));
  }

  setHidden(fingerprints: readonly string[], hiddenAt: number | null): Promise<Result<{ changed: number; unchanged: number }, AppError>> {
    let changed = 0;
    let unchanged = 0;
    for (const fingerprint of new Set(fingerprints)) {
      const file = this.files.get(fingerprint);
      if (file === undefined) continue;
      const current = file.hiddenAt ?? null;
      if ((hiddenAt === null && current === null) || (hiddenAt !== null && current !== null)) {
        unchanged += 1;
        continue;
      }
      this.files.set(fingerprint, { ...file, hiddenAt });
      changed += 1;
    }
    return Promise.resolve(ok({ changed, unchanged }));
  }

  listHiddenFingerprints(): Promise<Result<string[], AppError>> {
    const fingerprints = [...this.files.values()]
      .filter((file) => (file.hiddenAt ?? null) !== null)
      .map((file) => file.fingerprint)
      .sort(compareUtf8Bytes);
    return Promise.resolve(ok(fingerprints));
  }

  getAnalysis(fingerprint: string): Promise<Result<CatalogAnalysis | null, AppError>> {
    return Promise.resolve(ok(this.analyses.get(fingerprint) ?? null));
  }

  upsertAnalysis(analysis: CatalogAnalysis): Promise<Result<void, AppError>> {
    const stored = {
      ...analysis,
      tags: analysis.tags.map((tag) => this.aliases.get(tag) ?? tag),
    };
    this.analyses.set(analysis.fingerprint, stored);
    const file = this.files.get(analysis.fingerprint);
    this.variants.set(`${analysis.fingerprint}\u0000${LEGACY_CONFIG_ID}`, {
      ...stored,
      configId: LEGACY_CONFIG_ID,
      descriptor: null,
      analyzer: file?.analyzer ?? null,
      model: file?.model ?? null,
      createdAt: file?.processedAt ?? '1970-01-01T00:00:00.000Z',
      usage: null,
      resolvedOutputLanguage: null,
      resolvedTagLanguage: null,
    });
    if (!this.selectedConfigIds.has(analysis.fingerprint)) {
      this.selectedConfigIds.set(analysis.fingerprint, LEGACY_CONFIG_ID);
    }
    return Promise.resolve(ok(undefined));
  }

  listVariants(fingerprint: string): Promise<Result<CatalogVariant[], AppError>> {
    return Promise.resolve(ok([...this.variants.values()].filter((variant) => variant.fingerprint === fingerprint)));
  }

  getVariant(fingerprint: string, configId: string): Promise<Result<CatalogVariant | null, AppError>> {
    return Promise.resolve(ok(this.variants.get(`${fingerprint}\u0000${configId}`) ?? null));
  }

  upsertVariant(variant: CatalogVariant, languageResolution?: AnalysisLanguageResolution): Promise<Result<void, AppError>> {
    const key = `${variant.fingerprint}\u0000${variant.configId}`;
    this.variants.set(key, {
      ...variant,
      resolvedOutputLanguage: languageResolution?.outputLanguage ?? variant.resolvedOutputLanguage,
      resolvedTagLanguage: languageResolution?.tagLanguage ?? variant.resolvedTagLanguage,
    });
    if (languageResolution !== undefined) this.variantLanguageResolutions.set(key, languageResolution);
    if (!this.analyses.has(variant.fingerprint)) this.analyses.set(variant.fingerprint, variant);
    return Promise.resolve(ok(undefined));
  }

  getVariantLanguageResolution(fingerprint: string, configId: string): Promise<Result<AnalysisLanguageResolution | null, AppError>> {
    return Promise.resolve(ok(this.variantLanguageResolutions.get(`${fingerprint}\u0000${configId}`) ?? null));
  }

  async deleteVariant(fingerprint: string, configId: string): Promise<Result<void, AppError>> {
    const variants = [...this.variants.values()].filter((variant) => variant.fingerprint === fingerprint);
    if (variants.some((variant) => variant.configId === configId) && variants.length === 1) {
      return { ok: false, error: appError('conflict', 'Cannot delete the last analysis variant') };
    }
    const selected = await this.getSelectedConfigId(fingerprint);
    const key = `${fingerprint}\u0000${configId}`;
    this.variants.delete(key);
    this.variantLanguageResolutions.delete(key);
    if (selected.ok && selected.value === configId) {
      const promoted = variants
        .filter((variant) => variant.configId !== configId)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId))[0];
      if (promoted !== undefined) {
        this.selectedConfigIds.set(fingerprint, promoted.configId);
        this.analyses.set(fingerprint, promoted);
      }
    }
    return ok(undefined);
  }

  clearAnalysisVariants(fingerprint: string): Promise<Result<void, AppError>> {
    for (const [key, variant] of this.variants) {
      if (variant.fingerprint === fingerprint) {
        this.variants.delete(key);
        this.variantLanguageResolutions.delete(key);
      }
    }
    this.analyses.delete(fingerprint);
    this.selectedConfigIds.delete(fingerprint);
    return Promise.resolve(ok(undefined));
  }

  setSelectedVariant(fingerprint: string, configId: string | null): Promise<Result<void, AppError>> {
    if (configId === null) {
      this.selectedConfigIds.delete(fingerprint);
      return Promise.resolve(ok(undefined));
    }
    const variant = this.variants.get(`${fingerprint}\u0000${configId}`);
    if (variant !== undefined) {
      this.selectedConfigIds.set(fingerprint, configId);
      this.analyses.set(fingerprint, variant);
    }
    return Promise.resolve(ok(undefined));
  }

  getSelectedConfigId(fingerprint: string): Promise<Result<string | null, AppError>> {
    const explicit = this.selectedConfigIds.get(fingerprint);
    if (explicit !== undefined && this.variants.has(`${fingerprint}\u0000${explicit}`)) {
      return Promise.resolve(ok(explicit));
    }
    const file = this.files.get(fingerprint);
    const folderDefault = file === undefined ? undefined : this.folderDefaultVariants.get(file.folderId);
    if (folderDefault !== undefined && this.variants.has(`${fingerprint}\u0000${folderDefault}`)) {
      return Promise.resolve(ok(folderDefault));
    }
    const newest = [...this.variants.values()]
      .filter((variant) => variant.fingerprint === fingerprint)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId))[0];
    return Promise.resolve(ok(newest?.configId ?? null));
  }

  getExplicitSelectedConfigId(fingerprint: string): Promise<Result<string | null, AppError>> {
    return Promise.resolve(ok(this.selectedConfigIds.get(fingerprint) ?? null));
  }

  getFolderDefaultConfigId(folderId: string): Promise<Result<string | null, AppError>> {
    return Promise.resolve(ok(this.folderDefaultVariants.get(folderId) ?? null));
  }

  setFolderDefaultVariant(folderId: string, configId: string | null): Promise<Result<void, AppError>> {
    if (configId === null) this.folderDefaultVariants.delete(folderId);
    else this.folderDefaultVariants.set(folderId, configId);
    return Promise.resolve(ok(undefined));
  }

  listAnalyzedFileLocations(fingerprints: readonly string[]): Promise<Result<AnalyzedFileLocation[], AppError>> {
    const locations = [...new Set(fingerprints)]
      .map((fingerprint) => {
        const file = this.files.get(fingerprint);
        const analysis = this.analyses.get(fingerprint);
        if (file === undefined || analysis === undefined) return null;
        return {
          fingerprint,
          folderId: file.folderId,
          fileName: file.fileName,
          finalName: analysis.finalName,
          folderPath: this.folders.get(file.folderId)?.currentPath ?? null,
        };
      })
      .filter((location): location is AnalyzedFileLocation => location !== null)
      .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint));
    return Promise.resolve(ok(locations));
  }

  private readonly gridThumbnailStates = new Map<string, GridThumbnailState>();

  listGridThumbnailCandidates(outputPaths: readonly string[], generationVersion: number): Promise<Result<string[], AppError>> {
    return Promise.resolve(ok(outputPaths.filter((outputPath) => {
      const state = this.gridThumbnailStates.get(outputPath);
      return state === undefined || state.generationVersion !== generationVersion || !state.primary;
    })));
  }

  getGridThumbnail(outputPath: string): Promise<Result<GridThumbnailState | null, AppError>> {
    return Promise.resolve(ok(this.gridThumbnailStates.get(outputPath) ?? null));
  }

  deleteGridThumbnail(outputPath: string): Promise<Result<void, AppError>> {
    this.gridThumbnailStates.delete(outputPath);
    return Promise.resolve(ok(undefined));
  }

  recordGridThumbnail(state: GridThumbnailState): Promise<Result<void, AppError>> {
    this.gridThumbnailStates.set(state.outputPath, state);
    return Promise.resolve(ok(undefined));
  }

  listVideoThumbnailFingerprints(folderPath: string): Promise<Result<{ fingerprint: string; fileName: string; finalName: string | null }[], AppError>> {
    const folder = [...this.folders.values()].find((folder) => folder.currentPath === folderPath);
    return Promise.resolve(ok([...this.files.values()].filter((file) => file.folderId === folder?.folderId)
      .map((file) => ({ fingerprint: file.fingerprint, fileName: file.fileName, finalName: this.analyses.get(file.fingerprint)?.finalName ?? null }))));
  }

  listFolderRecords(folderId: string): Promise<Result<CatalogFileRecord[], AppError>> {
    const records = [...this.files.values()]
      .filter((file) => file.folderId === folderId)
      .map((file) => ({ file, analysis: this.analyses.get(file.fingerprint) ?? null }));
    return Promise.resolve(ok(records));
  }

  listTags(): Promise<Result<CatalogTagSummary[], AppError>> {
    const counts = new Map<string, number>();
    for (const analysis of this.analyses.values()) {
      for (const tag of analysis.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return Promise.resolve(ok([...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))));
  }

  aliasTag(input: { from: string; to: string }): Promise<Result<CatalogTagAliasResult, AppError>> {
    let remappedFiles = 0;
    for (const analysis of this.analyses.values()) {
      if (!analysis.tags.includes(input.from)) continue;
      remappedFiles += 1;
      const tags = analysis.tags.map((tag) => tag === input.from ? input.to : tag);
      this.analyses.set(analysis.fingerprint, { ...analysis, tags: [...new Set(tags)] });
    }
    this.aliases.set(input.from, input.to);
    return Promise.resolve(ok({ alias: input.from, canonical: input.to, remappedFiles }));
  }

  listTagAliases(): Promise<Result<CatalogTagAlias[], AppError>> {
    return Promise.resolve(ok([...this.aliases.entries()]
      .map(([alias, canonical]) => ({ alias, canonical }))
      .sort((left, right) => left.alias.localeCompare(right.alias))));
  }

  expandTagTerms(terms: readonly string[]): Promise<Result<TagTermExpansion[], AppError>> {
    const expansions = terms.flatMap((term) => {
      const canonical = this.aliases.get(term) ?? term;
      const group = new Set<string>([canonical]);
      for (const [alias, target] of this.aliases.entries()) {
        if (target === canonical) group.add(alias);
      }
      group.delete(term);
      return group.size === 0 ? [] : [{ term, equivalents: [...group].sort((left, right) => left.localeCompare(right)) }];
    });
    return Promise.resolve(ok(expansions));
  }

  lastSearchInput: CatalogSearchInput | null = null;

  search(input: CatalogSearchInput): Promise<Result<CatalogSearchResults, AppError>> {
    this.lastSearchInput = input;
    const matched = [...this.files.values()]
      .map((file) => {
        const analysis = this.analyses.get(file.fingerprint) ?? null;
        const folder = this.folders.get(file.folderId);
        if (folder === undefined) return null;
        if (!this.searchRowPassesFilters(file, analysis, input.filters, folder.folderId)) return null;
        if (input.match === null) {
          return this.searchRowFor(file, analysis, folder, 0);
        }
        const searchable = [
          file.fileName,
          analysis?.finalName ?? '',
          analysis?.description ?? '',
          analysis?.transcript ?? '',
          ...(analysis?.tags ?? []),
        ].join(' ').toLocaleLowerCase();
        const matches = input.rankingTerms.every((term) => searchable.includes(term.toLocaleLowerCase()));
        if (!matches) return null;
        return this.searchRowFor(file, analysis, folder, scoreFor(file, analysis, input.rankingTerms));
      })
      .filter((row): row is CatalogSearchRow => row !== null);

    const sort = input.sort;
    const sorted = sort === 'relevance'
      ? [...matched].sort((left, right) => right.score - left.score || left.fileName.localeCompare(right.fileName))
      : sortFakeSearchRows(matched, sort);
    const anchor = input.after ?? null;
    if (anchor !== null && sort !== 'relevance') {
      const remaining = sorted.filter((row) => compareFakeRowToAnchor(sort, {
        capturedAt: row.capturedAt,
        fileName: row.fileName,
        displayName: row.finalName !== null && row.finalName.length > 0 ? row.finalName : row.fileName,
        fingerprint: row.fingerprint,
      }, anchor) > 0);
      return Promise.resolve(ok({ total: sorted.length, rows: remaining.slice(0, input.limit) }));
    }
    const rows = sorted.slice(input.offset, input.offset + input.limit);
    return Promise.resolve(ok({ total: sorted.length, rows }));
  }

  private searchRowFor(
    file: CatalogFile,
    analysis: CatalogAnalysis | null,
    folder: CatalogFolder,
    score: number,
  ): CatalogSearchRow {
    return {
      fingerprint: file.fingerprint,
      variantCount: [...this.variants.values()].filter((variant) => variant.fingerprint === file.fingerprint).length,
      fileName: file.fileName,
      finalName: analysis?.finalName ?? null,
      description: analysis?.description ?? null,
      snippet: analysis?.description ?? file.fileName,
      tags: analysis?.tags ?? [],
      folder,
      gps: file.gpsLat === null || file.gpsLon === null ? null : { lat: file.gpsLat, lon: file.gpsLon },
      missing: file.missingAt !== null,
      score,
      capturedAt: file.capturedAt,
      place: file.place,
      width: file.width,
      height: file.height,
    };
  }

  private searchRowPassesFilters(
    file: CatalogFile,
    analysis: CatalogAnalysis | null,
    filters: CatalogSearchInput['filters'],
    folderId: string,
  ): boolean {
    const tags = (analysis?.tags ?? []).map((tag) => tag.toLocaleLowerCase());
    for (const termSet of filters.tagTermSets) {
      if (!termSet.some((term) => tags.includes(term.toLocaleLowerCase()))) return false;
    }
    if (filters.personIds.length > 0) {
      const owners = [...this.faceObservations.values()]
        .filter((observation) => observation.fingerprint === file.fingerprint)
        .map((observation) => observation.personId);
      if (!filters.personIds.some((personId) => owners.includes(personId))) return false;
    }
    if (filters.place !== null) {
      const needle = filters.place.toLocaleLowerCase();
      const haystack = [file.place?.name, file.place?.region, file.place?.country]
        .filter((value): value is string => value !== null && value !== undefined)
        .join(' ')
        .toLocaleLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    if (filters.capturedFrom !== null && (file.capturedAt === null || file.capturedAt < filters.capturedFrom)) return false;
    if (filters.capturedTo !== null && (file.capturedAt === null || file.capturedAt > filters.capturedTo)) return false;
    if (filters.hasGps === true && (file.gpsLat === null || file.gpsLon === null)) return false;
    if (filters.hasGps === false && file.gpsLat !== null) return false;
    if (filters.folderId !== null && filters.folderId !== folderId) return false;
    if (filters.excludeFolderIds.includes(folderId)) return false;
    if (filters.excludeMissing && file.missingAt !== null) return false;
    if ((filters.hidden ?? 'exclude') === 'exclude' && (file.hiddenAt ?? null) !== null) return false;
    if (filters.hidden === 'only' && (file.hiddenAt ?? null) === null) return false;
    return true;
  }

  listLocations(): Promise<Result<CatalogLocationsSnapshot, AppError>> {
    const rows = [...this.files.values()]
      .filter((file) => (file.hiddenAt ?? null) === null)
      .map((file) => {
        if (file.gpsLat === null || file.gpsLon === null) return null;
        const folder = this.folders.get(file.folderId);
        if (folder === undefined) return null;
        const analysis = this.analyses.get(file.fingerprint) ?? null;
        return {
          fingerprint: file.fingerprint,
          fileName: file.fileName,
          finalName: analysis?.finalName ?? null,
          lat: file.gpsLat,
          lon: file.gpsLon,
          missing: file.missingAt !== null,
          folder,
          source: file.gpsSource,
          accuracyM: file.gpsAccuracyM,
          intervalKind: file.gpsIntervalKind,
          place: file.place,
        };
      })
      .filter((row): row is CatalogLocationRow => row !== null)
      .sort((left, right) => left.fileName.localeCompare(right.fileName));
    return Promise.resolve(ok({ totalFiles: [...this.files.values()].filter((file) => (file.hiddenAt ?? null) === null).length, rows }));
  }

  private indexStateFor(kind: SubjectKind): Map<string, { completedAt: string; engineVersion: number }> {
    return kind === 'pet' ? this.petIndexState : this.faceIndexState;
  }

  private fallbackIndices(): Map<string, number> {
    const next: Record<SubjectKind, number> = { face: 0, pet: 0 };
    return new Map([...this.people.values()].map((person) => {
      const index = next[person.kind];
      next[person.kind] += 1;
      return [person.personId, index];
    }));
  }

  listLibraryFacets(hiddenPhotoFingerprints: readonly string[] = []): Promise<Result<LibraryFacets, AppError>> {
    const visibleFiles = [...this.files.values()].filter((file) => (file.hiddenAt ?? null) === null);
    const visibleFileByFingerprint = new Map(visibleFiles.map((file) => [file.fingerprint, file]));
    const tagCounts = new Map<string, number>();
    for (const analysis of this.analyses.values()) {
      if (!visibleFileByFingerprint.has(analysis.fingerprint)) continue;
      for (const tag of analysis.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
    const tags = [...tagCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((left, right) => left.name.localeCompare(right.name));

    const hidden = new Set(hiddenPhotoFingerprints);
    const peopleCounts = new Map<string, Set<string>>();
    const indices = this.fallbackIndices();
    for (const observation of this.faceObservations.values()) {
      if (observation.personId === null || hidden.has(observation.fingerprint)) continue;
      if ((this.files.get(observation.fingerprint)?.hiddenAt ?? null) !== null) continue;
      const fingerprints = peopleCounts.get(observation.personId) ?? new Set<string>();
      fingerprints.add(observation.fingerprint);
      peopleCounts.set(observation.personId, fingerprints);
    }
    const people = [...peopleCounts.entries()]
      .map(([personId, fingerprints]) => ({ personId, kind: this.people.get(personId)?.kind ?? 'face', displayName: this.people.get(personId)?.displayName ?? null, count: fingerprints.size, fallbackIndex: indices.get(personId) ?? 0 }))
      .sort((left, right) => (left.displayName ?? '').localeCompare(right.displayName ?? '') || left.fallbackIndex - right.fallbackIndex);

    const placeCounts = new Map<string, { name: string; country: string | null; countryCode: string | null; count: number }>();
    for (const file of visibleFiles) {
      if (file.place === null) continue;
      const key = `${file.place.name}\u0000${file.place.country ?? ''}\u0000${file.place.countryCode ?? ''}`;
      const existing = placeCounts.get(key);
      if (existing === undefined) {
        placeCounts.set(key, { name: file.place.name, country: file.place.country, countryCode: file.place.countryCode, count: 1 });
      } else {
        existing.count += 1;
      }
    }
    const places = [...placeCounts.values()].sort((left, right) => left.name.localeCompare(right.name));

    const yearCounts = new Map<string, number>();
    for (const file of visibleFiles) {
      if (file.capturedAt === null) continue;
      const year = file.capturedAt.slice(0, 4);
      yearCounts.set(year, (yearCounts.get(year) ?? 0) + 1);
    }
    const years = [...yearCounts.entries()]
      .map(([year, count]) => ({ year, count }))
      .sort((left, right) => right.year.localeCompare(left.year));

    const files = visibleFiles;
    const counts = {
      total: files.length,
      withGps: files.filter((file) => file.gpsLat !== null && file.gpsLon !== null).length,
      withoutCaptureDate: files.filter((file) => file.capturedAt === null).length,
      missing: files.filter((file) => file.missingAt !== null).length,
      hidden: [...this.files.values()].filter((file) => (file.hiddenAt ?? null) !== null).length,
    };

    const facetFolders = [...this.folders.values()]
      .map((folder) => ({
        folderId: folder.folderId,
        displayName: folder.displayName,
        currentPath: folder.currentPath,
        count: files.filter((file) => file.folderId === folder.folderId).length,
      }))
      .sort((left, right) => left.displayName.localeCompare(right.displayName));

    return Promise.resolve(ok({ tags, people, places, years, folders: facetFolders, counts }));
  }

  listFingerprintsForPeople(
    input: { personIds: readonly string[]; media: FaceObservation['media'] },
  ): Promise<Result<string[], AppError>> {
    const wanted = new Set(input.personIds);
    const fingerprints = new Set<string>();
    for (const observation of this.faceObservations.values()) {
      if (observation.personId === null || !wanted.has(observation.personId)) continue;
      if (observation.media !== input.media) continue;
      fingerprints.add(observation.fingerprint);
    }
    return Promise.resolve(ok([...fingerprints].sort(compareUtf8Bytes)));
  }

  listPeopleForFile(fingerprint: string): Promise<Result<CatalogFilePerson[], AppError>> {
    const personIds = new Set<string>();
    for (const observation of this.faceObservations.values()) {
      if (observation.fingerprint === fingerprint && observation.personId !== null) personIds.add(observation.personId);
    }
    const indices = this.fallbackIndices();
    const result = [...personIds]
      .map((personId) => ({
        personId,
        kind: this.people.get(personId)?.kind ?? 'face',
        displayName: this.people.get(personId)?.displayName ?? null,
        fallbackIndex: indices.get(personId) ?? 0,
      }))
      .sort((left, right) => (left.displayName ?? '').localeCompare(right.displayName ?? '') || left.personId.localeCompare(right.personId));
    return Promise.resolve(ok(result));
  }

  listGeoBackfillCandidates(input: { root: string | null }): Promise<Result<GeoBackfillCandidate[], AppError>> {
    const root = input.root === null ? null : canonicalPath(input.root);
    const rows = [...this.files.values()]
      .filter((file) => file.missingAt === null)
      .map((file) => {
        const folder = this.folders.get(file.folderId);
        if (folder === undefined) return null;
        if (root !== null && folder.currentPath !== root && !folder.currentPath.startsWith(`${root}/`)) return null;
        const candidate: GeoBackfillCandidate = {
          fingerprint: file.fingerprint,
          folderId: folder.folderId,
          folderPath: folder.currentPath,
          fileName: file.fileName,
          capturedAt: file.capturedAt,
          gpsLat: file.gpsLat,
          gpsLon: file.gpsLon,
          gpsSource: file.gpsSource,
          placeName: file.place?.name ?? null,
        };
        return candidate;
      })
      .filter((row): row is GeoBackfillCandidate => row !== null)
      .sort((left, right) => `${left.folderPath}/${left.fileName}`.localeCompare(`${right.folderPath}/${right.fileName}`));
    return Promise.resolve(ok(rows));
  }

  applyGeoBackfill(input: ApplyGeoBackfillInput): Promise<Result<ApplyGeoBackfillResult, AppError>> {
    const existing = this.files.get(input.fingerprint);
    if (existing === undefined) return Promise.resolve(ok('skipped_precedence'));

    let outcome: ApplyGeoBackfillResult = 'unchanged';
    const nextCapturedAt = input.capturedAt === undefined ? existing.capturedAt : input.capturedAt.at;
    const nextCapturedAtSource = input.capturedAt === undefined ? existing.capturedAtSource : input.capturedAt.source;
    if (input.capturedAt !== undefined && existing.capturedAt !== input.capturedAt.at) outcome = 'written';

    let nextGpsLat = existing.gpsLat;
    let nextGpsLon = existing.gpsLon;
    let nextGpsSource = existing.gpsSource;
    let nextAccuracyM = existing.gpsAccuracyM;
    let nextIntervalKind = existing.gpsIntervalKind;
    let nextResolvedAt = existing.gpsResolvedAt;
    if (input.location !== undefined) {
      const accepted = acceptsGpsWrite(
        { lat: existing.gpsLat, lon: existing.gpsLon, source: existing.gpsSource },
        { lat: input.location.lat, lon: input.location.lon, source: input.location.source },
      );
      if (!accepted) {
        if (outcome !== 'written') outcome = 'skipped_precedence';
      } else {
        const unchanged = existing.gpsLat === input.location.lat && existing.gpsLon === input.location.lon
          && existing.gpsIntervalKind === input.location.intervalKind;
        nextGpsLat = input.location.lat;
        nextGpsLon = input.location.lon;
        nextGpsSource = input.location.source;
        nextAccuracyM = input.location.accuracyM;
        nextIntervalKind = input.location.intervalKind;
        nextResolvedAt = input.location.resolvedAt;
        if (!unchanged) outcome = 'written';
      }
    }

    let nextPlace = existing.place;
    if (input.place !== undefined && JSON.stringify(existing.place) !== JSON.stringify(input.place)) {
      nextPlace = input.place;
      outcome = 'written';
    }

    if (outcome === 'written') {
      this.files.set(input.fingerprint, {
        ...existing,
        capturedAt: nextCapturedAt,
        capturedAtSource: nextCapturedAtSource,
        gpsLat: nextGpsLat,
        gpsLon: nextGpsLon,
        gpsSource: nextGpsSource,
        gpsAccuracyM: nextAccuracyM,
        gpsIntervalKind: nextIntervalKind,
        gpsResolvedAt: nextResolvedAt,
        place: nextPlace,
      });
    }
    return Promise.resolve(ok(outcome));
  }

  rebuildSearchIndex(): Promise<Result<{ indexed: number }, AppError>> {
    return Promise.resolve(ok({ indexed: this.files.size }));
  }

  counts(): Promise<Result<GlobalCatalogCounts, AppError>> {
    return Promise.resolve(ok({
      folders: this.folders.size,
      files: this.files.size,
      analyses: this.variants.size,
    }));
  }

  reconcileFolder(input: ReconcileFolderInput): Promise<Result<ReconcileFolderResult, AppError>> {
    const present = new Set(input.presentFingerprints);
    const elsewhere = new Set(input.fingerprintsPresentElsewhere ?? []);
    const markMissing = input.markMissing ?? true;
    let marked = 0;
    let cleared = 0;
    for (const file of this.files.values()) {
      if (file.folderId !== input.folderId) continue;
      const onDisk = present.has(file.fingerprint) || elsewhere.has(file.fingerprint);
      if (onDisk) {
        if (file.missingAt !== null) {
          this.files.set(file.fingerprint, { ...file, missingAt: null });
          cleared += 1;
        }
      } else if (markMissing && file.missingAt === null) {
        this.files.set(file.fingerprint, { ...file, missingAt: input.now });
        marked += 1;
      }
    }
    return Promise.resolve(ok({ marked, cleared }));
  }

  relocateFile(fingerprint: string, folderId: string, fileName: string): Promise<Result<void, AppError>> {
    const file = this.files.get(fingerprint);
    if (file === undefined) return Promise.resolve(ok(undefined));
    this.files.set(fingerprint, { ...file, folderId, fileName });
    return Promise.resolve(ok(undefined));
  }

  rootRelocationStats(input: RootRelocationInput): Promise<Result<CatalogRootRelocationStats, AppError>> {
    return Promise.resolve(ok(this.rootRelocationPlan(input).stats));
  }

  relocateRoot(input: RootRelocationInput): Promise<Result<CatalogRootRelocationResult, AppError>> {
    const plan = this.rootRelocationPlan(input);
    for (const folder of input.folders) {
      const existing = this.folders.get(folder.fromFolderId);
      if (existing === undefined) continue;
      this.folders.delete(folder.fromFolderId);
      this.folders.set(folder.toFolderId, {
        ...existing,
        folderId: folder.toFolderId,
        currentPath: canonicalPath(folder.toPath),
        displayName: folder.displayName,
      });
      if (folder.toFolderId === folder.fromFolderId) continue;
      for (const [fingerprint, file] of this.files) {
        if (file.folderId === folder.fromFolderId) this.files.set(fingerprint, { ...file, folderId: folder.toFolderId });
      }
      const folderDefault = this.folderDefaultVariants.get(folder.fromFolderId);
      if (folderDefault !== undefined) {
        this.folderDefaultVariants.delete(folder.fromFolderId);
        this.folderDefaultVariants.set(folder.toFolderId, folderDefault);
      }
    }
    for (const run of plan.driveRuns) this.driveRuns.set(run.runId, run);
    for (const grid of plan.gridThumbnails) {
      this.gridThumbnailStates.delete(grid.fromOutputPath);
      this.gridThumbnailStates.set(grid.state.outputPath, grid.state);
    }
    return Promise.resolve(ok({ folders: input.folders.length, ...plan.stats }));
  }

  private rootRelocationPlan(input: RootRelocationInput): {
    stats: CatalogRootRelocationStats;
    driveRuns: DriveRunRecord[];
    gridThumbnails: { fromOutputPath: string; state: GridThumbnailState }[];
  } {
    const movedFolderIds = new Set(input.folders.map((folder) => folder.fromFolderId));
    const files = [...this.files.values()].filter((file) => movedFolderIds.has(file.folderId)).length;
    const driveRuns = [...this.driveRuns.values()].flatMap((run) => {
      const root = rebasePath(run.root, input.fromRoot, input.toRoot);
      return root === null ? [] : [{ ...run, root }];
    });
    const gridThumbnails = [...this.gridThumbnailStates.values()].flatMap((state) => {
      const outputPath = rebasePathByPrefixes(state.outputPath, input.pathPrefixes);
      const sourcePath = rebasePathByPrefixes(state.sourcePath, input.pathPrefixes);
      if (outputPath === null && sourcePath === null) return [];
      return [{
        fromOutputPath: state.outputPath,
        state: { ...state, outputPath: outputPath ?? state.outputPath, sourcePath: sourcePath ?? state.sourcePath },
      }];
    });
    return { stats: { files, driveRuns: driveRuns.length, gridThumbnails: gridThumbnails.length }, driveRuns, gridThumbnails };
  }

  forgetEntry(fingerprint: string): Promise<Result<ForgetEntryResult, AppError>> {
    const file = this.files.get(fingerprint);
    if (file === undefined) return Promise.resolve(ok({ fingerprint, deleted: false, folderId: null, cropPaths: [] }));
    this.deleteDecisionsAnchoredOnObservations([...this.faceObservations.values()].filter((o) => o.fingerprint === fingerprint).map((o) => o.obsId));
    const cropPaths: string[] = [];
    const affectedPersonIds = new Set<string>();
    for (const observation of [...this.faceObservations.values()]) {
      if (observation.fingerprint !== fingerprint) continue;
      if (typeof observation.cropPath === 'string' && observation.cropPath.length > 0) cropPaths.push(observation.cropPath);
      if (observation.personId !== null) affectedPersonIds.add(observation.personId);
      this.faceObservations.delete(observation.obsId);
    }
    this.faceIndexState.delete(fingerprint);
    this.petIndexState.delete(fingerprint);
    this.analyses.delete(fingerprint);
    for (const key of this.variants.keys()) {
      if (key.startsWith(`${fingerprint}\u0000`)) this.variants.delete(key);
    }
    this.files.delete(fingerprint);
    for (const personId of affectedPersonIds) {
      const remaining = [...this.faceObservations.values()].filter((observation) => observation.personId === personId);
      const person = this.people.get(personId);
      if (person === undefined) continue;
      if (remaining.length === 0) {
        this.people.delete(personId);
        continue;
      }
      this.people.set(personId, {
        ...person,
        centroid: fakeCentroid(remaining.map((observation) => observation.embedding)),
        exemplarCount: remaining.length,
      });
    }
    return Promise.resolve(ok({ fingerprint, deleted: true, folderId: file.folderId, cropPaths }));
  }

  startDriveRun(run: DriveRunRecord): Promise<Result<void, AppError>> {
    this.driveRuns.set(run.runId, structuredClone(run));
    return Promise.resolve(ok(undefined));
  }

  updateDriveRun(run: DriveRunRecord): Promise<Result<void, AppError>> {
    this.driveRuns.set(run.runId, structuredClone(run));
    return Promise.resolve(ok(undefined));
  }

  latestDriveRun(): Promise<Result<DriveRunRecord | null, AppError>> {
    const runs = [...this.driveRuns.values()].sort((left, right) => right.startedAt.localeCompare(left.startedAt));
    return Promise.resolve(ok(runs[0] ?? null));
  }

  unfinishedDriveRuns(root: string): Promise<Result<DriveRunRecord[], AppError>> {
    const runs = [...this.driveRuns.values()]
      .filter((run) => run.root === root && run.finishedAt === null)
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt));
    return Promise.resolve(ok(runs));
  }

  listFaceIndexCandidates(rootPath: string, kind: SubjectKind): Promise<Result<FaceIndexScope, AppError>> {
    const canonicalRoot = canonicalPath(rootPath);
    const matchedFolderIds = new Set(
      [...this.folders.values()]
        .filter((folder) => folder.currentPath === canonicalRoot || folder.currentPath.startsWith(`${canonicalRoot}${path.sep}`))
        .map((folder) => folder.folderId),
    );
    const candidates: FaceIndexCandidate[] = [];
    let filesInScope = 0;
    for (const file of this.files.values()) {
      const folder = this.folders.get(file.folderId);
      if (folder === undefined || !matchedFolderIds.has(folder.folderId)) continue;
      const analysis = this.analyses.get(file.fingerprint);
      if (analysis === undefined) continue;
      filesInScope += 1;
      const state = this.indexStateFor(kind).get(file.fingerprint);
      if (state !== undefined && state.engineVersion >= SUBJECT_ENGINE_VERSION[kind]) continue;
      candidates.push({ file, analysis, folder, previousEngineVersion: state?.engineVersion ?? null });
    }
    return Promise.resolve(ok({
      foldersMatched: matchedFolderIds.size,
      filesInScope,
      candidates: candidates.sort((left, right) => left.folder.currentPath.localeCompare(right.folder.currentPath)
        || left.file.fileName.localeCompare(right.file.fileName)),
    }));
  }

  completeFaceIndex(fingerprint: string, engineVersion: number, kind: SubjectKind): Promise<Result<void, AppError>> {
    this.indexStateFor(kind).set(fingerprint, { completedAt: '2026-01-01T00:00:00.000Z', engineVersion });
    return Promise.resolve(ok(undefined));
  }

  deleteFaceObservationsForFile(fingerprint: string, kind: SubjectKindFilter): Promise<Result<{ cropPaths: string[] }, AppError>> {
    this.deleteDecisionsAnchoredOnObservations([...this.faceObservations.values()].filter((o) => o.fingerprint === fingerprint && matchesKind(o, kind)).map((o) => o.obsId));
    this.deleteFaceObservationsForFileCalls += 1;
    const cropPaths: string[] = [];
    const affectedPersonIds = new Set<string>();
    for (const observation of [...this.faceObservations.values()]) {
      if (observation.fingerprint !== fingerprint || !matchesKind(observation, kind)) continue;
      if (typeof observation.cropPath === 'string' && observation.cropPath.length > 0) cropPaths.push(observation.cropPath);
      if (observation.personId !== null) affectedPersonIds.add(observation.personId);
      this.faceObservations.delete(observation.obsId);
    }
    for (const personId of affectedPersonIds) {
      const remaining = [...this.faceObservations.values()].filter((observation) => observation.personId === personId);
      const person = this.people.get(personId);
      if (person === undefined) continue;
      if (remaining.length === 0) {
        this.people.delete(personId);
        continue;
      }
      this.people.set(personId, {
        ...person,
        centroid: fakeCentroid(remaining.map((observation) => observation.embedding)),
        exemplarCount: remaining.length,
      });
    }
    return Promise.resolve(ok({ cropPaths }));
  }

  listUnassignedFaceObservations(kind: SubjectKind): Promise<Result<FaceObservation[], AppError>> {
    return Promise.resolve(ok([...this.faceObservations.values()].filter((observation) => observation.kind === kind && observation.personId === null)));
  }

  listPeople(kind: SubjectKindFilter): Promise<Result<Person[], AppError>> {
    return Promise.resolve(ok([...this.people.values()].filter((person) => matchesKind(person, kind))));
  }

  getPerson(personId: string): Promise<Result<Person | null, AppError>> {
    return Promise.resolve(ok(this.people.get(personId) ?? null));
  }

  private readonly pendingFaceCrops = new Map<string, string | null>();

  completeFaceCropCleanup(cropPath: string): Promise<Result<void, AppError>> {
    this.pendingFaceCrops.delete(cropPath);
    return Promise.resolve(ok(undefined));
  }

  updatePersonCentroid(personId: string, embedding: readonly number[]): Promise<Result<void, AppError>> {
    const person = this.people.get(personId);
    if (person === undefined) return Promise.resolve({ ok: false, error: appError('not_found', 'Person not found') });
    this.people.set(personId, { ...person, centroid: updateCentroid(person.centroid, person.exemplarCount, embedding), exemplarCount: person.exemplarCount + 1 });
    return Promise.resolve(ok(undefined));
  }

  upsertPerson(person: Person): Promise<Result<void, AppError>> {
    this.people.set(person.personId, person);
    return Promise.resolve(ok(undefined));
  }

  setPersonName(personId: string, displayName: string): Promise<Result<{ personId: string; displayName: string; affectedFingerprints: string[] }, AppError>> {
    const existing = this.people.get(personId);
    if (existing === undefined) return Promise.resolve({ ok: false, error: appError('not_found', `Person not found: ${personId}`) });
    this.people.set(personId, { ...existing, displayName });
    return Promise.resolve(ok({ personId, displayName, affectedFingerprints: this.fingerprintsForPerson(personId) }));
  }

  listFaceObservations(input: { kind: SubjectKindFilter; fingerprint?: string | undefined; personId?: string | undefined }): Promise<Result<FaceObservation[], AppError>> {
    let rows = [...this.faceObservations.values()].filter((observation) => matchesKind(observation, input.kind));
    if (input.fingerprint !== undefined) rows = rows.filter((observation) => observation.fingerprint === input.fingerprint);
    else if (input.personId !== undefined) rows = rows.filter((observation) => observation.personId === input.personId);
    return Promise.resolve(ok(rows));
  }

  peoplePairDecisions: PeoplePairDecision[] = [];

  listPeoplePairDecisions(kind: SubjectKind): Promise<Result<PeoplePairDecision[], AppError>> {
    return Promise.resolve(ok(this.peoplePairDecisions.filter((row) => this.decisionKind(row) === kind)));
  }

  private decisionKind(row: PeoplePairDecision): SubjectKind {
    return this.faceObservations.get(row.obsAId)?.kind === 'pet' || this.faceObservations.get(row.obsBId)?.kind === 'pet' ? 'pet' : 'face';
  }

  recordPeoplePairDecision(input: PeoplePairDecision): Promise<Result<void, AppError>> {
    const row = normalizePeoplePairDecision(input);
    const kindA = this.faceObservations.get(row.obsAId)?.kind;
    const kindB = this.faceObservations.get(row.obsBId)?.kind;
    if (kindA !== undefined && kindB !== undefined && kindA !== kindB) {
      return Promise.resolve({ ok: false, error: appError('validation', 'A pet and a person cannot be compared') });
    }
    this.peoplePairDecisions = this.peoplePairDecisions.filter((existing) => existing.obsAId !== row.obsAId || existing.obsBId !== row.obsBId);
    this.peoplePairDecisions.push(row);
    return Promise.resolve(ok(undefined));
  }

  deletePeoplePairDecision(obsAId: string, obsBId: string): Promise<Result<void, AppError>> {
    const [a, b] = orderObservationPair(obsAId, obsBId);
    this.peoplePairDecisions = this.peoplePairDecisions.filter((row) => row.obsAId !== a || row.obsBId !== b);
    return Promise.resolve(ok(undefined));
  }

  latestUserPeoplePairDecision(kind: SubjectKind): Promise<Result<PeoplePairDecision | null, AppError>> {
    const rows = this.peoplePairDecisions.filter((row) => row.source === 'user' && this.decisionKind(row) === kind).sort((a, b) =>
      b.decidedAt.localeCompare(a.decidedAt) || a.obsAId.localeCompare(b.obsAId) || a.obsBId.localeCompare(b.obsBId));
    return Promise.resolve(ok(rows[0] ?? null));
  }

  private deleteDecisionsAnchoredOnObservations(obsIds: readonly string[]): void {
    const ids = new Set(obsIds);
    this.peoplePairDecisions = this.peoplePairDecisions.filter((row) => !ids.has(row.obsAId) && !ids.has(row.obsBId));
  }

  deletePeoplePairDecisionsForObservations(obsIds: readonly string[]): Promise<Result<void, AppError>> {
    this.deleteDecisionsAnchoredOnObservations(obsIds);
    return Promise.resolve(ok(undefined));
  }

  listFaceObservationEmbeddings(obsIds: readonly string[]): Promise<Result<Map<string, Float32Array>, AppError>> {
    const ids = new Set(obsIds);
    return Promise.resolve(ok(new Map([...this.faceObservations.values()].filter((o) => ids.has(o.obsId)).map((o) => [o.obsId, new Float32Array(o.embedding)]))));
  }

  listFaceObservationSummaries(kind: SubjectKindFilter): Promise<Result<FaceObservationSummary[], AppError>> {
    return Promise.resolve(ok([...this.faceObservations.values()].filter((observation) => matchesKind(observation, kind)).map((observation) => ({
      obsId: observation.obsId,
      fingerprint: observation.fingerprint,
      personId: observation.personId,
      quality: observation.quality,
      cropPath: observation.cropPath,
      media: observation.media,
      ...(observation.species === undefined || observation.species === null ? {} : { species: observation.species }),
    }))));
  }

  upsertFaceObservation(observation: FaceObservation): Promise<Result<void, AppError>> {
    this.faceObservations.set(observation.obsId, observation);
    return Promise.resolve(ok(undefined));
  }

  assignFaceObservation(obsId: string, personId: string | null): Promise<Result<void, AppError>> {
    const observation = this.faceObservations.get(obsId);
    if (observation === undefined) return Promise.resolve({ ok: false, error: appError('not_found', `Face observation not found: ${obsId}`) });
    this.faceObservations.set(obsId, { ...observation, personId });
    return Promise.resolve(ok(undefined));
  }

  mergePeople(input: { fromPersonId: string; toPersonId: string }): Promise<Result<{ fromPersonId: string; toPersonId: string; movedObservations: number; decisionsInvalidated: number; affectedFingerprints: string[] }, AppError>> {
    const from = this.people.get(input.fromPersonId);
    const to = this.people.get(input.toPersonId);
    if (from === undefined || to === undefined) return Promise.resolve({ ok: false, error: appError('not_found', 'Person not found') });
    if (from.kind !== to.kind) return Promise.resolve({ ok: false, error: appError('validation', 'A pet and a person cannot be merged') });
    const moved = [...this.faceObservations.values()].filter((observation) => observation.personId === input.fromPersonId);
    const affectedFingerprints = uniqueFingerprints(moved);
    for (const observation of moved) this.faceObservations.set(observation.obsId, { ...observation, personId: input.toPersonId });
    const embeddings = [...this.faceObservations.values()]
      .filter((observation) => observation.personId === input.toPersonId)
      .map((observation) => observation.embedding);
    this.people.set(input.toPersonId, {
      ...to,
      centroid: fakeCentroid(embeddings),
      exemplarCount: embeddings.length,
      displayName: to.displayName ?? from.displayName,
    });
    let decisionsInvalidated = 0;
    this.peoplePairDecisions = this.peoplePairDecisions.flatMap((row) => {
      const personAId = row.personAId === input.fromPersonId ? input.toPersonId : row.personAId;
      const personBId = row.personBId === input.fromPersonId ? input.toPersonId : row.personBId;
      if (row.decision === 'different' && row.personAId !== row.personBId && personAId === personBId) {
        decisionsInvalidated += 1;
        return [];
      }
      return [{ ...row, personAId, personBId }];
    });
    this.people.delete(input.fromPersonId);
    return Promise.resolve(ok({ fromPersonId: input.fromPersonId, toPersonId: input.toPersonId, movedObservations: moved.length, decisionsInvalidated, affectedFingerprints }));
  }

  forgetPerson(personId: string): Promise<Result<{ personId: string; deleted: boolean; cropPaths: string[]; affectedFingerprints: string[] }, AppError>> {
    this.deleteDecisionsAnchoredOnObservations([...this.faceObservations.values()].filter((o) => o.personId === personId).map((o) => o.obsId));
    const existing = this.people.get(personId);
    if (existing === undefined) return Promise.resolve(ok({ personId, deleted: false, cropPaths: [...this.pendingFaceCrops].filter(([, owner]) => owner === personId).map(([cropPath]) => cropPath), affectedFingerprints: [] }));
    const rows = [...this.faceObservations.values()].filter((observation) => observation.personId === personId);
    const cropPaths = rows.map((observation) => observation.cropPath).filter((value): value is string => typeof value === 'string' && value.length > 0);
    const affectedFingerprints = uniqueFingerprints(rows);
    for (const observation of rows) this.faceObservations.delete(observation.obsId);
    for (const cropPath of cropPaths) this.pendingFaceCrops.set(cropPath, personId);
    this.people.delete(personId);
    return Promise.resolve(ok({ personId, deleted: true, cropPaths, affectedFingerprints }));
  }

  purgeFaces(kind: SubjectKind): Promise<Result<{ peopleDeleted: number; observationsDeleted: number; cropPaths: string[] }, AppError>> {
    this.peoplePairDecisions = this.peoplePairDecisions.filter((row) => this.decisionKind(row) !== kind);
    if (kind === 'pet') this.petIndexState.clear();
    const observationRows = [...this.faceObservations.values()].filter((observation) => observation.kind === kind);
    const peopleRows = [...this.people.values()].filter((person) => person.kind === kind);
    const cropPaths = observationRows.map((observation) => observation.cropPath).filter((value): value is string => typeof value === 'string' && value.length > 0);
    for (const cropPath of cropPaths) this.pendingFaceCrops.set(cropPath, null);
    for (const observation of observationRows) this.faceObservations.delete(observation.obsId);
    for (const person of peopleRows) this.people.delete(person.personId);
    return Promise.resolve(ok({ peopleDeleted: peopleRows.length, observationsDeleted: observationRows.length, cropPaths: [...this.pendingFaceCrops.keys()] }));
  }

  faceStatus(kind: SubjectKind): Promise<Result<FaceStatusCounts, AppError>> {
    const observationRows = [...this.faceObservations.values()].filter((observation) => observation.kind === kind);
    return Promise.resolve(ok({
      people: [...this.people.values()].filter((person) => person.kind === kind).length,
      observations: observationRows.length,
      assignedObservations: observationRows.filter((observation) => observation.personId !== null).length,
      unassignedObservations: observationRows.filter((observation) => observation.personId === null).length,
      filesIndexed: new Set(observationRows.map((observation) => observation.fingerprint)).size,
      videosIndexed: new Set(observationRows.filter((observation) => observation.media === 'video').map((observation) => observation.fingerprint)).size,
      photosWithFaces: new Set(observationRows.filter((observation) => observation.media === 'photo').map((observation) => observation.fingerprint)).size,
      staleVersionFiles: [...this.indexStateFor(kind).values()].filter((state) => state.engineVersion < SUBJECT_ENGINE_VERSION[kind]).length,
    }));
  }

  countFaceIndexFiles(kind: SubjectKind): Promise<Result<number, AppError>> {
    return Promise.resolve(ok(this.indexStateFor(kind).size));
  }

  replaceFaceClustering(input: {
    kind: SubjectKind;
    people: readonly Person[];
    assignments: readonly { obsId: string; personId: string | null }[];
  }): Promise<Result<{
    personsDeleted: number;
    personsCreated: number;
    observationsReassigned: number;
    affectedFingerprints: string[];
  }, AppError>> {
    const replaced = [...this.people.values()].filter((person) => person.kind === input.kind);
    const personsDeleted = replaced.length;
    for (const person of replaced) this.people.delete(person.personId);
    for (const person of input.people) this.people.set(person.personId, person);
    let observationsReassigned = 0;
    const affected = new Set<string>();
    for (const assignment of input.assignments) {
      const existing = this.faceObservations.get(assignment.obsId);
      if (existing === undefined || existing.kind !== input.kind) continue;
      if (existing.personId !== assignment.personId) {
        observationsReassigned += 1;
        affected.add(existing.fingerprint);
      }
      this.faceObservations.set(assignment.obsId, { ...existing, personId: assignment.personId });
    }
    this.peoplePairDecisions = this.peoplePairDecisions.map((row) => ({
      ...row, personAId: this.faceObservations.get(row.obsAId)?.personId ?? null, personBId: this.faceObservations.get(row.obsBId)?.personId ?? null,
    }));
    return Promise.resolve(ok({
      personsDeleted,
      personsCreated: input.people.length,
      observationsReassigned,
      affectedFingerprints: [...affected],
    }));
  }

  private fingerprintsForPerson(personId: string): string[] {
    return uniqueFingerprints([...this.faceObservations.values()].filter((observation) => observation.personId === personId));
  }
}

const scoreFor = (
  file: CatalogFile,
  analysis: CatalogAnalysis | null,
  rankingTerms: readonly string[],
): number => {
  let score = 0;
  for (const term of rankingTerms) {
    score += includesScore(file.fileName, term, 80);
    score += includesScore(analysis?.finalName ?? '', term, 70);
    score += includesScore((analysis?.tags ?? []).join(' '), term, 45);
    score += includesScore(analysis?.description ?? '', term, 30);
    score += includesScore(analysis?.transcript ?? '', term, 5);
  }
  return score;
};

const includesScore = (value: string, term: string, weight: number): number =>
  value.toLocaleLowerCase().includes(term.toLocaleLowerCase()) ? weight : 0;

const sortFakeSearchRows = (
  rows: readonly CatalogSearchRow[],
  sort: Exclude<CatalogSearchInput['sort'], 'relevance'>,
): CatalogSearchRow[] => {
  const sorted = [...rows];
  const displayName = (row: CatalogSearchRow): string => row.finalName !== null && row.finalName.length > 0 ? row.finalName : row.fileName;
  switch (sort) {
    case 'captured_desc':
      return sorted.sort((left, right) => fakeCapturedAtCompare(left, right, -1));
    case 'captured_asc':
      return sorted.sort((left, right) => fakeCapturedAtCompare(left, right, 1));
    case 'name_asc':
      return sorted.sort((left, right) =>
        compareUtf8Bytes(displayName(left), displayName(right))
        || compareUtf8Bytes(left.fileName, right.fileName)
        || compareUtf8Bytes(left.fingerprint, right.fingerprint));
  }
};

const fakeCapturedAtCompare = (left: CatalogSearchRow, right: CatalogSearchRow, direction: 1 | -1): number => {
  const nameTieBreak = compareUtf8Bytes(left.fileName, right.fileName)
    || compareUtf8Bytes(left.fingerprint, right.fingerprint);
  if (left.capturedAt === null && right.capturedAt === null) return nameTieBreak;
  if (left.capturedAt === null) return 1;
  if (right.capturedAt === null) return -1;
  if (left.capturedAt === right.capturedAt) return nameTieBreak;
  return left.capturedAt < right.capturedAt ? -direction : direction;
};

const compareFakeRowToAnchor = (
  sort: 'captured_desc' | 'captured_asc' | 'name_asc',
  row: CollectionRowAnchor,
  anchor: CollectionRowAnchor,
): number => {
  const nameTail = compareUtf8Bytes(row.fileName, anchor.fileName)
    || compareUtf8Bytes(row.fingerprint, anchor.fingerprint);
  if (sort === 'name_asc') return compareUtf8Bytes(row.displayName, anchor.displayName) || nameTail;
  const direction = sort === 'captured_desc' ? -1 : 1;
  if (row.capturedAt === null && anchor.capturedAt === null) return nameTail;
  if (row.capturedAt === null) return 1;
  if (anchor.capturedAt === null) return -1;
  return direction * compareUtf8Bytes(row.capturedAt, anchor.capturedAt) || nameTail;
};

const uniqueFingerprints = (rows: readonly FaceObservation[]): string[] =>
  [...new Set(rows.map((row) => row.fingerprint))];

const fakeCentroid = (embeddings: readonly (readonly number[])[]): number[] => {
  const dimension = embeddings[0]?.length ?? 128;
  if (embeddings.length === 0) return Array.from({ length: dimension }, () => 0);
  const totals = Array.from({ length: dimension }, () => 0);
  for (const embedding of embeddings) {
    embedding.forEach((value, index) => {
      const current = totals[index];
      if (current !== undefined) totals[index] = current + value;
    });
  }
  return normalizeEmbedding(totals.map((value) => value / embeddings.length));
};

export const dependency = (name: string, available: boolean): DependencyStatus => ({
  name,
  available,
  version: available ? '1.0.0' : null,
  source: available ? 'system' : null,
  path: available ? `/bin/${name}` : null,
  installHint: available ? '' : `Install ${name}`,
});

export class FakeExifPort implements ExifPort {
  private readonly results = new Map<string, ExifSummary | null | AppError>();

  setResult(path: string, result: ExifSummary | null | AppError): void {
    this.results.set(path, result);
  }

  read(path: string): Promise<Result<ExifSummary | null, AppError>> {
    const result = this.results.get(path) ?? null;
    if (result !== null && 'code' in result) return Promise.resolve({ ok: false, error: result });
    return Promise.resolve(ok(result));
  }
}

interface InMemoryAnalysisConfig {
  configId: string;
  descriptorJson: string;
  label: string;
  firstSeenAt: string;
  lastUsedAt: string;
}

type InMemoryAnalysisRow = RecordPhotoAnalysisInput;

export class InMemoryPhotosStore implements PhotosStore {
  readonly folders = new Map<string, PhotoFolderRecord>();
  readonly photoRows = new Map<string, PhotoRecord>();
  readonly sightings = new Map<string, PhotoSightingRecord>();
  readonly runs = new Map<string, PhotoRunRecord>();
  readonly analysisConfigs = new Map<string, InMemoryAnalysisConfig>();
  readonly analyses = new Map<string, InMemoryAnalysisRow>();
  readonly analysisErrors = new Map<string, RecordPhotoAnalysisFailureInput>();
  readonly photoTagAliases = new Map<string, string>();
  readonly faceIndexState = new Map<string, number>();
  readonly petIndexState = new Map<string, number>();
  persistCount = 0;
  checkpointCount = 0;

  databasePath(): string {
    return '/home/.ai-video-cataloger/photos.db';
  }

  durabilityStatus(): ReturnType<PhotosStore['durabilityStatus']> {
    return { degraded: false, pendingWrites: false, lastErrorCode: null };
  }

  snapshotTo(): Promise<Result<{ sizeBytes: number; schemaVersion: number }, AppError>> {
    return Promise.resolve(ok({ sizeBytes: 0, schemaVersion: 5 }));
  }

  flush(): Promise<Result<void, AppError>> {
    this.persistCount += 1;
    return Promise.resolve(ok(undefined));
  }

  checkpoint(): Promise<Result<void, AppError>> {
    this.checkpointCount += 1;
    return Promise.resolve(ok(undefined));
  }

  dispose(): Promise<Result<void, AppError>> {
    return this.flush();
  }

  async withBatch<T>(operation: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> {
    const result = await operation();
    await this.flush();
    return result;
  }

  upsertFolder(folder: PhotoFolderRecord): Promise<Result<void, AppError>> {
    this.folders.set(folder.folderId, { ...folder, currentPath: canonicalPath(folder.currentPath) });
    return Promise.resolve(ok(undefined));
  }

  getFolder(folderId: string): Promise<Result<PhotoFolderRecord | null, AppError>> {
    return Promise.resolve(ok(this.folders.get(folderId) ?? null));
  }

  getPhoto(fingerprint: string): Promise<Result<PhotoRecord | null, AppError>> {
    return Promise.resolve(ok(this.photoRows.get(fingerprint) ?? null));
  }

  upsertPhoto(photo: PhotoRecord): Promise<Result<void, AppError>> {
    this.photoRows.set(photo.fingerprint, { ...photo, currentPath: canonicalPath(photo.currentPath), hiddenAt: photo.hiddenAt ?? null });
    return Promise.resolve(ok(undefined));
  }

  getSightingByPath(pathValue: string): Promise<Result<PhotoSightingRecord | null, AppError>> {
    const canonical = canonicalPath(pathValue);
    const match = [...this.sightings.values()].find((sighting) => sighting.currentPath === canonical);
    return Promise.resolve(ok(match ?? null));
  }

  upsertSighting(sighting: PhotoSightingRecord): Promise<Result<void, AppError>> {
    const canonical = canonicalPath(sighting.currentPath);
    this.sightings.set(sightingKey(sighting.fingerprint, canonical), { ...sighting, currentPath: canonical });
    return Promise.resolve(ok(undefined));
  }

  listSightings(fingerprint: string): Promise<Result<PhotoSightingRecord[], AppError>> {
    return Promise.resolve(ok([...this.sightings.values()].filter((sighting) => sighting.fingerprint === fingerprint)));
  }

  listSightingsUnderRoot(root: string): Promise<Result<PhotoSightingRecord[], AppError>> {
    const canonicalRoot = canonicalPath(root);
    return Promise.resolve(ok([...this.sightings.values()].filter((sighting) => isUnderRoot(sighting.currentPath, canonicalRoot))));
  }

  deleteSighting(fingerprint: string, pathValue: string): Promise<Result<void, AppError>> {
    this.sightings.delete(sightingKey(fingerprint, canonicalPath(pathValue)));
    return Promise.resolve(ok(undefined));
  }

  deletePhoto(fingerprint: string): Promise<Result<void, AppError>> {
    this.photoRows.delete(fingerprint);
    this.faceIndexState.delete(fingerprint);
    this.petIndexState.delete(fingerprint);
    for (const key of [...this.sightings.keys()]) {
      if (key.startsWith(`${fingerprint} `)) this.sightings.delete(key);
    }
    for (const key of [...this.analysisErrors.keys()]) {
      if (key.startsWith(`${fingerprint}\u0000`)) this.analysisErrors.delete(key);
    }
    return Promise.resolve(ok(undefined));
  }

  counts(root: string | null): Promise<Result<PhotosCounts, AppError>> {
    const canonicalRoot = root === null ? null : canonicalPath(root);
    const scoped = canonicalRoot === null
      ? new Set(this.photoRows.keys())
      : new Set([
        ...[...this.sightings.values()]
          .filter((sighting) => isUnderRoot(sighting.currentPath, canonicalRoot))
          .map((sighting) => sighting.fingerprint),
        ...[...this.photoRows.values()]
          .filter((photo) => isUnderRoot(photo.currentPath, canonicalRoot))
          .map((photo) => photo.fingerprint),
      ]);
    const photoRows = [...this.photoRows.values()].filter((photo) => scoped.has(photo.fingerprint));
    const sightingRows = [...this.sightings.values()].filter((sighting) => scoped.has(sighting.fingerprint));
    const bySightingCount = new Map<string, number>();
    for (const sighting of sightingRows) bySightingCount.set(sighting.fingerprint, (bySightingCount.get(sighting.fingerprint) ?? 0) + 1);
    return Promise.resolve(ok({
      photos: photoRows.length,
      paths: sightingRows.length,
      exifRead: photoRows.filter((photo) => photo.exifReadAt !== null).length,
      exifFailed: photoRows.filter((photo) => photo.exifReadAt === null).length,
      missing: photoRows.filter((photo) => photo.missingAt !== null).length,
      duplicates: [...bySightingCount.values()].filter((count) => count > 1).length,
      proxied: photoRows.filter((photo) => photo.proxyState === 'done').length,
      proxyFailed: photoRows.filter((photo) => photo.proxyState === 'failed').length,
      analysed: photoRows.filter((photo) => this.hasAnyAnalysis(photo.fingerprint)).length,
      facesIndexed: photoRows.filter((photo) => (this.faceIndexState.get(photo.fingerprint) ?? -1) >= FACE_ENGINE_VERSION).length,
    }));
  }

  private hasAnyAnalysis(fingerprint: string): boolean {
    return [...this.analyses.values()].some((row) => row.fingerprint === fingerprint);
  }

  startPhotoRun(run: PhotoRunRecord): Promise<Result<void, AppError>> {
    this.runs.set(run.runId, run);
    return Promise.resolve(ok(undefined));
  }

  updatePhotoRun(run: PhotoRunRecord): Promise<Result<void, AppError>> {
    this.runs.set(run.runId, run);
    return Promise.resolve(ok(undefined));
  }

  deletePhotoRuns(root: string): Promise<Result<void, AppError>> {
    const canonicalRoot = canonicalPath(root);
    for (const [runId, run] of this.runs) {
      if (isUnderRoot(run.root, canonicalRoot)) this.runs.delete(runId);
    }
    return Promise.resolve(ok(undefined));
  }

  listProxyCandidates(root: string): Promise<Result<PhotoProxyCandidate[], AppError>> {
    const canonicalRoot = canonicalPath(root);
    const sightingsUnderRoot = [...this.sightings.values()].filter((sighting) => isUnderRoot(sighting.currentPath, canonicalRoot));
    const newestByFingerprint = new Map<string, PhotoSightingRecord>();
    for (const sighting of sightingsUnderRoot) {
      const current = newestByFingerprint.get(sighting.fingerprint);
      if (current === undefined
        || sighting.lastSeenAt > current.lastSeenAt
        || (sighting.lastSeenAt === current.lastSeenAt && sighting.currentPath < current.currentPath)) {
        newestByFingerprint.set(sighting.fingerprint, sighting);
      }
    }
    const scopedFingerprints = new Set([
      ...sightingsUnderRoot.map((sighting) => sighting.fingerprint),
      ...[...this.photoRows.values()].filter((photo) => isUnderRoot(photo.currentPath, canonicalRoot)).map((photo) => photo.fingerprint),
    ]);
    const candidates = [...this.photoRows.values()]
      .filter((photo) => scopedFingerprints.has(photo.fingerprint))
      .filter((photo) => photo.missingAt === null)
      .sort((left, right) => left.currentPath.localeCompare(right.currentPath))
      .map((photo): PhotoProxyCandidate => {
        const ownerUnderRoot = isUnderRoot(photo.currentPath, canonicalRoot);
        const sourcePath = ownerUnderRoot ? photo.currentPath : (newestByFingerprint.get(photo.fingerprint)?.currentPath ?? photo.currentPath);
        return {
          fingerprint: photo.fingerprint,
          sourcePath,
          ext: photo.ext,
          proxyState: photo.proxyState,
          thumbState: photo.thumbState,
        };
      });
    return Promise.resolve(ok(candidates));
  }

  setProxyOutcome(input: {
    fingerprint: string;
    proxyState: 'done' | 'failed';
    proxyWidth: number | null;
    proxyHeight: number | null;
    thumbState: 'done' | 'failed';
  }): Promise<Result<void, AppError>> {
    const existing = this.photoRows.get(input.fingerprint);
    if (existing === undefined) return Promise.resolve(ok(undefined));
    this.photoRows.set(input.fingerprint, {
      ...existing,
      proxyState: input.proxyState,
      proxyWidth: input.proxyWidth,
      proxyHeight: input.proxyHeight,
      thumbState: input.thumbState,
    });
    return Promise.resolve(ok(undefined));
  }

  listRootPaths(): Promise<Result<string[], AppError>> {
    const roots = new Set([...this.runs.values()].map((run) => run.root));
    return Promise.resolve(ok([...roots].sort((left, right) => left.localeCompare(right))));
  }

  listRoots(): Promise<Result<PhotoRootSummary[], AppError>> {
    const byRoot = new Map<string, string>();
    for (const run of this.runs.values()) {
      const current = byRoot.get(run.root);
      if (current === undefined || run.startedAt > current) byRoot.set(run.root, run.startedAt);
    }
    const summaries = [...byRoot.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([root, lastScanAt]): PhotoRootSummary => {
        const scoped = new Set([
          ...[...this.sightings.values()].filter((sighting) => isUnderRoot(sighting.currentPath, root)).map((sighting) => sighting.fingerprint),
          ...[...this.photoRows.values()].filter((photo) => isUnderRoot(photo.currentPath, root)).map((photo) => photo.fingerprint),
        ]);
        const photoRows = [...this.photoRows.values()].filter((photo) => scoped.has(photo.fingerprint));
        return {
          root,
          photos: photoRows.length,
          missing: photoRows.filter((photo) => photo.missingAt !== null).length,
          lastScanAt,
        };
      });
    return Promise.resolve(ok(summaries));
  }

  listFolderTree(): Promise<Result<PhotoFolderTreeEntry[], AppError>> {
    const counts = new Map<string, { photoCount: number; analysedCount: number }>();
    const fingerprintsByFolder = new Map<string, Set<string>>();
    for (const photo of this.photoRows.values()) {
      const fingerprints = fingerprintsByFolder.get(photo.folderId) ?? new Set<string>();
      fingerprints.add(photo.fingerprint);
      fingerprintsByFolder.set(photo.folderId, fingerprints);
    }
    for (const sighting of this.sightings.values()) {
      const fingerprints = fingerprintsByFolder.get(sighting.folderId) ?? new Set<string>();
      fingerprints.add(sighting.fingerprint);
      fingerprintsByFolder.set(sighting.folderId, fingerprints);
    }
    for (const [folderId, fingerprints] of fingerprintsByFolder) {
      counts.set(folderId, {
        photoCount: fingerprints.size,
        analysedCount: [...fingerprints].filter((fingerprint) => this.analysesFor(fingerprint).length > 0).length,
      });
    }
    const entries = [...this.folders.values()]
      .filter((folder) => counts.has(folder.folderId))
      .map((folder): PhotoFolderTreeEntry => {
        const count = counts.get(folder.folderId) ?? { photoCount: 0, analysedCount: 0 };
        return { folderId: folder.folderId, currentPath: folder.currentPath, ...count };
      })
      .sort((left, right) => left.currentPath.localeCompare(right.currentPath));
    return Promise.resolve(ok(entries));
  }

  listCollectionFolderFacets(): Promise<Result<PhotoCollectionFolderFacet[], AppError>> {
    const visible = new Set<string>();
    for (const photo of this.photoRows.values()) {
      if ((photo.hiddenAt ?? null) === null && this.analysesFor(photo.fingerprint).length > 0) {
        visible.add(photo.fingerprint);
      }
    }
    const fingerprintsByFolder = new Map<string, Set<string>>();
    for (const photo of this.photoRows.values()) {
      if (!visible.has(photo.fingerprint)) continue;
      const fingerprints = fingerprintsByFolder.get(photo.folderId) ?? new Set<string>();
      fingerprints.add(photo.fingerprint);
      fingerprintsByFolder.set(photo.folderId, fingerprints);
    }
    for (const sighting of this.sightings.values()) {
      if (!visible.has(sighting.fingerprint)) continue;
      const fingerprints = fingerprintsByFolder.get(sighting.folderId) ?? new Set<string>();
      fingerprints.add(sighting.fingerprint);
      fingerprintsByFolder.set(sighting.folderId, fingerprints);
    }
    const entries = [...this.folders.values()]
      .filter((folder) => (fingerprintsByFolder.get(folder.folderId)?.size ?? 0) > 0)
      .map((folder): PhotoCollectionFolderFacet => ({
        folderId: folder.folderId,
        currentPath: folder.currentPath,
        count: fingerprintsByFolder.get(folder.folderId)?.size ?? 0,
      }))
      .sort((left, right) => left.currentPath.localeCompare(right.currentPath));
    return Promise.resolve(ok(entries));
  }

  listPhotosInFolder(folderId: string): Promise<Result<PhotoListItem[], AppError>> {
    const sightingCounts = new Map<string, number>();
    for (const sighting of this.sightings.values()) sightingCounts.set(sighting.fingerprint, (sightingCounts.get(sighting.fingerprint) ?? 0) + 1);
    const fingerprints = new Set(
      [...this.sightings.values()]
        .filter((sighting) => sighting.folderId === folderId)
        .map((sighting) => sighting.fingerprint),
    );
    const items = [...this.photoRows.values()]
      .filter((photo) => photo.folderId === folderId || fingerprints.has(photo.fingerprint))
      .sort((left, right) => {
        const leftCaptured = left.capturedAt ?? '';
        const rightCaptured = right.capturedAt ?? '';
        if (leftCaptured !== rightCaptured) return rightCaptured.localeCompare(leftCaptured);
        return left.fingerprint.localeCompare(right.fingerprint);
      })
      .map((photo): PhotoListItem => ({
        fingerprint: photo.fingerprint,
        fileName: photo.fileName,
        currentPath: photo.currentPath,
        ext: photo.ext,
        capturedAt: photo.capturedAt,
        capturedAtSource: photo.capturedAtSource,
        width: photo.width,
        height: photo.height,
        proxyState: photo.proxyState,
        thumbState: photo.thumbState,
        missingAt: photo.missingAt,
        sightings: sightingCounts.get(photo.fingerprint) ?? 0,
        analysed: this.analysesFor(photo.fingerprint).length > 0,
        analysisError: this.latestAnalysisError(photo.fingerprint),
        exifReadAt: photo.exifReadAt,
      }));
    return Promise.resolve(ok(items));
  }

  listPhotosPage(input: { root: string | null; offset: number; limit: number }):
  Promise<Result<{ total: number; items: PhotoListItem[] }, AppError>> {
    const canonicalRoot = input.root === null ? null : canonicalPath(input.root);
    const scoped = canonicalRoot === null
      ? new Set(this.photoRows.keys())
      : new Set([
        ...[...this.sightings.values()].filter((sighting) => isUnderRoot(sighting.currentPath, canonicalRoot)).map((sighting) => sighting.fingerprint),
        ...[...this.photoRows.values()].filter((photo) => isUnderRoot(photo.currentPath, canonicalRoot)).map((photo) => photo.fingerprint),
      ]);
    const sightingCounts = new Map<string, number>();
    for (const sighting of this.sightings.values()) sightingCounts.set(sighting.fingerprint, (sightingCounts.get(sighting.fingerprint) ?? 0) + 1);
    const all = [...this.photoRows.values()]
      .filter((photo) => scoped.has(photo.fingerprint))
      .sort((left, right) => {
        const leftCaptured = left.capturedAt ?? '';
        const rightCaptured = right.capturedAt ?? '';
        if (leftCaptured !== rightCaptured) return rightCaptured.localeCompare(leftCaptured);
        return left.fingerprint.localeCompare(right.fingerprint);
      });
    const page = all.slice(input.offset, input.offset + input.limit).map((photo): PhotoListItem => ({
      fingerprint: photo.fingerprint,
      fileName: photo.fileName,
      currentPath: photo.currentPath,
      ext: photo.ext,
      capturedAt: photo.capturedAt,
      capturedAtSource: photo.capturedAtSource,
      width: photo.width,
      height: photo.height,
      proxyState: photo.proxyState,
      thumbState: photo.thumbState,
      missingAt: photo.missingAt,
      sightings: sightingCounts.get(photo.fingerprint) ?? 0,
      analysed: this.analysesFor(photo.fingerprint).length > 0,
      analysisError: this.latestAnalysisError(photo.fingerprint),
      exifReadAt: photo.exifReadAt,
    }));
    return Promise.resolve(ok({ total: all.length, items: page }));
  }

  getPhotoDetail(fingerprint: string): Promise<Result<PhotoDetail | null, AppError>> {
    const photo = this.photoRows.get(fingerprint);
    if (photo === undefined) return Promise.resolve(ok(null));
    const sightings = [...this.sightings.values()]
      .filter((sighting) => sighting.fingerprint === fingerprint)
      .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt) || left.currentPath.localeCompare(right.currentPath));
    return Promise.resolve(ok({ photo, sightings, analysisError: this.latestAnalysisError(fingerprint) }));
  }

  listAnalysisCandidates(
    root: string,
    configId: string,
    force: boolean,
    languageRule?: AnalysisLanguageCandidateRule,
  ): Promise<Result<PhotoAnalysisCandidates, AppError>> {
    const canonicalRoot = canonicalPath(root);
    const scopedFingerprints = new Set([
      ...[...this.sightings.values()].filter((sighting) => isUnderRoot(sighting.currentPath, canonicalRoot)).map((sighting) => sighting.fingerprint),
      ...[...this.photoRows.values()].filter((photo) => isUnderRoot(photo.currentPath, canonicalRoot)).map((photo) => photo.fingerprint),
    ]);
    const eligible = [...this.photoRows.values()]
      .filter((photo) => scopedFingerprints.has(photo.fingerprint))
      .filter((photo) => photo.missingAt === null && photo.proxyState === 'done')
      .sort((left, right) => left.currentPath.localeCompare(right.currentPath));
    let alreadyAnalysed = 0;
    const candidates: PhotoAnalysisCandidate[] = [];
    for (const photo of eligible) {
      const analysis = this.analyses.get(analysisKey(photo.fingerprint, configId));
      const failed = this.analysisErrors.has(analysisKey(photo.fingerprint, configId));
      const missingResolution = analysis?.resolvedOutputLanguage === undefined || analysis.resolvedTagLanguage === undefined;
      const analysed = analysis !== undefined && !failed && (
        languageRule === undefined
        || missingResolution
        || ((!languageRule.outputAuto || analysis.resolvedOutputLanguage === languageRule.outputLanguage)
          && (!languageRule.tagAuto || analysis.resolvedTagLanguage === languageRule.tagLanguage))
      );
      if (analysed && !force) {
        alreadyAnalysed += 1;
        continue;
      }
      candidates.push({ fingerprint: photo.fingerprint, fileName: photo.fileName, currentPath: photo.currentPath });
    }
    return Promise.resolve(ok({ candidates, alreadyAnalysed }));
  }

  upsertAnalysisConfig(input: { configId: string; descriptorJson: string; label: string; now: string }): Promise<Result<void, AppError>> {
    const existing = this.analysisConfigs.get(input.configId);
    this.analysisConfigs.set(input.configId, {
      configId: input.configId,
      descriptorJson: input.descriptorJson,
      label: input.label,
      firstSeenAt: existing?.firstSeenAt ?? input.now,
      lastUsedAt: input.now,
    });
    return Promise.resolve(ok(undefined));
  }

  recordPhotoAnalysis(input: RecordPhotoAnalysisInput): Promise<Result<void, AppError>> {
    this.analyses.set(analysisKey(input.fingerprint, input.configId), { ...input, tags: [...input.tags] });
    this.analysisErrors.delete(analysisKey(input.fingerprint, input.configId));
    return Promise.resolve(ok(undefined));
  }

  recordPhotoAnalysisFailure(input: RecordPhotoAnalysisFailureInput): Promise<Result<void, AppError>> {
    this.analysisErrors.set(analysisKey(input.fingerprint, input.configId), { ...input });
    return Promise.resolve(ok(undefined));
  }

  private analysesFor(fingerprint: string): InMemoryAnalysisRow[] {
    return [...this.analyses.values()].filter((row) => row.fingerprint === fingerprint);
  }

  private latestAnalysisError(fingerprint: string): PhotoAnalysisError | null {
    const row = [...this.analysisErrors.values()]
      .filter((error) => error.fingerprint === fingerprint)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId))[0];
    if (row === undefined) return null;
    return { code: row.code, message: row.message, createdAt: row.createdAt };
  }

  private resolvePhotoAnalysis(fingerprint: string): InMemoryAnalysisRow | undefined {
    const photo = this.photoRows.get(fingerprint);
    if (photo === undefined) return undefined;
    const rows = this.analysesFor(fingerprint);
    const explicit = rows.find((row) => row.configId === photo.selectedConfigId);
    if (explicit !== undefined) return explicit;
    const folder = this.folders.get(photo.folderId);
    const folderDefault = rows.find((row) => row.configId === folder?.defaultConfigId);
    if (folderDefault !== undefined) return folderDefault;
    return [...rows].sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId))[0];
  }

  lastSearchInput: { match: string; rankingTerms: readonly string[]; hidden?: 'exclude' | 'only' | 'include' | undefined; limit: number; offset: number } | null = null;

  searchPhotos(input: { match: string; rankingTerms: readonly string[]; hidden?: 'exclude' | 'only' | 'include' | undefined; limit: number; offset: number }):
  Promise<Result<PhotoSearchRow[], AppError>> {
    this.lastSearchInput = input;
    const rows = [...this.photoRows.values()]
      .map((photo): PhotoSearchRow | null => {
        if ((input.hidden ?? 'exclude') === 'exclude' && (photo.hiddenAt ?? null) !== null) return null;
        if (input.hidden === 'only' && (photo.hiddenAt ?? null) === null) return null;
        const selected = this.resolvePhotoAnalysis(photo.fingerprint);
        const searchable = [photo.fileName, selected?.description ?? '', ...(selected?.tags ?? []), photo.placeName ?? '']
          .join(' ')
          .toLocaleLowerCase();
        const matches = input.rankingTerms.every((term) => searchable.includes(term.toLocaleLowerCase()));
        if (!matches) return null;
        return {
          fingerprint: photo.fingerprint,
          fileName: photo.fileName,
          currentPath: photo.currentPath,
          ext: photo.ext,
          capturedAt: photo.capturedAt,
          description: selected?.description ?? null,
          snippet: selected?.description ?? photo.fileName,
          tags: selected?.tags === undefined ? [] : [...selected.tags],
          variantCount: this.analysesFor(photo.fingerprint).length,
          thumbState: photo.thumbState,
          proxyState: photo.proxyState,
          missingAt: photo.missingAt,
        };
      })
      .filter((row): row is PhotoSearchRow => row !== null)
      .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint))
      .slice(input.offset, input.offset + input.limit);
    return Promise.resolve(ok(rows));
  }

  collectionPage(input: {
    match: string | null;
    rankingTerms: readonly string[];
    from: string | null;
    to: string | null;
    folderId: string | null;
    fingerprints: readonly string[] | null;
    tagTermSets: readonly (readonly string[])[];
    excludeMissing: boolean;
    hidden?: 'exclude' | 'only' | 'include' | undefined;
    sort: 'relevance' | 'captured_desc' | 'captured_asc' | 'name_asc';
    limit: number;
    offset: number;
    after?: CollectionRowAnchor | null | undefined;
  }): Promise<Result<{ total: number; rows: PhotoSearchRow[] }, AppError>> {
    const rows = [...this.photoRows.values()]
      .map((photo): PhotoSearchRow | null => {
        if ((input.hidden ?? 'exclude') === 'exclude' && (photo.hiddenAt ?? null) !== null) return null;
        if (input.hidden === 'only' && (photo.hiddenAt ?? null) === null) return null;
        if (this.analysesFor(photo.fingerprint).length === 0) return null;
        if (input.fingerprints !== null && !input.fingerprints.includes(photo.fingerprint)) return null;
        const selected = this.resolvePhotoAnalysis(photo.fingerprint);
        const tags = selected?.tags === undefined ? [] : [...selected.tags];
        const searchable = [photo.fileName, selected?.description ?? '', ...tags, photo.placeName ?? '']
          .join(' ')
          .toLocaleLowerCase();
        if (input.match !== null && !input.rankingTerms.every((term) => searchable.includes(term.toLocaleLowerCase()))) {
          return null;
        }
        if (input.tagTermSets.length > 0 && !input.tagTermSets.every((termSet) => termSet.some((term) => tags.includes(term)))) {
          return null;
        }
        if (input.excludeMissing && photo.missingAt !== null) return null;
        if (input.from !== null && (photo.capturedAt === null || photo.capturedAt < input.from)) return null;
        if (input.to !== null && (photo.capturedAt === null || photo.capturedAt > input.to)) return null;
        if (input.folderId !== null && photo.folderId !== input.folderId
          && ![...this.sightings.values()].some((sighting) =>
            sighting.fingerprint === photo.fingerprint && sighting.folderId === input.folderId)) return null;
        return {
          fingerprint: photo.fingerprint,
          fileName: photo.fileName,
          currentPath: photo.currentPath,
          ext: photo.ext,
          capturedAt: photo.capturedAt,
          description: selected?.description ?? null,
          snippet: selected?.description ?? photo.fileName,
          tags,
          variantCount: this.analysesFor(photo.fingerprint).length,
          thumbState: photo.thumbState,
          proxyState: photo.proxyState,
          missingAt: photo.missingAt,
        };
      })
      .filter((row): row is PhotoSearchRow => row !== null);
    const relevance = input.match !== null && input.sort === 'relevance';
    const sorted = relevance
      ? scorePhotoCollectionRows(rows, input.rankingTerms)
      : sortPhotoCollectionRows(rows, input.sort);
    const anchor = input.after ?? null;
    if (anchor !== null && !relevance) {
      const sort = input.sort === 'relevance' ? 'captured_desc' : input.sort;
      const remaining = sorted.filter((row) => compareFakeRowToAnchor(sort, {
        capturedAt: row.capturedAt,
        fileName: row.fileName,
        displayName: row.fileName,
        fingerprint: row.fingerprint,
      }, anchor) > 0);
      return Promise.resolve(ok({ total: sorted.length, rows: remaining.slice(0, input.limit) }));
    }
    return Promise.resolve(ok({
      total: sorted.length,
      rows: sorted.slice(input.offset, input.offset + input.limit),
    }));
  }

  expandPhotoTagTerms(terms: readonly string[]): Promise<Result<TagTermExpansion[], AppError>> {
    const expansions = terms.flatMap((term) => {
      const canonical = this.photoTagAliases.get(term) ?? term;
      const group = new Set<string>([canonical]);
      for (const [alias, target] of this.photoTagAliases.entries()) {
        if (target === canonical) group.add(alias);
      }
      group.delete(term);
      return group.size === 0 ? [] : [{ term, equivalents: [...group].sort((left, right) => left.localeCompare(right)) }];
    });
    return Promise.resolve(ok(expansions));
  }

  listPhotoVariants(fingerprint: string): Promise<Result<PhotoVariantRecord[], AppError>> {
    const photo = this.photoRows.get(fingerprint);
    const selected = this.resolvePhotoAnalysis(fingerprint);
    const variants = this.analysesFor(fingerprint)
      .map((row): PhotoVariantRecord => ({
        configId: row.configId,
        label: this.analysisConfigs.get(row.configId)?.label ?? row.configId,
        description: row.description,
        scene: row.scene,
        quality: row.quality,
        language: row.language,
        analyzer: row.analyzer,
        model: row.model,
        batchSize: row.batchSize,
        createdAt: row.createdAt,
        tags: [...row.tags],
        selected: selected?.configId === row.configId,
        explicit: photo?.selectedConfigId === row.configId,
      }))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId));
    return Promise.resolve(ok(variants));
  }

  resolveSelectedConfigId(fingerprint: string): Promise<Result<string | null, AppError>> {
    return Promise.resolve(ok(this.resolvePhotoAnalysis(fingerprint)?.configId ?? null));
  }

  setSelectedPhotoVariant(fingerprint: string, configId: string | null): Promise<Result<void, AppError>> {
    if (configId !== null && !this.analyses.has(analysisKey(fingerprint, configId))) {
      return Promise.resolve({ ok: false, error: appError('variant_not_found', `Analysis variant not found: ${fingerprint}/${configId}`) });
    }
    const photo = this.photoRows.get(fingerprint);
    if (photo !== undefined) this.photoRows.set(fingerprint, { ...photo, selectedConfigId: configId });
    return Promise.resolve(ok(undefined));
  }

  deletePhotoVariant(fingerprint: string, configId: string): Promise<Result<void, AppError>> {
    this.analyses.delete(analysisKey(fingerprint, configId));
    this.analysisErrors.delete(analysisKey(fingerprint, configId));
    const photo = this.photoRows.get(fingerprint);
    if (photo?.selectedConfigId === configId) this.photoRows.set(fingerprint, { ...photo, selectedConfigId: null });
    return Promise.resolve(ok(undefined));
  }

  setPhotoFolderDefaultVariant(folderId: string, configId: string | null): Promise<Result<void, AppError>> {
    const folder = this.folders.get(folderId);
    if (folder !== undefined) this.folders.set(folderId, { ...folder, defaultConfigId: configId });
    return Promise.resolve(ok(undefined));
  }

  private photoIndexStateFor(kind: SubjectKind): Map<string, number> {
    return kind === 'pet' ? this.petIndexState : this.faceIndexState;
  }

  listPhotoFaceIndexCandidates(root: string, kind: SubjectKind):
  Promise<Result<{ inScope: number; candidates: PhotoFaceIndexCandidate[] }, AppError>> {
    const canonicalRoot = canonicalPath(root);
    const inScope = [...this.photoRows.values()]
      .filter((photo) => photo.proxyState === 'done' && photo.missingAt === null)
      .filter((photo) => [...this.sightings.values()]
        .some((sighting) => sighting.fingerprint === photo.fingerprint && isUnderRoot(sighting.currentPath, canonicalRoot)));
    const candidates: PhotoFaceIndexCandidate[] = inScope
      .map((photo) => ({
        fingerprint: photo.fingerprint,
        currentPath: photo.currentPath,
        previousEngineVersion: this.photoIndexStateFor(kind).get(photo.fingerprint) ?? null,
      }))
      .filter((candidate) => candidate.previousEngineVersion === null || candidate.previousEngineVersion < SUBJECT_ENGINE_VERSION[kind])
      .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint));
    return Promise.resolve(ok({ inScope: inScope.length, candidates }));
  }

  completePhotoFaceIndex(fingerprint: string, engineVersion: number, kind: SubjectKind): Promise<Result<void, AppError>> {
    this.photoIndexStateFor(kind).set(fingerprint, engineVersion);
    return Promise.resolve(ok(undefined));
  }

  countStalePhotoFaceIndexFiles(engineVersion: number, kind: SubjectKind): Promise<Result<number, AppError>> {
    return Promise.resolve(ok([...this.photoIndexStateFor(kind).values()].filter((version) => version < engineVersion).length));
  }

  countPhotoFaceIndexFiles(kind: SubjectKind): Promise<Result<number, AppError>> {
    return Promise.resolve(ok(this.photoIndexStateFor(kind).size));
  }

  clearPhotoFaceIndex(kind: SubjectKind): Promise<Result<void, AppError>> {
    this.photoIndexStateFor(kind).clear();
    return Promise.resolve(ok(undefined));
  }

  private isPhotoScoped(fingerprint: string, currentPath: string, root: string | null): boolean {
    if (root === null) return true;
    if (isUnderRoot(currentPath, root)) return true;
    return [...this.sightings.values()].some((sighting) => sighting.fingerprint === fingerprint && isUnderRoot(sighting.currentPath, root));
  }

  listPhotoGeoBackfillCandidates(input: { root: string | null }): Promise<Result<PhotoGeoBackfillCandidate[], AppError>> {
    const root = input.root === null ? null : canonicalPath(input.root);
    const rows = [...this.photoRows.values()]
      .filter((photo) => this.isPhotoScoped(photo.fingerprint, photo.currentPath, root))
      .map((photo): PhotoGeoBackfillCandidate => ({
        fingerprint: photo.fingerprint,
        fileName: photo.fileName,
        currentPath: photo.currentPath,
        capturedAt: photo.capturedAt,
        capturedAtSource: photo.capturedAtSource,
        gpsLat: photo.gpsLat,
        gpsLon: photo.gpsLon,
        gpsSource: parsePhotoGpsSourceFake(photo.gpsSource),
        placeName: photo.placeName,
      }))
      .sort((left, right) => `${left.currentPath}/${left.fileName}`.localeCompare(`${right.currentPath}/${right.fileName}`));
    return Promise.resolve(ok(rows));
  }

  applyPhotoGeoBackfill(input: ApplyPhotoGeoBackfillInput): Promise<Result<ApplyGeoBackfillResult, AppError>> {
    const existing = this.photoRows.get(input.fingerprint);
    if (existing === undefined) return Promise.resolve(ok('skipped_precedence'));

    let outcome: ApplyGeoBackfillResult = 'unchanged';

    let nextGpsLat = existing.gpsLat;
    let nextGpsLon = existing.gpsLon;
    let nextGpsSource = existing.gpsSource;
    let nextAccuracyM = existing.gpsAccuracyM;
    let nextIntervalKind = existing.gpsIntervalKind;
    let nextResolvedAt = existing.gpsResolvedAt;
    if (input.location !== undefined) {
      const accepted = acceptsGpsWrite(
        { lat: existing.gpsLat, lon: existing.gpsLon, source: parsePhotoGpsSourceFake(existing.gpsSource) },
        { lat: input.location.lat, lon: input.location.lon, source: input.location.source },
      );
      if (!accepted) {
        outcome = 'skipped_precedence';
      } else {
        const unchanged = existing.gpsLat === input.location.lat && existing.gpsLon === input.location.lon
          && existing.gpsIntervalKind === input.location.intervalKind;
        nextGpsLat = input.location.lat;
        nextGpsLon = input.location.lon;
        nextGpsSource = input.location.source;
        nextAccuracyM = input.location.accuracyM;
        nextIntervalKind = input.location.intervalKind;
        nextResolvedAt = input.location.resolvedAt;
        if (!unchanged) outcome = 'written';
      }
    }

    const existingPlace = photoRowToPlaceFake(existing);
    let nextPlaceName = existing.placeName;
    let nextPlaceRegion = existing.placeRegion;
    let nextPlaceCountry = existing.placeCountry;
    let nextPlaceCountryCode = existing.placeCountryCode;
    let nextPlaceDistanceM = existing.placeDistanceM;
    let nextPlaceDataset = existing.placeDataset;
    if (input.place !== undefined && JSON.stringify(existingPlace) !== JSON.stringify(input.place)) {
      nextPlaceName = input.place?.name ?? null;
      nextPlaceRegion = input.place?.region ?? null;
      nextPlaceCountry = input.place?.country ?? null;
      nextPlaceCountryCode = input.place?.countryCode ?? null;
      nextPlaceDistanceM = input.place?.distanceM ?? null;
      nextPlaceDataset = input.place?.dataset ?? null;
      if (outcome !== 'skipped_precedence' || input.location === undefined) outcome = 'written';
    }

    if (outcome === 'written') {
      this.photoRows.set(input.fingerprint, {
        ...existing,
        gpsLat: nextGpsLat,
        gpsLon: nextGpsLon,
        gpsSource: nextGpsSource,
        gpsAccuracyM: nextAccuracyM,
        gpsIntervalKind: nextIntervalKind,
        gpsResolvedAt: nextResolvedAt,
        placeName: nextPlaceName,
        placeRegion: nextPlaceRegion,
        placeCountry: nextPlaceCountry,
        placeCountryCode: nextPlaceCountryCode,
        placeDistanceM: nextPlaceDistanceM,
        placeDataset: nextPlaceDataset,
      });
    }
    return Promise.resolve(ok(outcome));
  }

  listPhotoLocations(): Promise<Result<{ totalPhotos: number; rows: PhotoLocationRow[] }, AppError>> {
    const rows: PhotoLocationRow[] = [...this.photoRows.values()]
      .filter((photo) => (photo.hiddenAt ?? null) === null)
      .filter((photo) => photo.gpsLat !== null && photo.gpsLon !== null)
      .map((photo): PhotoLocationRow => {
        const folder = this.folders.get(photo.folderId);
        return {
          fingerprint: photo.fingerprint,
          fileName: photo.fileName,
          lat: photo.gpsLat ?? 0,
          lon: photo.gpsLon ?? 0,
          missing: photo.missingAt !== null,
          capturedAt: photo.capturedAt,
          thumbState: photo.thumbState,
          folder: {
            folderId: folder?.folderId ?? photo.folderId,
            currentPath: folder?.currentPath ?? '',
            displayName: folder?.displayName ?? '',
          },
          source: parsePhotoGpsSourceFake(photo.gpsSource),
          accuracyM: photo.gpsAccuracyM,
          intervalKind: parsePhotoIntervalKindFake(photo.gpsIntervalKind),
          place: photoRowToPlaceFake(photo),
        };
      })
      .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint));
    return Promise.resolve(ok({ totalPhotos: [...this.photoRows.values()].filter((photo) => (photo.hiddenAt ?? null) === null).length, rows }));
  }

  setPhotosHidden(fingerprints: readonly string[], hiddenAt: number | null): Promise<Result<{ changed: number; unchanged: number }, AppError>> {
    let changed = 0;
    let unchanged = 0;
    for (const fingerprint of new Set(fingerprints)) {
      const photo = this.photoRows.get(fingerprint);
      if (photo === undefined) continue;
      const current = photo.hiddenAt ?? null;
      if ((hiddenAt === null && current === null) || (hiddenAt !== null && current !== null)) {
        unchanged += 1;
        continue;
      }
      this.photoRows.set(fingerprint, { ...photo, hiddenAt });
      changed += 1;
    }
    return Promise.resolve(ok({ changed, unchanged }));
  }

  countHidden(): Promise<Result<number, AppError>> {
    return Promise.resolve(ok([...this.photoRows.values()].filter((photo) => (photo.hiddenAt ?? null) !== null).length));
  }

  listHiddenFingerprints(): Promise<Result<string[], AppError>> {
    const fingerprints = [...this.photoRows.values()]
      .filter((photo) => (photo.hiddenAt ?? null) !== null)
      .map((photo) => photo.fingerprint)
      .sort(compareUtf8Bytes);
    return Promise.resolve(ok(fingerprints));
  }

  listFolders(): Promise<Result<PhotoFolderRecord[], AppError>> {
    return Promise.resolve(ok([...this.folders.values()]));
  }

  rootRelocationStats(fromRoot: string, toRoot: string): Promise<Result<PhotosRootRelocationStats, AppError>> {
    const movedPaths = [...this.sightings.values()].filter((sighting) => rebasePath(sighting.currentPath, fromRoot, toRoot) !== null);
    const pathCollisions = movedPaths
      .filter((sighting) => this.sightings.has(sightingKey(sighting.fingerprint, rebasePath(sighting.currentPath, fromRoot, toRoot) ?? '')))
      .map((sighting) => sighting.currentPath)
      .sort(compareUtf8Bytes);
    return Promise.resolve(ok({
      photos: [...this.photoRows.values()].filter((photo) => rebasePath(photo.currentPath, fromRoot, toRoot) !== null).length,
      paths: movedPaths.length,
      runs: [...this.runs.values()].filter((run) => rebasePath(run.root, fromRoot, toRoot) !== null).length,
      pathCollisions,
    }));
  }

  relocateRoot(input: RootRelocationInput): Promise<Result<PhotosRootRelocationResult, AppError>> {
    const idMap = new Map(input.folders.map((folder) => [folder.fromFolderId, folder.toFolderId]));
    for (const folder of input.folders) {
      const existing = this.folders.get(folder.fromFolderId);
      if (existing === undefined) continue;
      this.folders.delete(folder.fromFolderId);
      this.folders.set(folder.toFolderId, {
        ...existing,
        folderId: folder.toFolderId,
        currentPath: canonicalPath(folder.toPath),
        displayName: folder.displayName,
      });
    }
    let photos = 0;
    for (const [fingerprint, photo] of this.photoRows) {
      const currentPath = rebasePath(photo.currentPath, input.fromRoot, input.toRoot);
      if (currentPath !== null) photos += 1;
      this.photoRows.set(fingerprint, {
        ...photo,
        folderId: idMap.get(photo.folderId) ?? photo.folderId,
        currentPath: currentPath ?? photo.currentPath,
      });
    }
    let paths = 0;
    for (const [key, sighting] of [...this.sightings]) {
      const currentPath = rebasePath(sighting.currentPath, input.fromRoot, input.toRoot);
      const folderId = idMap.get(sighting.folderId) ?? sighting.folderId;
      if (currentPath === null && folderId === sighting.folderId) continue;
      if (currentPath !== null) paths += 1;
      this.sightings.delete(key);
      const moved = { ...sighting, folderId, currentPath: currentPath ?? sighting.currentPath };
      this.sightings.set(sightingKey(moved.fingerprint, moved.currentPath), moved);
    }
    let runs = 0;
    for (const [runId, run] of this.runs) {
      const root = rebasePath(run.root, input.fromRoot, input.toRoot);
      if (root === null) continue;
      runs += 1;
      this.runs.set(runId, { ...run, root });
    }
    return Promise.resolve(ok({ folders: input.folders.length, photos, paths, runs }));
  }
}

const parsePhotoGpsSourceFake = (value: string | null): GpsSource | null =>
  value === 'camera' || value === 'timeline' || value === 'manual' ? value : null;

const parsePhotoIntervalKindFake = (value: string | null): TimelineIntervalKind | null =>
  value === 'visit' || value === 'activity' || value === 'path' ? value : null;

const photoRowToPlaceFake = (row: {
  placeName: string | null;
  placeRegion: string | null;
  placeCountry: string | null;
  placeCountryCode: string | null;
  placeDistanceM: number | null;
  placeDataset: string | null;
}): CatalogPlace | null => {
  if (row.placeName === null) return null;
  return {
    name: row.placeName,
    region: row.placeRegion,
    country: row.placeCountry,
    countryCode: row.placeCountryCode,
    distanceM: row.placeDistanceM ?? 0,
    dataset: row.placeDataset ?? '',
  };
};

const analysisKey = (fingerprint: string, configId: string): string => `${fingerprint} ${configId}`;

interface FakePhotoMediaCall {
  sourcePath: string;
  ext: PhotoExtension;
  proxyPath: string;
  thumbPath: string;
}

export class FakePhotoMediaPort implements PhotoMediaPort {
  readonly calls: FakePhotoMediaCall[] = [];
  private readonly failurePaths = new Set<string>();
  private readonly outcomeOverrides = new Map<string, Partial<PhotoProxyOutcome>>();

  constructor(private readonly artifacts?: InMemoryFileSystem) {}

  failFor(sourcePath: string): void {
    this.failurePaths.add(sourcePath);
  }

  outcomeFor(sourcePath: string, outcome: Partial<PhotoProxyOutcome>): void {
    this.outcomeOverrides.set(sourcePath, outcome);
  }

  createProxy(input: FakePhotoMediaCall): Promise<Result<PhotoProxyOutcome, AppError>> {
    this.calls.push(input);
    if (this.failurePaths.has(input.sourcePath)) {
      return Promise.resolve({ ok: false, error: appError('thumbnail_error', `Fake proxy failure for ${input.sourcePath}`) });
    }
    const override = this.outcomeOverrides.get(input.sourcePath) ?? {};
    const outcome: PhotoProxyOutcome = {
      proxyWidth: override.proxyWidth ?? 1280,
      proxyHeight: override.proxyHeight ?? 720,
      thumbWidth: override.thumbWidth === undefined ? 320 : override.thumbWidth,
      thumbHeight: override.thumbHeight === undefined ? 180 : override.thumbHeight,
      source: override.source ?? 'downscale',
    };
    this.artifacts?.addFile(input.proxyPath, { content: `proxy:${input.sourcePath}` });
    if (outcome.thumbWidth !== null) this.artifacts?.addFile(input.thumbPath, { content: `thumb:${input.sourcePath}` });
    return Promise.resolve(ok(outcome));
  }
}

const sortPhotoCollectionRows = (
  rows: readonly PhotoSearchRow[],
  sort: 'relevance' | 'captured_desc' | 'captured_asc' | 'name_asc',
): PhotoSearchRow[] => {
  const sorted = [...rows];
  const nameTieBreak = (left: PhotoSearchRow, right: PhotoSearchRow): number =>
    compareUtf8Bytes(left.fileName, right.fileName) || compareUtf8Bytes(left.fingerprint, right.fingerprint);
  switch (sort) {
    case 'relevance':
    case 'captured_desc':
      return sorted.sort((left, right) =>
        capturedAtCompare(left.capturedAt, right.capturedAt, -1) || nameTieBreak(left, right));
    case 'captured_asc':
      return sorted.sort((left, right) =>
        capturedAtCompare(left.capturedAt, right.capturedAt, 1) || nameTieBreak(left, right));
    case 'name_asc':
      return sorted.sort(nameTieBreak);
  }
};

const capturedAtCompare = (left: string | null, right: string | null, direction: 1 | -1): number => {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return direction * compareUtf8Bytes(left, right);
};

const countTermOccurrences = (value: string, term: string): number => {
  const haystack = value.toLocaleLowerCase();
  const needle = term.toLocaleLowerCase();
  if (needle.length === 0) return 0;
  let count = 0;
  let offset = 0;
  while (offset < haystack.length) {
    const index = haystack.indexOf(needle, offset);
    if (index === -1) return count;
    count += 1;
    offset = index + needle.length;
  }
  return count;
};

const scorePhotoCollectionRows = (
  rows: readonly PhotoSearchRow[],
  rankingTerms: readonly string[],
): PhotoSearchRow[] => {
  const scored = rows.map((row) => {
    const tagsText = row.tags.join(' ');
    let score = 0;
    for (const term of rankingTerms) {
      score += countTermOccurrences(row.fileName, term) * 80;
      score += countTermOccurrences(tagsText, term) * 45;
      score += countTermOccurrences(row.description ?? '', term) * 30;
    }
    return { row, score };
  });
  return scored
    .sort((left, right) =>
      right.score - left.score
      || compareUtf8Bytes(left.row.fileName, right.row.fileName)
      || compareUtf8Bytes(left.row.fingerprint, right.row.fingerprint))
    .map((entry) => entry.row);
};

const sightingKey = (fingerprint: string, currentPath: string): string => `${fingerprint} ${currentPath}`;

const isUnderRoot = (candidate: string, root: string): boolean =>
  candidate === root || candidate.startsWith(`${root}/`);
