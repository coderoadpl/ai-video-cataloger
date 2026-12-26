import { AsyncLocalStorage } from 'node:async_hooks';
import { and, asc, desc, eq, inArray, notInArray, isNull, or } from 'drizzle-orm';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import {
  EMBEDDING_DIM_BY_KIND,
  SUBJECT_ENGINE_VERSION,
  petSpeciesSchema,
  subjectEmbeddingSchema,
  normalizePeoplePairDecision,
  orderObservationPair,
  peoplePairDecisionSchema,
  type PeoplePairDecision,
  gridThumbnailStateSchema,
  type GridThumbnailState,
  updateCentroid,
  GLOBAL_CATALOG_SCHEMA_VERSION,
  LEGACY_CONFIG_ID,
  analysisLanguageResolutionSchema,
  catalogVariantSchema,
  configId,
  configDescriptorSchema,
  faceBoxSchema,
  parseDriveRunBatchState,
  appError,
  canonicalPath,
  normalizeTagList,
  normalizeTagName,
  ok,
  rebasePath,
  rebasePathByPrefixes,
  type AppError,
  acceptsGpsWrite,
  type CatalogAnalysis,
  type CatalogFile,
  type CatalogFolder,
  type CatalogPlace,
  type CatalogVariant,
  type FaceObservation,
  type FaceObservationSummary,
  type GpsSource,
  type Person,
  type PetSpecies,
  type SubjectKind,
  type Result,
  type TimelineIntervalKind,
} from '@core/domain/index.js';
import type {
  AnalyzedFileLocation,
  ApplyGeoBackfillInput,
  ApplyGeoBackfillResult,
  CatalogFilePerson,
  CatalogRootRelocationResult,
  CatalogRootRelocationStats,
  CatalogFileRecord,
  FaceIndexCandidate,
  FaceIndexScope,
  FaceStatusCounts,
  GeoBackfillCandidate,
  CatalogLockProcessName,
  CatalogLockSnapshot,
  CatalogLocationRow,
  CatalogLocationsSnapshot,
  CatalogSearchFilters,
  CatalogSearchInput,
  CatalogSearchResults,
  CatalogSearchRow,
  CatalogTagAlias,
  CatalogTagAliasResult,
  CatalogTagSummary,
  CollectionRowAnchor,
  DriveRunRecord,
  ForgetEntryResult,
  GlobalCatalogCounts,
  GlobalCatalogStore,
  LibraryFacets,
  SubjectKindFilter,
  ReconcileFolderInput,
  ReconcileFolderResult,
  RootRelocationInput,
  TagTermExpansion,
} from '@core/server/index.js';

import {
  analyses,
  analysisConfigs,
  createGlobalCatalogSchemaSqlV1,
  driveRuns,
  faceIndexState,
  petIndexState,
  faceObservations,
  fileTags,
  files,
  folders,
  globalCatalogSchema,
  migrateGlobalCatalogSchemaSqlV2,
  migrateGlobalCatalogSchemaSqlV3,
  migrateGlobalCatalogSchemaSqlV4,
  migrateGlobalCatalogSchemaSqlV5,
  migrateGlobalCatalogSchemaSqlV6,
  migrateGlobalCatalogSchemaSqlV7,
  migrateGlobalCatalogSchemaSqlV8,
  migrateGlobalCatalogSchemaSqlV9,
  migrateGlobalCatalogSchemaSqlV10,
  migrateGlobalCatalogSchemaSqlV11,
  migrateGlobalCatalogSchemaSqlV12,
  migrateGlobalCatalogSchemaSqlV13,
  migrateGlobalCatalogSchemaSqlV14,
  migrateGlobalCatalogSchemaSqlV17,
  migrateGlobalCatalogSchemaSqlV18,
  migrateGlobalCatalogSchemaSqlV19,
  migrateGlobalCatalogSchemaSqlV20,
  peoplePairDecisions,
  schemaMeta,
  tagAliases,
  tags,
  people,
} from './global-catalog-schema.js';
import { clearAutoFlush, clearAutoFlushTimer, createAutoFlushState, registerAutoFlushExit, scheduleAutoFlush } from './auto-flush.js';
import { closeHomeDatabase, ensureHomeDatabase, type HomeDatabaseConnection } from './home-database.js';
import { CatalogAppError, HomeLock, type CatalogLockFs } from './home-lock.js';
import { prepareRankingTerms, pushTopRanked, sumNormalizedTermCounts } from './search-score.js';
import { acquireSnapshotLease } from './folder-catalog.js';
import {
  checkpointSqlite, snapshotSqlite, withSqliteTransaction, type SqliteClient, type SqliteValue,
} from './sqlite-client.js';
import { drizzleSqlite, type SqliteDatabase } from './sqlite-drizzle.js';
import { normalizeStoredTagNames } from './tag-normalization-migration.js';

const dbDirectoryName = '.ai-video-cataloger';
const dbFileName = 'catalog.db';
const AUTO_FLUSH_MIN_MUTATION_COUNT = 25;
const AUTO_FLUSH_MAX_MUTATION_COUNT = 1000;
const AUTO_FLUSH_INTERVAL_MS = 30_000;
const analyzedFileLocationSchema = z.object({
  fingerprint: z.string(),
  folderId: z.string(),
  fileName: z.string(),
  finalName: z.string().nullable(),
  folderPath: z.string().nullable(),
});
const analyzedFileLocationsSchema = z.array(analyzedFileLocationSchema);

export type { CatalogLockFs };

type GlobalSchema = typeof globalCatalogSchema;
type GlobalDrizzle = SqliteDatabase<GlobalSchema>;

type CatalogConnection = HomeDatabaseConnection<GlobalDrizzle>;

export interface GlobalCatalogAdapterOptions {
  homeDirectory?: string | undefined;
  processName?: CatalogLockProcessName | undefined;
  lockMode?: 'none' | 'lazy' | 'eager' | undefined;
  isProcessAlive?: ((pid: number) => boolean) | undefined;
  lockFs?: CatalogLockFs | undefined;
  lock?: HomeLock | undefined;
  nowMs?: (() => number) | undefined;
  onPersist?: (() => void) | undefined;
}

export class SqliteGlobalCatalogStore implements GlobalCatalogStore {
  private readonly filePath: string;
  private readonly lockMode: 'none' | 'lazy' | 'eager';
  private readonly lock: HomeLock;
  private readonly nowMs: () => number;
  private readonly onPersist: () => void;
  private dirtyCount = 0;
  private connectionEpoch = 0;
  private writeEpoch = 0;
  private readonly countCache = new Map<string, number>();
  private countCacheRevision = '';
  private tagsCache: { revision: string; tags: CatalogTagSummary[] } | null = null;
  private facetsCache: { revision: string; hiddenKey: string; facets: LibraryFacets } | null = null;
  private durabilityErrorCode: AppError['code'] | null = null;
  private lastPersistedAtMs: number;
  private batchOpen = false;
  private batchChanged = false;
  private retryCheckpointAtMs: number | null = null;
  private readonly operationContext = new AsyncLocalStorage<symbol>();
  private activeOperation: symbol | undefined;
  private operationTail: Promise<void> = Promise.resolve();
  private readonly autoFlushState = createAutoFlushState();
  private readonly flushOnExit = (): void => {
    try {
      this.checkpoint(true);
    } catch (cause) {
      this.recordCheckpointFailure(cause);
    } finally {
      try {
        this.close();
      } catch (cause) {
        this.recordCheckpointFailure(cause);
      }
    }
  };
  private readonly pendingSearchDocuments = new Set<string>();
  private state: CatalogConnection | null = null;

  constructor(options: GlobalCatalogAdapterOptions = {}) {
    const homeDirectory = options.homeDirectory ?? homedir();
    this.filePath = globalCatalogPath(homeDirectory);
    this.nowMs = options.nowMs ?? Date.now;
    this.onPersist = options.onPersist ?? (() => {});
    this.lastPersistedAtMs = this.nowMs();
    this.lockMode = options.lockMode ?? (options.processName === undefined ? 'none' : 'lazy');
    this.lock = options.lock ?? new HomeLock({
      homeDirectory,
      processName: options.processName ?? 'cli',
      lockMode: this.lockMode,
      isProcessAlive: options.isProcessAlive,
      lockFs: options.lockFs,
    });
    if (this.lockMode === 'eager') {
      try {
        this.lock.takeWriteLock();
      } catch (cause) {
        if (!(cause instanceof CatalogAppError) || cause.appError.code !== 'catalog_locked') throw cause;
      }
    }
  }

  databasePath(): string {
    return this.filePath;
  }

  stateRevision(): string | null {
    if (this.state === null || this.state.kind === 'detached') return null;
    return `${String(this.connectionEpoch)}:${String(this.writeEpoch)}:${String(this.state.client.dataVersion)}`;
  }

  private stateRevisionOf(client: SqliteClient): string {
    return `${String(this.connectionEpoch)}:${String(this.writeEpoch)}:${String(client.dataVersion)}`;
  }

  private cachedCount(client: SqliteClient, key: string, compute: () => number): number {
    const revision = this.stateRevisionOf(client);
    if (this.countCacheRevision !== revision) {
      this.countCache.clear();
      this.countCacheRevision = revision;
    }
    const cached = this.countCache.get(key);
    if (cached !== undefined) return cached;
    const computed = compute();
    if (this.countCache.size >= 64) {
      const oldest = this.countCache.keys().next().value;
      if (oldest !== undefined) this.countCache.delete(oldest);
    }
    this.countCache.set(key, computed);
    return computed;
  }

  durabilityStatus(): ReturnType<GlobalCatalogStore['durabilityStatus']> {
    return {
      degraded: this.durabilityErrorCode !== null,
      pendingWrites: this.dirtyCount > 0,
      lastErrorCode: this.durabilityErrorCode,
    };
  }

  async snapshotTo(targetPath: string, signal?: AbortSignal | undefined): Promise<Result<{ sizeBytes: number; schemaVersion: number }, AppError>> {
    return this.serial(async () => {
      let leased = false;
      try {
        if (path.resolve(targetPath) === path.resolve(this.filePath)) {
          return { ok: false, error: appError('conflict', 'Cannot snapshot the catalog onto itself') };
        }
        if (this.batchOpen || this.state?.client.isTransaction) {
          return { ok: false, error: appError('conflict', 'Snapshot must run after the catalog batch settles') };
        }
        await acquireSnapshotLease(this.lock, signal);
        leased = true;
        const state = this.ensureOpen(existsSync(this.filePath));
        const flushed = this.flushCheckpoint({ force: true });
        if (!flushed.ok) return flushed;
        mkdirSync(path.dirname(targetPath), { recursive: true });
        snapshotSqlite(state.client, targetPath);
        return ok({ sizeBytes: statSync(targetPath).size, schemaVersion: GLOBAL_CATALOG_SCHEMA_VERSION });
      } catch (cause) {
        return failure(cause);
      } finally {
        if (leased) {
          this.lock.releaseLease();
          if (this.dirtyCount === 0) this.lock.releaseIfIdle();
        }
      }
    });
  }

  async flush(): Promise<Result<void, AppError>> {
    return this.serial(async () => this.flushCheckpoint());
  }

  private flushCheckpoint({ force = false, releaseLock = true } = {}): Result<void, AppError> {
    if (this.batchOpen || this.state?.client.isTransaction) {
      return { ok: false, error: appError('conflict', 'Flush must run after the catalog batch settles') };
    }
    try {
      if (this.checkpoint(force) && releaseLock) this.lock.releaseIfIdle();
      this.scheduleAutoFlush();
      return ok(undefined);
    } catch (cause) {
      const error = this.recordCheckpointFailure(cause);
      this.scheduleAutoFlush();
      return { ok: false, error };
    }
  }

  async acquireLease(): Promise<Result<void, AppError>> {
    try {
      this.lock.acquireLease();
      return ok(undefined);
    } catch (cause) {
      return failure(cause);
    }
  }

  async releaseLease(): Promise<Result<void, AppError>> {
    this.lock.releaseLease();
    return this.flush();
  }

  async dispose(): Promise<Result<void, AppError>> {
    return this.serial(async () => {
      if (this.batchOpen || this.state?.client.isTransaction) {
        return { ok: false, error: appError('conflict', 'Dispose must run after the catalog batch settles') };
      }
      const flushed = this.flushCheckpoint({ force: true, releaseLock: false });
      try {
        this.close();
        return flushed;
      } catch (cause) {
        return flushed.ok ? failure(cause) : flushed;
      }
    });
  }

