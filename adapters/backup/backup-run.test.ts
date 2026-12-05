import { existsSync, mkdtempSync, mkdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { openReadOnlyDatabase } from '@adapters/db/sqlite-client.js';
import { describe, expect, it, vi } from 'vitest';

import { NodeFileSystemPort } from '@adapters/fs/index.js';
import { InProcessJobsPort } from '@adapters/jobs/index.js';
import { SqliteGlobalCatalogStore, SqlitePhotosStore } from '@adapters/db/index.js';
import {
  BACKUP_ENCRYPTION_KEY_ACCOUNT,
  appError,
  catalogFileSchema,
  ok,
  type AppError,
  type BackupManifest,
  type RemoteBackup,
  type Result,
} from '@core/domain/index.js';
import { cleanupBackupStaging, enqueueBackup, runBackup, type BackupRunDeps } from '@core/server/index.js';
import type { BackupListResult, JobExecutionContext, JobProgress, JobRecord, SecretsAvailability, SecretsStore } from '@core/server/index.js';

import {
  backupKeyFingerprint,
  createBackupEncryptionKey,
  decryptBackupEnvelope,
  encryptBackupEnvelope,
  loadBackupEncryptionKey,
} from './envelope.js';
import { MemoryBackupDestination } from './memory-destination.js';
import { BackupStateFile } from './state-store.js';
import { extractTarZstd, writeTarZstd } from './tar.js';
import { collectBackupScope } from '@core/server/usecases/backup-scope.js';
import { computeBackupFingerprint } from '@core/server/usecases/backup-fingerprint.js';
import { prepareBackupScope } from '@core/server/usecases/backup-run.js';
import { scaledTimeout } from '../../test/helpers/gate-timeout.js';

describe('backup run pipeline', () => {
  it('hashes the backed-up snapshot including commits still in the live WAL', async () => {
    const fixture = await createFixture();
    const capture = async (label: string) => {
      const prepared = await prepareBackupScope(fixture.deps, 'critical', path.join(fixture.home, label));
      if (!prepared.ok) throw new Error(prepared.error.message);
      return prepared.value;
    };
    try {
      const before = await capture('before');
      const livePath = path.join(fixture.home, '.ai-video-cataloger', 'catalog.db');
      const liveBytes = readFileSync(livePath);
      const committed = await fixture.deps.globalCatalog.upsertFolder({
        folderId: '22222222-2222-4222-8222-222222222222',
        currentPath: path.join(fixture.home, 'media'),
        displayName: 'updated',
        firstSeenAt: '2026-09-02T12:00:00.000Z',
        lastSeenAt: '2026-09-02T12:00:00.000Z',
      });
      expect(committed.ok).toBe(true);
      expect(readFileSync(livePath)).toEqual(liveBytes);

      const after = await capture('after');
      expect(after.fingerprint).not.toBe(before.fingerprint);
      const catalog = after.entries.find((entry) => entry.archivePath === 'catalog.db');
      if (catalog === undefined) throw new Error('Missing snapshot');
      const snapshot = openReadOnlyDatabase(catalog.sourcePath);
      try {
        expect(snapshot.exec('SELECT display_name FROM folders')[0]?.values).toEqual([['updated']]);
      } finally {
        snapshot.close();
      }
    } finally {
      await fixture.deps.photos?.dispose();
      await fixture.deps.globalCatalog.dispose();
    }
  });

  it.each([false, true])('stages hard links with copy fallback: %s', async (fallback) => {
    const fixture = await createFixture();
    const link = vi.spyOn(fixture.fs, 'linkFile');
    const copy = vi.spyOn(fixture.fs, 'copyFile');
    if (fallback) link.mockResolvedValue({ ok: false, error: appError('internal', 'Cross-device link unavailable') });
    const prepared = await prepareBackupScope(fixture.deps, 'optional', path.join(fixture.home, 'linked-stage'));
    if (!prepared.ok) throw new Error(prepared.error.message);
    expect(link).toHaveBeenCalledTimes(prepared.value.entries.length);
    expect(copy).toHaveBeenCalledTimes(fallback ? prepared.value.entries.length : 0);
    for (const entry of prepared.value.entries) {
      const source = path.join(fixture.home, '.ai-video-cataloger', entry.archivePath);
      expect(readFileSync(entry.sourcePath)).toEqual(readFileSync(source));
      expect(statSync(entry.sourcePath).ino === statSync(source).ino).toBe(!fallback);
    }
  });

  it.each([false, true])('stops staging after cancellation during a transfer: %s', async (fallback) => {
    const fixture = await createFixture();
    const controller = new AbortController();
    const transfer = (fallback ? fixture.fs.copyFile : fixture.fs.linkFile).bind(fixture.fs);
    if (fallback) vi.spyOn(fixture.fs, 'linkFile').mockResolvedValue({ ok: false, error: appError('internal', 'Link unavailable') });
    const staged = vi.spyOn(fixture.fs, fallback ? 'copyFile' : 'linkFile').mockImplementation(async (from, to) => {
      const result = await transfer(from, to);
      controller.abort();
      return result;
    });
    const release = vi.fn();
    const prepared = await prepareBackupScope(fixture.deps, 'critical', path.join(fixture.home, 'cancel-stage'), controller.signal, {
      acquireResource: () => Promise.resolve(ok(release)),
    });
    expect(prepared).toMatchObject({ ok: false, error: { message: 'Job cancelled' } });
    expect(staged).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('CAT-05 stages crops before releasing catalog-write and survives live deletion', async () => {
    const fixture = await createFixture();
    const crop = path.join(fixture.home, '.ai-video-cataloger', 'faces', 'obs', 'fp', 'crop.jpg');
    mkdirSync(path.dirname(crop), { recursive: true });
    writeFileSync(crop, 'captured-crop');
    await fixture.deps.globalCatalog.upsertFile(catalogFileSchema.parse({ fingerprint: 'fp', folderId: '22222222-2222-4222-8222-222222222222', fileName: 'clip.mp4', size: 10, durationS: null, processedAt: '2026-09-02T12:00:00.000Z', analyzer: null, model: null }));
    await fixture.deps.globalCatalog.upsertFaceObservation({ obsId: 'obs', fingerprint: 'fp', kind: 'face', media: 'video', frameTsS: 1, bbox: { x: 0, y: 0, width: 10, height: 10 }, embedding: [0.1], quality: 1, personId: null, cropPath: crop });
    const staging = path.join(fixture.home, 'staged');
    const prepared = await prepareBackupScope(fixture.deps, 'critical', staging, undefined, {
      acquireResource: (key) => {
        expect(key).toBe('catalog-write');
        return Promise.resolve(ok(() => unlinkSync(crop)));
      },
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const entry = prepared.value.entries.find((item) => item.archivePath === 'faces/obs/fp/crop.jpg');
    expect(entry).toBeDefined();
    if (entry === undefined) return;
    expect(entry.sourcePath.startsWith(staging)).toBe(true);
    expect(readFileSync(entry.sourcePath, 'utf8')).toBe('captured-crop');
    expect(existsSync(crop)).toBe(false);
    const catalog = prepared.value.entries.find((item) => item.archivePath === 'catalog.db');
    if (catalog === undefined) throw new Error('Missing snapshot');
    const snapshot = openReadOnlyDatabase(catalog.sourcePath);
    try {
      expect(snapshot.exec('SELECT crop_path FROM face_observations')[0]?.values).toEqual([[crop]]);
    } finally {
      snapshot.close();
    }
  });

  it('CAT-05 keeps the fingerprint tied to captured source metadata rather than staging copy times', async () => {
    const fixture = await createFixture();
    vi.spyOn(fixture.fs, 'linkFile').mockResolvedValue({ ok: false, error: appError('internal', 'Link unavailable') });
    const copy = fixture.fs.copyFile.bind(fixture.fs);
    vi.spyOn(fixture.fs, 'copyFile').mockImplementation(async (from, to) => {
      const copied = await copy(from, to);
      if (copied.ok) utimesSync(to, 100, 100);
      return copied;
    });
    const staging = path.join(fixture.home, 'metadata-stage');
    const prepared = await prepareBackupScope(fixture.deps, 'critical', staging);
    if (!prepared.ok) throw new Error(prepared.error.message);
    const source = await collectBackupScope(fixture.fs, {
      tier: 'critical', homeDirectory: fixture.home,
      globalCatalogSnapshot: path.join(staging, 'catalog.db'), photosSnapshot: path.join(staging, 'photos.db'),
      folders: prepared.value.folders,
    });
    if (!source.ok) throw new Error(source.error.message);
    expect(await computeBackupFingerprint(fixture.fs, source.value.entries)).toEqual(ok(prepared.value.fingerprint));
  });

  it.each(['critical', 'optional'] as const)('runs a %s backup and removes staging', async (tier) => {
    const fixture = await createFixture();
    const events: JobProgress[] = [];
    const result = await runBackup(fixture.deps, {
      tier,
      keepLast: 7,
      keepWeekly: 8,
    }, context('direct-job', events));

    expect(result).toMatchObject({ ok: true, value: { tier } });
    if (!result.ok) return;
    const inspection = path.join(fixture.home, 'inspection');
    const encryptedPath = path.join(inspection, result.value.name);
    const archivePath = path.join(inspection, 'backup.tar.zst');
    expect(await fixture.destination.download(result.value.remoteId, encryptedPath, new AbortController().signal)).toMatchObject({ ok: true });
    expect(await decryptBackupEnvelope(encryptedPath, archivePath, Buffer.alloc(32, 3))).toMatchObject({ ok: true });
    const extracted = await extractTarZstd(archivePath, path.join(inspection, 'files'));
    expect(extracted).toMatchObject({ ok: true });
    if (extracted.ok) {
      expect(extracted.value.files).toEqual(tier === 'critical'
        ? ['catalog.db', 'config.json', 'folders/22222222-2222-4222-8222-222222222222/config.json', 'manifest.json', 'photos.db']
        : ['manifest.json', 'photo-artifacts/proxies/photo.jpg']);
    }
    expect(events.map((event) => event.step)).toEqual([
      'fingerprinting',
      'snapshotting',
      'archiving',
      'encrypting',
      'uploading',
      'pruning',
    ]);
    expect(existsSync(path.join(fixture.home, '.ai-video-cataloger', 'backup-staging', 'direct-job'))).toBe(false);
    expect(await fixture.state.read()).toEqual(tier === 'critical'
      ? { ok: true, value: expect.objectContaining({ lastSuccessAt: '2026-09-02T12:00:00.000Z' }) }
      : ok(null));
  });

  it('keeps backup key material out of captured logs, NDJSON events, manifest, and uploaded bytes', async () => {
    const secrets = new MemorySecrets();
    const created = await createBackupEncryptionKey(secrets);
    if (!created.ok) throw new Error(created.error.message);
    const rawKey = secrets.values.get(BACKUP_ENCRYPTION_KEY_ACCOUNT) ?? '';
    const fixture = await createFixture();
    const deps: BackupRunDeps = {
      ...fixture.deps,
      loadEncryptionKey: () => loadBackupEncryptionKey(secrets),
    };
    const events: JobProgress[] = [];
    const logLines: string[] = [];
    const result = await runBackup(deps, { tier: 'critical', keepLast: 7, keepWeekly: 8 }, {
      jobId: 'key-leak',
      signal: new AbortController().signal,
      reportProgress: (progress) => {
        events.push(progress);
        logLines.push(JSON.stringify({ level: 'debug', progress }));
        return Promise.resolve(ok(undefined));
      },
    });

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    logLines.push(JSON.stringify({ level: 'debug', remote: result.value }));
    const inspection = path.join(fixture.home, 'key-inspection');
    const encryptedPath = path.join(inspection, result.value.name);
    const archivePath = path.join(inspection, 'backup.tar.zst');
    expect(await fixture.destination.download(result.value.remoteId, encryptedPath, new AbortController().signal)).toMatchObject({ ok: true });
    const encryptedBytes = readFileSync(encryptedPath);
    expect(encryptedBytes.toString('utf8')).not.toContain(rawKey);
    expect(encryptedBytes.toString('utf8')).not.toContain(created.value.recoveryKey);
    expect(await decryptBackupEnvelope(encryptedPath, archivePath, Buffer.from(rawKey, 'base64'))).toMatchObject({ ok: true });
    expect(await extractTarZstd(archivePath, path.join(inspection, 'files'))).toMatchObject({ ok: true });
    const manifest = readFileSync(path.join(inspection, 'files', 'manifest.json'), 'utf8');
    const ndjson = events.map((event) => JSON.stringify({ type: 'progress', data: event })).join('\n');
    for (const output of [...logLines, ndjson, manifest]) {
      expect(output).not.toContain(rawKey);
      expect(output).not.toContain(created.value.recoveryKey);
    }
  });

  it('records a failing upload without leaving a remote artifact', async () => {
    const fixture = await createFixture(new MemoryBackupDestination({ failUpload: true }));
    const result = await runBackup(fixture.deps, { tier: 'critical', keepLast: 7, keepWeekly: 8 }, context('failed-job'));

    expect(result).toMatchObject({ ok: false, error: { code: 'backup_destination_error' } });
    expect(await fixture.destination.list(null, new AbortController().signal)).toEqual(ok({ backups: [], skipped: 0 }));
    expect(await fixture.state.read()).toEqual(ok({
      lastSuccessAt: null,
      lastFingerprint: null,
      lastErrorCode: 'backup_destination_error',
      lastArchiveName: null,
      lastRestoreAt: null,
    }));
    expect(existsSync(path.join(fixture.home, '.ai-video-cataloger', 'backup-staging', 'failed-job'))).toBe(false);
  });

  it('cancels upload, removes staging, and leaves state unchanged', async () => {
    const barrier = deferred();
    const destination = new MemoryBackupDestination({ uploadBarrier: barrier.promise });
    const fixture = await createFixture(destination);
    const jobs = new InProcessJobsPort();
    const enqueued = await enqueueBackup(jobs, fixture.deps, {
      tier: 'critical',
      keepLast: 7,
      keepWeekly: 8,
      manual: true,
    });
    if (!enqueued.ok) throw new Error(enqueued.error.message);
    await waitForJob(jobs, enqueued.value.jobId, (record) => record.progress?.step === 'uploading');
    expect(await jobs.cancel(enqueued.value.jobId)).toMatchObject({ ok: true, value: { cancelled: true } });
    barrier.resolve();
    const terminal = await waitForJob(jobs, enqueued.value.jobId, (record) => record.status === 'cancelled');

    expect(terminal.status).toBe('cancelled');
    expect(await destination.list(null, new AbortController().signal)).toEqual(ok({ backups: [], skipped: 0 }));
    expect(await fixture.state.read()).toEqual(ok(null));
    expect(existsSync(path.join(fixture.home, '.ai-video-cataloger', 'backup-staging', enqueued.value.jobId))).toBe(false);
  }, scaledTimeout(30_000));

  it('cleans staging when the archive writer reports a full disk', async () => {
    const fixture = await createFixture();
    const deps: BackupRunDeps = {
      ...fixture.deps,
      archive: () => Promise.resolve({ ok: false, error: appError('internal', 'ENOSPC') }),
    };
    const result = await runBackup(deps, { tier: 'critical', keepLast: 7, keepWeekly: 8 }, context('disk-full'));

    expect(result).toMatchObject({ ok: false, error: { message: 'ENOSPC' } });
    expect(await fixture.state.read()).toEqual(ok({
      lastSuccessAt: null,
      lastFingerprint: null,
      lastErrorCode: 'internal',
      lastArchiveName: null,
      lastRestoreAt: null,
    }));
    expect(existsSync(path.join(fixture.home, '.ai-video-cataloger', 'backup-staging', 'disk-full'))).toBe(false);
  });

  it('reports a prune failure as a warning without failing the backup', async () => {
    const fixture = await createFixture(new MemoryBackupDestination({ failList: true }));
    const events: JobProgress[] = [];
    const result = await runBackup(
      fixture.deps,
      { tier: 'critical', keepLast: 7, keepWeekly: 8 },
      context('prune-warning', events),
    );

    expect(result).toMatchObject({ ok: true });
    expect(events.find((event) => event.step === 'pruning')).toMatchObject({
      data: { warning: 'Memory destination list failed' },
    });
  });

  it('prunes only the completed run tier', async () => {
    const destination = new TrackingBackupDestination([
      backup('critical-new', 'critical', '2026-09-01T12:00:00.000Z'),
      backup('critical-old', 'critical', '2026-08-01T12:00:00.000Z'),
      backup('optional-new', 'optional', '2026-09-01T12:00:00.000Z'),
      backup('optional-old', 'optional', '2026-08-01T12:00:00.000Z'),
    ]);
    const fixture = await createFixture(destination);
    const result = await runBackup(fixture.deps, { tier: 'critical', keepLast: 2, keepWeekly: 0 }, context('critical-prune'));

    expect(result).toMatchObject({ ok: true });
    expect(destination.listedTiers).toEqual(['critical']);
    expect(destination.removedIds).toEqual(['critical-old']);
  });

  it('rejects a backup while an analysis job is active and blocks analysis while backup is active', async () => {
    const fixture = await createFixture();
    const jobs = new InProcessJobsPort();
    const analysisGate = deferred();
    const analysis = await jobs.enqueue({
      kind: 'process',
      payload: {},
      run: async () => {
        await analysisGate.promise;
        return ok({});
      },
    });
    expect(analysis).toMatchObject({ ok: true });
    await Promise.resolve();
    expect(await enqueueBackup(jobs, fixture.deps, {
      tier: 'critical', keepLast: 7, keepWeekly: 8, manual: true,
    })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    analysisGate.resolve();
    if (analysis.ok) await waitForJob(jobs, analysis.value.jobId, (record) => record.status === 'completed');

    const uploadGate = deferred();
    const blockedFixture = await createFixture(new MemoryBackupDestination({ uploadBarrier: uploadGate.promise }));
    const backup = await enqueueBackup(jobs, blockedFixture.deps, {
      tier: 'critical', keepLast: 7, keepWeekly: 8, manual: true,
    });
    if (!backup.ok) throw new Error(backup.error.message);
    await waitForJob(jobs, backup.value.jobId, (record) => record.progress?.step === 'uploading');
    expect(await jobs.enqueue({ kind: 'photo_scan', payload: {}, run: () => Promise.resolve(ok({})) })).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(await jobs.enqueue({ kind: 'photo_proxies', payload: {}, run: () => Promise.resolve(ok({})) })).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(await jobs.enqueue({ kind: 'photo_grid_thumbs', payload: {}, run: () => Promise.resolve(ok({})) })).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    expect(await jobs.enqueue({ kind: 'library_trash', payload: {}, run: () => Promise.resolve(ok({})) })).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
    uploadGate.resolve();
    await waitForJob(jobs, backup.value.jobId, (record) => record.status === 'completed');
  }, scaledTimeout(30_000));

  it('claims the catalog-write resource around the snapshot phase', async () => {
    const fixture = await createFixture();
    const jobs = new InProcessJobsPort();
    const held = await jobs.acquireResource('catalog-write');
    if (!held.ok) throw new Error(held.error.message);
    const snapshot = vi.spyOn(fixture.deps.globalCatalog, 'snapshotTo');
    const backup = await enqueueBackup(jobs, fixture.deps, {
      tier: 'critical', keepLast: 7, keepWeekly: 8, manual: true,
    });
    if (!backup.ok) throw new Error(backup.error.message);

    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(snapshot).not.toHaveBeenCalled();
    held.value();
    await waitForJob(jobs, backup.value.jobId, (record) => record.status === 'completed');
    expect(snapshot).toHaveBeenCalledOnce();
  }, scaledTimeout(30_000));
});

class TrackingBackupDestination extends MemoryBackupDestination {
  readonly listedTiers: Array<'critical' | 'optional' | null> = [];
  readonly removedIds: string[] = [];
  private readonly existing: RemoteBackup[];

  constructor(existing: RemoteBackup[]) {
    super();
    this.existing = existing;
  }

  override list(tier: 'critical' | 'optional' | null, signal: AbortSignal): Promise<Result<BackupListResult, AppError>> {
    this.listedTiers.push(tier);
    if (signal.aborted) return super.list(tier, signal);
    return Promise.resolve(ok({ backups: this.existing.filter((remote) => tier === null || remote.tier === tier), skipped: 0 }));
  }

  override upload(
    input: { sourcePath: string; name: string; manifest: BackupManifest },
    signal: AbortSignal,
  ): Promise<Result<RemoteBackup, AppError>> {
    if (signal.aborted) return super.upload(input, signal);
    const remote = backup('uploaded-critical', input.manifest.tier, input.manifest.createdAt);
    this.existing.unshift(remote);
    return Promise.resolve(ok(remote));
  }

  override remove(remoteId: string, signal: AbortSignal): Promise<Result<{ removed: boolean }, AppError>> {
    this.removedIds.push(remoteId);
    const index = this.existing.findIndex((remote) => remote.remoteId === remoteId);
    if (index >= 0) this.existing.splice(index, 1);
    return signal.aborted ? super.remove(remoteId, signal) : Promise.resolve(ok({ removed: index >= 0 }));
  }
}

class MemorySecrets implements SecretsStore {
  readonly values = new Map<string, string>();

  availability(): Promise<SecretsAvailability> {
    return Promise.resolve('available');
  }

  get(account: string): Promise<Result<string | null, AppError>> {
    return Promise.resolve(ok(this.values.get(account) ?? null));
  }

  set(account: string, secret: string): Promise<Result<void, AppError>> {
    this.values.set(account, secret);
    return Promise.resolve(ok(undefined));
  }

  delete(account: string): Promise<Result<{ existed: boolean }, AppError>> {
    return Promise.resolve(ok({ existed: this.values.delete(account) }));
  }
}

const TEST_KEY_FINGERPRINT = backupKeyFingerprint(Buffer.alloc(32, 3));

const backup = (remoteId: string, tier: 'critical' | 'optional', createdAt: string): RemoteBackup => ({
  remoteId,
  name: `${remoteId}.avcbak`,
  tier,
  createdAt,
  sizeBytes: 100,
  appVersion: '1.0.0',
  schemaVersions: { globalCatalog: 16, photos: 6 },
  keyFingerprint: TEST_KEY_FINGERPRINT,
});

describe('cleanupBackupStaging', () => {
  it('deletes orphaned staging directories but keeps the one a live process still owns', async () => {
    const fixture = await createFixture();
    const stagingRoot = path.join(fixture.home, '.ai-video-cataloger', 'backup-staging');
    const live = path.join(stagingRoot, 'live-job');
    const dead = path.join(stagingRoot, 'dead-job');
    const unowned = path.join(stagingRoot, 'unowned-job');
    const claimed = path.join(stagingRoot, 'claimed-job');
    for (const directory of [live, dead, unowned]) mkdirSync(directory, { recursive: true });
    writeFileSync(`${live}.owner.json`, JSON.stringify({ pid: 424242, hostname: 'test-host' }));
    writeFileSync(`${dead}.owner.json`, JSON.stringify({ pid: 424243, hostname: 'test-host' }));
    writeFileSync(`${claimed}.owner.json`, JSON.stringify({ pid: 424242, hostname: 'test-host' }));
    writeFileSync(path.join(live, 'backup.tar.zst'), 'streaming');

    const cleaned = await cleanupBackupStaging(
      fixture.deps.fs,
      fixture.home,
      (owner) => owner.pid === 424242,
    );

    expect(cleaned).toEqual(ok(undefined));
    expect(existsSync(path.join(live, 'backup.tar.zst'))).toBe(true);
    expect(existsSync(`${live}.owner.json`)).toBe(true);
    expect(existsSync(`${claimed}.owner.json`)).toBe(true);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(`${dead}.owner.json`)).toBe(false);
    expect(existsSync(unowned)).toBe(false);
  });

  it('keeps a starting backup alive when a cleanup sweeps the staging root mid-run', async () => {
    const fixture = await createFixture();
    const owner = { pid: 424242, hostname: 'test-host' } as const;
    const sweeping = new SweepingFileSystem(
      fixture.fs,
      () => cleanupBackupStaging(fixture.fs, fixture.home, (candidate) => candidate.pid === owner.pid),
    );

    const result = await runBackup(
      { ...fixture.deps, fs: sweeping, owner },
      { tier: 'critical', keepLast: 7, keepWeekly: 8 },
      context('swept-job'),
    );

    expect(result).toMatchObject({ ok: true });
  });

  it('marks a running backup staging directory with the owning process', async () => {
    const fixture = await createFixture();
    const owner = { pid: 424242, hostname: 'test-host' } as const;
    let stagedOwner: string | null = null;

    await runBackup({
      ...fixture.deps,
      owner,
      archive: (entries, targetPath, createdAt, signal) => {
        stagedOwner = readFileSync(path.join(fixture.home, '.ai-video-cataloger', 'backup-staging', 'owner-job.owner.json'), 'utf8');
        return writeTarZstd(entries, targetPath, createdAt, { signal });
      },
    }, { tier: 'critical', keepLast: 7, keepWeekly: 8 }, context('owner-job'));

    expect(stagedOwner === null ? null : JSON.parse(stagedOwner)).toEqual(owner);
  });
});

class SweepingFileSystem extends NodeFileSystemPort {
  constructor(
    private readonly delegate: NodeFileSystemPort,
    private readonly sweep: () => Promise<Result<void, AppError>>,
  ) {
    super({ homeDirectory: delegate.homeDirectory(), workingDirectory: delegate.cwd() });
  }

  override async ensureDirectory(target: string): Promise<Result<void, AppError>> {
    const created = await this.delegate.ensureDirectory(target);
    await this.sweep();
    return created;
  }
}

const createFixture = async (destination = new MemoryBackupDestination()): Promise<{
  home: string;
  destination: MemoryBackupDestination;
  state: BackupStateFile;
  fs: NodeFileSystemPort;
  deps: BackupRunDeps;
}> => {
  const home = mkdtempSync(path.join(tmpdir(), 'avc-backup-run-'));
  const appRoot = path.join(home, '.ai-video-cataloger');
  const mediaRoot = path.join(home, 'media');
  mkdirSync(path.join(appRoot, 'photo-artifacts', 'proxies'), { recursive: true });
  mkdirSync(path.join(mediaRoot, '.ai-video-cataloger'), { recursive: true });
  writeFileSync(path.join(appRoot, 'config.json'), '{"backup_enabled":true}\n');
  writeFileSync(path.join(mediaRoot, '.ai-video-cataloger', 'config.json'), '{}\n');
  writeFileSync(path.join(appRoot, 'photo-artifacts', 'proxies', 'photo.jpg'), 'proxy');
  const globalCatalog = new SqliteGlobalCatalogStore({ homeDirectory: home });
  await globalCatalog.upsertFolder({
    folderId: '22222222-2222-4222-8222-222222222222',
    currentPath: mediaRoot,
    displayName: 'media',
    firstSeenAt: '2026-09-02T12:00:00.000Z',
    lastSeenAt: '2026-09-02T12:00:00.000Z',
  });
  const photos = new SqlitePhotosStore({ homeDirectory: home });
  await photos.upsertFolder({
    folderId: 'path-aaaaaaaa',
    currentPath: mediaRoot,
    displayName: 'media',
    firstSeenAt: '2026-09-02T12:00:00.000Z',
    lastSeenAt: '2026-09-02T12:00:00.000Z',
    defaultConfigId: null,
  });
  await photos.flush();
  const state = new BackupStateFile({ homeDirectory: home });
  const fs = new NodeFileSystemPort({ homeDirectory: home, workingDirectory: home });
  return {
    home,
    destination,
    state,
    fs,
    deps: {
      homeDirectory: home,
      owner: { pid: process.pid, hostname: 'test-host' },
      appVersion: '1.0.0',
      fs,
      globalCatalog,
      photos,
      destination,
      state,
      now: () => new Date('2026-09-02T12:00:00.000Z'),
      loadEncryptionKey: () => Promise.resolve(ok(Buffer.alloc(32, 3))),
      fingerprintKey: backupKeyFingerprint,
      archive: (entries, targetPath, createdAt, signal) => writeTarZstd(entries, targetPath, createdAt, { signal }),
      encrypt: encryptBackupEnvelope,
    },
  };
};

const context = (jobId: string, events: JobProgress[] = []): JobExecutionContext => ({
  jobId,
  signal: new AbortController().signal,
  reportProgress: (progress) => {
    events.push(progress);
    return Promise.resolve(ok(undefined));
  },
});

const deferred = (): { promise: Promise<void>; resolve(): void } => {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: () => resolvePromise?.() };
};

const waitForJob = async (
  jobs: InProcessJobsPort,
  jobId: string,
  predicate: (record: JobRecord) => boolean,
): Promise<JobRecord> => {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const result = await jobs.get(jobId);
    if (result.ok && result.value !== null && predicate(result.value)) return result.value;
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`Timed out waiting for ${jobId}`);
};
