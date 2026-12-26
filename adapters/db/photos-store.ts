import { and, eq, isNull } from 'drizzle-orm';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import {
  ERROR_CODES,
  FACE_ENGINE_VERSION,
  SUBJECT_ENGINE_VERSION,
  type SubjectKind,
  analysisLanguageResolutionSchema,
  acceptsGpsWrite,
  appError,
  canonicalPath,
  compareUtf8Bytes,
  normalizeTagList,
  normalizeTagName,
  ok,
  photoExtensionSchema,
  rebasePath,
  type AppError,
  type CapturedAtSource,
  type CatalogPlace,
  type GpsSource,
  type PhotoExtension,
  type Result,
  type TimelineIntervalKind,
} from '@core/domain/index.js';
import type {
  ApplyGeoBackfillResult,
  ApplyPhotoGeoBackfillInput,
  AnalysisLanguageCandidateRule,
  CollectionRowAnchor,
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
  PhotoProxyCandidate,
  PhotoRecord,
  PhotoRootSummary,
  PhotoRunRecord,
  PhotoSearchRow,
  PhotoSightingRecord,
  PhotosCounts,
  PhotosStore,
  PhotoVariantRecord,
  PhotosRootRelocationResult,
  PhotosRootRelocationStats,
  RecordPhotoAnalysisInput,
  RecordPhotoAnalysisFailureInput,
  RootRelocationInput,
  TagTermExpansion,
} from '@core/server/index.js';

import {
  createPhotosSchemaSqlV1,
  createPhotosSchemaSqlV2,
  createPhotosSchemaSqlV3,
  createPhotosSchemaSqlV4,
  createPhotosSchemaSqlV7,
  createPhotosSchemaSqlV8,
  photoAnalysisErrors,
  photoAnalyses,
  photoAnalysisConfigs,
  photoFaceIndexState,
  photoPetIndexState,
  photoFileTags,
  photoFolders,
  photoPaths,
  photoRuns,
  photoTagAliases,
  photoTags,
  photos,
  photosSchema,
  photosSchemaMeta,
  PHOTOS_SCHEMA_VERSION,
} from './photos-schema.js';
import { clearAutoFlush, clearAutoFlushTimer, createAutoFlushState, registerAutoFlushExit, scheduleAutoFlush } from './auto-flush.js';
import { closeHomeDatabase, ensureHomeDatabase, type HomeDatabaseConnection } from './home-database.js';
import { CatalogAppError, HomeLock, type CatalogLockFs } from './home-lock.js';
import { prepareRankingTerms, pushTopRanked, sumNormalizedTermCounts } from './search-score.js';
import { acquireSnapshotLease } from './folder-catalog.js';
import { checkpointSqlite, snapshotSqlite, withSqliteTransaction, type SqliteClient, type SqliteValue } from './sqlite-client.js';
import { drizzleSqlite, type SqliteDatabase } from './sqlite-drizzle.js';
import { normalizeStoredTagNames } from './tag-normalization-migration.js';

const dbDirectoryName = '.ai-video-cataloger';
const dbFileName = 'photos.db';
const AUTO_FLUSH_MIN_MUTATION_COUNT = 25;
const AUTO_FLUSH_MAX_MUTATION_COUNT = 1000;
const AUTO_FLUSH_INTERVAL_MS = 30_000;

export const photosDbPath = (home: string): string => path.join(home, dbDirectoryName, dbFileName);

type PhotosSchema = typeof photosSchema;
type PhotosDrizzle = SqliteDatabase<PhotosSchema>;
type PhotosConnection = HomeDatabaseConnection<PhotosDrizzle>;

export interface PhotosAdapterOptions {
  homeDirectory?: string | undefined;
  processName?: 'gui' | 'cli' | undefined;
  lockMode?: 'none' | 'lazy' | 'eager' | undefined;
  isProcessAlive?: ((pid: number) => boolean) | undefined;
  lockFs?: CatalogLockFs | undefined;
  lock?: HomeLock | undefined;
  nowMs?: (() => number) | undefined;
  onPersist?: (() => void) | undefined;
}

const PHOTO_INDEX_STATE_TABLE = {
  face: 'photo_face_index_state',
  pet: 'photo_pet_index_state',
} as const satisfies Record<SubjectKind, string>;