  async withBatch<T>(operation: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> {
    return this.serial(async () => {
      if (this.batchOpen) return operation();
      try {
        clearAutoFlushTimer(this.autoFlushState);
        this.lock.takeWriteLock();
        const { client, db } = this.ensureOpen(true);
        client.run('BEGIN IMMEDIATE');
        this.batchOpen = true;
        const result = await operation();
        if (!result.ok) {
          if (client.isTransaction) client.run('ROLLBACK');
          return result;
        }
        for (const fingerprint of this.pendingSearchDocuments) syncSearchDocument(db, client, fingerprint);
        client.run('COMMIT');
        if (this.batchChanged) this.dirtyCount += 1;
        this.batchOpen = false;
        if (this.dirtyCount > 0 && this.checkpointRetryDue()) this.flushCheckpoint({ releaseLock: false });
        return result;
      } catch (cause) {
        const client = this.state?.client;
        if (this.batchOpen && client?.isTransaction) client.run('ROLLBACK');
        return failure(cause);
      } finally {
        this.pendingSearchDocuments.clear();
        this.batchOpen = false;
        this.batchChanged = false;
        this.writeEpoch += 1;
        this.scheduleAutoFlush();
      }
    });
  }

  private async serial<T>(operation: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> {
    if (this.activeOperation !== undefined && this.operationContext.getStore() === this.activeOperation) {
      try { return await operation(); } catch (cause) { return failure(cause); }
    }
    const previous = this.operationTail;
    let release = (): void => {};
    this.operationTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    const token = Symbol();
    this.activeOperation = token;
    try {
      return await this.operationContext.run(token, operation);
    } catch (cause) {
      return failure(cause);
    } finally {
      this.activeOperation = undefined;
      release();
    }
  }

  async lockStatus(): Promise<Result<CatalogLockSnapshot, AppError>> {
    try {
      return ok(this.lock.snapshot([]));
    } catch (cause) {
      return failure(cause);
    }
  }

  async acquireWriteLock(): Promise<Result<CatalogLockSnapshot, AppError>> {
    try {
      const warnings = this.lock.takeWriteLock();
      return ok(this.lock.snapshot(warnings));
    } catch (cause) {
      return failure(cause);
    }
  }

  async listFolders(): Promise<Result<CatalogFolder[], AppError>> {
    return this.read((db) => db.select().from(folders).all().map(rowToFolder));
  }

  async getFolder(folderId: string): Promise<Result<CatalogFolder | null, AppError>> {
    return this.read((db) => {
      const row = db.select().from(folders).where(eq(folders.folderId, folderId)).get();
      return row === undefined ? null : rowToFolder(row);
    });
  }

  async upsertFolder(folder: CatalogFolder): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.insert(folders)
        .values(folderToRow(folder))
        .onConflictDoUpdate({
          target: folders.folderId,
          set: {
            currentPath: canonicalPath(folder.currentPath),
            displayName: folder.displayName,
            firstSeenAt: folder.firstSeenAt,
            lastSeenAt: folder.lastSeenAt,
          },
        })
        .run();
    });
  }

  async getFile(fingerprint: string): Promise<Result<CatalogFile | null, AppError>> {
    return this.read((db) => {
      const row = db.select().from(files).where(eq(files.fingerprint, fingerprint)).get();
      return row === undefined ? null : rowToFile(row);
    });
  }

  async upsertFile(file: CatalogFile): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      const existingRow = db.select().from(files).where(eq(files.fingerprint, file.fingerprint)).get();
      const existing = existingRow === undefined ? null : rowToFile(existingRow);
      const incomingSource: GpsSource = file.gpsSource ?? 'camera';
      const accepted = acceptsGpsWrite(
        { lat: existing?.gpsLat ?? null, lon: existing?.gpsLon ?? null, source: existing?.gpsSource ?? null },
        { lat: file.gpsLat, lon: file.gpsLon, source: incomingSource },
      );
      const merged: CatalogFile = accepted
        ? { ...file, gpsSource: file.gpsLat === null || file.gpsLon === null ? null : incomingSource }
        : {
          ...file,
          gpsLat: existing?.gpsLat ?? null,
          gpsLon: existing?.gpsLon ?? null,
          gpsSource: existing?.gpsSource ?? null,
          gpsAccuracyM: existing?.gpsAccuracyM ?? null,
          gpsIntervalKind: existing?.gpsIntervalKind ?? null,
          gpsResolvedAt: existing?.gpsResolvedAt ?? null,
        };
      db.insert(files)
        .values(fileToRow(merged))
        .onConflictDoUpdate({
          target: files.fingerprint,
          set: {
            folderId: merged.folderId,
            fileName: canonicalPath(merged.fileName),
            size: merged.size,
            durationS: merged.durationS,
            gpsLat: merged.gpsLat,
            gpsLon: merged.gpsLon,
            gpsSource: merged.gpsSource,
            gpsAccuracyM: merged.gpsAccuracyM,
            gpsIntervalKind: merged.gpsIntervalKind,
            gpsResolvedAt: merged.gpsResolvedAt,
            processedAt: merged.processedAt,
            analyzer: merged.analyzer,
            model: merged.model,
            missingAt: merged.missingAt,
            capturedAt: merged.capturedAt ?? existing?.capturedAt ?? null,
            capturedAtSource: merged.capturedAt === null ? existing?.capturedAtSource ?? null : merged.capturedAtSource,
          },
        })
        .run();
      syncSearchDocument(db, client, file.fingerprint);
    });
  }

  async getAnalysis(fingerprint: string): Promise<Result<CatalogAnalysis | null, AppError>> {
    return this.read((db) => {
      const row = selectedAnalysisRow(db, fingerprint);
      return row === undefined ? null : rowToAnalysis(row, tagsForVariant(db, fingerprint, row.configId));
    });
  }

  async upsertAnalysis(analysis: CatalogAnalysis): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      const file = db.select().from(files).where(eq(files.fingerprint, analysis.fingerprint)).get();
      const createdAt = file?.processedAt ?? new Date().toISOString();
      const finalName = analysis.finalName === null ? null : canonicalPath(analysis.finalName);
      db.insert(analyses)
        .values({
          fingerprint: analysis.fingerprint,
          configId: LEGACY_CONFIG_ID,
          finalName,
          description: analysis.description,
          transcript: analysis.transcript,
          language: analysis.language,
          configJson: null,
          analyzer: file?.analyzer ?? null,
          model: file?.model ?? null,
          createdAt,
          usageJson: null,
        })
        .onConflictDoUpdate({
          target: [analyses.fingerprint, analyses.configId],
          set: {
            finalName,
            description: analysis.description,
            transcript: analysis.transcript,
            language: analysis.language,
            analyzer: file?.analyzer ?? null,
            model: file?.model ?? null,
            createdAt,
          },
        })
        .run();
      db.update(files)
        .set({ selectedConfigId: LEGACY_CONFIG_ID })
        .where(and(eq(files.fingerprint, analysis.fingerprint), isNull(files.selectedConfigId)))
        .run();
      setVariantTags(db, analysis.fingerprint, LEGACY_CONFIG_ID, analysis.tags);
      syncSearchDocument(db, client, analysis.fingerprint);
    });
  }

  async listVariants(fingerprint: string): Promise<Result<CatalogVariant[], AppError>> {
    return this.read((db) => db.select().from(analyses)
      .where(eq(analyses.fingerprint, fingerprint))
      .all()
      .map((row) => rowToVariant(row, tagsForVariant(db, fingerprint, row.configId)))
      .sort(compareVariants));
  }

  async getVariant(fingerprint: string, configIdValue: string): Promise<Result<CatalogVariant | null, AppError>> {
    return this.read((db) => {
      const row = db.select().from(analyses)
        .where(and(eq(analyses.fingerprint, fingerprint), eq(analyses.configId, configIdValue)))
        .get();
      return row === undefined ? null : rowToVariant(row, tagsForVariant(db, fingerprint, configIdValue));
    });
  }

  async upsertVariant(input: CatalogVariant, languageResolution?: z.input<typeof analysisLanguageResolutionSchema>): Promise<Result<void, AppError>> {
    const parsed = catalogVariantSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: appError('validation', parsed.error.message) };
    const parsedResolution = languageResolution === undefined
      ? null
      : analysisLanguageResolutionSchema.safeParse(languageResolution);
    if (parsedResolution !== null && !parsedResolution.success) {
      return { ok: false, error: appError('validation', parsedResolution.error.message) };
    }
    const variant = parsed.data;
    if (variant.configId === LEGACY_CONFIG_ID ? variant.descriptor !== null : variant.descriptor === null) {
      return { ok: false, error: appError('validation', 'Only the legacy variant may omit its config descriptor') };
    }
    if (variant.descriptor !== null && configId(variant.descriptor) !== variant.configId) {
      return { ok: false, error: appError('validation', 'Variant configId does not match its descriptor') };
    }
    return this.write((db) => {
      upsertAnalysisConfig(db, variant);
      const resolutionFields = parsedResolution === null ? {} : {
        resolvedOutputLanguage: parsedResolution.data.outputLanguage,
        resolvedTagLanguage: parsedResolution.data.tagLanguage,
      };
      db.insert(analyses)
        .values({
          ...variantToRow(variant),
          ...resolutionFields,
        })
        .onConflictDoUpdate({
          target: [analyses.fingerprint, analyses.configId],
          set: {
            finalName: variant.finalName === null ? null : canonicalPath(variant.finalName),
            description: variant.description,
            transcript: variant.transcript,
            language: variant.language,
            configJson: variant.descriptor === null ? null : JSON.stringify(variant.descriptor),
            analyzer: variant.analyzer,
            model: variant.model,
            createdAt: variant.createdAt,
            usageJson: variant.usage === null ? null : JSON.stringify(variant.usage),
            ...resolutionFields,
          },
        })
        .run();
      setVariantTags(db, variant.fingerprint, variant.configId, variant.tags);
    }, variant.fingerprint);
  }

  async getVariantLanguageResolution(fingerprint: string, configIdValue: string) {
    return this.read((db) => {
      const row = db.select({
        outputLanguage: analyses.resolvedOutputLanguage,
        tagLanguage: analyses.resolvedTagLanguage,
      }).from(analyses)
        .where(and(eq(analyses.fingerprint, fingerprint), eq(analyses.configId, configIdValue)))
        .get();
      if (row === undefined || row.outputLanguage === null || row.tagLanguage === null) return null;
      return analysisLanguageResolutionSchema.parse(row);
    });
  }

  async deleteVariant(fingerprint: string, configIdValue: string): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      const rows = db.select().from(analyses).where(eq(analyses.fingerprint, fingerprint)).all();
      const deleted = rows.find((row) => row.configId === configIdValue);
      if (deleted === undefined) return;
      if (rows.length === 1) {
        throw new CatalogAppError(appError('conflict', 'Cannot delete the last analysis variant'));
      }
      const selected = selectedAnalysisRow(db, fingerprint);
      const survivor = rows.filter((row) => row.configId !== configIdValue).sort(compareVariantIdentity)[0];
      db.delete(fileTags)
        .where(and(eq(fileTags.fingerprint, fingerprint), eq(fileTags.configId, configIdValue)))
        .run();
      db.delete(analyses)
        .where(and(eq(analyses.fingerprint, fingerprint), eq(analyses.configId, configIdValue)))
        .run();
      if (selected?.configId === configIdValue && survivor !== undefined) {
        db.update(files).set({ selectedConfigId: survivor.configId }).where(eq(files.fingerprint, fingerprint)).run();
      }
      syncSearchDocument(db, client, fingerprint);
    });
  }

  async clearAnalysisVariants(fingerprint: string): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      db.delete(fileTags).where(eq(fileTags.fingerprint, fingerprint)).run();
      db.delete(analyses).where(eq(analyses.fingerprint, fingerprint)).run();
      db.update(files).set({ selectedConfigId: null }).where(eq(files.fingerprint, fingerprint)).run();
      syncSearchDocument(db, client, fingerprint);
    });
  }

  async setSelectedVariant(fingerprint: string, configIdValue: string | null): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.update(files).set({ selectedConfigId: configIdValue }).where(eq(files.fingerprint, fingerprint)).run();
    }, fingerprint);
  }

  async getSelectedConfigId(fingerprint: string): Promise<Result<string | null, AppError>> {
    return this.read((db) => selectedAnalysisRow(db, fingerprint)?.configId ?? null);
  }

  async getExplicitSelectedConfigId(fingerprint: string): Promise<Result<string | null, AppError>> {
    return this.read((db) => db.select().from(files).where(eq(files.fingerprint, fingerprint)).get()?.selectedConfigId ?? null);
  }

  async getFolderDefaultConfigId(folderId: string): Promise<Result<string | null, AppError>> {
    return this.read((db) => db.select().from(folders).where(eq(folders.folderId, folderId)).get()?.defaultConfigId ?? null);
  }

  async setFolderDefaultVariant(folderId: string, configIdValue: string | null): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      db.update(folders).set({ defaultConfigId: configIdValue }).where(eq(folders.folderId, folderId)).run();
      const fileRows = db.select().from(files).where(eq(files.folderId, folderId)).all();
      for (const fileRow of fileRows) syncSearchDocument(db, client, fileRow.fingerprint);
    });
  }

  async listAnalyzedFileLocations(fingerprints: readonly string[]): Promise<Result<AnalyzedFileLocation[], AppError>> {
    if (fingerprints.length === 0) return ok([]);
    return this.read((_db, client) => {
      const unique = [...new Set(fingerprints)];
      const parameters: Record<string, SqliteValue> = {};
      const placeholders = unique.map((fingerprint, index) => {
        const name = `$fingerprint${String(index)}`;
        parameters[name] = fingerprint;
        return name;
      });
      const result = client.exec(
        `SELECT f.fingerprint, f.folder_id, f.file_name, a.final_name, fo.current_path
          FROM files f
          LEFT JOIN folders fo ON fo.folder_id = f.folder_id
          JOIN analyses a ON a.fingerprint = f.fingerprint
            AND a.config_id = COALESCE(
              (SELECT config_id FROM analyses
                WHERE fingerprint = f.fingerprint AND config_id = f.selected_config_id),
              (SELECT config_id FROM analyses
                WHERE fingerprint = f.fingerprint AND config_id = fo.default_config_id),
              (SELECT config_id FROM analyses
                WHERE fingerprint = f.fingerprint
                ORDER BY created_at DESC, config_id ASC LIMIT 1)
            )
          WHERE f.fingerprint IN (${placeholders.join(', ')})`,
        parameters,
      );
      const rows = (result[0]?.values ?? []).map((row) => ({
        fingerprint: stringValue(row[0]),
        folderId: stringValue(row[1]),
        fileName: stringValue(row[2]),
        finalName: nullableStringValue(row[3]),
        folderPath: nullableStringValue(row[4]),
      }));
      return analyzedFileLocationsSchema.parse(rows)
        .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint));
    });
  }

  async listGridThumbnailCandidates(outputPaths: readonly string[], generationVersion: number): Promise<Result<string[], AppError>> {
    return this.read((_db, client) => {
      const paths = z.array(z.string()).parse(outputPaths);
      const version = z.number().int().positive().parse(generationVersion);
      return client.exec(`SELECT requested.value FROM json_each(?) requested
        LEFT JOIN grid_thumbnail_state state ON state.output_path = requested.value
        WHERE state.output_path IS NULL OR state.generation_version != ? OR state.is_primary = 0`, [JSON.stringify(paths), version])[0]?.values.map((row) => z.string().parse(row[0])) ?? [];
    });
  }

  async getGridThumbnail(outputPath: string): Promise<Result<GridThumbnailState | null, AppError>> {
    return this.read((_db, client) => {
      const row = client.exec('SELECT output_path, generation_version, source_path, source_kind, is_primary FROM grid_thumbnail_state WHERE output_path = ?', [z.string().parse(outputPath)])[0]?.values[0];
      return row === undefined ? null : gridThumbnailStateSchema.parse({
        outputPath: row[0], generationVersion: row[1], sourcePath: row[2], sourceKind: row[3], primary: z.union([z.literal(0), z.literal(1)]).parse(row[4]) === 1,
      });
    });
  }

  async deleteGridThumbnail(outputPath: string): Promise<Result<void, AppError>> {
    return this.write((_db, client) => {
      client.run('DELETE FROM grid_thumbnail_state WHERE output_path = ?', [z.string().parse(outputPath)]);
    });
  }

  async recordGridThumbnail(input: GridThumbnailState): Promise<Result<void, AppError>> {
    return this.write((_db, client) => {
      const state = gridThumbnailStateSchema.parse(input);
      client.run(`INSERT INTO grid_thumbnail_state (output_path, generation_version, source_path, source_kind, is_primary)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(output_path) DO UPDATE SET
        generation_version = excluded.generation_version, source_path = excluded.source_path,
        source_kind = excluded.source_kind, is_primary = excluded.is_primary`,
      [state.outputPath, state.generationVersion, state.sourcePath, state.sourceKind, state.primary ? 1 : 0]);
    });
  }

  async listVideoThumbnailFingerprints(folderPath: string): Promise<Result<{ fingerprint: string; fileName: string; finalName: string | null }[], AppError>> {
    return this.read((_db, client) => client.exec(`SELECT f.fingerprint, f.file_name, a.final_name FROM files f
      JOIN folders fo ON fo.folder_id = f.folder_id
      LEFT JOIN analyses a ON a.fingerprint = f.fingerprint AND a.config_id = ${SELECTED_ANALYSIS_CONFIG_ID_SQL}
      WHERE fo.current_path = ?`, [canonicalPath(z.string().parse(folderPath))])[0]?.values.map((raw) => {
        const row = z.tuple([z.string(), z.string(), z.string().nullable()]).parse(raw);
        return { fingerprint: row[0], fileName: row[1], finalName: row[2] };
      }) ?? []);
  }

  async listFolderRecords(folderId: string): Promise<Result<CatalogFileRecord[], AppError>> {
    return this.read((db) => {
      const fileRows = db.select().from(files).where(eq(files.folderId, folderId)).all();
      const analysisRows = db
        .select({ analysis: analyses })
        .from(analyses)
        .innerJoin(files, eq(files.fingerprint, analyses.fingerprint))
        .where(eq(files.folderId, folderId))
        .all();
      const tagRows = db
        .select({ fingerprint: fileTags.fingerprint, configId: fileTags.configId, name: tags.name })
        .from(fileTags)
        .innerJoin(tags, eq(tags.tagId, fileTags.tagId))
        .innerJoin(files, eq(files.fingerprint, fileTags.fingerprint))
        .where(eq(files.folderId, folderId))
        .all();
      const folderRow = db.select().from(folders).where(eq(folders.folderId, folderId)).get();
      const analysesByFingerprint = groupAnalysisRows(analysisRows.map((row) => row.analysis));
      const tagsByVariant = groupVariantTagNames(tagRows);
      return fileRows.map((fileRow) => {
        const analysisRow = resolveSelectedAnalysis(
          analysesByFingerprint.get(fileRow.fingerprint) ?? [],
          fileRow.selectedConfigId,
          folderRow?.defaultConfigId ?? null,
        );
        return {
          file: rowToFile(fileRow),
          analysis: analysisRow === undefined
            ? null
            : rowToAnalysis(analysisRow, tagsByVariant.get(variantKey(fileRow.fingerprint, analysisRow.configId)) ?? []),
        };
      });
    });
  }

  async listTags(): Promise<Result<CatalogTagSummary[], AppError>> {
    return this.read((_db, client) => {
      const revision = this.stateRevisionOf(client);
      if (this.tagsCache !== null && this.tagsCache.revision === revision) {
        return this.tagsCache.tags.map((tag) => ({ ...tag }));
      }
      const rows = client.exec(
        `WITH selected_files AS (
            SELECT f.fingerprint, ${SELECTED_ANALYSIS_CONFIG_ID_SQL} AS config_id
            FROM files f
            JOIN folders fo ON fo.folder_id = f.folder_id
          )
          SELECT t.name, COUNT(DISTINCT ft.fingerprint)
          FROM selected_files sf
          JOIN file_tags ft ON ft.fingerprint = sf.fingerprint AND ft.config_id = sf.config_id
          JOIN tags t ON t.tag_id = ft.tag_id
          GROUP BY t.name`,
      )[0]?.values ?? [];
      const computed = rows
        .map((row) => ({ name: stringValue(row[0]), count: numberValue(row[1]) }))
        .filter((tag) => tag.count > 0)
        .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
      this.tagsCache = { revision, tags: computed };
      return computed.map((tag) => ({ ...tag }));
    });
  }

  async aliasTag(input: { from: string; to: string }): Promise<Result<CatalogTagAliasResult, AppError>> {
    const alias = normalizeTagName(input.from);
    const canonical = normalizeTagName(input.to);
    if (alias.length === 0 || canonical.length === 0) {
      return { ok: false, error: appError('validation', 'Tag aliases must normalize to non-empty tag names') };
    }
    return this.write((db, client) => {
      const canonicalTag = ensureTag(db, canonical);
      const aliasTag = db.select().from(tags).where(eq(tags.name, alias)).get();
      let remappedFiles = 0;
      const affected = new Set<string>();
      if (aliasTag !== undefined && aliasTag.tagId !== canonicalTag.tagId) {
        const rows = db.select().from(fileTags).where(eq(fileTags.tagId, aliasTag.tagId)).all();
        for (const row of rows) {
          affected.add(row.fingerprint);
          db.insert(fileTags)
            .values({ fingerprint: row.fingerprint, configId: row.configId, tagId: canonicalTag.tagId })
            .onConflictDoNothing()
            .run();
        }
        remappedFiles = affected.size;
        db.delete(fileTags).where(eq(fileTags.tagId, aliasTag.tagId)).run();
        db.update(tagAliases)
          .set({ tagId: canonicalTag.tagId })
          .where(eq(tagAliases.tagId, aliasTag.tagId))
          .run();
        db.delete(tags).where(eq(tags.tagId, aliasTag.tagId)).run();
      }
      db.insert(tagAliases)
        .values({ alias, tagId: canonicalTag.tagId })
        .onConflictDoUpdate({
          target: tagAliases.alias,
        set: { tagId: canonicalTag.tagId },
      })
      .run();
      for (const fingerprint of affected) syncSearchDocument(db, client, fingerprint);
      return { alias, canonical: canonicalTag.name, remappedFiles };
    });
  }

  async listTagAliases(): Promise<Result<CatalogTagAlias[], AppError>> {
    return this.read((db) => {
      const names = new Map(db.select().from(tags).all().map((tag) => [tag.tagId, tag.name]));
      return db.select().from(tagAliases).all()
        .flatMap((row) => {
          const canonical = names.get(row.tagId);
          return canonical === undefined ? [] : [{ alias: row.alias, canonical }];
        })
        .sort((left, right) => left.alias.localeCompare(right.alias));
    });
  }

  async expandTagTerms(terms: readonly string[]): Promise<Result<TagTermExpansion[], AppError>> {
    const unique = [...new Set(terms)].filter((term) => term.length > 0);
    if (unique.length === 0) return { ok: true, value: [] };
    return this.read((db, client) => {
      const placeholders = unique.map((_, index) => `$t${String(index)}`);
      const params = Object.fromEntries(unique.map((term, index) => [`$t${String(index)}`, term]));
      const list = placeholders.join(', ');
      const result = client.exec(
        `SELECT t.name AS canonical, a.alias AS alias
          FROM tags t
          LEFT JOIN tag_aliases a ON a.tag_id = t.tag_id
          WHERE t.tag_id IN (
            SELECT tag_id FROM tags WHERE name IN (${list})
            UNION
            SELECT tag_id FROM tag_aliases WHERE alias IN (${list})
          )`,
        params,
      );
      const rows = result[0]?.values ?? [];
      const groups = new Map<string, Set<string>>();
      for (const row of rows) {
        const canonical = String(row[0]);
        const alias = row[1] === null ? null : String(row[1]);
        const group = groups.get(canonical) ?? new Set<string>();
        group.add(canonical);
        if (alias !== null) group.add(alias);
        groups.set(canonical, group);
      }
      const members = new Map<string, Set<string>>();
      for (const group of groups.values()) {
        for (const member of group) members.set(member, group);
      }
      return unique.flatMap((term) => {
        const group = members.get(term);
        if (group === undefined) return [];
        const equivalents = [...group].filter((member) => member !== term).sort((left, right) => left.localeCompare(right));
        return equivalents.length === 0 ? [] : [{ term, equivalents }];
      });
    });
  }

  async search(input: CatalogSearchInput): Promise<Result<CatalogSearchResults, AppError>> {
    return this.read((_db, client) => {
      const clauses = buildSearchFilterClauses(input.filters);
      const anchor = input.after ?? null;

      if (input.match !== null) {
        const where = combineSearchWhere('search_documents_fts MATCH $match', clauses);
        // CROSS JOIN pins the full-text scan as the outer loop: with the hidden_at index
        // present the planner otherwise drives from files and re-runs the FTS query per row.
        const matchFrom = `FROM search_documents_fts
            CROSS JOIN search_documents sd ON sd.docid = search_documents_fts.docid
            CROSS JOIN files f ON f.fingerprint = sd.fingerprint
            CROSS JOIN folders fo ON fo.folder_id = f.folder_id`;
        const matchParams = { $match: input.match, ...where.params };
        const hydrateByDocids = (entries: readonly { docid: number; fingerprint: string }[]): CatalogSearchRow[] => {
          if (entries.length === 0) return [];
          const placeholders = entries.map((_, index) => `$doc${String(index)}`);
          const pageParams = Object.fromEntries(
            entries.map((entry, index) => [`$doc${String(index)}`, entry.docid]),
          );
          const hydrated = client.exec(
            `SELECT ${SEARCH_COLUMNS_MATCHED}
              FROM search_documents_fts
              CROSS JOIN search_documents sd ON sd.docid = search_documents_fts.docid
              CROSS JOIN files f ON f.fingerprint = sd.fingerprint
              CROSS JOIN folders fo ON fo.folder_id = f.folder_id
              WHERE search_documents_fts MATCH $match AND search_documents_fts.docid IN (${placeholders.join(', ')})`,
            { $match: input.match, ...pageParams },
          );
          const byFingerprint = new Map((hydrated[0]?.values ?? []).map((row) => {
            const mapped = searchRowFromValues(row, input.rankingTerms);
            return [mapped.fingerprint, mapped];
          }));
          return entries
            .map((entry) => byFingerprint.get(entry.fingerprint))
            .filter((row): row is CatalogSearchRow => row !== undefined);
        };

        if (input.sort === 'relevance') {
          if (input.limit === 0) {
            const total = this.cachedCount(
              client,
              `match:${where.sql}:${JSON.stringify(matchParams)}`,
              () => numberValue(client.exec(`SELECT COUNT(*) ${matchFrom} WHERE ${where.sql}`, matchParams)[0]?.values[0]?.[0]),
            );
            return { total, rows: [] };
          }
          const normalizedTerms = prepareRankingTerms(input.rankingTerms);
          const ranked = collectRankedFingerprints({
            client,
            sql: `SELECT
                f.fingerprint,
                f.file_name,
                COALESCE(NULLIF(sd.final_name, ''), ''),
                COALESCE(sd.description, ''),
                COALESCE(sd.tags_text, ''),
                COALESCE(sd.transcript, ''),
                COALESCE(sd.place, ''),
                sd.docid
              ${matchFrom}
              WHERE ${where.sql}`,
            params: matchParams,
            maxRows: input.offset + input.limit,
            rank: (row): RankedMatch => {
              const fileName = stringValue(row[1]);
              return {
                fingerprint: stringValue(row[0]),
                docid: numberValue(row[7]),
                fileName,
                score: weightedSearchScore({
                  fileName,
                  finalName: stringValue(row[2]),
                  description: stringValue(row[3]),
                  tagsText: stringValue(row[4]),
                  transcript: stringValue(row[5]),
                  place: stringValue(row[6]),
                }, normalizedTerms),
              };
            },
            compare: compareCatalogRankedMatch,
          });
          return { total: ranked.total, rows: hydrateByDocids(ranked.entries.slice(input.offset)) };
        }

        const total = this.cachedCount(
          client,
          `match:${where.sql}:${JSON.stringify(matchParams)}`,
          () => numberValue(client.exec(`SELECT COUNT(*) ${matchFrom} WHERE ${where.sql}`, matchParams)[0]?.values[0]?.[0]),
        );
        if (input.limit === 0) return { total, rows: [] };
        const keyset = anchor === null ? { sql: '', params: {} } : searchAfterClause(input.sort, anchor);
        const ordered = client.exec(
          `SELECT sd.docid, f.fingerprint
            ${matchFrom}
            WHERE ${where.sql}${keyset.sql}
            ORDER BY ${searchOrderBySql(input.sort)}
            LIMIT $limit OFFSET $offset`,
          { ...matchParams, ...keyset.params, $limit: input.limit, $offset: keyset.sql === '' ? input.offset : 0 },
        );
        return {
          total,
          rows: hydrateByDocids((ordered[0]?.values ?? []).map((row) => ({
            docid: numberValue(row[0]),
            fingerprint: stringValue(row[1]),
          }))),
        };
      }

      const where = combineSearchWhere(null, clauses);
      const needsSdInFilter = where.sql.includes('sd.');
      const countFrom = needsSdInFilter
        ? `FROM files f
            JOIN folders fo ON fo.folder_id = f.folder_id
            LEFT JOIN search_documents sd ON sd.fingerprint = f.fingerprint`
        : `FROM files f
            JOIN folders fo ON fo.folder_id = f.folder_id`;
      const total = this.cachedCount(
        client,
        `unmatched:${where.sql}:${JSON.stringify(where.params)}`,
        () => numberValue(client.exec(`SELECT COUNT(*) ${countFrom} WHERE ${where.sql}`, where.params)[0]?.values[0]?.[0]),
      );
      if (input.limit === 0) return { total, rows: [] };
      const sort = input.sort === 'relevance' ? 'captured_desc' : input.sort;
      const keyset = anchor === null || input.sort === 'relevance'
        ? { sql: '', params: {} }
        : searchAfterClause(sort, anchor);
      const orderFrom = needsSdInFilter || sort === 'name_asc'
        ? `FROM files f
            JOIN folders fo ON fo.folder_id = f.folder_id
            LEFT JOIN search_documents sd ON sd.fingerprint = f.fingerprint`
        : `FROM files f
            JOIN folders fo ON fo.folder_id = f.folder_id`;
      const ordered = client.exec(
        `SELECT f.fingerprint
          ${orderFrom}
          WHERE ${where.sql}${keyset.sql}
          ORDER BY ${searchOrderBySql(sort)}
          LIMIT $limit OFFSET $offset`,
        { ...where.params, ...keyset.params, $limit: input.limit, $offset: keyset.sql === '' ? input.offset : 0 },
      );
      const fingerprints = (ordered[0]?.values ?? []).map((row) => stringValue(row[0]));
      if (fingerprints.length === 0) return { total, rows: [] };
      const placeholders = fingerprints.map((_, index) => `$page${String(index)}`);
      const pageParams = Object.fromEntries(
        fingerprints.map((fingerprint, index) => [`$page${String(index)}`, fingerprint]),
      );
      const hydrated = client.exec(
        `SELECT ${SEARCH_COLUMNS_UNMATCHED}
          FROM files f
          JOIN folders fo ON fo.folder_id = f.folder_id
          LEFT JOIN search_documents sd ON sd.fingerprint = f.fingerprint
          WHERE f.fingerprint IN (${placeholders.join(', ')})`,
        pageParams,
      );
      const byFingerprint = new Map((hydrated[0]?.values ?? []).map((row) => {
        const mapped = searchRowFromValues(row, input.rankingTerms);
        return [mapped.fingerprint, mapped];
      }));
      const rows = fingerprints
        .map((fingerprint) => byFingerprint.get(fingerprint))
        .filter((row): row is CatalogSearchRow => row !== undefined);
      return { total, rows };
    });
  }

  async setHidden(fingerprints: readonly string[], hiddenAt: number | null): Promise<Result<{ changed: number; unchanged: number }, AppError>> {
    if (fingerprints.length === 0) return ok({ changed: 0, unchanged: 0 });
    return this.write((_db, client) => {
      const unique = [...new Set(fingerprints)];
      let changed = 0;
      let unchanged = 0;
      for (const fingerprint of unique) {
        const current = client.exec('SELECT hidden_at FROM files WHERE fingerprint = ?', [fingerprint])[0]?.values[0]?.[0];
        if (current === undefined) {
          unchanged += 1;
          continue;
        }
        const currentValue = typeof current === 'number' ? current : null;
        if ((hiddenAt === null && currentValue === null) || (hiddenAt !== null && currentValue !== null)) {
          unchanged += 1;
          continue;
        }
        client.run('UPDATE files SET hidden_at = ? WHERE fingerprint = ?', [hiddenAt, fingerprint]);
        changed += 1;
      }
      return { changed, unchanged };
    });
  }

  async listLocations(): Promise<Result<CatalogLocationsSnapshot, AppError>> {
    return this.read((_db, client) => {
      const countResult = client.exec('SELECT COUNT(*) FROM files WHERE hidden_at IS NULL');
      const totalFiles = numberValue(countResult[0]?.values[0]?.[0]);
      const result = client.exec(
        `SELECT
          f.fingerprint,
          f.file_name,
          NULLIF(a.final_name, ''),
          f.gps_lat,
          f.gps_lon,
          f.missing_at,
          fo.folder_id,
          fo.current_path,
          fo.display_name,
          fo.first_seen_at,
          fo.last_seen_at,
          f.gps_source,
          f.gps_accuracy_m,
          f.gps_interval_kind,
          f.place_name,
          f.place_region,
          f.place_country,
          f.place_country_code,
          f.place_distance_m,
          f.place_dataset
        FROM files f
        JOIN folders fo ON fo.folder_id = f.folder_id
        LEFT JOIN analyses a ON a.fingerprint = f.fingerprint
          AND a.config_id = ${SELECTED_ANALYSIS_CONFIG_ID_SQL}
        WHERE f.hidden_at IS NULL
          AND f.gps_lat IS NOT NULL
          AND f.gps_lon IS NOT NULL
          AND NOT (ABS(f.gps_lat) < 0.000001 AND ABS(f.gps_lon) < 0.000001)
        ORDER BY f.file_name`,
      );
      const values = result[0]?.values ?? [];
      const rows = values
        .map(locationRowFromValues)
        .filter((row): row is CatalogLocationRow => row !== null);
      return { totalFiles, rows };
    });
  }

  async listLibraryFacets(hiddenPhotoFingerprints: readonly string[] = []): Promise<Result<LibraryFacets, AppError>> {
    return this.read((_db, client) => {
      const revision = this.stateRevisionOf(client);
      const validatedHiddenPhotos = z.array(z.string()).parse(hiddenPhotoFingerprints);
      const hiddenKey = validatedHiddenPhotos.length === 0 ? '' : validatedHiddenPhotos.join('\n');
      if (this.facetsCache !== null && this.facetsCache.revision === revision && this.facetsCache.hiddenKey === hiddenKey) {
        const cached = this.facetsCache.facets;
        return {
          tags: cached.tags.map((tag) => ({ ...tag })),
          people: cached.people.map((person) => ({ ...person })),
          places: cached.places.map((place) => ({ ...place })),
          years: cached.years.map((year) => ({ ...year })),
          folders: cached.folders.map((folder) => ({ ...folder })),
          counts: { ...cached.counts },
        };
      }
      const tagRows = client.exec(
        `WITH selected_files AS (
            SELECT f.fingerprint, ${SELECTED_ANALYSIS_CONFIG_ID_SQL} AS config_id
            FROM files f
            JOIN folders fo ON fo.folder_id = f.folder_id
            WHERE f.hidden_at IS NULL
          )
          SELECT t.name, COUNT(DISTINCT ft.fingerprint)
          FROM selected_files sf
          JOIN file_tags ft ON ft.fingerprint = sf.fingerprint AND ft.config_id = sf.config_id
          JOIN tags t ON t.tag_id = ft.tag_id
          GROUP BY t.name
          ORDER BY COUNT(DISTINCT ft.fingerprint) DESC, t.name`,
      )[0]?.values ?? [];
      const facetTags: LibraryFacets['tags'] = tagRows.map((row) => ({ name: stringValue(row[0]), count: numberValue(row[1]) }));

      const peopleRows = validatedHiddenPhotos.length === 0
        ? (client.exec(
          `WITH ordered_people AS (
            SELECT person_id, display_name, kind, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY rowid) - 1 AS fallback_index FROM people
          )
          SELECT p.person_id, p.display_name, COUNT(DISTINCT o.fingerprint), p.fallback_index, p.kind
          FROM ordered_people p
          JOIN face_observations o ON o.person_id = p.person_id
          WHERE o.fingerprint NOT IN (SELECT fingerprint FROM files WHERE hidden_at IS NOT NULL)
          GROUP BY p.person_id
          ORDER BY p.display_name IS NULL, p.display_name, p.kind, p.fallback_index`,
        )[0]?.values ?? [])
        : (client.exec(
          `WITH ordered_people AS (
            SELECT person_id, display_name, kind, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY rowid) - 1 AS fallback_index FROM people
          ),
          hidden_fps(fp) AS MATERIALIZED (
            SELECT value FROM json_each(?)
            UNION
            SELECT fingerprint FROM files WHERE hidden_at IS NOT NULL
          )
          SELECT p.person_id, p.display_name, COUNT(DISTINCT o.fingerprint), p.fallback_index, p.kind
          FROM ordered_people p
          JOIN face_observations o ON o.person_id = p.person_id
          WHERE NOT EXISTS (SELECT 1 FROM hidden_fps h WHERE h.fp = o.fingerprint)
          GROUP BY p.person_id
          ORDER BY p.display_name IS NULL, p.display_name, p.kind, p.fallback_index`,
          [JSON.stringify(validatedHiddenPhotos)],
        )[0]?.values ?? []);
      const facetPeople: LibraryFacets['people'] = peopleRows.map((raw) => {
        const row = z.tuple([z.string(), z.string().nullable(), z.number(), z.number(), z.string()]).parse(raw);
        return { personId: row[0], kind: subjectKindOf(row[4]), displayName: row[1], count: row[2], fallbackIndex: row[3] };
      });

      const placeRows = client.exec(
        `SELECT f.place_name, f.place_country, f.place_country_code, COUNT(*)
          FROM files f
          WHERE f.hidden_at IS NULL AND f.place_name IS NOT NULL
          GROUP BY f.place_name, f.place_country, f.place_country_code
          ORDER BY f.place_name`,
      )[0]?.values ?? [];
      const places: LibraryFacets['places'] = placeRows.map((row) => ({
        name: stringValue(row[0]),
        country: nullableStringValue(row[1]),
        countryCode: nullableStringValue(row[2]),
        count: numberValue(row[3]),
      }));

      const yearRows = client.exec(
        `SELECT strftime('%Y', f.captured_at) AS year, COUNT(*)
          FROM files f
          WHERE f.hidden_at IS NULL AND f.captured_at IS NOT NULL
          GROUP BY year
          ORDER BY year DESC`,
      )[0]?.values ?? [];
      const years: LibraryFacets['years'] = yearRows.map((row) => ({ year: stringValue(row[0]), count: numberValue(row[1]) }));

      const folderRows = client.exec(
        `SELECT fo.folder_id, fo.display_name, fo.current_path, COUNT(f.fingerprint)
          FROM folders fo
          LEFT JOIN files f ON f.folder_id = fo.folder_id AND f.hidden_at IS NULL
          GROUP BY fo.folder_id, fo.display_name, fo.current_path
          ORDER BY fo.display_name`,
      )[0]?.values ?? [];
      const facetFolders: LibraryFacets['folders'] = folderRows.map((row) => ({
        folderId: stringValue(row[0]),
        displayName: stringValue(row[1]),
        currentPath: stringValue(row[2]),
        count: numberValue(row[3]),
      }));

      const countsRow = client.exec(
        `SELECT
          COUNT(*),
          SUM(CASE WHEN f.gps_lat IS NOT NULL AND f.gps_lon IS NOT NULL THEN 1 ELSE 0 END),
          SUM(CASE WHEN f.captured_at IS NULL THEN 1 ELSE 0 END),
          SUM(CASE WHEN f.missing_at IS NOT NULL THEN 1 ELSE 0 END),
          (SELECT COUNT(*) FROM files WHERE hidden_at IS NOT NULL)
        FROM files f
        WHERE f.hidden_at IS NULL`,
      )[0]?.values[0] ?? [0, 0, 0, 0];
      const counts: LibraryFacets['counts'] = {
        total: numberValue(countsRow[0]),
        withGps: numberValue(countsRow[1] ?? 0),
        withoutCaptureDate: numberValue(countsRow[2] ?? 0),
        missing: numberValue(countsRow[3] ?? 0),
        hidden: numberValue(countsRow[4] ?? 0),
      };

      const computed: LibraryFacets = { tags: facetTags, people: facetPeople, places, years, folders: facetFolders, counts };
      this.facetsCache = { revision, hiddenKey, facets: computed };
      return {
        tags: computed.tags.map((tag) => ({ ...tag })),
        people: computed.people.map((person) => ({ ...person })),
        places: computed.places.map((place) => ({ ...place })),
        years: computed.years.map((year) => ({ ...year })),
        folders: computed.folders.map((folder) => ({ ...folder })),
        counts: { ...computed.counts },
      };
    });
  }

  async listHiddenFingerprints(): Promise<Result<string[], AppError>> {
    return this.read((_db, client) => {
      const rows = client.exec('SELECT fingerprint FROM files WHERE hidden_at IS NOT NULL ORDER BY fingerprint')[0]?.values ?? [];
      return rows.map((row) => stringValue(row[0]));
    });
  }

  async listPeopleForFile(fingerprint: string): Promise<Result<CatalogFilePerson[], AppError>> {
    return this.read((_db, client) => {
      const rows = client.exec(
        `WITH ordered_people AS (
          SELECT person_id, display_name, kind, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY rowid) - 1 AS fallback_index FROM people
        )
        SELECT DISTINCT p.person_id, p.display_name, p.fallback_index, p.kind
          FROM face_observations o
          JOIN ordered_people p ON p.person_id = o.person_id
          WHERE o.fingerprint = $fingerprint AND o.person_id IS NOT NULL
          ORDER BY p.display_name IS NULL, p.display_name, p.kind, p.fallback_index`,
        { $fingerprint: fingerprint },
      )[0]?.values ?? [];
      return rows.map((row) => ({
        personId: stringValue(row[0]),
        kind: subjectKindOf(row[3]),
        displayName: nullableStringValue(row[1]),
        fallbackIndex: numberValue(row[2]),
      }));
    });
  }

  async listFingerprintsForPeople(
    input: { personIds: readonly string[]; media: FaceObservation['media'] },
  ): Promise<Result<string[], AppError>> {
    if (input.personIds.length === 0) return ok([]);
    return this.read((_db, client) => {
      const params: Record<string, SqliteValue> = { $media: input.media };
      const placeholders = [...new Set(input.personIds)].map((personId, index) => {
        const name = `$person${String(index)}`;
        params[name] = personId;
        return name;
      });
      const rows = client.exec(
        `SELECT DISTINCT o.fingerprint
          FROM face_observations o
          WHERE o.media = $media AND o.person_id IN (${placeholders.join(', ')})
          ORDER BY o.fingerprint`,
        params,
      )[0]?.values ?? [];
      return rows.map((row) => stringValue(row[0]));
    });
  }

  async listGeoBackfillCandidates(input: { root: string | null }): Promise<Result<GeoBackfillCandidate[], AppError>> {
    return this.read((db, client) => {
      const root = input.root === null ? null : canonicalPath(input.root);
      const result = client.exec(
        `SELECT
          f.fingerprint,
          f.folder_id,
          fo.current_path,
          f.file_name,
          f.captured_at,
          f.gps_lat,
          f.gps_lon,
          f.gps_source,
          f.place_name
        FROM files f
        JOIN folders fo ON fo.folder_id = f.folder_id
        WHERE f.missing_at IS NULL
          AND ($root IS NULL OR fo.current_path = $root OR fo.current_path LIKE $rootPrefix)
        ORDER BY fo.current_path, f.file_name`,
        { $root: root, $rootPrefix: root === null ? null : `${root}/%` },
      );
      const values = result[0]?.values ?? [];
      return values.map(geoBackfillCandidateFromValues);
    });
  }

  async applyGeoBackfill(input: ApplyGeoBackfillInput): Promise<Result<ApplyGeoBackfillResult, AppError>> {
    return this.write((db, client) => {
      const existingRow = db.select().from(files).where(eq(files.fingerprint, input.fingerprint)).get();
      if (existingRow === undefined) return 'skipped_precedence';
      const existing = rowToFile(existingRow);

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
          const unchangedCoordinates = existing.gpsLat !== null && existing.gpsLon !== null
            && roundTo6(existing.gpsLat) === roundTo6(input.location.lat)
            && roundTo6(existing.gpsLon) === roundTo6(input.location.lon)
            && existing.gpsIntervalKind === input.location.intervalKind;
          nextGpsLat = input.location.lat;
          nextGpsLon = input.location.lon;
          nextGpsSource = input.location.source;
          nextAccuracyM = input.location.accuracyM;
          nextIntervalKind = input.location.intervalKind;
          nextResolvedAt = input.location.resolvedAt;
          if (!unchangedCoordinates) outcome = 'written';
        }
      }

      let nextPlace = existing.place;
      if (input.place !== undefined && !placesEqual(existing.place, input.place)) {
        nextPlace = input.place;
        if (outcome !== 'skipped_precedence' || input.location === undefined) outcome = 'written';
      }

      const merged: CatalogFile = {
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
      };
      if (outcome === 'written') {
        db.update(files).set(fileToRow(merged)).where(eq(files.fingerprint, input.fingerprint)).run();
        syncSearchDocument(db, client, input.fingerprint);
      }
      return outcome;
    });
  }

  async rebuildSearchIndex(): Promise<Result<{ indexed: number }, AppError>> {
    return this.write((db, client) => rebuildSearchIndex(db, client));
  }

  async counts(): Promise<Result<GlobalCatalogCounts, AppError>> {
    return this.read((_db, client) => {
      const row = client.exec(
        'SELECT (SELECT COUNT(*) FROM folders), (SELECT COUNT(*) FROM files), (SELECT COUNT(*) FROM analyses)',
      )[0]?.values[0];
      return {
        folders: numberValue(row?.[0]),
        files: numberValue(row?.[1]),
        analyses: numberValue(row?.[2]),
      };
    });
  }

  async reconcileFolder(input: ReconcileFolderInput): Promise<Result<ReconcileFolderResult, AppError>> {
    return this.write((db) => {
      const present = new Set(input.presentFingerprints);
      const elsewhere = new Set(input.fingerprintsPresentElsewhere ?? []);
      const markMissing = input.markMissing ?? true;
      const rows = db.select().from(files).where(eq(files.folderId, input.folderId)).all();
      let marked = 0;
      let cleared = 0;
      for (const row of rows) {
        const onDisk = present.has(row.fingerprint) || elsewhere.has(row.fingerprint);
        if (onDisk) {
          if (row.missingAt !== null) {
            db.update(files).set({ missingAt: null }).where(eq(files.fingerprint, row.fingerprint)).run();
            cleared += 1;
          }
        } else if (markMissing && row.missingAt === null) {
          db.update(files).set({ missingAt: input.now }).where(eq(files.fingerprint, row.fingerprint)).run();
          marked += 1;
        }
      }
      return { marked, cleared };
    });
  }

  async relocateFile(fingerprint: string, folderId: string, fileName: string): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      const row = db.select().from(files).where(eq(files.fingerprint, fingerprint)).get();
      if (row === undefined) return;
      db.update(files).set({ folderId, fileName }).where(eq(files.fingerprint, fingerprint)).run();
      syncSearchDocument(db, client, fingerprint);
    });
  }

  async rootRelocationStats(input: RootRelocationInput): Promise<Result<CatalogRootRelocationStats, AppError>> {
    return this.read((_db, client) => catalogRootRelocationPlan(client, input).stats);
  }

  async relocateRoot(input: RootRelocationInput): Promise<Result<CatalogRootRelocationResult, AppError>> {
    return this.write((_db, client) => {
      const plan = catalogRootRelocationPlan(client, input);
      for (const folder of input.folders) {
        client.run(
          'UPDATE folders SET folder_id = ?, current_path = ?, display_name = ? WHERE folder_id = ?',
          [folder.toFolderId, canonicalPath(folder.toPath), folder.displayName, folder.fromFolderId],
        );
        if (folder.toFolderId !== folder.fromFolderId) {
          client.run('UPDATE files SET folder_id = ? WHERE folder_id = ?', [folder.toFolderId, folder.fromFolderId]);
        }
      }
      for (const run of plan.driveRuns) client.run('UPDATE drive_runs SET root = ? WHERE run_id = ?', [run.root, run.runId]);
      for (const grid of plan.gridThumbnails) {
        client.run(
          'UPDATE OR REPLACE grid_thumbnail_state SET output_path = ?, source_path = ? WHERE output_path = ?',
          [grid.outputPath, grid.sourcePath, grid.fromOutputPath],
        );
      }
      return { folders: input.folders.length, ...plan.stats };
    });
  }

  async forgetEntry(fingerprint: string): Promise<Result<ForgetEntryResult, AppError>> {
    return this.write((db, client) => {
      const fileRow = db.select().from(files).where(eq(files.fingerprint, fingerprint)).get();
      if (fileRow === undefined) return { fingerprint, deleted: false, folderId: null, cropPaths: [] };
      const observationRows = db.select().from(faceObservations).where(eq(faceObservations.fingerprint, fingerprint)).all();
      const cropPaths = observationRows.map((row) => row.cropPath).filter((value): value is string => typeof value === 'string' && value.length > 0);
      const affectedPersonIds = affectedPersonIdsOf(observationRows);
      deleteSearchDocument(client, fingerprint);
      deleteDecisionsAnchoredOnObservations(db, observationRows.map((row) => row.obsId));
      db.delete(faceObservations).where(eq(faceObservations.fingerprint, fingerprint)).run();
      db.delete(faceIndexState).where(eq(faceIndexState.fingerprint, fingerprint)).run();
      db.delete(petIndexState).where(eq(petIndexState.fingerprint, fingerprint)).run();
      db.delete(fileTags).where(eq(fileTags.fingerprint, fingerprint)).run();
      db.delete(analyses).where(eq(analyses.fingerprint, fingerprint)).run();
      db.delete(files).where(eq(files.fingerprint, fingerprint)).run();
      recomputeAffectedPersons(db, affectedPersonIds);
      return { fingerprint, deleted: true, folderId: fileRow.folderId, cropPaths };
    });
  }

  async startDriveRun(run: DriveRunRecord): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.insert(driveRuns).values(driveRunToRow(run)).run();
    });
  }

  async updateDriveRun(run: DriveRunRecord): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.insert(driveRuns)
        .values(driveRunToRow(run))
        .onConflictDoUpdate({
          target: driveRuns.runId,
          set: {
            root: run.root,
            startedAt: run.startedAt,
            finishedAt: run.finishedAt,
            foldersTotal: run.foldersTotal,
            foldersDone: run.foldersDone,
            filesDone: run.filesDone,
            filesSkipped: run.filesSkipped,
            filesFailed: run.filesFailed,
            lastActivityAt: run.lastActivityAt,
            batchJson: run.batch === null ? null : JSON.stringify(run.batch),
          },
        })
        .run();
    });
  }

  async latestDriveRun(): Promise<Result<DriveRunRecord | null, AppError>> {
    return this.read((db) => {
      const rows = db.select().from(driveRuns).all();
      const latest = rows.sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
      return latest === undefined ? null : rowToDriveRun(latest);
    });
  }

  async unfinishedDriveRuns(root: string): Promise<Result<DriveRunRecord[], AppError>> {
    return this.read((db) => db.select().from(driveRuns).all()
      .filter((row) => row.root === root && row.finishedAt === null)
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
      .map(rowToDriveRun));
  }

  async listFaceIndexCandidates(rootPath: string, kind: SubjectKind): Promise<Result<FaceIndexScope, AppError>> {
    return this.read((db) => {
      const indexState = indexStateFor(kind);
      const canonicalRoot = canonicalPath(rootPath);
      const candidates: FaceIndexCandidate[] = [];
      const folderRows = db.select().from(folders).all()
        .filter((folder) => folder.currentPath === canonicalRoot
          || folder.currentPath.startsWith(`${canonicalRoot}${path.sep}`));
      let filesInScope = 0;
      for (const folderRow of folderRows) {
        const fileRows = db.select().from(files).where(eq(files.folderId, folderRow.folderId)).all();
        for (const fileRow of fileRows) {
          const analysisRow = selectedAnalysisRow(db, fileRow.fingerprint);
          if (analysisRow === undefined) continue;
          filesInScope += 1;
          const stateRow = db.select().from(indexState).where(eq(indexState.fingerprint, fileRow.fingerprint)).get();
          if (stateRow !== undefined && stateRow.engineVersion >= SUBJECT_ENGINE_VERSION[kind]) continue;
          candidates.push({
            file: rowToFile(fileRow),
            analysis: rowToAnalysis(analysisRow, tagsForVariant(db, fileRow.fingerprint, analysisRow.configId)),
            folder: rowToFolder(folderRow),
            previousEngineVersion: stateRow?.engineVersion ?? null,
          });
        }
      }
      return {
        foldersMatched: folderRows.length,
        filesInScope,
        candidates: candidates.sort((left, right) => left.folder.currentPath.localeCompare(right.folder.currentPath)
          || left.file.fileName.localeCompare(right.file.fileName)),
      };
    });
  }

  async completeFaceIndex(fingerprint: string, engineVersion: number, kind: SubjectKind): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const indexState = indexStateFor(kind);
      db.insert(indexState)
        .values({ fingerprint, completedAt: new Date().toISOString(), engineVersion })
        .onConflictDoUpdate({
          target: indexState.fingerprint,
          set: { completedAt: new Date().toISOString(), engineVersion },
        })
        .run();
    });
  }

  async deleteFaceObservationsForFile(fingerprint: string, kind: SubjectKindFilter): Promise<Result<{ cropPaths: string[] }, AppError>> {
    return this.write((db, client) => {
      const scope = and(eq(faceObservations.fingerprint, fingerprint), observationsOfKind(kind));
      const observationRows = db.select().from(faceObservations).where(scope).all();
      const cropPaths = observationRows.map((row) => row.cropPath).filter((value): value is string => typeof value === 'string' && value.length > 0);
      const affectedPersonIds = affectedPersonIdsOf(observationRows);
      deleteDecisionsAnchoredOnObservations(db, observationRows.map((row) => row.obsId));
      db.delete(faceObservations).where(scope).run();
      recomputeAffectedPersons(db, affectedPersonIds);
      syncSearchDocument(db, client, fingerprint);
      return { cropPaths };
    });
  }

  async listUnassignedFaceObservations(kind: SubjectKind): Promise<Result<FaceObservation[], AppError>> {
    return this.read((db) =>
      db.select().from(faceObservations).where(and(isNull(faceObservations.personId), observationsOfKind(kind))).all()
        .map(rowToFaceObservation));
  }

  async listPeople(kind: SubjectKindFilter): Promise<Result<Person[], AppError>> {
    return this.read((db) => db.select().from(people).where(peopleOfKind(kind)).all().map(rowToPerson));
  }

  async getPerson(personId: string): Promise<Result<Person | null, AppError>> {
    return this.read((db) => {
      const row = db.select().from(people).where(eq(people.personId, personId)).get();
      return row === undefined ? null : rowToPerson(row);
    });
  }

  async upsertPerson(person: Person): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.insert(people)
        .values(personToRow(person))
        .onConflictDoUpdate({
          target: people.personId,
          set: {
            displayName: person.displayName,
            kind: person.kind,
            centroid: embeddingToBlob(person.centroid),
            exemplarCount: person.exemplarCount,
          },
        })
        .run();
    });
  }

  async updatePersonCentroid(personId: string, embedding: readonly number[]): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const row = db.select().from(people).where(eq(people.personId, personId)).get();
      if (row === undefined) throw new CatalogAppError(appError('not_found', 'Person not found'));
      const person = rowToPerson(row);
      db.update(people).set({
        centroid: embeddingToBlob(updateCentroid(person.centroid, person.exemplarCount, subjectEmbeddingSchema(person.kind).parse(embedding))),
        exemplarCount: person.exemplarCount + 1,
      }).where(eq(people.personId, personId)).run();
    });
  }

  async setPersonName(personId: string, displayName: string): Promise<Result<{ personId: string; displayName: string; affectedFingerprints: string[] }, AppError>> {
    return this.write((db, client) => {
      const existing = db.select().from(people).where(eq(people.personId, personId)).get();
      if (existing === undefined) throw new CatalogAppError(appError('not_found', `Person not found: ${personId}`));
      db.update(people).set({ displayName }).where(eq(people.personId, personId)).run();
      const affectedFingerprints = uniqueFingerprints(db.select().from(faceObservations).where(eq(faceObservations.personId, personId)).all());
      for (const fingerprint of affectedFingerprints) syncSearchDocument(db, client, fingerprint);
      return { personId, displayName, affectedFingerprints };
    });
  }

  async listFaceObservations(input: { kind: SubjectKindFilter; fingerprint?: string | undefined; personId?: string | undefined }): Promise<Result<FaceObservation[], AppError>> {
    return this.read((db) => {
      const scope = input.fingerprint !== undefined
        ? eq(faceObservations.fingerprint, input.fingerprint)
        : input.personId !== undefined ? eq(faceObservations.personId, input.personId) : undefined;
      return db.select().from(faceObservations).where(and(scope, observationsOfKind(input.kind))).all().map(rowToFaceObservation);
    });
  }

  async listPeoplePairDecisions(kind: SubjectKind): Promise<Result<PeoplePairDecision[], AppError>> {
    return this.read((db) => peoplePairDecisionSchema.array().parse(db.select().from(peoplePairDecisions)
      .where(decisionsOfKind(db, kind))
      .orderBy(asc(peoplePairDecisions.obsAId), asc(peoplePairDecisions.obsBId)).all()));
  }

  async recordPeoplePairDecision(decision: PeoplePairDecision): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const row = normalizePeoplePairDecision(decision);
      const a = db.select().from(faceObservations).where(eq(faceObservations.obsId, row.obsAId)).get();
      const b = db.select().from(faceObservations).where(eq(faceObservations.obsId, row.obsBId)).get();
      if (a === undefined || b === undefined || a.personId !== row.personAId || b.personId !== row.personBId) {
        throw new CatalogAppError(appError('conflict', 'Pair anchors changed before the decision was recorded'));
      }
      if (a.kind !== b.kind) throw new CatalogAppError(appError('validation', 'A pet and a person cannot be compared'));
      db.insert(peoplePairDecisions).values(row).onConflictDoUpdate({
        target: [peoplePairDecisions.obsAId, peoplePairDecisions.obsBId], set: row,
      }).run();
    });
  }

  async deletePeoplePairDecision(obsAId: string, obsBId: string): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const [a, b] = orderObservationPair(z.string().min(1).parse(obsAId), z.string().min(1).parse(obsBId));
      db.delete(peoplePairDecisions).where(and(eq(peoplePairDecisions.obsAId, a), eq(peoplePairDecisions.obsBId, b))).run();
    });
  }

  async latestUserPeoplePairDecision(kind: SubjectKind): Promise<Result<PeoplePairDecision | null, AppError>> {
    return this.read((db) => {
      const row = db.select().from(peoplePairDecisions).where(and(eq(peoplePairDecisions.source, 'user'), decisionsOfKind(db, kind)))
        .orderBy(desc(peoplePairDecisions.decidedAt), asc(peoplePairDecisions.obsAId), asc(peoplePairDecisions.obsBId)).get();
      return row === undefined ? null : peoplePairDecisionSchema.parse(row);
    });
  }

  async deletePeoplePairDecisionsForObservations(obsIds: readonly string[]): Promise<Result<void, AppError>> {
    return this.write((db) => deleteDecisionsAnchoredOnObservations(db, obsIds));
  }

  async listFaceObservationEmbeddings(obsIds: readonly string[]): Promise<Result<Map<string, Float32Array>, AppError>> {
    return this.read((db) => {
      const ids = z.array(z.string().min(1)).parse(obsIds);
      const result = new Map<string, Float32Array>();
      for (let offset = 0; offset < ids.length; offset += 500) {
        const rows = db.select({ obsId: faceObservations.obsId, kind: faceObservations.kind, embedding: faceObservations.embedding }).from(faceObservations)
          .where(inArray(faceObservations.obsId, ids.slice(offset, offset + 500))).all();
        for (const row of rows) result.set(z.string().min(1).parse(row.obsId), new Float32Array(subjectEmbeddingSchema(subjectKindOf(row.kind)).parse(blobToEmbedding(z.instanceof(Uint8Array).parse(row.embedding), subjectKindOf(row.kind)))));
      }
      return result;
    });
  }

  async listFaceObservationSummaries(kind: SubjectKindFilter): Promise<Result<FaceObservationSummary[], AppError>> {
    return this.read((_db, client) => {
      const rows = client.exec(
        `SELECT obs_id, fingerprint, person_id, quality, crop_path, media, species FROM face_observations
          WHERE $kind = 'all' OR kind = $kind`,
        { $kind: kind },
      )[0]?.values ?? [];
      return rows.map((row) => ({
        obsId: stringValue(row[0]),
        fingerprint: stringValue(row[1]),
        personId: nullableStringValue(row[2]),
        quality: nullableNumberValue(row[3]) ?? 0,
        cropPath: nullableStringValue(row[4]),
        media: row[5] === 'photo' ? 'photo' as const : 'video' as const,
        ...speciesOf(row[6]),
      }));
    });
  }

  async upsertFaceObservation(observation: FaceObservation): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      db.insert(faceObservations)
        .values(faceObservationToRow(observation))
        .onConflictDoUpdate({
          target: faceObservations.obsId,
          set: {
            fingerprint: observation.fingerprint,
            kind: observation.kind,
            frameTsS: observation.frameTsS,
            bboxJson: JSON.stringify(observation.bbox),
            embedding: embeddingToBlob(observation.embedding),
            quality: observation.quality,
            personId: observation.personId,
            cropPath: observation.cropPath,
            species: observation.species ?? null,
          },
        })
        .run();
      syncSearchDocument(db, client, observation.fingerprint);
    });
  }

  async assignFaceObservation(obsId: string, personId: string | null): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      const observation = db.select().from(faceObservations).where(eq(faceObservations.obsId, obsId)).get();
      if (observation === undefined) throw new CatalogAppError(appError('not_found', `Face observation not found: ${obsId}`));
      db.update(faceObservations).set({ personId }).where(eq(faceObservations.obsId, obsId)).run();
      db.update(peoplePairDecisions).set({ personAId: personId }).where(eq(peoplePairDecisions.obsAId, obsId)).run();
      db.update(peoplePairDecisions).set({ personBId: personId }).where(eq(peoplePairDecisions.obsBId, obsId)).run();
      syncSearchDocument(db, client, observation.fingerprint);
    });
  }

  async mergePeople(input: { fromPersonId: string; toPersonId: string }): Promise<Result<{ fromPersonId: string; toPersonId: string; movedObservations: number; decisionsInvalidated: number; affectedFingerprints: string[] }, AppError>> {
    return this.write((db, client) => {
      const from = db.select().from(people).where(eq(people.personId, input.fromPersonId)).get();
      const to = db.select().from(people).where(eq(people.personId, input.toPersonId)).get();
      if (from === undefined || to === undefined) throw new CatalogAppError(appError('not_found', 'Person not found'));
      if (from.kind !== to.kind) throw new CatalogAppError(appError('validation', 'A pet and a person cannot be merged'));
      const rows = db.select().from(faceObservations).where(eq(faceObservations.personId, input.fromPersonId)).all();
      const affectedFingerprints = uniqueFingerprints([
        ...rows,
        ...(to.displayName === null && from.displayName !== null
          ? db.select().from(faceObservations).where(eq(faceObservations.personId, input.toPersonId)).all()
          : []),
      ]);
      client.run(`DELETE FROM people_pair_decisions WHERE decision = 'different' AND
        ((obs_a_id IN (SELECT obs_id FROM face_observations WHERE person_id = ?) AND obs_b_id IN (SELECT obs_id FROM face_observations WHERE person_id = ?))
        OR (obs_a_id IN (SELECT obs_id FROM face_observations WHERE person_id = ?) AND obs_b_id IN (SELECT obs_id FROM face_observations WHERE person_id = ?)))`,
      [input.fromPersonId, input.toPersonId, input.toPersonId, input.fromPersonId]);
      const decisionsInvalidated = client.getRowsModified();
      db.update(faceObservations).set({ personId: input.toPersonId }).where(eq(faceObservations.personId, input.fromPersonId)).run();
      client.run(`UPDATE people_pair_decisions SET
        person_a_id = (SELECT person_id FROM face_observations WHERE obs_id = obs_a_id),
        person_b_id = (SELECT person_id FROM face_observations WHERE obs_id = obs_b_id)`);
      const embeddings = db.select().from(faceObservations).where(eq(faceObservations.personId, input.toPersonId)).all()
        .map((row) => rowToFaceObservation(row).embedding);
      const centroid = centroidFor(embeddings, subjectKindOf(to.kind));
      db.update(people).set({
        centroid: embeddingToBlob(centroid),
        exemplarCount: embeddings.length,
        ...(to.displayName === null && from.displayName !== null ? { displayName: from.displayName } : {}),
      }).where(eq(people.personId, input.toPersonId)).run();
      db.delete(people).where(eq(people.personId, input.fromPersonId)).run();
      for (const fingerprint of affectedFingerprints) syncSearchDocument(db, client, fingerprint);
      return {
        fromPersonId: input.fromPersonId,
        toPersonId: input.toPersonId,
        movedObservations: rows.length,
        decisionsInvalidated,
        affectedFingerprints,
      };
    });
  }

  async forgetPerson(personId: string): Promise<Result<{ personId: string; deleted: boolean; cropPaths: string[]; affectedFingerprints: string[] }, AppError>> {
    return this.write((db, client) => {
      const existing = db.select().from(people).where(eq(people.personId, personId)).get();
      if (existing === undefined) return { personId, deleted: false, cropPaths: pendingCropPaths(client, personId), affectedFingerprints: [] };
      const rows = db.select().from(faceObservations).where(eq(faceObservations.personId, personId)).all();
      const cropPaths = rows.map((row) => row.cropPath).filter((value): value is string => typeof value === 'string' && value.length > 0);
      const affectedFingerprints = uniqueFingerprints(rows);
      for (const cropPath of cropPaths) client.run('INSERT OR IGNORE INTO pending_face_crop_cleanup (crop_path, person_id) VALUES (?, ?)', [cropPath, personId]);
      deleteDecisionsAnchoredOnObservations(db, rows.map((row) => row.obsId));
      db.delete(faceObservations).where(eq(faceObservations.personId, personId)).run();
      db.delete(people).where(eq(people.personId, personId)).run();
      for (const fingerprint of affectedFingerprints) syncSearchDocument(db, client, fingerprint);
      return { personId, deleted: true, cropPaths: pendingCropPaths(client, personId), affectedFingerprints };
    });
  }

  async purgeFaces(kind: SubjectKind): Promise<Result<{ peopleDeleted: number; observationsDeleted: number; cropPaths: string[] }, AppError>> {
    return this.write((db, client) => {
      const observationRows = db.select().from(faceObservations).where(observationsOfKind(kind)).all();
      const peopleRows = db.select().from(people).where(peopleOfKind(kind)).all();
      const affectedFingerprints = uniqueFingerprints(observationRows);
      for (const row of observationRows) {
        if (row.cropPath !== null) client.run('INSERT OR IGNORE INTO pending_face_crop_cleanup (crop_path, person_id) VALUES (?, ?)', [row.cropPath, row.personId]);
      }
      db.delete(peoplePairDecisions).where(decisionsOfKind(db, kind)).run();
      db.delete(faceObservations).where(observationsOfKind(kind)).run();
      db.delete(people).where(peopleOfKind(kind)).run();
      if (kind === 'pet') db.delete(petIndexState).run();
      for (const fingerprint of affectedFingerprints) syncSearchDocument(db, client, fingerprint);
      return { peopleDeleted: peopleRows.length, observationsDeleted: observationRows.length, cropPaths: pendingCropPaths(client) };
    });
  }

  async completeFaceCropCleanup(cropPath: string): Promise<Result<void, AppError>> {
    return this.write((_db, client) => { client.run('DELETE FROM pending_face_crop_cleanup WHERE crop_path = ?', [z.string().parse(cropPath)]); });
  }

  async faceStatus(kind: SubjectKind): Promise<Result<FaceStatusCounts, AppError>> {
    return this.read((_db, client) => {
      const row = z.array(z.number()).length(8).parse(client.exec(`SELECT
        (SELECT COUNT(*) FROM people WHERE kind = $kind), COUNT(*), COUNT(person_id), COUNT(*) - COUNT(person_id),
        COUNT(DISTINCT fingerprint), COUNT(DISTINCT CASE WHEN media = 'video' THEN fingerprint END),
        COUNT(DISTINCT CASE WHEN media = 'photo' THEN fingerprint END),
        (SELECT COUNT(*) FROM ${kind === 'pet' ? 'pet_index_state' : 'face_index_state'} WHERE engine_version < $engineVersion)
        FROM face_observations WHERE kind = $kind`, { $kind: kind, $engineVersion: SUBJECT_ENGINE_VERSION[kind] })[0]?.values[0]);
      return {
        people: numberValue(row[0]), observations: numberValue(row[1]), assignedObservations: numberValue(row[2]),
        unassignedObservations: numberValue(row[3]), filesIndexed: numberValue(row[4]), videosIndexed: numberValue(row[5]),
        photosWithFaces: numberValue(row[6]), staleVersionFiles: numberValue(row[7]),
      };
    });
  }

  async countFaceIndexFiles(kind: SubjectKind): Promise<Result<number, AppError>> {
    return this.read((_db, client) => numberValue(
      client.exec(`SELECT COUNT(*) FROM ${kind === 'pet' ? 'pet_index_state' : 'face_index_state'}`)[0]?.values[0]?.[0],
    ));
  }

  async replaceFaceClustering(input: {
    kind: SubjectKind;
    people: readonly Person[];
    assignments: readonly { obsId: string; personId: string | null }[];
  }): Promise<Result<{
    personsDeleted: number;
    personsCreated: number;
    observationsReassigned: number;
    affectedFingerprints: string[];
  }, AppError>> {
    return this.write((db, client) => {
      if (input.people.some((person) => person.kind !== input.kind)) {
        throw new CatalogAppError(appError('validation', 'A clustering can only replace subjects of its own kind'));
      }
      const observationScope = observationsOfKind(input.kind);
      const peopleScope = peopleOfKind(input.kind);
      const beforeObservations = new Map(
        db.select().from(faceObservations).where(observationScope).all().map((row) => [row.obsId, row.personId]),
      );
      const beforeNames = new Map(db.select({ personId: people.personId, displayName: people.displayName }).from(people).where(peopleScope).all().map((row) => [row.personId, row.displayName]));
      const afterNames = new Map(input.people.map((person) => [person.personId, person.displayName]));
      const personsDeleted = beforeNames.size;
      db.delete(people).where(peopleScope).run();
      for (const person of input.people) db.insert(people).values(personToRow(person)).run();

      let observationsReassigned = 0;
      const affected = new Set<string>();
      for (const row of db.select({ fingerprint: faceObservations.fingerprint, personId: faceObservations.personId }).from(faceObservations).where(observationScope).all()) {
        if (row.personId !== null && beforeNames.get(row.personId) !== afterNames.get(row.personId)) affected.add(row.fingerprint);
      }
      for (const assignment of input.assignments) {
        const row = db.select().from(faceObservations).where(and(eq(faceObservations.obsId, assignment.obsId), observationScope)).get();
        if (row === undefined) continue;
        if (beforeObservations.get(assignment.obsId) !== assignment.personId) {
          observationsReassigned += 1;
          affected.add(row.fingerprint);
        }
        db.update(faceObservations).set({ personId: assignment.personId }).where(eq(faceObservations.obsId, assignment.obsId)).run();
      }
      client.run(`UPDATE people_pair_decisions SET
        person_a_id = (SELECT person_id FROM face_observations WHERE obs_id = obs_a_id),
        person_b_id = (SELECT person_id FROM face_observations WHERE obs_id = obs_b_id)`);
      for (const fingerprint of affected) syncSearchDocument(db, client, fingerprint);
      return {
        personsDeleted,
        personsCreated: input.people.length,
        observationsReassigned,
        affectedFingerprints: [...affected],
      };
    });
  }

  private async read<T>(operation: (db: GlobalDrizzle, client: SqliteClient) => T): Promise<Result<T, AppError>> {
    return this.serial(async () => {
      const state = this.ensureOpen(this.lockMode === 'none' || this.lock.holdsWriteLock);
      return ok(operation(state.db, state.client));
    });
  }

  private async write<T>(operation: (db: GlobalDrizzle, client: SqliteClient) => T, reindex?: string): Promise<Result<T, AppError>> {
    return this.serial(async () => {
      this.lock.takeWriteLock();
      const { db, client } = this.ensureOpen(true);
      const nested = client.isTransaction;
      const value = withSqliteTransaction(client, () => {
        const result = operation(db, client);
        if (reindex !== undefined && !nested) syncSearchDocument(db, client, reindex);
        return result;
      });
      this.writeEpoch += 1;
      if (nested) {
        if (reindex !== undefined) this.pendingSearchDocuments.add(reindex);
        this.batchChanged = true;
      } else {
        this.dirtyCount += 1;
        if (this.shouldAutoFlush()) this.flushCheckpoint({ releaseLock: false });
        else this.scheduleAutoFlush();
      }
      return ok(value);
    });
  }

  private checkpoint(force = false): boolean {
    clearAutoFlushTimer(this.autoFlushState);
    if (this.state?.kind !== 'writable' || (!force && this.dirtyCount === 0)) return true;
    const { client } = this.state;
    if (this.batchOpen || client.isTransaction) return false;
    if (this.dirtyCount > 0) this.lock.takeWriteLock();
    if (checkpointSqlite(client) === 'busy') {
      this.retryCheckpointAtMs = this.nowMs() + AUTO_FLUSH_INTERVAL_MS;
      return false;
    }
    const hadWrites = this.dirtyCount > 0;
    this.dirtyCount = 0;
    this.durabilityErrorCode = null;
    this.retryCheckpointAtMs = null;
    this.lastPersistedAtMs = this.nowMs();
    if (hadWrites) this.onPersist();
    return true;
  }

  private recordCheckpointFailure(cause: unknown): AppError {
    const error = catalogError(cause);
    this.durabilityErrorCode = error.code;
    this.retryCheckpointAtMs = this.nowMs() + AUTO_FLUSH_INTERVAL_MS;
    return error;
  }

  private checkpointRetryDue(): boolean {
    return this.retryCheckpointAtMs === null || this.nowMs() >= this.retryCheckpointAtMs;
  }

  private shouldAutoFlush(): boolean {
    if (this.retryCheckpointAtMs !== null) return this.checkpointRetryDue();
    if (this.dirtyCount >= AUTO_FLUSH_MAX_MUTATION_COUNT) return true;
    return this.dirtyCount >= AUTO_FLUSH_MIN_MUTATION_COUNT
      && this.nowMs() - this.lastPersistedAtMs >= AUTO_FLUSH_INTERVAL_MS;
  }

  private scheduleAutoFlush(): void {
    if (this.batchOpen || this.dirtyCount === 0) return;
    const due = this.retryCheckpointAtMs ?? this.lastPersistedAtMs + AUTO_FLUSH_INTERVAL_MS;
    scheduleAutoFlush(
      this.autoFlushState,
      Math.max(0, due - this.nowMs()),
      () => {
        void this.flush().then((result) => {
          if (!result.ok) console.error(`Global catalog auto-flush failed: ${result.error.code}`, result.error.message);
        });
      },
      this.flushOnExit,
    );
  }

  private close(): void {
    const state = this.state;
    this.state = null;
    this.connectionEpoch += 1;
    this.countCache.clear();
    this.countCacheRevision = '';
    this.tagsCache = null;
    this.facetsCache = null;
    try {
      closeHomeDatabase(state);
    } finally {
      this.dirtyCount = 0;
      this.retryCheckpointAtMs = null;
      clearAutoFlush(this.autoFlushState);
      this.lock.releaseIfIdle();
    }
  }

  private ensureOpen(canPersist: boolean): CatalogConnection {
    const connection = ensureHomeDatabase(this.state, {
      filePath: this.filePath,
      canPersist,
      connect: (client) => drizzleSqlite(client, { schema: globalCatalogSchema }),
      needsMigration: catalogNeedsReadOnlyMigration,
      migrate: (client, directory) => migrateIfNeeded(client, directory === undefined ? '' : path.join(directory, 'backups')),
    });
    if (connection !== this.state) {
      this.state = connection;
      this.connectionEpoch += 1;
      this.countCache.clear();
      this.countCacheRevision = '';
      this.tagsCache = null;
      this.facetsCache = null;
      registerAutoFlushExit(this.autoFlushState, this.flushOnExit);
    }
    return connection;
  }
}