export class SqlitePhotosStore implements PhotosStore {
  private readonly filePath: string;
  private readonly lockMode: NonNullable<PhotosAdapterOptions['lockMode']>;
  private readonly lock: HomeLock;
  private readonly nowMs: () => number;
  private readonly onPersist: () => void;
  private dirtyCount = 0;
  private connectionEpoch = 0;
  private writeEpoch = 0;
  private readonly countCache = new Map<string, number>();
  private countCacheRevision = '';
  private collectionFolderFacetsCache: { revision: string; entries: PhotoCollectionFolderFacet[] } | null = null;
  private durabilityErrorCode: AppError['code'] | null = null;
  private lastPersistedAtMs: number;
  private batchDepth = 0;
  private retryCheckpointAtMs: number | null = null;
  private readonly autoFlushState = createAutoFlushState();
  private readonly flushOnExit = (): void => {
    try {
      this.persist(true);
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
  private state: PhotosConnection | null = null;

  constructor(options: PhotosAdapterOptions = {}) {
    const homeDirectory = options.homeDirectory ?? homedir();
    this.filePath = photosDbPath(homeDirectory);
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

  durabilityStatus(): ReturnType<PhotosStore['durabilityStatus']> {
    return {
      degraded: this.durabilityErrorCode !== null,
      pendingWrites: this.dirtyCount > 0,
      lastErrorCode: this.durabilityErrorCode,
    };
  }

  async snapshotTo(targetPath: string, signal?: AbortSignal | undefined): Promise<Result<{ sizeBytes: number; schemaVersion: number }, AppError>> {
    let leased = false;
    try {
      if (path.resolve(targetPath) === path.resolve(this.filePath)) {
        return { ok: false, error: appError('conflict', 'Cannot snapshot the photos catalog onto itself') };
      }
      if (this.batchDepth > 0 || this.state?.client.isTransaction) {
        return { ok: false, error: appError('conflict', 'Snapshot must run after the photos batch settles') };
      }
      await acquireSnapshotLease(this.lock, signal);
      leased = true;
      if (this.batchDepth > 0) {
        return { ok: false, error: appError('conflict', 'Snapshot must run after the photos batch settles') };
      }
      const state = this.ensureOpen(existsSync(this.filePath));
      const flushed = this.flushCheckpoint({ force: true });
      if (!flushed.ok) return flushed;
      mkdirSync(path.dirname(targetPath), { recursive: true });
      snapshotSqlite(state.client, targetPath);
      return ok({ sizeBytes: statSync(targetPath).size, schemaVersion: PHOTOS_SCHEMA_VERSION });
    } catch (cause) {
      return failure(cause);
    } finally {
      if (leased) {
        this.lock.releaseLease();
        if (this.batchDepth === 0 && this.dirtyCount === 0) this.lock.releaseIfIdle();
      }
    }
  }

  async flush(): Promise<Result<void, AppError>> {
    return this.flushCheckpoint();
  }

  async checkpoint(): Promise<Result<void, AppError>> {
    if (this.batchDepth > 0 || this.state?.client.isTransaction) return ok(undefined);
    return this.flushCheckpoint({ releaseLock: false });
  }

  private flushCheckpoint({ force = false, releaseLock = true } = {}): Result<void, AppError> {
    if (this.batchDepth > 0 || this.state?.client.isTransaction) {
      return { ok: false, error: appError('conflict', 'Flush must run after the photos batch settles') };
    }
    try {
      if (this.persist(force) && releaseLock) this.lock.releaseIfIdle();
      this.scheduleAutoFlush();
      return ok(undefined);
    } catch (cause) {
      const error = this.recordCheckpointFailure(cause);
      this.scheduleAutoFlush();
      return { ok: false, error };
    }
  }

  async dispose(): Promise<Result<void, AppError>> {
    if (this.batchDepth > 0 || this.state?.client.isTransaction) {
      return { ok: false, error: appError('conflict', 'Dispose must run after the photos batch settles') };
    }
    const flushed = this.flushCheckpoint({ force: true, releaseLock: false });
    try {
      this.close();
      return flushed;
    } catch (cause) {
      return flushed.ok ? failure(cause) : flushed;
    }
  }

  async withBatch<T>(operation: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> {
    try {
      this.lock.takeWriteLock();
    } catch (cause) {
      return failure(cause);
    }
    clearAutoFlushTimer(this.autoFlushState);
    this.batchDepth += 1;
    try {
      return await operation();
    } catch (cause) {
      return failure(cause);
    } finally {
      this.batchDepth -= 1;
      this.writeEpoch += 1;
      if (this.batchDepth === 0 && this.dirtyCount > 0) {
        if (this.checkpointRetryDue()) this.flushCheckpoint({ releaseLock: false });
        else this.scheduleAutoFlush();
      }
    }
  }

  async upsertFolder(folder: PhotoFolderRecord): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.insert(photoFolders)
        .values(folderToRow(folder))
        .onConflictDoUpdate({
          target: photoFolders.folderId,
          set: {
            currentPath: canonicalPath(folder.currentPath),
            displayName: folder.displayName,
            lastSeenAt: folder.lastSeenAt,
            defaultConfigId: folder.defaultConfigId,
          },
        })
        .run();
    });
  }

  async getFolder(folderId: string): Promise<Result<PhotoFolderRecord | null, AppError>> {
    return this.read((db) => {
      const row = db.select().from(photoFolders).where(eq(photoFolders.folderId, folderId)).get();
      return row === undefined ? null : rowToFolder(row);
    });
  }

  async getPhoto(fingerprint: string): Promise<Result<PhotoRecord | null, AppError>> {
    return this.read((db) => {
      const row = db.select().from(photos).where(eq(photos.fingerprint, fingerprint)).get();
      return row === undefined ? null : rowToPhoto(row);
    });
  }

  async upsertPhoto(photo: PhotoRecord): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      const row = photoToRow(photo);
      db.insert(photos)
        .values(row)
        .onConflictDoUpdate({
          target: photos.fingerprint,
          set: photoToConflictUpdateRow(photo),
        })
        .run();
      syncPhotoSearchDocument(db, client, photo.fingerprint);
    });
  }

  async getSightingByPath(pathValue: string): Promise<Result<PhotoSightingRecord | null, AppError>> {
    return this.read((db) => {
      const canonical = canonicalPath(pathValue);
      const row = db.select().from(photoPaths).where(eq(photoPaths.currentPath, canonical)).get();
      return row === undefined ? null : rowToSighting(row);
    });
  }

  async upsertSighting(sighting: PhotoSightingRecord): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const row = sightingToRow(sighting);
      db.insert(photoPaths)
        .values(row)
        .onConflictDoUpdate({
          target: [photoPaths.fingerprint, photoPaths.currentPath],
          set: row,
        })
        .run();
    });
  }

  async listSightings(fingerprint: string): Promise<Result<PhotoSightingRecord[], AppError>> {
    return this.read((db) => db.select().from(photoPaths)
      .where(eq(photoPaths.fingerprint, fingerprint))
      .all()
      .map(rowToSighting));
  }

  async listSightingsUnderRoot(root: string): Promise<Result<PhotoSightingRecord[], AppError>> {
    return this.read((_db, client) => {
      const canonicalRoot = canonicalPath(root);
      const rows = client.exec(
        `SELECT fingerprint, current_path, folder_id, size, mtime_ms, last_seen_at
         FROM photo_paths
         WHERE current_path = $root OR (current_path >= $scopeLower AND current_path < $scopeUpper)`,
        { $root: canonicalRoot, $scopeLower: `${canonicalRoot}/`, $scopeUpper: `${canonicalRoot}0` },
      );
      return (rows[0]?.values ?? []).map((row): PhotoSightingRecord => ({
        fingerprint: stringValue(row[0]),
        currentPath: stringValue(row[1]),
        folderId: stringValue(row[2]),
        size: numberValue(row[3]),
        mtimeMs: numberValue(row[4]),
        lastSeenAt: stringValue(row[5]),
      }));
    });
  }

  async deleteSighting(fingerprint: string, pathValue: string): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const canonical = canonicalPath(pathValue);
      db.delete(photoPaths)
        .where(and(eq(photoPaths.fingerprint, fingerprint), eq(photoPaths.currentPath, canonical)))
        .run();
    });
  }

  async deletePhoto(fingerprint: string): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      withSqliteTransaction(client, () => {
        client.run('DELETE FROM photo_face_index_state WHERE fingerprint = ?', [fingerprint]);
        client.run('DELETE FROM photo_pet_index_state WHERE fingerprint = ?', [fingerprint]);
        client.run('DELETE FROM photo_file_tags WHERE fingerprint = ?', [fingerprint]);
        client.run('DELETE FROM photo_analyses WHERE fingerprint = ?', [fingerprint]);
        client.run('DELETE FROM photo_analysis_errors WHERE fingerprint = ?', [fingerprint]);
        const searchRow = client.exec('SELECT docid FROM photo_search_documents WHERE fingerprint = ?', [fingerprint]);
        const docid = searchRow[0]?.values[0]?.[0];
        if (typeof docid === 'number') {
          client.run('DELETE FROM photo_search_documents_fts WHERE docid = ?', [docid]);
        }
        client.run('DELETE FROM photo_search_documents WHERE fingerprint = ?', [fingerprint]);
        db.delete(photoPaths).where(eq(photoPaths.fingerprint, fingerprint)).run();
        db.delete(photos).where(eq(photos.fingerprint, fingerprint)).run();
      });
    });
  }

  async counts(root: string | null): Promise<Result<PhotosCounts, AppError>> {
    return this.read((_db, client) => {
      const scope = countScopeForRoot(root);
      const result = client.exec(
        `SELECT
            COUNT(*) AS photos,
            SUM(CASE WHEN exif_read_at IS NOT NULL THEN 1 ELSE 0 END) AS exif_read,
            SUM(CASE WHEN exif_read_at IS NULL THEN 1 ELSE 0 END) AS exif_failed,
            SUM(CASE WHEN missing_at IS NOT NULL THEN 1 ELSE 0 END) AS missing,
            SUM(CASE WHEN proxy_state = 'done' THEN 1 ELSE 0 END) AS proxied,
            SUM(CASE WHEN proxy_state = 'failed' THEN 1 ELSE 0 END) AS proxy_failed,
            (SELECT COUNT(*) FROM photo_paths WHERE fingerprint IN (SELECT fingerprint FROM photos WHERE ${scope.where})) AS paths,
            (SELECT COUNT(*) FROM (
              SELECT fingerprint FROM photo_paths
              WHERE fingerprint IN (SELECT fingerprint FROM photos WHERE ${scope.where})
              GROUP BY fingerprint HAVING COUNT(*) > 1
            )) AS duplicates,
            (SELECT COUNT(*) FROM photos WHERE (${scope.where}) AND EXISTS (
              SELECT 1 FROM photo_analyses WHERE photo_analyses.fingerprint = photos.fingerprint
            )) AS analysed,
            (SELECT COUNT(*) FROM photos WHERE (${scope.where}) AND EXISTS (
              SELECT 1 FROM photo_face_index_state s
              WHERE s.fingerprint = photos.fingerprint AND s.engine_version >= ${FACE_ENGINE_VERSION}
            )) AS faces_indexed
          FROM photos WHERE ${scope.where}`,
        scope.params,
      );
      const row = result[0]?.values[0] ?? [];
      return {
        photos: numberValue(row[0]),
        paths: numberValue(row[6]),
        exifRead: numberValue(row[1]),
        exifFailed: numberValue(row[2]),
        missing: numberValue(row[3]),
        duplicates: numberValue(row[7]),
        proxied: numberValue(row[4]),
        proxyFailed: numberValue(row[5]),
        analysed: numberValue(row[8]),
        facesIndexed: numberValue(row[9]),
      };
    });
  }

  async listPhotoFaceIndexCandidates(root: string, kind: SubjectKind):
  Promise<Result<{ inScope: number; candidates: PhotoFaceIndexCandidate[] }, AppError>> {
    return this.read((_db, client) => {
      const canonicalRoot = canonicalPath(root);
      const rows = client.exec(
        `SELECT p.fingerprint AS fingerprint, p.current_path AS current_path,
            (SELECT s.engine_version FROM ${PHOTO_INDEX_STATE_TABLE[kind]} s WHERE s.fingerprint = p.fingerprint) AS engine_version
         FROM photos p
         WHERE p.proxy_state = 'done' AND p.missing_at IS NULL
           AND EXISTS (
             SELECT 1 FROM photo_paths pp WHERE pp.fingerprint = p.fingerprint
               AND pp.current_path >= $scopeLower AND pp.current_path < $scopeUpper
           )
         GROUP BY p.fingerprint
         ORDER BY p.fingerprint ASC`,
        { $scopeLower: `${canonicalRoot}/`, $scopeUpper: `${canonicalRoot}0` },
      );
      const inScope = rows[0]?.values.length ?? 0;
      const candidates: PhotoFaceIndexCandidate[] = [];
      for (const value of rows[0]?.values ?? []) {
        const fingerprint = stringValue(value[0]);
        const currentPath = stringValue(value[1]);
        const previousEngineVersion = nullableNumberValue(value[2]);
        if (previousEngineVersion !== null && previousEngineVersion >= SUBJECT_ENGINE_VERSION[kind]) continue;
        candidates.push({ fingerprint, currentPath, previousEngineVersion });
      }
      return { inScope, candidates };
    });
  }

  async completePhotoFaceIndex(fingerprint: string, engineVersion: number, kind: SubjectKind): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const indexState = kind === 'pet' ? photoPetIndexState : photoFaceIndexState;
      db.insert(indexState)
        .values({ fingerprint, completedAt: new Date().toISOString(), engineVersion })
        .onConflictDoUpdate({
          target: indexState.fingerprint,
          set: { completedAt: new Date().toISOString(), engineVersion },
        })
        .run();
    });
  }

  async countStalePhotoFaceIndexFiles(engineVersion: number, kind: SubjectKind): Promise<Result<number, AppError>> {
    return this.read((_db, client) => {
      const result = client.exec(
        `SELECT COUNT(*) FROM ${PHOTO_INDEX_STATE_TABLE[kind]} WHERE engine_version < ?`,
        [engineVersion],
      );
      return numberValue(result[0]?.values[0]?.[0]);
    });
  }

  async countPhotoFaceIndexFiles(kind: SubjectKind): Promise<Result<number, AppError>> {
    return this.read((_db, client) => {
      const result = client.exec(`SELECT COUNT(*) FROM ${PHOTO_INDEX_STATE_TABLE[kind]}`);
      return numberValue(result[0]?.values[0]?.[0]);
    });
  }

  async clearPhotoFaceIndex(kind: SubjectKind): Promise<Result<void, AppError>> {
    return this.write((_db, client) => { client.run(`DELETE FROM ${PHOTO_INDEX_STATE_TABLE[kind]}`); });
  }

  async listPhotoGeoBackfillCandidates(input: { root: string | null }): Promise<Result<PhotoGeoBackfillCandidate[], AppError>> {
    return this.read((_db, client) => {
      const scope = scopeForRoot(input.root);
      const result = client.exec(
        `SELECT
            fingerprint, file_name, current_path, captured_at, captured_at_source,
            gps_lat, gps_lon, gps_source, place_name
          FROM photos
          WHERE ${scope.where}
          ORDER BY current_path, file_name`,
        scope.params,
      );
      return (result[0]?.values ?? []).map(photoGeoBackfillCandidateFromValues);
    });
  }

  async applyPhotoGeoBackfill(input: ApplyPhotoGeoBackfillInput): Promise<Result<ApplyGeoBackfillResult, AppError>> {
    return this.write((db, client) => {
      const existing = db.select().from(photos).where(eq(photos.fingerprint, input.fingerprint)).get();
      if (existing === undefined) return 'skipped_precedence' satisfies ApplyGeoBackfillResult;

      let outcome: ApplyGeoBackfillResult = 'unchanged';

      let nextGpsLat = existing.gpsLat;
      let nextGpsLon = existing.gpsLon;
      let nextGpsSource = existing.gpsSource;
      let nextAccuracyM = existing.gpsAccuracyM;
      let nextIntervalKind = existing.gpsIntervalKind;
      let nextResolvedAt = existing.gpsResolvedAt;
      if (input.location !== undefined) {
        const accepted = acceptsGpsWrite(
          { lat: existing.gpsLat, lon: existing.gpsLon, source: parsePhotoGpsSource(existing.gpsSource) },
          { lat: input.location.lat, lon: input.location.lon, source: input.location.source },
        );
        if (!accepted) {
          outcome = 'skipped_precedence';
        } else {
          const unchangedCoordinates = existing.gpsLat !== null && existing.gpsLon !== null
            && roundTo6Photo(existing.gpsLat) === roundTo6Photo(input.location.lat)
            && roundTo6Photo(existing.gpsLon) === roundTo6Photo(input.location.lon)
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

      let nextPlaceName = existing.placeName;
      let nextPlaceRegion = existing.placeRegion;
      let nextPlaceCountry = existing.placeCountry;
      let nextPlaceCountryCode = existing.placeCountryCode;
      let nextPlaceDistanceM = existing.placeDistanceM;
      let nextPlaceDataset = existing.placeDataset;
      if (input.place !== undefined && !photoPlacesEqual(photoRowToPlace(existing), input.place)) {
        nextPlaceName = input.place?.name ?? null;
        nextPlaceRegion = input.place?.region ?? null;
        nextPlaceCountry = input.place?.country ?? null;
        nextPlaceCountryCode = input.place?.countryCode ?? null;
        nextPlaceDistanceM = input.place?.distanceM ?? null;
        nextPlaceDataset = input.place?.dataset ?? null;
        if (outcome !== 'skipped_precedence' || input.location === undefined) outcome = 'written';
      }

      if (outcome === 'written') {
        db.update(photos).set({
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
        }).where(eq(photos.fingerprint, input.fingerprint)).run();
        syncPhotoSearchDocument(db, client, input.fingerprint);
      }
      return outcome;
    });
  }

  async listPhotoLocations(): Promise<Result<{ totalPhotos: number; rows: PhotoLocationRow[] }, AppError>> {
    return this.read((_db, client) => {
      const countResult = client.exec('SELECT COUNT(*) FROM photos WHERE hidden_at IS NULL');
      const totalPhotos = numberValue(countResult[0]?.values[0]?.[0]);
      const result = client.exec(
        `SELECT
            p.fingerprint, p.file_name, p.gps_lat, p.gps_lon, p.missing_at, p.captured_at, p.thumb_state,
            f.folder_id, f.current_path, f.display_name,
            p.gps_source, p.gps_accuracy_m, p.gps_interval_kind,
            p.place_name, p.place_region, p.place_country, p.place_country_code, p.place_distance_m, p.place_dataset
          FROM photos p
          JOIN photo_folders f ON f.folder_id = p.folder_id
          WHERE p.hidden_at IS NULL
            AND p.gps_lat IS NOT NULL
            AND p.gps_lon IS NOT NULL
            AND NOT (ABS(p.gps_lat) < 0.000001 AND ABS(p.gps_lon) < 0.000001)
          ORDER BY p.fingerprint`,
      );
      const values = result[0]?.values ?? [];
      const rows = values
        .map(photoLocationRowFromValues)
        .filter((row): row is PhotoLocationRow => row !== null);
      return { totalPhotos, rows };
    });
  }

  async startPhotoRun(run: PhotoRunRecord): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.insert(photoRuns).values(runToRow(run)).run();
    });
  }

  async updatePhotoRun(run: PhotoRunRecord): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const row = runToRow(run);
      db.insert(photoRuns)
        .values(row)
        .onConflictDoUpdate({ target: photoRuns.runId, set: row })
        .run();
    });
  }

  async deletePhotoRuns(root: string): Promise<Result<void, AppError>> {
    return this.write((_db, client) => {
      const canonicalRoot = canonicalPath(root);
      client.run(
        'DELETE FROM photo_runs WHERE root = $root OR (root >= $scopeLower AND root < $scopeUpper)',
        { $root: canonicalRoot, $scopeLower: `${canonicalRoot}/`, $scopeUpper: `${canonicalRoot}0` },
      );
    });
  }

  async listProxyCandidates(root: string): Promise<Result<PhotoProxyCandidate[], AppError>> {
    return this.read((_db, client) => {
      const canonicalRoot = canonicalPath(root);
      const scope = scopeForRoot(canonicalRoot);
      const photoRows = client.exec(
        `SELECT fingerprint, current_path, ext, proxy_state, thumb_state FROM photos
         WHERE missing_at IS NULL AND (${scope.where})
         ORDER BY current_path ASC`,
        scope.params,
      );
      const sightingRows = client.exec(
        `SELECT fingerprint, current_path FROM photo_paths
         WHERE current_path >= $scopeLower AND current_path < $scopeUpper
         ORDER BY last_seen_at DESC, current_path ASC`,
        { $scopeLower: `${canonicalRoot}/`, $scopeUpper: `${canonicalRoot}0` },
      );
      const newestUnderRoot = new Map<string, string>();
      for (const row of sightingRows[0]?.values ?? []) {
        const fingerprint = stringValue(row[0]);
        if (!newestUnderRoot.has(fingerprint)) newestUnderRoot.set(fingerprint, canonicalPath(stringValue(row[1])));
      }
      return (photoRows[0]?.values ?? []).map((row): PhotoProxyCandidate => {
        const fingerprint = stringValue(row[0]);
        const ownerPath = canonicalPath(stringValue(row[1]));
        const sourcePath = isUnderRoot(ownerPath, canonicalRoot) ? ownerPath : (newestUnderRoot.get(fingerprint) ?? ownerPath);
        return {
          fingerprint,
          sourcePath,
          ext: parseExtension(stringValue(row[2])),
          proxyState: parseProxyState(stringValue(row[3])),
          thumbState: parseThumbState(stringValue(row[4])),
        };
      });
    });
  }

  async setProxyOutcome(input: {
    fingerprint: string;
    proxyState: 'done' | 'failed';
    proxyWidth: number | null;
    proxyHeight: number | null;
    thumbState: 'done' | 'failed';
  }): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.update(photos)
        .set({
          proxyState: input.proxyState,
          proxyWidth: input.proxyWidth,
          proxyHeight: input.proxyHeight,
          thumbState: input.thumbState,
        })
        .where(eq(photos.fingerprint, input.fingerprint))
        .run();
    });
  }

  async listRoots(): Promise<Result<PhotoRootSummary[], AppError>> {
    return this.read((_db, client) => {
      const runsResult = client.exec(
        'SELECT root, MAX(started_at) AS last_scan_at FROM photo_runs GROUP BY root ORDER BY root ASC',
      );
      return (runsResult[0]?.values ?? []).map((runRow): PhotoRootSummary => {
        const root = stringValue(runRow[0]);
        const scope = countScopeForRoot(root);
        const countResult = client.exec(
          `SELECT COUNT(*) AS photos, SUM(CASE WHEN missing_at IS NOT NULL THEN 1 ELSE 0 END) AS missing
           FROM photos WHERE ${scope.where}`,
          scope.params,
        );
        const countRow = countResult[0]?.values[0] ?? [];
        return {
          root,
          photos: numberValue(countRow[0]),
          missing: numberValue(countRow[1]),
          lastScanAt: stringValue(runRow[1]),
        };
      });
    });
  }

  async listRootPaths(): Promise<Result<string[], AppError>> {
    return this.read((_db, client) =>
      (client.exec('SELECT DISTINCT root FROM photo_runs ORDER BY root ASC')[0]?.values ?? [])
        .map((row) => stringValue(row[0])));
  }

  async listFolderTree(): Promise<Result<PhotoFolderTreeEntry[], AppError>> {
    return this.read((_db, client) => {
      const result = client.exec(
        `WITH folder_photos AS (
           SELECT folder_id, fingerprint FROM photos
           UNION
           SELECT folder_id, fingerprint FROM photo_paths
         )
         SELECT pf.folder_id AS folder_id, pf.current_path AS current_path,
                COUNT(DISTINCT fp.fingerprint) AS photo_count,
                COUNT(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM photo_analyses pa WHERE pa.fingerprint = fp.fingerprint) THEN fp.fingerprint END) AS analysed_count
         FROM photo_folders pf
         JOIN folder_photos fp ON fp.folder_id = pf.folder_id
         GROUP BY pf.folder_id
         ORDER BY pf.current_path ASC`,
      );
      return (result[0]?.values ?? []).map((row): PhotoFolderTreeEntry => ({
        folderId: stringValue(row[0]),
        currentPath: canonicalPath(stringValue(row[1])),
        photoCount: numberValue(row[2]),
        analysedCount: numberValue(row[3]),
      }));
    });
  }

  async listCollectionFolderFacets(): Promise<Result<PhotoCollectionFolderFacet[], AppError>> {
    return this.read((_db, client) => {
      const revision = this.stateRevisionOf(client);
      if (this.collectionFolderFacetsCache?.revision === revision) {
        return this.collectionFolderFacetsCache.entries.map((entry) => ({ ...entry }));
      }
      const result = client.exec(
        `WITH visible_photos AS (
           SELECT p.fingerprint, p.folder_id
           FROM photos p
           WHERE p.hidden_at IS NULL
             AND EXISTS (SELECT 1 FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint)
         ),
         folder_counts AS (
           SELECT folder_id, COUNT(*) AS photo_count
           FROM visible_photos
           GROUP BY folder_id
           UNION ALL
           SELECT pp.folder_id, COUNT(DISTINCT pp.fingerprint)
           FROM photo_paths pp
           JOIN visible_photos vp ON vp.fingerprint = pp.fingerprint AND vp.folder_id <> pp.folder_id
           GROUP BY pp.folder_id
         )
         SELECT pf.folder_id AS folder_id, pf.current_path AS current_path,
                SUM(fc.photo_count) AS photo_count
         FROM photo_folders pf
         JOIN folder_counts fc ON fc.folder_id = pf.folder_id
         GROUP BY pf.folder_id
         ORDER BY pf.current_path ASC`,
      );
      const entries = (result[0]?.values ?? []).map((row): PhotoCollectionFolderFacet => ({
        folderId: stringValue(row[0]),
        currentPath: canonicalPath(stringValue(row[1])),
        count: numberValue(row[2]),
      }));
      this.collectionFolderFacetsCache = { revision, entries };
      return entries.map((entry) => ({ ...entry }));
    });
  }

  async listPhotosInFolder(folderId: string): Promise<Result<PhotoListItem[], AppError>> {
    return this.read((_db, client) => {
      const rowsResult = client.exec(
        `SELECT ${PHOTO_LIST_ITEM_COLUMNS}
         FROM photos
         WHERE fingerprint IN (${PHOTO_FINGERPRINTS_IN_FOLDER_SQL})
         ORDER BY captured_at DESC, fingerprint ASC`,
        { $folderId: folderId },
      );
      return (rowsResult[0]?.values ?? []).map(rowToPhotoListItem);
    });
  }

  async listPhotosPage(input: { root: string | null; offset: number; limit: number }):
  Promise<Result<{ total: number; items: PhotoListItem[] }, AppError>> {
    return this.read((_db, client) => {
      const scope = scopeForRoot(input.root);
      const totalScope = countScopeForRoot(input.root);
      const totalResult = client.exec(`SELECT COUNT(*) FROM photos WHERE ${totalScope.where}`, totalScope.params);
      const total = numberValue(totalResult[0]?.values[0]?.[0]);
      const rowsResult = client.exec(
        `SELECT ${PHOTO_LIST_ITEM_COLUMNS}
         FROM photos WHERE ${scope.where}
         ORDER BY captured_at DESC, fingerprint ASC
         LIMIT $scopeLimit OFFSET $scopeOffset`,
        { ...scope.params, $scopeLimit: input.limit, $scopeOffset: input.offset },
      );
      const items = (rowsResult[0]?.values ?? []).map(rowToPhotoListItem);
      return { total, items };
    });
  }

  async getPhotoDetail(fingerprint: string): Promise<Result<PhotoDetail | null, AppError>> {
    return this.read((db): PhotoDetail | null => {
      const row = db.select().from(photos).where(eq(photos.fingerprint, fingerprint)).get();
      if (row === undefined) return null;
      const sightingRows = db.select().from(photoPaths).where(eq(photoPaths.fingerprint, fingerprint)).all();
      const sightings = sightingRows.map(rowToSighting).sort((left, right) =>
        right.lastSeenAt.localeCompare(left.lastSeenAt) || left.currentPath.localeCompare(right.currentPath));
      return { photo: rowToPhoto(row), sightings, analysisError: resolveLatestPhotoAnalysisError(db, fingerprint) };
    });
  }

  async listAnalysisCandidates(
    root: string,
    configId: string,
    force: boolean,
    languageRule?: AnalysisLanguageCandidateRule,
  ): Promise<Result<PhotoAnalysisCandidates, AppError>> {
    const parsedResolution = languageRule === undefined ? null : analysisLanguageResolutionSchema.safeParse({
      outputLanguage: languageRule.outputLanguage,
      tagLanguage: languageRule.tagLanguage,
    });
    if (parsedResolution !== null && !parsedResolution.success) {
      return { ok: false, error: appError('validation', parsedResolution.error.message) };
    }
    return this.read((_db, client) => {
      const canonicalRoot = canonicalPath(root);
      const scope = scopeForRoot(canonicalRoot);
      const rows = client.exec(
        `SELECT fingerprint, file_name, current_path,
                EXISTS (SELECT 1 FROM photo_analyses WHERE photo_analyses.fingerprint = photos.fingerprint AND photo_analyses.config_id = $configId) AS analysed,
                (SELECT resolved_output_language FROM photo_analyses WHERE photo_analyses.fingerprint = photos.fingerprint AND photo_analyses.config_id = $configId),
                (SELECT resolved_tag_language FROM photo_analyses WHERE photo_analyses.fingerprint = photos.fingerprint AND photo_analyses.config_id = $configId),
                EXISTS (SELECT 1 FROM photo_analysis_errors WHERE photo_analysis_errors.fingerprint = photos.fingerprint AND photo_analysis_errors.config_id = $configId) AS failed
         FROM photos
         WHERE missing_at IS NULL AND proxy_state = 'done' AND (${scope.where})
         ORDER BY current_path ASC`,
        { ...scope.params, $configId: configId },
      );
      const candidates: PhotoAnalysisCandidate[] = [];
      let alreadyAnalysed = 0;
      for (const row of rows[0]?.values ?? []) {
        const exists = numberValue(row[3]) === 1;
        const failed = numberValue(row[6]) === 1;
        const storedOutputLanguage = nullableStringValue(row[4]);
        const storedTagLanguage = nullableStringValue(row[5]);
        const resolution = parsedResolution?.data;
        const analysed = exists && !failed && (
          languageRule === undefined
          || resolution === undefined
          || storedOutputLanguage === null
          || storedTagLanguage === null
          || ((!languageRule.outputAuto || storedOutputLanguage === resolution.outputLanguage)
            && (!languageRule.tagAuto || storedTagLanguage === resolution.tagLanguage))
        );
        if (analysed && !force) {
          alreadyAnalysed += 1;
          continue;
        }
        candidates.push({
          fingerprint: stringValue(row[0]),
          fileName: stringValue(row[1]),
          currentPath: canonicalPath(stringValue(row[2])),
        });
      }
      return { candidates, alreadyAnalysed };
    });
  }

  async upsertAnalysisConfig(input: { configId: string; descriptorJson: string; label: string; now: string }): Promise<Result<void, AppError>> {
    return this.write((db) => {
      const existing = db.select().from(photoAnalysisConfigs).where(eq(photoAnalysisConfigs.configId, input.configId)).get();
      db.insert(photoAnalysisConfigs)
        .values({
          configId: input.configId,
          descriptorJson: input.descriptorJson,
          label: input.label,
          firstSeenAt: existing?.firstSeenAt ?? input.now,
          lastUsedAt: input.now,
        })
        .onConflictDoUpdate({
          target: photoAnalysisConfigs.configId,
          set: { descriptorJson: input.descriptorJson, label: input.label, lastUsedAt: input.now },
        })
        .run();
    });
  }

  async recordPhotoAnalysis(input: RecordPhotoAnalysisInput): Promise<Result<void, AppError>> {
    const parsedResolution = input.resolvedOutputLanguage === undefined && input.resolvedTagLanguage === undefined
      ? null
      : analysisLanguageResolutionSchema.safeParse({
          outputLanguage: input.resolvedOutputLanguage,
          tagLanguage: input.resolvedTagLanguage,
        });
    if (parsedResolution !== null && !parsedResolution.success) {
      return { ok: false, error: appError('validation', parsedResolution.error.message) };
    }
    return this.write((db, client) => {
      withSqliteTransaction(client, () => {
        db.insert(photoAnalyses)
          .values({
            fingerprint: input.fingerprint,
            configId: input.configId,
            description: input.description,
            scene: input.scene,
            quality: input.quality,
            language: input.language,
            analyzer: input.analyzer,
            model: input.model,
            batchSize: input.batchSize,
            createdAt: input.createdAt,
            usageJson: input.usageJson,
            resolvedOutputLanguage: parsedResolution?.data.outputLanguage ?? null,
            resolvedTagLanguage: parsedResolution?.data.tagLanguage ?? null,
          })
          .onConflictDoUpdate({
            target: [photoAnalyses.fingerprint, photoAnalyses.configId],
            set: {
              description: input.description,
              scene: input.scene,
              quality: input.quality,
              language: input.language,
              analyzer: input.analyzer,
              model: input.model,
              batchSize: input.batchSize,
              createdAt: input.createdAt,
              usageJson: input.usageJson,
              resolvedOutputLanguage: parsedResolution?.data.outputLanguage ?? null,
              resolvedTagLanguage: parsedResolution?.data.tagLanguage ?? null,
            },
          })
          .run();
        setPhotoVariantTags(db, input.fingerprint, input.configId, input.tags);
        db.delete(photoAnalysisErrors)
          .where(and(eq(photoAnalysisErrors.fingerprint, input.fingerprint), eq(photoAnalysisErrors.configId, input.configId)))
          .run();
        syncPhotoSearchDocument(db, client, input.fingerprint);
      });
    });
  }

  async recordPhotoAnalysisFailure(input: RecordPhotoAnalysisFailureInput): Promise<Result<void, AppError>> {
    return this.write((db) => {
      db.insert(photoAnalysisErrors)
        .values({
          fingerprint: input.fingerprint,
          configId: input.configId,
          errorCode: input.code,
          errorMessage: input.message,
          createdAt: input.createdAt,
        })
        .onConflictDoUpdate({
          target: [photoAnalysisErrors.fingerprint, photoAnalysisErrors.configId],
          set: {
            errorCode: input.code,
            errorMessage: input.message,
            createdAt: input.createdAt,
          },
        })
        .run();
    });
  }

  async searchPhotos(input: {
    match: string;
    rankingTerms: readonly string[];
    hidden?: 'exclude' | 'only' | 'include' | undefined;
    limit: number;
    offset: number;
  }): Promise<Result<PhotoSearchRow[], AppError>> {
    return this.read((_db, client) => {
      if (input.limit === 0) return [];
      const normalizedTerms = prepareRankingTerms(input.rankingTerms);
      const hiddenClause = photoHiddenWhereClause(input.hidden);
      const matchFrom = `FROM photo_search_documents_fts
          CROSS JOIN photo_search_documents sd ON sd.docid = photo_search_documents_fts.docid
          CROSS JOIN photos p ON p.fingerprint = sd.fingerprint`;
      const ranked = collectRankedFingerprints({
        client,
        sql: `SELECT
            p.fingerprint, p.file_name, COALESCE(sd.tags_text, ''), COALESCE(sd.place, ''), COALESCE(NULLIF(sd.description, ''), ''), sd.docid
          ${matchFrom}
          WHERE photo_search_documents_fts MATCH $match${hiddenClause}`,
        params: { $match: input.match },
        maxRows: input.offset + input.limit,
        rank: (row): RankedMatch => {
          const fileName = stringValue(row[1]);
          return {
            fingerprint: stringValue(row[0]),
            docid: numberValue(row[5]),
            fileName,
            score: photoSearchScore({
              fileName,
              tagsText: stringValue(row[2]),
              place: stringValue(row[3]),
              description: stringValue(row[4]),
            }, normalizedTerms),
          };
        },
        compare: comparePhotoRankedMatch,
      });
      const page = ranked.entries.slice(input.offset);
      if (page.length === 0) return [];
      const placeholders = page.map((_, index) => `$doc${String(index)}`);
      const pageParams = Object.fromEntries(page.map((entry, index) => [`$doc${String(index)}`, entry.docid]));
      const result = client.exec(
        `SELECT
            ${PHOTO_COLLECTION_COLUMNS_MATCHED}
          FROM photo_search_documents_fts
          CROSS JOIN photo_search_documents sd ON sd.docid = photo_search_documents_fts.docid
          CROSS JOIN photos p ON p.fingerprint = sd.fingerprint
          WHERE photo_search_documents_fts MATCH $match AND photo_search_documents_fts.docid IN (${placeholders.join(', ')})`,
        { $match: input.match, ...pageParams },
      );
      const byFingerprint = new Map((result[0]?.values ?? []).map((row) => {
        const mapped = photoSearchRowFromValues(row, input.rankingTerms).row;
        return [mapped.fingerprint, mapped];
      }));
      return page
        .map((entry) => byFingerprint.get(entry.fingerprint))
        .filter((row): row is PhotoSearchRow => row !== undefined);
    });
  }

  async collectionPage(input: {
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
    const anchor = input.after ?? null;
    return this.read((_db, client) => {
      const tagWhere = photoTagWhereClauses(input.tagTermSets);
      const dateWhere = photoDateWhereClauses(input.from, input.to);
      const folderWhere = photoFolderWhereClause(input.folderId);
      const fingerprintWhere = photoFingerprintWhereClause(input.fingerprints);
      const clauses = [
        ...tagWhere.clauses,
        ...dateWhere.clauses,
        ...folderWhere.clauses,
        ...fingerprintWhere.clauses,
        ...(input.excludeMissing ? ['p.missing_at IS NULL'] : []),
        ...photoHiddenClauses(input.hidden),
      ];
      const params = { ...tagWhere.params, ...dateWhere.params, ...folderWhere.params, ...fingerprintWhere.params };

      const analysedClause = 'EXISTS (SELECT 1 FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint)';

      if (input.match !== null) {
        // CROSS JOIN pins the full-text scan as the outer loop: with the hidden_at index
        // present the planner otherwise drives from photos and re-runs the FTS query per row.
        const matchFrom = `FROM photo_search_documents_fts
            CROSS JOIN photo_search_documents sd ON sd.docid = photo_search_documents_fts.docid
            CROSS JOIN photos p ON p.fingerprint = sd.fingerprint`;
        const matchWhere = `photo_search_documents_fts MATCH $match AND ${[analysedClause, ...clauses].join(' AND ')}`;
        const matchParams = { $match: input.match, ...params };
        const hydrateByDocids = (entries: readonly { docid: number; fingerprint: string }[]): PhotoSearchRow[] => {
          if (entries.length === 0) return [];
          const placeholders = entries.map((_, index) => `$doc${String(index)}`);
          const pageParams = Object.fromEntries(
            entries.map((entry, index) => [`$doc${String(index)}`, entry.docid]),
          );
          const hydrated = client.exec(
            `SELECT ${PHOTO_COLLECTION_COLUMNS_MATCHED}
              FROM photo_search_documents_fts
              CROSS JOIN photo_search_documents sd ON sd.docid = photo_search_documents_fts.docid
              CROSS JOIN photos p ON p.fingerprint = sd.fingerprint
              WHERE photo_search_documents_fts MATCH $match AND photo_search_documents_fts.docid IN (${placeholders.join(', ')})`,
            { $match: input.match, ...pageParams },
          );
          const byFingerprint = new Map((hydrated[0]?.values ?? []).map((row) => {
            const mapped = photoSearchRowFromValues(row, input.rankingTerms).row;
            return [mapped.fingerprint, mapped];
          }));
          return entries
            .map((entry) => byFingerprint.get(entry.fingerprint))
            .filter((row): row is PhotoSearchRow => row !== undefined);
        };

        if (input.sort === 'relevance') {
          if (input.limit === 0) {
            const total = this.cachedCount(
              client,
              `match:${matchWhere}:${JSON.stringify(matchParams)}`,
              () => numberValue(client.exec(`SELECT COUNT(*) ${matchFrom} WHERE ${matchWhere}`, matchParams)[0]?.values[0]?.[0]),
            );
            return { total, rows: [] };
          }
          const normalizedTerms = prepareRankingTerms(input.rankingTerms);
          const ranked = collectRankedFingerprints({
            client,
            sql: `SELECT
                p.fingerprint, p.file_name, COALESCE(sd.tags_text, ''), COALESCE(sd.place, ''), COALESCE(NULLIF(sd.description, ''), ''), sd.docid
              ${matchFrom}
              WHERE ${matchWhere}`,
            params: matchParams,
            maxRows: input.offset + input.limit,
            rank: (row): RankedMatch => {
              const fileName = stringValue(row[1]);
              return {
                fingerprint: stringValue(row[0]),
                docid: numberValue(row[5]),
                fileName,
                score: photoSearchScore({
                  fileName,
                  tagsText: stringValue(row[2]),
                  place: stringValue(row[3]),
                  description: stringValue(row[4]),
                }, normalizedTerms),
              };
            },
            compare: comparePhotoRankedMatch,
          });
          return { total: ranked.total, rows: hydrateByDocids(ranked.entries.slice(input.offset)) };
        }

        const total = this.cachedCount(
          client,
          `match:${matchWhere}:${JSON.stringify(matchParams)}`,
          () => numberValue(client.exec(`SELECT COUNT(*) ${matchFrom} WHERE ${matchWhere}`, matchParams)[0]?.values[0]?.[0]),
        );
        if (input.limit === 0) return { total, rows: [] };
        const matchKeyset = anchor === null ? { sql: '', params: {} } : photoCollectionAfterClause(input.sort, anchor);
        const ordered = client.exec(
          `SELECT sd.docid, p.fingerprint
            ${matchFrom}
            WHERE ${matchWhere}${matchKeyset.sql}
            ORDER BY ${photoCollectionOrderBySql(input.sort)}
            LIMIT $limit OFFSET $offset`,
          {
            ...matchParams,
            ...matchKeyset.params,
            $limit: input.limit,
            $offset: matchKeyset.sql === '' ? input.offset : 0,
          },
        );
        return {
          total,
          rows: hydrateByDocids((ordered[0]?.values ?? []).map((row) => ({
            docid: numberValue(row[0]),
            fingerprint: stringValue(row[1]),
          }))),
        };
      }

      const where = [analysedClause, ...clauses].join(' AND ');
      const total = this.cachedCount(
        client,
        `unmatched:${where}:${JSON.stringify(params)}`,
        () => numberValue(client.exec(`SELECT COUNT(*) FROM photos p WHERE ${where}`, params)[0]?.values[0]?.[0]),
      );
      if (input.limit === 0) return { total, rows: [] };
      const sort = input.sort === 'relevance' ? 'captured_desc' : input.sort;
      const keyset = anchor === null || input.sort === 'relevance'
        ? { sql: '', params: {} }
        : photoCollectionAfterClause(sort, anchor);
      const ordered = client.exec(
        `SELECT p.fingerprint
          FROM photos p
          WHERE ${where}${keyset.sql}
          ORDER BY ${photoCollectionOrderBySql(sort)}
          LIMIT $limit OFFSET $offset`,
        { ...params, ...keyset.params, $limit: input.limit, $offset: keyset.sql === '' ? input.offset : 0 },
      );
      const fingerprints = (ordered[0]?.values ?? []).map((row) => stringValue(row[0]));
      if (fingerprints.length === 0) return { total, rows: [] };
      const placeholders = fingerprints.map((_, index) => `$page${String(index)}`);
      const pageParams = Object.fromEntries(
        fingerprints.map((fingerprint, index) => [`$page${String(index)}`, fingerprint]),
      );
      const hydrated = client.exec(
        `SELECT ${PHOTO_COLLECTION_COLUMNS_UNMATCHED}
          FROM photos p
          LEFT JOIN photo_search_documents sd ON sd.fingerprint = p.fingerprint
          WHERE p.fingerprint IN (${placeholders.join(', ')})`,
        pageParams,
      );
      const byFingerprint = new Map((hydrated[0]?.values ?? []).map((row) => {
        const mapped = photoSearchRowFromValues(row, input.rankingTerms).row;
        return [mapped.fingerprint, mapped];
      }));
      const rows = fingerprints
        .map((fingerprint) => byFingerprint.get(fingerprint))
        .filter((row): row is PhotoSearchRow => row !== undefined);
      return { total, rows };
    });
  }

  async expandPhotoTagTerms(terms: readonly string[]): Promise<Result<TagTermExpansion[], AppError>> {
    const unique = [...new Set(terms)].filter((term) => term.length > 0);
    if (unique.length === 0) return ok([]);
    return this.read((_db, client) => {
      const lookupTerms = [...new Set(unique.flatMap((term) => {
        const normalized = normalizeTagName(term);
        const lowered = term.toLowerCase();
        return normalized.length > 0 ? [term, lowered, normalized] : [term, lowered];
      }))];
      const placeholders = lookupTerms.map((_, index) => `$t${String(index)}`);
      const params = Object.fromEntries(lookupTerms.map((term, index) => [`$t${String(index)}`, term]));
      const list = placeholders.join(', ');
      const result = client.exec(
        `SELECT t.name AS canonical, a.alias AS alias
          FROM photo_tags t
          LEFT JOIN photo_tag_aliases a ON a.tag_id = t.tag_id
          WHERE t.tag_id IN (
            SELECT tag_id FROM photo_tags WHERE name IN (${list})
            UNION
            SELECT tag_id FROM photo_tag_aliases WHERE alias IN (${list})
          )`,
        params,
      );
      const rows = result[0]?.values ?? [];
      const groups = new Map<string, Set<string>>();
      for (const row of rows) {
        const canonical = stringValue(row[0]);
        const alias = nullableStringValue(row[1]);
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
        const normalized = normalizeTagName(term);
        const group = members.get(term) ?? members.get(term.toLowerCase()) ?? (normalized.length > 0 ? members.get(normalized) : undefined);
        if (group === undefined) return [];
        const equivalents = [...group].filter((member) => member !== term).sort((left, right) => left.localeCompare(right));
        return equivalents.length === 0 ? [] : [{ term, equivalents }];
      });
    });
  }

  async listPhotoVariants(fingerprint: string): Promise<Result<PhotoVariantRecord[], AppError>> {
    return this.read((db) => {
      const rows = db.select().from(photoAnalyses).where(eq(photoAnalyses.fingerprint, fingerprint)).all();
      const photoRow = db.select().from(photos).where(eq(photos.fingerprint, fingerprint)).get();
      const selected = resolveSelectedPhotoAnalysis(db, fingerprint);
      return rows
        .map((row): PhotoVariantRecord => ({
          configId: row.configId,
          label: db.select().from(photoAnalysisConfigs).where(eq(photoAnalysisConfigs.configId, row.configId)).get()?.label ?? row.configId,
          description: row.description ?? '',
          scene: row.scene ?? '',
          quality: row.quality ?? '',
          language: row.language,
          analyzer: row.analyzer,
          model: row.model,
          batchSize: row.batchSize,
          createdAt: row.createdAt,
          tags: tagsForPhotoVariant(db, fingerprint, row.configId),
          selected: selected?.configId === row.configId,
          explicit: photoRow?.selectedConfigId === row.configId,
        }))
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId));
    });
  }

  async resolveSelectedConfigId(fingerprint: string): Promise<Result<string | null, AppError>> {
    return this.read((db) => resolveSelectedPhotoAnalysis(db, fingerprint)?.configId ?? null);
  }

  async setSelectedPhotoVariant(fingerprint: string, configId: string | null): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      if (configId !== null) {
        const variant = db.select().from(photoAnalyses)
          .where(and(eq(photoAnalyses.fingerprint, fingerprint), eq(photoAnalyses.configId, configId)))
          .get();
        if (variant === undefined) {
          throw new CatalogAppError(appError('variant_not_found', `Analysis variant not found: ${fingerprint}/${configId}`));
        }
      }
      withSqliteTransaction(client, () => {
        db.update(photos).set({ selectedConfigId: configId }).where(eq(photos.fingerprint, fingerprint)).run();
        syncPhotoSearchDocument(db, client, fingerprint);
      });
    });
  }

  async deletePhotoVariant(fingerprint: string, configId: string): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      withSqliteTransaction(client, () => {
        const photoRow = db.select().from(photos).where(eq(photos.fingerprint, fingerprint)).get();
        db.delete(photoFileTags)
          .where(and(eq(photoFileTags.fingerprint, fingerprint), eq(photoFileTags.configId, configId)))
          .run();
        db.delete(photoAnalyses)
          .where(and(eq(photoAnalyses.fingerprint, fingerprint), eq(photoAnalyses.configId, configId)))
          .run();
        db.delete(photoAnalysisErrors)
          .where(and(eq(photoAnalysisErrors.fingerprint, fingerprint), eq(photoAnalysisErrors.configId, configId)))
          .run();
        if (photoRow?.selectedConfigId === configId) {
          db.update(photos).set({ selectedConfigId: null }).where(eq(photos.fingerprint, fingerprint)).run();
        }
        syncPhotoSearchDocument(db, client, fingerprint);
      });
    });
  }

  async setPhotoFolderDefaultVariant(folderId: string, configId: string | null): Promise<Result<void, AppError>> {
    return this.write((db, client) => {
      withSqliteTransaction(client, () => {
        db.update(photoFolders).set({ defaultConfigId: configId }).where(eq(photoFolders.folderId, folderId)).run();
        const ownedNonExplicit = db.select().from(photos)
          .where(and(eq(photos.folderId, folderId), isNull(photos.selectedConfigId)))
          .all();
        for (const row of ownedNonExplicit) syncPhotoSearchDocument(db, client, row.fingerprint);
      });
    });
  }

  async setPhotosHidden(fingerprints: readonly string[], hiddenAt: number | null): Promise<Result<{ changed: number; unchanged: number }, AppError>> {
    if (fingerprints.length === 0) return ok({ changed: 0, unchanged: 0 });
    return this.write((_db, client) => {
      const unique = [...new Set(fingerprints)];
      let changed = 0;
      let unchanged = 0;
      withSqliteTransaction(client, () => {
        for (const fingerprint of unique) {
          const current = client.exec('SELECT hidden_at FROM photos WHERE fingerprint = ?', [fingerprint])[0]?.values[0]?.[0];
          if (current === undefined) {
            unchanged += 1;
            continue;
          }
          const currentValue = typeof current === 'number' ? current : null;
          if ((hiddenAt === null && currentValue === null) || (hiddenAt !== null && currentValue !== null)) {
            unchanged += 1;
            continue;
          }
          client.run('UPDATE photos SET hidden_at = ? WHERE fingerprint = ?', [hiddenAt, fingerprint]);
          changed += 1;
        }
      });
      return { changed, unchanged };
    });
  }

  async countHidden(): Promise<Result<number, AppError>> {
    return this.read((_db, client) => {
      const row = client.exec('SELECT COUNT(*) FROM photos WHERE hidden_at IS NOT NULL')[0]?.values[0]?.[0];
      return numberValue(row);
    });
  }

  async listHiddenFingerprints(): Promise<Result<string[], AppError>> {
    return this.read((_db, client) => {
      const rows = client.exec('SELECT fingerprint FROM photos WHERE hidden_at IS NOT NULL ORDER BY fingerprint')[0]?.values ?? [];
      return rows.map((row) => stringValue(row[0]));
    });
  }

  async listFolders(): Promise<Result<PhotoFolderRecord[], AppError>> {
    return this.read((db) => db.select().from(photoFolders).all().map(rowToFolder));
  }

  async rootRelocationStats(fromRoot: string, toRoot: string): Promise<Result<PhotosRootRelocationStats, AppError>> {
    return this.read((_db, client) => {
      const plan = photoPathRelocationPlan(client, fromRoot, toRoot);
      return {
        photos: plan.photos.length,
        paths: plan.paths.length,
        runs: photoRunRelocations(client, fromRoot, toRoot).length,
        pathCollisions: plan.pathCollisions,
      };
    });
  }

  async relocateRoot(input: RootRelocationInput): Promise<Result<PhotosRootRelocationResult, AppError>> {
    return this.write((_db, client) => {
      let result: PhotosRootRelocationResult = { folders: 0, photos: 0, paths: 0, runs: 0 };
      withSqliteTransaction(client, () => {
        const plan = photoPathRelocationPlan(client, input.fromRoot, input.toRoot);
        for (const folder of input.folders) {
          client.run(
            'UPDATE photo_folders SET folder_id = ?, current_path = ?, display_name = ? WHERE folder_id = ?',
            [folder.toFolderId, canonicalPath(folder.toPath), folder.displayName, folder.fromFolderId],
          );
          if (folder.toFolderId === folder.fromFolderId) continue;
          client.run('UPDATE photos SET folder_id = ? WHERE folder_id = ?', [folder.toFolderId, folder.fromFolderId]);
          client.run('UPDATE photo_paths SET folder_id = ? WHERE folder_id = ?', [folder.toFolderId, folder.fromFolderId]);
        }
        for (const photo of plan.photos) {
          client.run('UPDATE photos SET current_path = ? WHERE fingerprint = ?', [photo.toPath, photo.fingerprint]);
        }
        for (const sighting of plan.paths) {
          client.run(
            'UPDATE photo_paths SET current_path = ? WHERE fingerprint = ? AND current_path = ?',
            [sighting.toPath, sighting.fingerprint, sighting.fromPath],
          );
        }
        const runs = photoRunRelocations(client, input.fromRoot, input.toRoot);
        for (const run of runs) client.run('UPDATE photo_runs SET root = ? WHERE run_id = ?', [run.root, run.runId]);
        result = { folders: input.folders.length, photos: plan.photos.length, paths: plan.paths.length, runs: runs.length };
      });
      return result;
    });
  }

  private async read<T>(operation: (db: PhotosDrizzle, client: SqliteClient) => T): Promise<Result<T, AppError>> {
    try {
      const state = this.ensureOpen(this.lockMode === 'none' || this.lock.holdsWriteLock);
      return ok(operation(state.db, state.client));
    } catch (cause) {
      return failure(cause);
    }
  }

  private async write<T>(operation: (db: PhotosDrizzle, client: SqliteClient) => T): Promise<Result<T, AppError>> {
    try {
      this.lock.takeWriteLock();
      const { db, client } = this.ensureOpen(true);
      const nested = client.isTransaction;
      const value = withSqliteTransaction(client, () => operation(db, client));
      this.writeEpoch += 1;
      if (!nested) {
        this.dirtyCount += 1;
        if (this.batchDepth === 0 && this.shouldAutoFlush()) this.flushCheckpoint({ releaseLock: false });
        else this.scheduleAutoFlush();
      }
      return ok(value);
    } catch (cause) {
      return failure(cause);
    }
  }

  private persist(force = false): boolean {
    clearAutoFlushTimer(this.autoFlushState);
    if (this.state?.kind !== 'writable' || (!force && this.dirtyCount === 0)) return true;
    const { client } = this.state;
    if (this.batchDepth > 0 || client.isTransaction) return false;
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
    const error = photosError(cause);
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
    if (this.batchDepth > 0 || this.dirtyCount === 0) return;
    const due = this.retryCheckpointAtMs ?? this.lastPersistedAtMs + AUTO_FLUSH_INTERVAL_MS;
    scheduleAutoFlush(
      this.autoFlushState,
      Math.max(0, due - this.nowMs()),
      () => {
        void this.flush().then((result) => {
          if (!result.ok) console.error(`Photos store auto-flush failed: ${result.error.code}`, result.error.message);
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
    this.collectionFolderFacetsCache = null;
    try {
      closeHomeDatabase(state);
    } finally {
      this.dirtyCount = 0;
      this.retryCheckpointAtMs = null;
      clearAutoFlush(this.autoFlushState);
      this.lock.releaseIfIdle();
    }
  }

  private ensureOpen(canPersist: boolean): PhotosConnection {
    const connection = ensureHomeDatabase(this.state, {
      filePath: this.filePath,
      canPersist,
      connect: connectPhotos,
      needsMigration: photosNeedReadOnlyMigration,
      migrate: migrateIfNeeded,
    });
    if (connection !== this.state) {
      this.state = connection;
      this.connectionEpoch += 1;
      this.countCache.clear();
      this.countCacheRevision = '';
      registerAutoFlushExit(this.autoFlushState, this.flushOnExit);
    }
    return connection;
  }
}

const connectPhotos = (client: SqliteClient): PhotosDrizzle => drizzleSqlite(client, { schema: photosSchema });

const PHOTO_COLLECTION_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_photos_collection_hidden_captured_desc ON photos(hidden_at, (captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC)',
  'CREATE INDEX IF NOT EXISTS idx_photos_collection_visible_captured_desc ON photos((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_photos_collection_visible_captured_asc ON photos((captured_at IS NULL), captured_at ASC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_photos_collection_visible_name_asc ON photos(file_name ASC, fingerprint ASC) WHERE hidden_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_photos_collection_only_hidden_captured_desc ON photos((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC) WHERE hidden_at IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_photos_collection_all_captured_desc ON photos((captured_at IS NULL), captured_at DESC, file_name ASC, fingerprint ASC)',
  'CREATE INDEX IF NOT EXISTS idx_photo_file_tags_tag_fp ON photo_file_tags(tag_id, fingerprint, config_id)',
  'CREATE INDEX IF NOT EXISTS idx_photos_gps_visible ON photos(folder_id) WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND hidden_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_photos_hidden_fingerprint ON photos(fingerprint) WHERE hidden_at IS NOT NULL',
] as const;

const missingPhotoCollectionIndexes = (client: SqliteClient): string[] => {
  const existing = new Set((client.exec("SELECT name FROM sqlite_master WHERE type = 'index'")[0]?.values ?? [])
    .map((row) => stringValue(row[0])));
  return PHOTO_COLLECTION_INDEXES.filter((statement) => !existing.has(statement.split(' ')[5] ?? ''));
};

const photosNeedReadOnlyMigration = (client: SqliteClient, version = readSchemaVersion(client)): boolean =>
  version < PHOTOS_SCHEMA_VERSION || missingPhotoSearchDocuments(client, true).length > 0;

const photosNeedMigration = (client: SqliteClient, version = readSchemaVersion(client)): boolean =>
  photosNeedReadOnlyMigration(client, version) || missingPhotoCollectionIndexes(client).length > 0;

const migrateIfNeeded = (client: SqliteClient): void => {
  const version = readSchemaVersion(client);
  if (!photosNeedMigration(client, version)) return;
  withSqliteTransaction(client, () => migrate(client, version));
};

const migrate = (client: SqliteClient, currentVersion: number): void => {
  client.run('CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER PRIMARY KEY)');
  const db = connectPhotos(client);
  if (currentVersion < 1) {
    for (const statement of createPhotosSchemaSqlV1) {
      if (statement.startsWith('CREATE TABLE schema_meta')) continue;
      client.run(statement);
    }
  }
  if (currentVersion < 2) {
    for (const statement of createPhotosSchemaSqlV2) client.run(statement);
  }
  if (currentVersion < 3) {
    for (const statement of createPhotosSchemaSqlV3) runPhotosMigrationStatement(client, statement);
  }
  if (currentVersion < 4) {
    for (const statement of createPhotosSchemaSqlV4) client.run(statement);
  }
  if (currentVersion < 5) {
    normalizeStoredTagNames(client, { tags: 'photo_tags', fileTags: 'photo_file_tags', tagAliases: 'photo_tag_aliases' });
    rebuildPhotoSearchIndex(db, client);
  }
  if (currentVersion < 6) client.run('DELETE FROM photo_face_index_state');
  if (currentVersion < 7) {
    for (const statement of createPhotosSchemaSqlV7) runPhotosMigrationStatement(client, statement);
  }
  if (currentVersion < 8) {
    for (const statement of createPhotosSchemaSqlV8) client.run(statement);
  }
  if (currentVersion < PHOTOS_SCHEMA_VERSION) {
    client.run('DELETE FROM schema_meta');
    db.insert(photosSchemaMeta).values({ version: PHOTOS_SCHEMA_VERSION }).run();
  }
  for (const statement of missingPhotoCollectionIndexes(client)) client.run(statement);
  for (const fingerprint of missingPhotoSearchDocuments(client)) syncPhotoSearchDocument(db, client, fingerprint);
};

const runPhotosMigrationStatement = (client: SqliteClient, statement: string): void => {
  try {
    client.run(statement);
  } catch (cause) {
    if (cause instanceof Error && cause.message.includes('duplicate column name')) return;
    throw cause;
  }
};

const readSchemaVersion = (client: SqliteClient): number => {
  if (client.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'").length === 0) return 0;
  const version = client.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1')[0]?.values[0]?.[0];
  const currentVersion = typeof version === 'number' ? version : 0;
  if (currentVersion > PHOTOS_SCHEMA_VERSION) {
    throw new CatalogAppError(appError(
      'snapshot_incompatible',
      `Photos schema version ${String(currentVersion)} is newer than the supported version ${String(PHOTOS_SCHEMA_VERSION)}`,
    ));
  }
  return currentVersion;
};

interface PhotoPathRelocation {
  fingerprint: string;
  fromPath: string;
  toPath: string;
}

const relocatedPhotoPaths = (rows: readonly SqliteValue[][], fromRoot: string, toRoot: string): PhotoPathRelocation[] =>
  rows.flatMap((row) => {
    const fromPath = stringValue(row[1]);
    const toPath = rebasePath(fromPath, fromRoot, toRoot);
    return toPath === null ? [] : [{ fingerprint: stringValue(row[0]), fromPath, toPath }];
  });

const sightingKey = (fingerprint: string, currentPath: string): string => `${fingerprint}\u0000${currentPath}`;

const photoPathRelocationPlan = (client: SqliteClient, fromRoot: string, toRoot: string): {
  photos: PhotoPathRelocation[];
  paths: PhotoPathRelocation[];
  pathCollisions: string[];
} => {
  const photoRows = client.exec('SELECT fingerprint, current_path FROM photos')[0]?.values ?? [];
  const pathRows = client.exec('SELECT fingerprint, current_path FROM photo_paths')[0]?.values ?? [];
  const paths = relocatedPhotoPaths(pathRows, fromRoot, toRoot);
  const moving = new Set(paths.map((sighting) => sightingKey(sighting.fingerprint, sighting.fromPath)));
  const taken = new Set(pathRows.flatMap((row) => {
    const fingerprint = stringValue(row[0]);
    const currentPath = stringValue(row[1]);
    return moving.has(sightingKey(fingerprint, currentPath)) ? [] : [sightingKey(fingerprint, canonicalPath(currentPath))];
  }));
  const pathCollisions: string[] = [];
  for (const sighting of paths) {
    const target = sightingKey(sighting.fingerprint, sighting.toPath);
    if (taken.has(target)) pathCollisions.push(sighting.fromPath);
    taken.add(target);
  }
  return {
    photos: relocatedPhotoPaths(photoRows, fromRoot, toRoot),
    paths,
    pathCollisions: pathCollisions.sort(compareUtf8Bytes),
  };
};

const photoRunRelocations = (client: SqliteClient, fromRoot: string, toRoot: string): { runId: string; root: string }[] =>
  (client.exec('SELECT run_id, root FROM photo_runs')[0]?.values ?? []).flatMap((row) => {
    const root = rebasePath(stringValue(row[1]), fromRoot, toRoot);
    return root === null ? [] : [{ runId: stringValue(row[0]), root }];
  });

const photosError = (cause: unknown): AppError => {
  if (cause instanceof CatalogAppError) return cause.appError;
  const message = cause instanceof Error ? cause.message : 'Photos store operation failed';
  return appError('internal', message, cause);
};

const failure = <T>(cause: unknown): Result<T, AppError> => ({ ok: false, error: photosError(cause) });

const isUnderRoot = (candidate: string, root: string): boolean =>
  candidate === root || candidate.startsWith(`${root}/`);

interface RootScope {
  where: string;
  params: Record<string, SqliteValue>;
}

const scopeForRoot = (root: string | null): RootScope => {
  if (root === null) return { where: '1=1', params: {} };
  const canonicalRoot = canonicalPath(root);
  return {
    where: `(photos.current_path >= $scopeLower AND photos.current_path < $scopeUpper)
      OR EXISTS (SELECT 1 FROM photo_paths sp WHERE sp.fingerprint = photos.fingerprint
        AND sp.current_path >= $scopeLower AND sp.current_path < $scopeUpper)`,
    params: { $scopeLower: `${canonicalRoot}/`, $scopeUpper: `${canonicalRoot}0` },
  };
};

const countScopeForRoot = (root: string | null): RootScope => {
  const scope = scopeForRoot(root);
  if (root === null) return scope;
  return {
    where: `photos.fingerprint IN (
      SELECT fingerprint FROM photos WHERE current_path >= $scopeLower AND current_path < $scopeUpper
      UNION
      SELECT fingerprint FROM photo_paths WHERE current_path >= $scopeLower AND current_path < $scopeUpper)`,
    params: scope.params,
  };
};

const stringValue = (value: SqliteValue | undefined): string => (typeof value === 'string' ? value : '');

const nullableStringValue = (value: SqliteValue | undefined): string | null =>
  typeof value === 'string' ? value : null;

const nullableNumberValue = (value: SqliteValue | undefined): number | null =>
  typeof value === 'number' ? value : null;

const numberValue = (value: SqliteValue | undefined): number => (typeof value === 'number' ? value : 0);

const rowToFolder = (row: typeof photoFolders.$inferSelect): PhotoFolderRecord => ({
  folderId: row.folderId,
  currentPath: canonicalPath(row.currentPath),
  displayName: row.displayName,
  firstSeenAt: row.firstSeenAt,
  lastSeenAt: row.lastSeenAt,
  defaultConfigId: row.defaultConfigId,
});

const folderToRow = (folder: PhotoFolderRecord): typeof photoFolders.$inferInsert => ({
  folderId: folder.folderId,
  currentPath: canonicalPath(folder.currentPath),
  displayName: folder.displayName,
  firstSeenAt: folder.firstSeenAt,
  lastSeenAt: folder.lastSeenAt,
  defaultConfigId: folder.defaultConfigId,
});

const parseExtension = (value: string): PhotoExtension => photoExtensionSchema.parse(value);

const parseCapturedAtSource = (value: string | null): CapturedAtSource | null => {
  if (value === 'exif_offset' || value === 'exif_gps_time' || value === 'exif_local_assumed' || value === 'file_mtime') return value;
  return null;
};

const parseProxyState = (value: string): PhotoRecord['proxyState'] => {
  if (value === 'pending' || value === 'done' || value === 'failed' || value === 'not_needed') return value;
  return 'pending';
};

const parseThumbState = (value: string): PhotoRecord['thumbState'] => (value === 'done' || value === 'failed' ? value : 'pending');

const PHOTO_LIST_ITEM_COLUMNS = `fingerprint, file_name, current_path, ext, captured_at, captured_at_source, width, height,
                proxy_state, thumb_state, missing_at, exif_read_at,
                (SELECT COUNT(*) FROM photo_paths WHERE fingerprint = photos.fingerprint) AS sightings,
                EXISTS (SELECT 1 FROM photo_analyses pa WHERE pa.fingerprint = photos.fingerprint) AS analysed,
                (SELECT error_code FROM photo_analysis_errors pae WHERE pae.fingerprint = photos.fingerprint ORDER BY created_at DESC, config_id ASC LIMIT 1),
                (SELECT error_message FROM photo_analysis_errors pae WHERE pae.fingerprint = photos.fingerprint ORDER BY created_at DESC, config_id ASC LIMIT 1),
                (SELECT created_at FROM photo_analysis_errors pae WHERE pae.fingerprint = photos.fingerprint ORDER BY created_at DESC, config_id ASC LIMIT 1)`;

const appErrorCodeSchema = z.enum(ERROR_CODES);

const photoAnalysisErrorFromValues = (
  code: SqliteValue | undefined,
  message: SqliteValue | undefined,
  createdAt: SqliteValue | undefined,
): PhotoAnalysisError | null => {
  if (code === null || code === undefined) return null;
  return {
    code: appErrorCodeSchema.parse(code),
    message: z.string().parse(message),
    createdAt: z.string().parse(createdAt),
  };
};

const rowToPhotoListItem = (row: readonly SqliteValue[]): PhotoListItem => ({
  fingerprint: stringValue(row[0]),
  fileName: stringValue(row[1]),
  currentPath: canonicalPath(stringValue(row[2])),
  ext: parseExtension(stringValue(row[3])),
  capturedAt: nullableStringValue(row[4]),
  capturedAtSource: parseCapturedAtSource(nullableStringValue(row[5])),
  width: nullableNumberValue(row[6]),
  height: nullableNumberValue(row[7]),
  proxyState: parseProxyState(stringValue(row[8])),
  thumbState: parseThumbState(stringValue(row[9])),
  missingAt: nullableNumberValue(row[10]),
  exifReadAt: nullableStringValue(row[11]),
  sightings: numberValue(row[12]),
  analysed: numberValue(row[13]) === 1,
  analysisError: photoAnalysisErrorFromValues(row[14], row[15], row[16]),
});

const parsePhotoGpsSource = (value: string | null): GpsSource | null =>
  value === 'camera' || value === 'timeline' || value === 'manual' ? value : null;

const parsePhotoIntervalKind = (value: string | null): TimelineIntervalKind | null =>
  value === 'visit' || value === 'activity' || value === 'path' ? value : null;

const roundTo6Photo = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

const photoPlacesEqual = (left: CatalogPlace | null, right: CatalogPlace | null): boolean => {
  if (left === null || right === null) return left === right;
  return left.name === right.name && left.region === right.region && left.country === right.country
    && left.countryCode === right.countryCode && left.dataset === right.dataset
    && Math.abs(left.distanceM - right.distanceM) < 0.5;
};

const photoRowToPlace = (row: {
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

const photoGeoBackfillCandidateFromValues = (row: SqliteValue[]): PhotoGeoBackfillCandidate => ({
  fingerprint: stringValue(row[0]),
  fileName: stringValue(row[1]),
  currentPath: canonicalPath(stringValue(row[2])),
  capturedAt: nullableStringValue(row[3]),
  capturedAtSource: parseCapturedAtSource(nullableStringValue(row[4])),
  gpsLat: nullableNumberValue(row[5]),
  gpsLon: nullableNumberValue(row[6]),
  gpsSource: parsePhotoGpsSource(nullableStringValue(row[7])),
  placeName: nullableStringValue(row[8]),
});

const photoLocationRowFromValues = (row: SqliteValue[]): PhotoLocationRow | null => {
  const lat = nullableNumberValue(row[2]);
  const lon = nullableNumberValue(row[3]);
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const placeName = nullableStringValue(row[13]);
  return {
    fingerprint: stringValue(row[0]),
    fileName: stringValue(row[1]),
    lat,
    lon,
    missing: nullableNumberValue(row[4]) !== null,
    capturedAt: nullableStringValue(row[5]),
    thumbState: parseThumbState(stringValue(row[6])),
    folder: {
      folderId: stringValue(row[7]),
      currentPath: canonicalPath(stringValue(row[8])),
      displayName: stringValue(row[9]),
    },
    source: parsePhotoGpsSource(nullableStringValue(row[10])),
    accuracyM: nullableNumberValue(row[11]),
    intervalKind: parsePhotoIntervalKind(nullableStringValue(row[12])),
    place: placeName === null ? null : {
      name: placeName,
      region: nullableStringValue(row[14]),
      country: nullableStringValue(row[15]),
      countryCode: nullableStringValue(row[16]),
      distanceM: nullableNumberValue(row[17]) ?? 0,
      dataset: nullableStringValue(row[18]) ?? '',
    },
  };
};

const rowToPhoto = (row: typeof photos.$inferSelect): PhotoRecord => ({
  fingerprint: row.fingerprint,
  folderId: row.folderId,
  fileName: row.fileName,
  currentPath: canonicalPath(row.currentPath),
  ext: parseExtension(row.ext),
  size: row.size,
  width: row.width,
  height: row.height,
  orientation: row.orientation,
  cameraMake: row.cameraMake,
  cameraModel: row.cameraModel,
  lens: row.lens,
  iso: row.iso,
  fNumber: row.fNumber,
  exposureTime: row.exposureTime,
  exifRating: row.exifRating,
  capturedAt: row.capturedAt,
  capturedAtSource: parseCapturedAtSource(row.capturedAtSource),
  gpsLat: row.gpsLat,
  gpsLon: row.gpsLon,
  gpsSource: row.gpsSource,
  gpsAccuracyM: row.gpsAccuracyM,
  gpsIntervalKind: row.gpsIntervalKind,
  gpsResolvedAt: row.gpsResolvedAt,
  placeName: row.placeName,
  placeRegion: row.placeRegion,
  placeCountry: row.placeCountry,
  placeCountryCode: row.placeCountryCode,
  placeDistanceM: row.placeDistanceM,
  placeDataset: row.placeDataset,
  discoveredAt: row.discoveredAt,
  exifReadAt: row.exifReadAt,
  proxyState: parseProxyState(row.proxyState),
  proxyWidth: row.proxyWidth,
  proxyHeight: row.proxyHeight,
  thumbState: parseThumbState(row.thumbState),
  missingAt: row.missingAt,
  hiddenAt: row.hiddenAt,
  selectedConfigId: row.selectedConfigId,
});

const photoToRow = (photo: PhotoRecord): typeof photos.$inferInsert => ({
  fingerprint: photo.fingerprint,
  folderId: photo.folderId,
  fileName: photo.fileName,
  currentPath: canonicalPath(photo.currentPath),
  ext: photo.ext,
  size: photo.size,
  width: photo.width,
  height: photo.height,
  orientation: photo.orientation,
  cameraMake: photo.cameraMake,
  cameraModel: photo.cameraModel,
  lens: photo.lens,
  iso: photo.iso,
  fNumber: photo.fNumber,
  exposureTime: photo.exposureTime,
  exifRating: photo.exifRating,
  capturedAt: photo.capturedAt,
  capturedAtSource: photo.capturedAtSource,
  gpsLat: photo.gpsLat,
  gpsLon: photo.gpsLon,
  gpsSource: photo.gpsSource,
  gpsAccuracyM: photo.gpsAccuracyM,
  gpsIntervalKind: photo.gpsIntervalKind,
  gpsResolvedAt: photo.gpsResolvedAt,
  placeName: photo.placeName,
  placeRegion: photo.placeRegion,
  placeCountry: photo.placeCountry,
  placeCountryCode: photo.placeCountryCode,
  placeDistanceM: photo.placeDistanceM,
  placeDataset: photo.placeDataset,
  discoveredAt: photo.discoveredAt,
  exifReadAt: photo.exifReadAt,
  proxyState: photo.proxyState,
  proxyWidth: photo.proxyWidth,
  proxyHeight: photo.proxyHeight,
  thumbState: photo.thumbState,
  missingAt: photo.missingAt,
  hiddenAt: photo.hiddenAt ?? null,
  selectedConfigId: photo.selectedConfigId,
});

const photoToConflictUpdateRow = (photo: PhotoRecord): Omit<typeof photos.$inferInsert, 'hiddenAt'> => ({
  fingerprint: photo.fingerprint,
  folderId: photo.folderId,
  fileName: photo.fileName,
  currentPath: canonicalPath(photo.currentPath),
  ext: photo.ext,
  size: photo.size,
  width: photo.width,
  height: photo.height,
  orientation: photo.orientation,
  cameraMake: photo.cameraMake,
  cameraModel: photo.cameraModel,
  lens: photo.lens,
  iso: photo.iso,
  fNumber: photo.fNumber,
  exposureTime: photo.exposureTime,
  exifRating: photo.exifRating,
  capturedAt: photo.capturedAt,
  capturedAtSource: photo.capturedAtSource,
  gpsLat: photo.gpsLat,
  gpsLon: photo.gpsLon,
  gpsSource: photo.gpsSource,
  gpsAccuracyM: photo.gpsAccuracyM,
  gpsIntervalKind: photo.gpsIntervalKind,
  gpsResolvedAt: photo.gpsResolvedAt,
  placeName: photo.placeName,
  placeRegion: photo.placeRegion,
  placeCountry: photo.placeCountry,
  placeCountryCode: photo.placeCountryCode,
  placeDistanceM: photo.placeDistanceM,
  placeDataset: photo.placeDataset,
  discoveredAt: photo.discoveredAt,
  exifReadAt: photo.exifReadAt,
  proxyState: photo.proxyState,
  proxyWidth: photo.proxyWidth,
  proxyHeight: photo.proxyHeight,
  thumbState: photo.thumbState,
  missingAt: photo.missingAt,
  selectedConfigId: photo.selectedConfigId,
});

const rowToSighting = (row: typeof photoPaths.$inferSelect): PhotoSightingRecord => ({
  fingerprint: row.fingerprint,
  currentPath: canonicalPath(row.currentPath),
  folderId: row.folderId,
  size: row.size,
  mtimeMs: row.mtimeMs,
  lastSeenAt: row.lastSeenAt,
});

const sightingToRow = (sighting: PhotoSightingRecord): typeof photoPaths.$inferInsert => ({
  fingerprint: sighting.fingerprint,
  currentPath: canonicalPath(sighting.currentPath),
  folderId: sighting.folderId,
  size: sighting.size,
  mtimeMs: sighting.mtimeMs,
  lastSeenAt: sighting.lastSeenAt,
});

const resolveSelectedPhotoAnalysis = (
  db: PhotosDrizzle,
  fingerprint: string,
): (typeof photoAnalyses.$inferSelect) | undefined => {
  const photoRow = db.select().from(photos).where(eq(photos.fingerprint, fingerprint)).get();
  if (photoRow === undefined) return undefined;
  const folderRow = db.select().from(photoFolders).where(eq(photoFolders.folderId, photoRow.folderId)).get();
  const rows = db.select().from(photoAnalyses).where(eq(photoAnalyses.fingerprint, fingerprint)).all();
  const explicit = rows.find((row) => row.configId === photoRow.selectedConfigId);
  if (explicit !== undefined) return explicit;
  const folderDefault = rows.find((row) => row.configId === folderRow?.defaultConfigId);
  if (folderDefault !== undefined) return folderDefault;
  return [...rows].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId))[0];
};

const resolveLatestPhotoAnalysisError = (
  db: PhotosDrizzle,
  fingerprint: string,
): PhotoAnalysisError | null => {
  const row = db.select().from(photoAnalysisErrors).where(eq(photoAnalysisErrors.fingerprint, fingerprint)).all()
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || left.configId.localeCompare(right.configId))[0];
  if (row === undefined) return null;
  return {
    code: appErrorCodeSchema.parse(row.errorCode),
    message: row.errorMessage,
    createdAt: row.createdAt,
  };
};

const tagsForPhotoVariant = (db: PhotosDrizzle, fingerprint: string, configIdValue: string): string[] => {
  const rows = db.select().from(photoFileTags)
    .where(and(eq(photoFileTags.fingerprint, fingerprint), eq(photoFileTags.configId, configIdValue)))
    .all();
  const names: string[] = [];
  for (const row of rows) {
    const tag = db.select().from(photoTags).where(eq(photoTags.tagId, row.tagId)).get();
    if (tag !== undefined) names.push(tag.name);
  }
  return names.sort((left, right) => left.localeCompare(right));
};

const resolveCanonicalPhotoTag = (db: PhotosDrizzle, name: string): typeof photoTags.$inferSelect => {
  const alias = db.select().from(photoTagAliases).where(eq(photoTagAliases.alias, name)).get();
  if (alias !== undefined) {
    const canonical = db.select().from(photoTags).where(eq(photoTags.tagId, alias.tagId)).get();
    if (canonical !== undefined) return canonical;
  }
  db.insert(photoTags).values({ name }).onConflictDoNothing().run();
  const row = db.select().from(photoTags).where(eq(photoTags.name, name)).get();
  if (row === undefined) throw new Error(`Could not create photo tag: ${name}`);
  return row;
};

const setPhotoVariantTags = (
  db: PhotosDrizzle,
  fingerprint: string,
  configIdValue: string,
  values: readonly string[],
): void => {
  db.delete(photoFileTags)
    .where(and(eq(photoFileTags.fingerprint, fingerprint), eq(photoFileTags.configId, configIdValue)))
    .run();
  for (const name of normalizeTagList(values)) {
    const tag = resolveCanonicalPhotoTag(db, name);
    db.insert(photoFileTags)
      .values({ fingerprint, configId: configIdValue, tagId: tag.tagId })
      .onConflictDoNothing()
      .run();
  }
};

const photoSearchDocumentId = (client: SqliteClient, fingerprint: string): number | null => {
  const result = client.exec('SELECT docid FROM photo_search_documents WHERE fingerprint = ?', [fingerprint]);
  const value = result[0]?.values[0]?.[0];
  return typeof value === 'number' ? value : null;
};

const deletePhotoSearchDocument = (client: SqliteClient, fingerprint: string): void => {
  const docid = photoSearchDocumentId(client, fingerprint);
  if (docid === null) return;
  client.run('DELETE FROM photo_search_documents_fts WHERE docid = $docid', { $docid: docid });
  client.run('DELETE FROM photo_search_documents WHERE docid = $docid', { $docid: docid });
};

const syncPhotoSearchDocument = (db: PhotosDrizzle, client: SqliteClient, fingerprint: string): void => {
  const photoRow = db.select().from(photos).where(eq(photos.fingerprint, fingerprint)).get();
  if (photoRow === undefined) {
    deletePhotoSearchDocument(client, fingerprint);
    return;
  }
  const selected = resolveSelectedPhotoAnalysis(db, fingerprint);
  const document = {
    fingerprint,
    fileName: photoRow.fileName,
    description: selected?.description ?? '',
    tagsText: selected === undefined ? '' : tagsForPhotoVariant(db, fingerprint, selected.configId).join('\n'),
    place: [photoRow.placeName, photoRow.placeRegion, photoRow.placeCountry]
      .filter((value): value is string => value !== null)
      .join('\n'),
  };
  const existingDocid = photoSearchDocumentId(client, fingerprint);
  if (existingDocid !== null) {
    client.run('DELETE FROM photo_search_documents_fts WHERE docid = $docid', { $docid: existingDocid });
  }
  client.run(
    `INSERT INTO photo_search_documents (fingerprint, file_name, description, tags_text, place)
      VALUES ($fingerprint, $fileName, $description, $tagsText, $place)
      ON CONFLICT(fingerprint) DO UPDATE SET
        file_name = excluded.file_name,
        description = excluded.description,
        tags_text = excluded.tags_text,
        place = excluded.place`,
    {
      $fingerprint: document.fingerprint,
      $fileName: document.fileName,
      $description: document.description,
      $tagsText: document.tagsText,
      $place: document.place,
    },
  );
  const docid = photoSearchDocumentId(client, fingerprint);
  if (docid === null) throw new Error(`Could not create photo search document: ${fingerprint}`);
  client.run(
    `INSERT INTO photo_search_documents_fts (docid, file_name, description, tags_text, place)
      VALUES ($docid, $fileName, $description, $tagsText, $place)`,
    {
      $docid: docid,
      $fileName: document.fileName,
      $description: document.description,
      $tagsText: document.tagsText,
      $place: document.place,
    },
  );
};

const missingPhotoSearchDocuments = (client: SqliteClient, probe = false): string[] =>
  (client.exec(`SELECT fingerprint FROM photos WHERE fingerprint NOT IN (SELECT fingerprint FROM photo_search_documents)${probe ? ' LIMIT 1' : ''}`)[0]?.values ?? [])
    .map((row) => stringValue(row[0]));

const rebuildPhotoSearchIndex = (db: PhotosDrizzle, client: SqliteClient): void => {
  client.run('DELETE FROM photo_search_documents_fts');
  client.run('DELETE FROM photo_search_documents');
  for (const row of db.select({ fingerprint: photos.fingerprint }).from(photos).all()) {
    syncPhotoSearchDocument(db, client, row.fingerprint);
  }
};

const PHOTO_COLLECTION_ROW_COLUMNS = `
  p.fingerprint, p.file_name, p.current_path, p.ext, p.captured_at,
  NULLIF(sd.description, ''),
  __SNIPPET__,
  COALESCE(sd.tags_text, ''), COALESCE(sd.place, ''),
  (SELECT COUNT(*) FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint) AS variant_count,
  p.thumb_state, p.proxy_state, p.missing_at
`;

const PHOTO_COLLECTION_COLUMNS_MATCHED = PHOTO_COLLECTION_ROW_COLUMNS.replace(
  '__SNIPPET__',
  `snippet(photo_search_documents_fts, '<mark>', '</mark>', ' ... ', -1, 12)`,
);

const PHOTO_COLLECTION_COLUMNS_UNMATCHED = PHOTO_COLLECTION_ROW_COLUMNS.replace('__SNIPPET__', `''`);

const photoSearchRowFromValues = (
  row: SqliteValue[],
  rankingTerms: readonly string[],
): { row: PhotoSearchRow; score: number } => {
  const description = nullableStringValue(row[5]);
  const snippet = stringValue(row[6]);
  const tagsText = stringValue(row[7]);
  const place = stringValue(row[8]);
  const fileName = stringValue(row[1]);
  return {
    row: {
      fingerprint: stringValue(row[0]),
      fileName,
      currentPath: canonicalPath(stringValue(row[2])),
      ext: parseExtension(stringValue(row[3])),
      capturedAt: nullableStringValue(row[4]),
      description,
      snippet: snippet.length > 0 ? snippet : description ?? fileName,
      tags: tagsText.split('\n').filter((tag) => tag.length > 0),
      variantCount: numberValue(row[9]),
      thumbState: parseThumbState(stringValue(row[10])),
      proxyState: parseProxyState(stringValue(row[11])),
      missingAt: nullableNumberValue(row[12]),
    },
    score: photoSearchScore({ fileName, place, tagsText, description: description ?? '' }, prepareRankingTerms(rankingTerms)),
  };
};

const PHOTO_SELECTED_ANALYSIS_CONFIG_ID_SQL = `COALESCE(
  (SELECT pa.config_id FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint AND pa.config_id = p.selected_config_id),
  (SELECT pa.config_id FROM photo_analyses pa JOIN photo_folders pf ON pf.folder_id = p.folder_id WHERE pa.fingerprint = p.fingerprint AND pa.config_id = pf.default_config_id),
  (SELECT pa.config_id FROM photo_analyses pa WHERE pa.fingerprint = p.fingerprint ORDER BY pa.created_at DESC, pa.config_id ASC LIMIT 1)
)`;

const photoTagWhereClauses = (
  tagTermSets: readonly (readonly string[])[],
): { clauses: string[]; params: Record<string, string> } => {
  const clauses: string[] = [];
  const params: Record<string, string> = {};
  tagTermSets.forEach((termSet, setIndex) => {
    const candidates = [...new Set(termSet.flatMap((term) => {
      const lowered = term.toLowerCase();
      const normalized = normalizeTagName(term);
      return normalized.length > 0 ? [term, lowered, normalized] : [term, lowered];
    }))];
    const placeholders = candidates.map((term, termIndex) => {
      const key = `$tag${String(setIndex)}_${String(termIndex)}`;
      params[key] = term;
      return key;
    });
    if (placeholders.length > 0) {
      clauses.push(
        `p.fingerprint IN (
          SELECT pft.fingerprint
          FROM photo_tags pt
          JOIN photo_file_tags pft ON pft.tag_id = pt.tag_id
          WHERE pt.name IN (${placeholders.join(', ')})
        )`,
        `EXISTS (
          SELECT 1
          FROM photo_tags pt
          JOIN photo_file_tags pft ON pft.tag_id = pt.tag_id
          WHERE pt.name IN (${placeholders.join(', ')})
            AND pft.fingerprint = p.fingerprint
            AND pft.config_id = ${PHOTO_SELECTED_ANALYSIS_CONFIG_ID_SQL}
        )`,
      );
    }
  });
  return { clauses, params };
};

const photoDateWhereClauses = (
  from: string | null,
  to: string | null,
): { clauses: string[]; params: Record<string, string> } => {
  const clauses: string[] = [];
  const params: Record<string, string> = {};
  if (from !== null) {
    clauses.push('p.captured_at >= $capturedFrom');
    params.$capturedFrom = from;
  }
  if (to !== null) {
    clauses.push('p.captured_at <= $capturedTo');
    params.$capturedTo = to;
  }
  return { clauses, params };
};

const PHOTO_FINGERPRINTS_IN_FOLDER_SQL = `
  SELECT fingerprint FROM photos WHERE folder_id = $folderId
  UNION
  SELECT fingerprint FROM photo_paths WHERE folder_id = $folderId
`;

const photoFolderWhereClause = (
  folderId: string | null,
): { clauses: string[]; params: Record<string, string> } => folderId === null
  ? { clauses: [], params: {} }
  : {
      clauses: [`p.fingerprint IN (${PHOTO_FINGERPRINTS_IN_FOLDER_SQL})`],
      params: { $folderId: folderId },
    };

const photoFingerprintWhereClause = (
  fingerprints: readonly string[] | null,
): { clauses: string[]; params: Record<string, string> } => {
  if (fingerprints === null) return { clauses: [], params: {} };
  const unique = [...new Set(fingerprints)];
  if (unique.length === 0) return { clauses: ['1 = 0'], params: {} };
  return {
    clauses: ['p.fingerprint IN (SELECT value FROM json_each($fingerprintList))'],
    params: { $fingerprintList: JSON.stringify(unique) },
  };
};

const photoHiddenClauses = (hidden: 'exclude' | 'only' | 'include' | undefined): string[] => {
  const scope = hidden ?? 'exclude';
  if (scope === 'exclude') return ['p.hidden_at IS NULL'];
  if (scope === 'only') return ['p.hidden_at IS NOT NULL'];
  return [];
};

const photoHiddenWhereClause = (hidden: 'exclude' | 'only' | 'include' | undefined): string => {
  const clauses = photoHiddenClauses(hidden);
  return clauses.length === 0 ? '' : ` AND ${clauses.join(' AND ')}`;
};

type PhotoCollectionSort = 'captured_desc' | 'captured_asc' | 'name_asc';

const photoCollectionOrderBySql = (sort: PhotoCollectionSort): string => {
  switch (sort) {
    case 'captured_desc':
      return 'p.captured_at IS NULL, p.captured_at DESC, p.file_name ASC, p.fingerprint ASC';
    case 'captured_asc':
      return 'p.captured_at IS NULL, p.captured_at ASC, p.file_name ASC, p.fingerprint ASC';
    case 'name_asc':
      return 'p.file_name ASC, p.fingerprint ASC';
  }
};

const photoCollectionAfterClause = (
  sort: PhotoCollectionSort,
  anchor: CollectionRowAnchor,
): { sql: string; params: Record<string, string | number | null> } => {
  const params = {
    $afterCaptured: anchor.capturedAt,
    $afterFileName: anchor.fileName,
    $afterFingerprint: anchor.fingerprint,
    $afterCapturedNull: anchor.capturedAt === null ? 1 : 0,
  };
  const nameTail = `(p.file_name > $afterFileName OR (p.file_name = $afterFileName AND p.fingerprint > $afterFingerprint))`;
  if (sort === 'name_asc') return { sql: ` AND ${nameTail}`, params };
  const capturedComparison = sort === 'captured_desc' ? '<' : '>';
  return {
    sql: ` AND ((p.captured_at IS NULL) > $afterCapturedNull OR ((p.captured_at IS NULL) = $afterCapturedNull AND (`
      + `($afterCapturedNull = 1 AND ${nameTail})`
      + ` OR ($afterCapturedNull = 0 AND (p.captured_at ${capturedComparison} $afterCaptured`
      + ` OR (p.captured_at = $afterCaptured AND ${nameTail}))))))`,
    params,
  };
};

interface RankedMatch {
  fingerprint: string;
  docid: number;
  fileName: string;
  score: number;
}

const comparePhotoRankedMatch = (left: RankedMatch, right: RankedMatch): number =>
  right.score - left.score
  || compareUtf8Bytes(left.fileName, right.fileName)
  || compareUtf8Bytes(left.fingerprint, right.fingerprint);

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
      total += 1;
      if (input.maxRows > 0) pushTopRanked(heap, input.rank(statement.get()), input.maxRows, input.compare);
    }
  } finally {
    statement.free();
  }
  heap.sort(input.compare);
  return { total, entries: heap.map((match) => ({ docid: match.docid, fingerprint: match.fingerprint })) };
};

const photoSearchScore = (
  columns: { fileName: string; place: string; tagsText: string; description: string },
  normalizedTerms: readonly string[],
): number => {
  if (normalizedTerms.length === 0) return 0;
  return sumNormalizedTermCounts(columns.fileName, normalizedTerms) * 80
    + sumNormalizedTermCounts(columns.place, normalizedTerms) * 55
    + sumNormalizedTermCounts(columns.tagsText, normalizedTerms) * 45
    + sumNormalizedTermCounts(columns.description, normalizedTerms) * 30;
};

const runToRow = (run: PhotoRunRecord): typeof photoRuns.$inferInsert => ({
  runId: run.runId,
  root: run.root,
  stage: run.stage,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  filesTotal: run.filesTotal,
  filesDone: run.filesDone,
  filesSkipped: run.filesSkipped,
  filesFailed: run.filesFailed,
  lastActivityAt: run.lastActivityAt,
  batchJson: run.batchJson,
});