const PRE_V16_OBSERVATION_COLUMNS = {
  obsId: faceObservations.obsId,
  fingerprint: faceObservations.fingerprint,
  kind: faceObservations.kind,
  frameTsS: faceObservations.frameTsS,
  bboxJson: faceObservations.bboxJson,
  embedding: faceObservations.embedding,
  quality: faceObservations.quality,
  personId: faceObservations.personId,
  cropPath: faceObservations.cropPath,
  media: faceObservations.media,
};

const photoObservationMigrationRowSchema = z.object({
  obsId: z.string(),
  fingerprint: z.string(),
  kind: z.string(),
  frameTsS: z.number().nullable(),
  bboxJson: z.string().nullable(),
  embedding: z.instanceof(Uint8Array).nullable(),
  quality: z.number().nullable(),
  personId: z.string().nullable(),
  cropPath: z.string().nullable(),
  media: z.literal('photo'),
});

const catalogMigrationVersion = (client: SqliteClient): number => {
  const currentVersion = hasCatalogTable(client, 'schema_meta') ? readSchemaVersion(client) : 0;
  if (currentVersion > GLOBAL_CATALOG_SCHEMA_VERSION) {
    throw new CatalogAppError(appError(
      'snapshot_incompatible',
      `Global catalog schema version ${String(currentVersion)} is newer than the supported version ${String(GLOBAL_CATALOG_SCHEMA_VERSION)}`,
    ));
  }
  return currentVersion;
};

const hasCatalogTable = (client: SqliteClient, name: string): boolean =>
  client.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [name]).length > 0;

const catalogNeedsReadOnlyMigration = (client: SqliteClient, version = catalogMigrationVersion(client)): boolean =>
  version < GLOBAL_CATALOG_SCHEMA_VERSION || !hasCatalogTable(client, 'people_pair_decisions');

const catalogNeedsMigration = (client: SqliteClient, version = catalogMigrationVersion(client)): boolean =>
  catalogNeedsReadOnlyMigration(client, version) || missingCatalogCollectionIndexes(client).length > 0;

const migrateIfNeeded = (client: SqliteClient, backupDirectory: string): void => {
  if (!catalogNeedsMigration(client)) return;
  withSqliteTransaction(client, () => migrate(client, backupDirectory, catalogMigrationVersion(client)));
};

const migrate = (client: SqliteClient, backupDirectory: string, currentVersion: number): void => {
  client.run('CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER PRIMARY KEY)');
  if (currentVersion < 1) {
    for (const statement of createGlobalCatalogSchemaSqlV1) client.run(statement);
  }
  if (currentVersion < 2) {
    for (const statement of migrateGlobalCatalogSchemaSqlV2) runMigrationStatement(client, statement);
  }
  if (currentVersion < 3) {
    for (const statement of migrateGlobalCatalogSchemaSqlV3) runMigrationStatement(client, statement);
  }
  if (currentVersion < 4) {
    for (const statement of migrateGlobalCatalogSchemaSqlV4) runMigrationStatement(client, statement);
  }
  if (currentVersion < 5) {
    for (const statement of migrateGlobalCatalogSchemaSqlV5) runMigrationStatement(client, statement);
  }
  if (currentVersion < 6) {
    for (const statement of migrateGlobalCatalogSchemaSqlV6) runMigrationStatement(client, statement);
  }
  if (currentVersion < 7) {
    for (const statement of migrateGlobalCatalogSchemaSqlV7) runMigrationStatement(client, statement);
  }
  if (currentVersion < 8) {
    for (const statement of migrateGlobalCatalogSchemaSqlV8) runMigrationStatement(client, statement);
  }
  if (currentVersion < 9) {
    runV9Migration(client);
  }
  if (currentVersion < 10) {
    for (const statement of migrateGlobalCatalogSchemaSqlV10) runMigrationStatement(client, statement);
    rebuildSearchIndex(drizzleSqlite(client, { schema: globalCatalogSchema }), client);
  }
  if (currentVersion < 11) {
    for (const statement of migrateGlobalCatalogSchemaSqlV11) runMigrationStatement(client, statement);
  }
  if (currentVersion < 12) {
    for (const statement of migrateGlobalCatalogSchemaSqlV12) runMigrationStatement(client, statement);
  }
  if (currentVersion < 13) {
    for (const statement of migrateGlobalCatalogSchemaSqlV13) runMigrationStatement(client, statement);
  }
  if (currentVersion < 14) {
    for (const statement of migrateGlobalCatalogSchemaSqlV14) runMigrationStatement(client, statement);
  }
  if (currentVersion < 15) {
    normalizeStoredTagNames(client, { tags: 'tags', fileTags: 'file_tags', tagAliases: 'tag_aliases' });
    rebuildSearchIndex(drizzleSqlite(client, { schema: globalCatalogSchema }), client);
  }
  if (currentVersion < 16) {
    backupAndDeleteImportedPhotoObservations(client, backupDirectory);
  }
  if (currentVersion < 17) {
    for (const statement of migrateGlobalCatalogSchemaSqlV17) runMigrationStatement(client, statement);
  }
  if (currentVersion < 18) {
    for (const statement of migrateGlobalCatalogSchemaSqlV18) runMigrationStatement(client, statement);
  }
  if (currentVersion < 19) {
    client.run('CREATE INDEX IF NOT EXISTS idx_face_observations_person_fingerprint ON face_observations(person_id, fingerprint)');
    client.run('CREATE TABLE IF NOT EXISTS grid_thumbnail_state (output_path TEXT PRIMARY KEY, generation_version INTEGER NOT NULL, source_path TEXT NOT NULL, source_kind TEXT NOT NULL, is_primary INTEGER NOT NULL)');
    client.run('CREATE TABLE IF NOT EXISTS pending_face_crop_cleanup (crop_path TEXT PRIMARY KEY, person_id TEXT)');
  }
  if (currentVersion < 19 || !hasCatalogTable(client, 'people_pair_decisions')) {
    for (const statement of migrateGlobalCatalogSchemaSqlV19) runMigrationStatement(client, statement);
  }
  if (currentVersion < 20) {
    for (const statement of migrateGlobalCatalogSchemaSqlV20) runMigrationStatement(client, statement);
  }
  if (currentVersion < GLOBAL_CATALOG_SCHEMA_VERSION) {
    client.run('DELETE FROM schema_meta');
    const db = drizzleSqlite(client, { schema: globalCatalogSchema });
    db.insert(schemaMeta).values({ version: GLOBAL_CATALOG_SCHEMA_VERSION }).run();
  }
  for (const statement of missingCatalogCollectionIndexes(client)) client.run(statement);
};

const CATALOG_COLLECTION_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_files_collection_hidden_captured_desc ON files(hidden_at, (captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC)',
  'CREATE INDEX IF NOT EXISTS idx_files_collection_visible_captured_desc ON files((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_files_collection_visible_captured_asc ON files((captured_at IS NULL), captured_at ASC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_files_collection_only_hidden_captured_desc ON files((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_files_collection_all_captured_desc ON files((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC)',
  'CREATE INDEX IF NOT EXISTS idx_files_gps_visible ON files(folder_id) WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND hidden_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_files_hidden_fingerprint ON files(fingerprint) WHERE hidden_at IS NOT NULL',
] as const;

const missingCatalogCollectionIndexes = (client: SqliteClient): string[] => {
  const existing = new Set((client.exec("SELECT name FROM sqlite_master WHERE type = 'index'")[0]?.values ?? [])
    .map((row) => stringValue(row[0])));
  return CATALOG_COLLECTION_INDEXES.filter((statement) => !existing.has(statement.split(' ')[5] ?? ''));
};

const backupAndDeleteImportedPhotoObservations = (client: SqliteClient, backupDirectory: string): void => {
  const db = drizzleSqlite(client, { schema: globalCatalogSchema });
  const rows = photoObservationMigrationRowSchema.array().parse(
    db.select(PRE_V16_OBSERVATION_COLUMNS).from(faceObservations).where(eq(faceObservations.media, 'photo')).all(),
  );
  if (rows.length === 0) return;
  mkdirSync(backupDirectory, { recursive: true });
  const timestamp = new Date().toISOString().replaceAll(':', '-');
  const backupPath = path.join(backupDirectory, `face-observations-photo-libra-${timestamp}.ndjson`);
  const tempPath = `${backupPath}.tmp`;
  const content = `${rows.map((row) => {
    const { embedding, ...values } = row;
    return JSON.stringify({
      ...values,
      embeddingBase64: embedding === null ? null : Buffer.from(embedding).toString('base64'),
    });
  }).join('\n')}\n`;
  const descriptor = openSync(tempPath, 'wx');
  try {
    writeFileSync(descriptor, content);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(tempPath, backupPath);
  db.delete(faceObservations).where(eq(faceObservations.media, 'photo')).run();
};

const runV9Migration = (client: SqliteClient): void => {
  client.run('PRAGMA defer_foreign_keys = ON');
  for (const statement of migrateGlobalCatalogSchemaSqlV9) client.run(statement);
};

const runMigrationStatement = (client: SqliteClient, statement: string): void => {
  try {
    client.run(statement);
  } catch (cause) {
    if (cause instanceof Error && cause.message.includes('duplicate column name')) return;
    throw cause;
  }
};

const readSchemaVersion = (client: SqliteClient): number => {
  const result = client.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1');
  const value = result[0]?.values[0]?.[0];
  return typeof value === 'number' ? value : 0;
};

const globalCatalogPath = (home: string): string => path.join(home, dbDirectoryName, dbFileName);

const rowToFolder = (row: typeof folders.$inferSelect): CatalogFolder => ({
  folderId: row.folderId,
  currentPath: canonicalPath(row.currentPath),
  displayName: row.displayName,
  firstSeenAt: row.firstSeenAt,
  lastSeenAt: row.lastSeenAt,
});

const folderToRow = (folder: CatalogFolder): typeof folders.$inferInsert => ({
  folderId: folder.folderId,
  currentPath: canonicalPath(folder.currentPath),
  displayName: folder.displayName,
  firstSeenAt: folder.firstSeenAt,
  lastSeenAt: folder.lastSeenAt,
});

const rowToFile = (row: typeof files.$inferSelect): CatalogFile => ({
  fingerprint: row.fingerprint,
  folderId: row.folderId,
  fileName: canonicalPath(row.fileName),
  size: row.size,
  durationS: row.durationS,
  width: row.width,
  height: row.height,
  gpsLat: row.gpsLat,
  gpsLon: row.gpsLon,
  processedAt: row.processedAt,
  analyzer: row.analyzer,
  model: row.model,
  missingAt: row.missingAt,
  hiddenAt: row.hiddenAt,
  capturedAt: row.capturedAt,
  capturedAtSource: row.capturedAtSource === 'container' || row.capturedAtSource === 'manual' ? row.capturedAtSource : null,
  gpsSource: parseGpsSource(row.gpsSource),
  gpsAccuracyM: row.gpsAccuracyM,
  gpsIntervalKind: parseIntervalKind(row.gpsIntervalKind),
  gpsResolvedAt: row.gpsResolvedAt,
  place: row.placeName === null ? null : {
    name: row.placeName,
    region: row.placeRegion,
    country: row.placeCountry,
    countryCode: row.placeCountryCode,
    distanceM: row.placeDistanceM ?? 0,
    dataset: row.placeDataset ?? '',
  },
});

const parseGpsSource = (value: string | null): GpsSource | null =>
  value === 'camera' || value === 'timeline' || value === 'manual' ? value : null;

const parseIntervalKind = (value: string | null): TimelineIntervalKind | null =>
  value === 'visit' || value === 'activity' || value === 'path' ? value : null;

const fileToRow = (file: CatalogFile): typeof files.$inferInsert => ({
  fingerprint: file.fingerprint,
  folderId: file.folderId,
  fileName: canonicalPath(file.fileName),
  size: file.size,
  durationS: file.durationS,
  width: file.width,
  height: file.height,
  gpsLat: file.gpsLat,
  gpsLon: file.gpsLon,
  processedAt: file.processedAt,
  analyzer: file.analyzer,
  model: file.model,
  missingAt: file.missingAt,
  hiddenAt: file.hiddenAt ?? null,
  capturedAt: file.capturedAt,
  capturedAtSource: file.capturedAtSource,
  gpsSource: file.gpsSource,
  gpsAccuracyM: file.gpsAccuracyM,
  gpsIntervalKind: file.gpsIntervalKind,
  gpsResolvedAt: file.gpsResolvedAt,
  placeName: file.place?.name ?? null,
  placeRegion: file.place?.region ?? null,
  placeCountry: file.place?.country ?? null,
  placeCountryCode: file.place?.countryCode ?? null,
  placeDistanceM: file.place?.distanceM ?? null,
  placeDataset: file.place?.dataset ?? null,
});

const rowToAnalysis = (row: typeof analyses.$inferSelect, analysisTags: string[]): CatalogAnalysis => {
  const variant = rowToVariant(row, analysisTags);
  return {
    fingerprint: variant.fingerprint,
    finalName: variant.finalName,
    description: variant.description,
    transcript: variant.transcript,
    language: variant.language,
    tags: variant.tags,
  };
};

const rowToVariant = (row: typeof analyses.$inferSelect, analysisTags: string[]): CatalogVariant =>
  catalogVariantSchema.parse({
    fingerprint: row.fingerprint,
    configId: row.configId,
    finalName: row.finalName === null ? null : canonicalPath(row.finalName),
    description: row.description,
    transcript: row.transcript,
    language: row.language,
    tags: analysisTags,
    descriptor: parseStoredJson(row.configJson, configDescriptorSchema),
    analyzer: row.analyzer,
    model: row.model,
    createdAt: row.createdAt,
    usage: parseStoredJson(row.usageJson, catalogVariantSchema.shape.usage),
    resolvedOutputLanguage: row.resolvedOutputLanguage,
    resolvedTagLanguage: row.resolvedTagLanguage,
  });

const variantToRow = (variant: CatalogVariant): typeof analyses.$inferInsert => ({
  fingerprint: variant.fingerprint,
  configId: variant.configId,
  finalName: variant.finalName === null ? null : canonicalPath(variant.finalName),
  description: variant.description,
  transcript: variant.transcript,
  language: variant.language,
  configJson: variant.descriptor === null ? null : JSON.stringify(variant.descriptor),
  analyzer: variant.analyzer,
  model: variant.model,
  createdAt: variant.createdAt,
  usageJson: variant.usage === null ? null : JSON.stringify(variant.usage),
});

const parseStoredJson = <T>(value: string | null, schema: z.ZodType<T>): T | null => {
  if (value === null) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch (cause) {
    throw new CatalogAppError(appError('read_error', 'Stored JSON is not valid', cause));
  }
  const parsed = schema.safeParse(decoded);
  if (!parsed.success) {
    throw new CatalogAppError(appError('read_error', 'Stored JSON does not match the expected shape', parsed.error.flatten()));
  }
  return parsed.data;
};

const upsertAnalysisConfig = (db: GlobalDrizzle, variant: CatalogVariant): void => {
  const descriptorJson = variant.descriptor === null ? null : JSON.stringify(variant.descriptor);
  const label = variant.configId === LEGACY_CONFIG_ID
    ? 'settings partly unknown'
    : [variant.analyzer, variant.model].filter((value) => value !== null && value.length > 0).join(' / ') || variant.configId;
  db.insert(analysisConfigs)
    .values({
      configId: variant.configId,
      descriptorJson,
      label,
      firstSeenAt: variant.createdAt,
      lastUsedAt: variant.createdAt,
    })
    .onConflictDoUpdate({
      target: analysisConfigs.configId,
      set: { descriptorJson, label, lastUsedAt: variant.createdAt },
    })
    .run();
};

const subjectKindOf = (value: unknown): SubjectKind => (value === 'pet' ? 'pet' : 'face');

const speciesOf = (value: unknown): { species?: PetSpecies } => {
  if (value === null || value === undefined) return {};
  const parsed = petSpeciesSchema.safeParse(value);
  return parsed.success ? { species: parsed.data } : {};
};

const indexStateFor = (kind: SubjectKind) => (kind === 'pet' ? petIndexState : faceIndexState);

const peopleOfKind = (kind: SubjectKindFilter) => (kind === 'all' ? undefined : eq(people.kind, kind));

const observationsOfKind = (kind: SubjectKindFilter) => (kind === 'all' ? undefined : eq(faceObservations.kind, kind));

const decisionsOfKind = (db: GlobalDrizzle, kind: SubjectKind) => {
  const petObservationIds = db.select({ obsId: faceObservations.obsId }).from(faceObservations).where(observationsOfKind('pet'));
  return kind === 'pet'
    ? inArray(peoplePairDecisions.obsAId, petObservationIds)
    : notInArray(peoplePairDecisions.obsAId, petObservationIds);
};

const rowToPerson = (row: typeof people.$inferSelect): Person => ({
  personId: row.personId,
  displayName: row.displayName,
  kind: subjectKindOf(row.kind),
  createdAt: row.createdAt,
  centroid: blobToEmbedding(row.centroid, subjectKindOf(row.kind)),
  exemplarCount: row.exemplarCount,
});

const personToRow = (person: Person): typeof people.$inferInsert => ({
  personId: person.personId,
  displayName: person.displayName,
  kind: person.kind,
  createdAt: person.createdAt,
  centroid: embeddingToBlob(person.centroid),
  exemplarCount: person.exemplarCount,
});

const rowToFaceObservation = (row: typeof faceObservations.$inferSelect): FaceObservation => ({
  obsId: row.obsId,
  fingerprint: row.fingerprint,
  kind: subjectKindOf(row.kind),
  frameTsS: row.frameTsS,
  bbox: parseBbox(row.bboxJson),
  embedding: blobToEmbedding(row.embedding, subjectKindOf(row.kind)),
  quality: row.quality ?? 0,
  personId: row.personId,
  cropPath: row.cropPath,
  media: row.media === 'photo' ? 'photo' : 'video',
  ...speciesOf(row.species),
});

const faceObservationToRow = (observation: FaceObservation): typeof faceObservations.$inferInsert => ({
  obsId: observation.obsId,
  fingerprint: observation.fingerprint,
  kind: observation.kind,
  frameTsS: observation.media === 'photo' ? null : observation.frameTsS,
  bboxJson: JSON.stringify(observation.bbox),
  embedding: embeddingToBlob(observation.embedding),
  quality: observation.quality,
  personId: observation.personId,
  cropPath: observation.cropPath,
  media: observation.media,
  species: observation.species ?? null,
});

const parseBbox = (value: string | null): FaceObservation['bbox'] => {
  if (value === null) return { x: 0, y: 0, width: 1, height: 1 };
  try {
    const parsed = faceBoxSchema.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  return { x: 0, y: 0, width: 1, height: 1 };
};

const zeroEmbedding = (kind: SubjectKind): number[] => Array.from({ length: EMBEDDING_DIM_BY_KIND[kind] }, () => 0);

const embeddingToBlob = (embedding: readonly number[]): Buffer => {
  const array = new Float32Array(embedding);
  return Buffer.from(array.buffer, array.byteOffset, array.byteLength);
};

const blobToEmbedding = (value: unknown, kind: SubjectKind): number[] => {
  if (!(value instanceof Uint8Array)) return zeroEmbedding(kind);
  const floats = new Float32Array(new Uint8Array(value).buffer);
  const embedding: number[] = [];
  for (const component of floats) embedding.push(component);
  return embedding;
};

const rowToDriveRun = (row: typeof driveRuns.$inferSelect): DriveRunRecord => ({
  batch: parseDriveRunBatchState(row.batchJson ?? null),
  runId: row.runId,
  root: row.root,
  startedAt: row.startedAt,
  finishedAt: row.finishedAt,
  foldersTotal: row.foldersTotal,
  foldersDone: row.foldersDone,
  filesDone: row.filesDone,
  filesSkipped: row.filesSkipped,
  filesFailed: row.filesFailed,
  lastActivityAt: row.lastActivityAt,
});

const driveRunToRow = (run: DriveRunRecord): typeof driveRuns.$inferInsert => ({
  batchJson: run.batch === null ? null : JSON.stringify(run.batch),
  runId: run.runId,
  root: run.root,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  foldersTotal: run.foldersTotal,
  foldersDone: run.foldersDone,
  filesDone: run.filesDone,
  filesSkipped: run.filesSkipped,
  filesFailed: run.filesFailed,
  lastActivityAt: run.lastActivityAt,
});

const compareVariantIdentity = (
  left: { createdAt: string; configId: string },
  right: { createdAt: string; configId: string },
): number => right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId);

const compareVariants = (left: CatalogVariant, right: CatalogVariant): number =>
  compareVariantIdentity(left, right);

const resolveSelectedAnalysis = (
  rows: readonly (typeof analyses.$inferSelect)[],
  selectedConfigId: string | null,
  defaultConfigId: string | null,
): (typeof analyses.$inferSelect) | undefined => {
  const explicit = rows.find((row) => row.configId === selectedConfigId);
  if (explicit !== undefined) return explicit;
  const folderDefault = rows.find((row) => row.configId === defaultConfigId);
  if (folderDefault !== undefined) return folderDefault;
  return [...rows].sort(compareVariantIdentity)[0];
};

const selectedAnalysisRow = (
  db: GlobalDrizzle,
  fingerprint: string,
): (typeof analyses.$inferSelect) | undefined => {
  const fileRow = db.select().from(files).where(eq(files.fingerprint, fingerprint)).get();
  if (fileRow === undefined) return undefined;
  const folderRow = db.select().from(folders).where(eq(folders.folderId, fileRow.folderId)).get();
  const rows = db.select().from(analyses).where(eq(analyses.fingerprint, fingerprint)).all();
  return resolveSelectedAnalysis(rows, fileRow.selectedConfigId, folderRow?.defaultConfigId ?? null);
};

const groupAnalysisRows = (
  rows: readonly (typeof analyses.$inferSelect)[],
): Map<string, (typeof analyses.$inferSelect)[]> => {
  const grouped = new Map<string, (typeof analyses.$inferSelect)[]>();
  for (const row of rows) {
    const existing = grouped.get(row.fingerprint);
    if (existing === undefined) grouped.set(row.fingerprint, [row]);
    else existing.push(row);
  }
  return grouped;
};

const variantKey = (fingerprint: string, configIdValue: string): string =>
  `${fingerprint}\u0000${configIdValue}`;

const setVariantTags = (
  db: GlobalDrizzle,
  fingerprint: string,
  configIdValue: string,
  values: readonly string[],
): void => {
  db.delete(fileTags)
    .where(and(eq(fileTags.fingerprint, fingerprint), eq(fileTags.configId, configIdValue)))
    .run();
  for (const name of normalizeTagList(values)) {
    const tag = resolveCanonicalTag(db, name);
    db.insert(fileTags)
      .values({ fingerprint, configId: configIdValue, tagId: tag.tagId })
      .onConflictDoNothing()
      .run();
  }
};

const resolveCanonicalTag = (db: GlobalDrizzle, name: string): typeof tags.$inferSelect => {
  const alias = db.select().from(tagAliases).where(eq(tagAliases.alias, name)).get();
  if (alias !== undefined) {
    const canonical = db.select().from(tags).where(eq(tags.tagId, alias.tagId)).get();
    if (canonical !== undefined) return canonical;
  }
  return ensureTag(db, name);
};

const ensureTag = (db: GlobalDrizzle, name: string): typeof tags.$inferSelect => {
  db.insert(tags).values({ name }).onConflictDoNothing().run();
  const row = db.select().from(tags).where(eq(tags.name, name)).get();
  if (row === undefined) throw new Error(`Could not create tag: ${name}`);
  return row;
};

const tagsForVariant = (db: GlobalDrizzle, fingerprint: string, configIdValue: string): string[] => {
  const rows = db.select().from(fileTags)
    .where(and(eq(fileTags.fingerprint, fingerprint), eq(fileTags.configId, configIdValue)))
    .all();
  const names: string[] = [];
  for (const row of rows) {
    const tag = db.select().from(tags).where(eq(tags.tagId, row.tagId)).get();
    if (tag !== undefined) names.push(tag.name);
  }
  return names.sort((left, right) => left.localeCompare(right));
};

const groupVariantTagNames = (
  rows: readonly { fingerprint: string; configId: string; name: string }[],
): Map<string, string[]> => {
  const byVariant = new Map<string, string[]>();
  for (const row of rows) {
    const key = variantKey(row.fingerprint, row.configId);
    const names = byVariant.get(key);
    if (names === undefined) byVariant.set(key, [row.name]);
    else names.push(row.name);
  }
  for (const names of byVariant.values()) names.sort((left, right) => left.localeCompare(right));
  return byVariant;
};

const faceNamesForFingerprint = (db: GlobalDrizzle, fingerprint: string): string[] => {
  const observationRows = db.select({ personId: faceObservations.personId }).from(faceObservations).where(eq(faceObservations.fingerprint, fingerprint)).all();
  const names = new Set<string>();
  for (const observation of observationRows) {
    if (observation.personId === null) continue;
    const person = db.select().from(people).where(eq(people.personId, observation.personId)).get();
    if (person?.displayName !== null && person?.displayName !== undefined && person.displayName.length > 0) {
      names.add(person.displayName);
    }
  }
  return [...names].sort((left, right) => left.localeCompare(right));
};

const syncSearchDocument = (db: GlobalDrizzle, client: SqliteClient, fingerprint: string): void => {
  const file = db.select().from(files).where(eq(files.fingerprint, fingerprint)).get();
  if (file === undefined) {
    deleteSearchDocument(client, fingerprint);
    return;
  }
  const analysis = selectedAnalysisRow(db, fingerprint);
  const document = {
    fingerprint,
    fileName: file.fileName,
    finalName: analysis?.finalName ?? '',
    description: analysis?.description ?? '',
    transcript: analysis?.transcript ?? '',
    tagsText: [
      ...(analysis === undefined ? [] : tagsForVariant(db, fingerprint, analysis.configId)),
      ...faceNamesForFingerprint(db, fingerprint),
    ].join('\n'),
    place: [file.placeName, file.placeRegion, file.placeCountry].filter((value): value is string => value !== null).join('\n'),
  };
  const existingDocid = searchDocumentId(client, fingerprint);
  if (existingDocid !== null) {
    client.run('DELETE FROM search_documents_fts WHERE docid = $docid', { $docid: existingDocid });
  }
  client.run(
    `INSERT INTO search_documents (fingerprint, file_name, final_name, description, transcript, tags_text, place)
      VALUES ($fingerprint, $fileName, $finalName, $description, $transcript, $tagsText, $place)
      ON CONFLICT(fingerprint) DO UPDATE SET
        file_name = excluded.file_name,
        final_name = excluded.final_name,
        description = excluded.description,
        transcript = excluded.transcript,
        tags_text = excluded.tags_text,
        place = excluded.place`,
    {
      $fingerprint: document.fingerprint,
      $fileName: document.fileName,
      $finalName: document.finalName,
      $description: document.description,
      $transcript: document.transcript,
      $tagsText: document.tagsText,
      $place: document.place,
    },
  );
  const docid = searchDocumentId(client, fingerprint);
  if (docid === null) throw new Error(`Could not create search document: ${fingerprint}`);
  client.run(
    `INSERT INTO search_documents_fts (docid, file_name, final_name, description, transcript, tags_text, place)
      VALUES ($docid, $fileName, $finalName, $description, $transcript, $tagsText, $place)`,
    {
      $docid: docid,
      $fileName: document.fileName,
      $finalName: document.finalName,
      $description: document.description,
      $transcript: document.transcript,
      $tagsText: document.tagsText,
      $place: document.place,
    },
  );
};

const deleteSearchDocument = (client: SqliteClient, fingerprint: string): void => {
  const docid = searchDocumentId(client, fingerprint);
  if (docid === null) return;
  client.run('DELETE FROM search_documents_fts WHERE docid = $docid', { $docid: docid });
  client.run('DELETE FROM search_documents WHERE docid = $docid', { $docid: docid });
};

const rebuildSearchIndex = (db: GlobalDrizzle, client: SqliteClient): { indexed: number } => {
  client.run('DELETE FROM search_documents_fts');
  client.run('DELETE FROM search_documents');
  const fileRows = db.select().from(files).all();
  for (const file of fileRows) syncSearchDocument(db, client, file.fingerprint);
  return { indexed: fileRows.length };
};

const catalogRootRelocationPlan = (client: SqliteClient, input: RootRelocationInput): {
  stats: CatalogRootRelocationStats;
  driveRuns: { runId: string; root: string }[];
  gridThumbnails: { fromOutputPath: string; outputPath: string; sourcePath: string }[];
} => {
  let fileCount = 0;
  for (const folder of input.folders) {
    const counted = client.exec('SELECT COUNT(*) FROM files WHERE folder_id = ?', [folder.fromFolderId]);
    fileCount += numberValue(counted[0]?.values[0]?.[0]);
  }
  const runRows = client.exec('SELECT run_id, root FROM drive_runs')[0]?.values ?? [];
  const driveRunUpdates = runRows.flatMap((row) => {
    const root = rebasePath(stringValue(row[1]), input.fromRoot, input.toRoot);
    return root === null ? [] : [{ runId: stringValue(row[0]), root }];
  });
  const gridRows = client.exec('SELECT output_path, source_path FROM grid_thumbnail_state')[0]?.values ?? [];
  const gridUpdates = gridRows.flatMap((row) => {
    const fromOutputPath = stringValue(row[0]);
    const fromSourcePath = stringValue(row[1]);
    const outputPath = rebasePathByPrefixes(fromOutputPath, input.pathPrefixes);
    const sourcePath = rebasePathByPrefixes(fromSourcePath, input.pathPrefixes);
    if (outputPath === null && sourcePath === null) return [];
    return [{ fromOutputPath, outputPath: outputPath ?? fromOutputPath, sourcePath: sourcePath ?? fromSourcePath }];
  });
  return {
    stats: { files: fileCount, driveRuns: driveRunUpdates.length, gridThumbnails: gridUpdates.length },
    driveRuns: driveRunUpdates,
    gridThumbnails: gridUpdates,
  };
};

const searchDocumentId = (client: SqliteClient, fingerprint: string): number | null => {
  const result = client.exec('SELECT docid FROM search_documents WHERE fingerprint = $fingerprint', { $fingerprint: fingerprint });
  const value = result[0]?.values[0]?.[0];
  return typeof value === 'number' ? value : null;
};

const searchRowFromValues = (row: SqliteValue[], rankingTerms: readonly string[]): CatalogSearchRow => {
  const fileName = stringValue(row[2]);
  const finalName = nullableStringValue(row[3]);
  const description = nullableStringValue(row[4]);
  const snippet = stringValue(row[5]);
  const gpsLat = nullableNumberValue(row[6]);
  const gpsLon = nullableNumberValue(row[7]);
  const tagsText = stringValue(row[13]);
  const transcript = stringValue(row[14]);
  const flatPlace = stringValue(row[16]);
  return {
    fingerprint: stringValue(row[0]),
    variantCount: numberValue(row[1]),
    fileName,
    finalName,
    description,
    snippet: snippet.length > 0 ? snippet : description ?? fileName,
    tags: tagsText.split('\n').filter((tag) => tag.length > 0),
    folder: {
      folderId: stringValue(row[8]),
      currentPath: canonicalPath(stringValue(row[9])),
      displayName: stringValue(row[10]),
      firstSeenAt: stringValue(row[11]),
      lastSeenAt: stringValue(row[12]),
    },
    gps: gpsLat === null || gpsLon === null ? null : { lat: gpsLat, lon: gpsLon },
    missing: nullableNumberValue(row[15]) !== null,
    score: weightedSearchScore({
      fileName,
      finalName: finalName ?? '',
      description: description ?? '',
      tagsText,
      transcript,
      place: flatPlace,
    }, prepareRankingTerms(rankingTerms)),
    capturedAt: nullableStringValue(row[17]),
    place: searchPlaceFromValues(row),
    width: nullableNumberValue(row[24]),
    height: nullableNumberValue(row[25]),
  };
};

const searchPlaceFromValues = (row: SqliteValue[]): CatalogPlace | null => {
  const name = nullableStringValue(row[18]);
  if (name === null) return null;
  return {
    name,
    region: nullableStringValue(row[19]),
    country: nullableStringValue(row[20]),
    countryCode: nullableStringValue(row[21]),
    distanceM: nullableNumberValue(row[22]) ?? 0,
    dataset: nullableStringValue(row[23]) ?? '',
  };
};

const SELECTED_ANALYSIS_CONFIG_ID_SQL = `COALESCE(
              (SELECT config_id FROM analyses WHERE fingerprint = f.fingerprint AND config_id = f.selected_config_id),
              (SELECT config_id FROM analyses WHERE fingerprint = f.fingerprint AND config_id = fo.default_config_id),
              (SELECT config_id FROM analyses WHERE fingerprint = f.fingerprint ORDER BY created_at DESC, config_id ASC LIMIT 1))`;

const SEARCH_ROW_COLUMNS = `
  f.fingerprint,
  (SELECT COUNT(*) FROM analyses av WHERE av.fingerprint = f.fingerprint),
  f.file_name,
  NULLIF(sd.final_name, ''),
  NULLIF(sd.description, ''),
  __SNIPPET__,
  f.gps_lat,
  f.gps_lon,
  fo.folder_id,
  fo.current_path,
  fo.display_name,
  fo.first_seen_at,
  fo.last_seen_at,
  sd.tags_text,
  sd.transcript,
  f.missing_at,
  sd.place,
  f.captured_at,
  f.place_name,
  f.place_region,
  f.place_country,
  f.place_country_code,
  f.place_distance_m,
  f.place_dataset,
  f.width,
  f.height
`;

const SEARCH_COLUMNS_MATCHED = SEARCH_ROW_COLUMNS.replace(
  '__SNIPPET__',
  `snippet(search_documents_fts, '<mark>', '</mark>', ' ... ', -1, 12)`,
);

const SEARCH_COLUMNS_UNMATCHED = SEARCH_ROW_COLUMNS.replace('__SNIPPET__', `''`);

interface SearchWhereClause {
  sql: string;
  params: Record<string, SqliteValue>;
}

const buildSearchFilterClauses = (filters: CatalogSearchFilters): SearchWhereClause[] => {
  const clauses: SearchWhereClause[] = [];

  filters.tagTermSets.forEach((termSet, setIndex) => {
    if (termSet.length === 0) return;
    const placeholders = termSet.map((_, termIndex) => `$tagSet${String(setIndex)}_${String(termIndex)}`);
    const params: Record<string, SqliteValue> = {};
    termSet.forEach((term, termIndex) => {
      params[`$tagSet${String(setIndex)}_${String(termIndex)}`] = term;
    });
    const list = placeholders.join(', ');
    clauses.push({
      sql: `EXISTS (
          SELECT 1 FROM file_tags ft
          WHERE ft.fingerprint = f.fingerprint
            AND ft.config_id = ${SELECTED_ANALYSIS_CONFIG_ID_SQL}
            AND ft.tag_id IN (
              SELECT tag_id FROM tags WHERE name IN (${list})
              UNION SELECT tag_id FROM tag_aliases WHERE alias IN (${list})))`,
      params,
    });
  });

  if (filters.personIds.length > 0) {
    const placeholders = filters.personIds.map((_, index) => `$person${String(index)}`);
    const params: Record<string, SqliteValue> = {};
    filters.personIds.forEach((personId, index) => {
      params[`$person${String(index)}`] = personId;
    });
    clauses.push({
      sql: `EXISTS (SELECT 1 FROM face_observations o WHERE o.fingerprint = f.fingerprint AND o.person_id IN (${placeholders.join(', ')}))`,
      params,
    });
  }

  if (filters.place !== null) {
    clauses.push({
      sql: `(f.place_name LIKE $place COLLATE NOCASE OR f.place_region LIKE $place COLLATE NOCASE OR f.place_country LIKE $place COLLATE NOCASE)`,
      params: { $place: `%${filters.place}%` },
    });
  }

  if (filters.capturedFrom !== null) {
    clauses.push({
      sql: `f.captured_at IS NOT NULL AND f.captured_at >= $capturedFrom`,
      params: { $capturedFrom: filters.capturedFrom },
    });
  }

  if (filters.capturedTo !== null) {
    clauses.push({
      sql: `f.captured_at IS NOT NULL AND f.captured_at <= $capturedTo`,
      params: { $capturedTo: filters.capturedTo },
    });
  }

  if (filters.hasGps === true) {
    clauses.push({ sql: `f.gps_lat IS NOT NULL AND f.gps_lon IS NOT NULL`, params: {} });
  } else if (filters.hasGps === false) {
    clauses.push({ sql: `f.gps_lat IS NULL`, params: {} });
  }

  if (filters.folderId !== null) {
    clauses.push({ sql: `fo.folder_id = $folderId`, params: { $folderId: filters.folderId } });
  }

  if (filters.excludeFolderIds.length > 0) {
    const placeholders = filters.excludeFolderIds.map((_, index) => `$excludedFolder${String(index)}`);
    const params: Record<string, SqliteValue> = {};
    filters.excludeFolderIds.forEach((folderId, index) => {
      params[`$excludedFolder${String(index)}`] = folderId;
    });
    clauses.push({ sql: `fo.folder_id NOT IN (${placeholders.join(', ')})`, params });
  }

  if (filters.excludeMissing) {
    clauses.push({ sql: `f.missing_at IS NULL`, params: {} });
  }

  const hidden = filters.hidden ?? 'exclude';
  if (hidden === 'exclude') {
    clauses.push({ sql: `f.hidden_at IS NULL`, params: {} });
  } else if (hidden === 'only') {
    clauses.push({ sql: `f.hidden_at IS NOT NULL`, params: {} });
  }

  return clauses;
};

const combineSearchWhere = (base: string | null, clauses: readonly SearchWhereClause[]): SearchWhereClause => {
  const conditions = [...(base === null ? [] : [base]), ...clauses.map((clause) => `(${clause.sql})`)];
  const params = clauses.reduce<Record<string, SqliteValue>>((accumulated, clause) => ({ ...accumulated, ...clause.params }), {});
  return { sql: conditions.length === 0 ? '1=1' : conditions.join(' AND '), params };
};

const searchOrderBySql = (sort: Exclude<CatalogSearchInput['sort'], 'relevance'>): string => {
  switch (sort) {
    case 'captured_desc':
      return `f.captured_at IS NULL, f.captured_at DESC, f.file_name ASC, f.fingerprint ASC`;
    case 'captured_asc':
      return `f.captured_at IS NULL, f.captured_at ASC, f.file_name ASC, f.fingerprint ASC`;
    case 'name_asc':
      return `COALESCE(NULLIF(sd.final_name, ''), f.file_name) ASC, f.file_name ASC, f.fingerprint ASC`;
  }
};

const SEARCH_DISPLAY_NAME_SQL = `COALESCE(NULLIF(sd.final_name, ''), f.file_name)`;

const searchAfterClause = (
  sort: Exclude<CatalogSearchInput['sort'], 'relevance'>,
  anchor: CollectionRowAnchor,
): { sql: string; params: Record<string, string | number | null> } => {
  const params = {
    $afterCaptured: anchor.capturedAt,
    $afterFileName: anchor.fileName,
    $afterDisplayName: anchor.displayName,
    $afterFingerprint: anchor.fingerprint,
    $afterCapturedNull: anchor.capturedAt === null ? 1 : 0,
  };
  const nameTail = `(f.file_name > $afterFileName OR (f.file_name = $afterFileName AND f.fingerprint > $afterFingerprint))`;
  if (sort === 'name_asc') {
    return {
      sql: ` AND (${SEARCH_DISPLAY_NAME_SQL} > $afterDisplayName OR (${SEARCH_DISPLAY_NAME_SQL} = $afterDisplayName AND ${nameTail}))`,
      params,
    };
  }
  const capturedComparison = sort === 'captured_desc' ? '<' : '>';
  return {
    sql: ` AND ((f.captured_at IS NULL) > $afterCapturedNull OR ((f.captured_at IS NULL) = $afterCapturedNull AND (`
      + `($afterCapturedNull = 1 AND ${nameTail})`
      + ` OR ($afterCapturedNull = 0 AND (f.captured_at ${capturedComparison} $afterCaptured`
      + ` OR (f.captured_at = $afterCaptured AND ${nameTail}))))))`,
    params,
  };
};

interface RankedMatch {
  fingerprint: string;
  docid: number;
  fileName: string;
  score: number;
  order?: number;
}

const compareCatalogRankedMatch = (left: RankedMatch, right: RankedMatch): number =>
  right.score - left.score || left.fileName.localeCompare(right.fileName) || (left.order ?? 0) - (right.order ?? 0);

const collectRankedFingerprints = (input: {
  client: SqliteClient;
  sql: string;
  params: Record<string, SqliteValue>;
  maxRows: number;
  rank: (row: SqliteValue[]) => RankedMatch;
  compare: (left: RankedMatch, right: RankedMatch) => number;
}): { total: number; entries: { docid: number; fingerprint: string }[] } => {
  const statement = input.client.prepare(input.sql, input.params);
  const heap: RankedMatch[] = [];
  let total = 0;
  try {
    while (statement.step()) {
      const order = total;
      total += 1;
      if (input.maxRows > 0) {
        const match = input.rank(statement.get());
        match.order = order;
        pushTopRanked(heap, match, input.maxRows, input.compare);
      }
    }
  } finally {
    statement.free();
  }
  heap.sort(input.compare);
  return { total, entries: heap.map((match) => ({ docid: match.docid, fingerprint: match.fingerprint })) };
};

const locationRowFromValues = (row: SqliteValue[]): CatalogLocationRow | null => {
  const lat = nullableNumberValue(row[3]);
  const lon = nullableNumberValue(row[4]);
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const placeName = nullableStringValue(row[14]);
  return {
    fingerprint: stringValue(row[0]),
    fileName: stringValue(row[1]),
    finalName: nullableStringValue(row[2]),
    lat,
    lon,
    missing: nullableNumberValue(row[5]) !== null,
    folder: {
      folderId: stringValue(row[6]),
      currentPath: stringValue(row[7]),
      displayName: stringValue(row[8]),
      firstSeenAt: stringValue(row[9]),
      lastSeenAt: stringValue(row[10]),
    },
    source: parseGpsSource(nullableStringValue(row[11])),
    accuracyM: nullableNumberValue(row[12]),
    intervalKind: parseIntervalKind(nullableStringValue(row[13])),
    place: placeName === null ? null : {
      name: placeName,
      region: nullableStringValue(row[15]),
      country: nullableStringValue(row[16]),
      countryCode: nullableStringValue(row[17]),
      distanceM: nullableNumberValue(row[18]) ?? 0,
      dataset: nullableStringValue(row[19]) ?? '',
    },
  };
};

const geoBackfillCandidateFromValues = (row: SqliteValue[]): GeoBackfillCandidate => ({
  fingerprint: stringValue(row[0]),
  folderId: stringValue(row[1]),
  folderPath: stringValue(row[2]),
  fileName: stringValue(row[3]),
  capturedAt: nullableStringValue(row[4]),
  gpsLat: nullableNumberValue(row[5]),
  gpsLon: nullableNumberValue(row[6]),
  gpsSource: parseGpsSource(nullableStringValue(row[7])),
  placeName: nullableStringValue(row[8]),
});

const roundTo6 = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

const placesEqual = (left: CatalogPlace | null, right: CatalogPlace | null): boolean => {
  if (left === null || right === null) return left === right;
  return left.name === right.name && left.region === right.region && left.country === right.country
    && left.countryCode === right.countryCode && left.dataset === right.dataset
    && Math.abs(left.distanceM - right.distanceM) < 0.5;
};

const weightedSearchScore = (
  columns: {
    fileName: string;
    finalName: string;
    description: string;
    tagsText: string;
    transcript: string;
    place: string;
  },
  normalizedTerms: readonly string[],
): number => {
  if (normalizedTerms.length === 0) return 0;
  return sumNormalizedTermCounts(columns.fileName, normalizedTerms) * 80
    + sumNormalizedTermCounts(columns.finalName, normalizedTerms) * 70
    + sumNormalizedTermCounts(columns.place, normalizedTerms) * 55
    + sumNormalizedTermCounts(columns.tagsText, normalizedTerms) * 45
    + sumNormalizedTermCounts(columns.description, normalizedTerms) * 30
    + sumNormalizedTermCounts(columns.transcript, normalizedTerms) * 5;
};

const stringValue = (value: SqliteValue | undefined): string => typeof value === 'string' ? value : '';

const nullableStringValue = (value: SqliteValue | undefined): string | null => {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : null;
};

const nullableNumberValue = (value: SqliteValue | undefined): number | null => typeof value === 'number' ? value : null;

const numberValue = (value: SqliteValue | undefined): number => z.number().int().nonnegative().parse(value);

const uniqueFingerprints = (rows: readonly (typeof faceObservations.$inferSelect)[]): string[] =>
  [...new Set(rows.map((row) => row.fingerprint))].sort((left, right) => left.localeCompare(right));

const affectedPersonIdsOf = (rows: readonly (typeof faceObservations.$inferSelect)[]): string[] =>
  [...new Set(rows
    .map((row) => row.personId)
    .filter((value): value is string => typeof value === 'string' && value.length > 0))];

const recomputeAffectedPersons = (db: GlobalDrizzle, personIds: readonly string[]): void => {
  for (const personId of personIds) {
    const remaining = db.select().from(faceObservations).where(eq(faceObservations.personId, personId)).all();
    if (remaining.length === 0) {
      db.delete(people).where(eq(people.personId, personId)).run();
      continue;
    }
    const embeddings = remaining.map((row) => rowToFaceObservation(row).embedding);
    db.update(people)
      .set({ centroid: embeddingToBlob(centroidFor(embeddings, subjectKindOf(remaining[0]?.kind))), exemplarCount: embeddings.length })
      .where(eq(people.personId, personId))
      .run();
  }
};

const centroidFor = (embeddings: readonly (readonly number[])[], kind: SubjectKind): number[] => {
  const totals = zeroEmbedding(kind);
  if (embeddings.length === 0) return totals;
  for (const embedding of embeddings) {
    embedding.forEach((value, index) => {
      const current = totals[index];
      if (current !== undefined) totals[index] = current + value;
    });
  }
  const mean = totals.map((value) => value / embeddings.length);
  const magnitude = Math.sqrt(mean.reduce((sum, value) => sum + value * value, 0));
  if (magnitude === 0) return mean;
  return mean.map((value) => value / magnitude);
};

const catalogError = (cause: unknown): AppError => {
  if (cause instanceof CatalogAppError) return cause.appError;
  const message = cause instanceof Error ? cause.message : 'Global catalog operation failed';
  return appError('internal', message, cause);
};

const failure = <T>(cause: unknown): Result<T, AppError> => ({ ok: false, error: catalogError(cause) });

const pendingCropPaths = (client: SqliteClient, personId?: string): string[] => {
  const statement = client.prepare(`SELECT crop_path FROM pending_face_crop_cleanup${personId === undefined ? '' : ' WHERE person_id = ?'}`);
  try {
    if (personId !== undefined) statement.bind([personId]);
    const paths: string[] = [];
    while (statement.step()) paths.push(z.string().parse(statement.get()[0]));
    return paths;
  } finally {
    statement.free();
  }
};

const deleteDecisionsAnchoredOnObservations = (db: GlobalDrizzle, obsIds: readonly string[]): void => {
  const ids = z.array(z.string().min(1)).parse(obsIds);
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    db.delete(peoplePairDecisions).where(or(inArray(peoplePairDecisions.obsAId, batch), inArray(peoplePairDecisions.obsBId, batch))).run();
  }
};
