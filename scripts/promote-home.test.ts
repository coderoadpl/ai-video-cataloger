import {
  appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { facesPeople } from '../core/server/usecases/faces.js';
import type { FacesDeps } from '../core/server/usecases/faces.js';
import {
  InMemoryConfig,
  InMemoryDownloads,
  InMemoryFaceEngine,
  InMemoryJobs,
  InMemoryMedia,
  InMemoryPhotosStore,
} from '../test/server/usecases/test-fakes.js';
import { PHOTOS_SCHEMA_VERSION, SqliteGlobalCatalogStore, SqlitePhotosStore } from '../adapters/db/index.js';
import {
  openFolderDatabase, openHomeDatabase, openReadOnlyDatabase, sqliteSidecarPaths, verifySqliteIntegrity,
} from '../adapters/db/sqlite-client.js';
import { GLOBAL_CATALOG_SCHEMA_VERSION } from '../core/domain/index.js';
import { NodeFileSystemPort } from '../adapters/fs/index.js';

import { run } from './promote-home.js';

const scratchDirs: string[] = [];
const scratchDir = (): string => {
  const created = mkdtempSync(path.join(tmpdir(), 'avc-promote-home-test-'));
  scratchDirs.push(created);
  return created;
};

afterEach(() => {
  while (scratchDirs.length > 0) {
    const dir = scratchDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const directoryFiles = (directory: string) => readdirSync(directory).sort()
  .map((file) => [file, readFileSync(path.join(directory, file), 'hex')] as const);

const damageTablePage = (filePath: string): void => {
  const client = openFolderDatabase(filePath);
  let pageOffset: number;
  try {
    client.run('CREATE TABLE damaged_table(value INTEGER)');
    const offset = client.exec(`SELECT (rootpage - 1) * page_size FROM sqlite_schema, pragma_page_size
      WHERE name = 'damaged_table'`)[0]?.values[0]?.[0];
    pageOffset = z.number().int().positive().parse(offset);
  } finally {
    client.close();
  }
  const bytes = readFileSync(filePath);
  bytes.writeUInt8(0, pageOffset);
  writeFileSync(filePath, bytes);
};

const seedCatalog = async (homeDirectory: string): Promise<void> => {
  const store = new SqliteGlobalCatalogStore({ homeDirectory });
  await store.upsertFolder({
    folderId: 'folder-1',
    currentPath: '/videos',
    displayName: 'videos',
    firstSeenAt: '2026-08-01T00:00:00.000Z',
    lastSeenAt: '2026-08-01T00:00:00.000Z',
  });
  await store.flush();
  await store.dispose();
};

const buildFacesDeps = (globalCatalog: SqliteGlobalCatalogStore): FacesDeps => {
  const downloads = new InMemoryDownloads();
  downloads.downloadedArtifacts.add('face-detector/yunet-2023mar');
  downloads.downloadedArtifacts.add('face-embedder/sface-2021dec');
  return {
    config: new InMemoryConfig(),
    downloads,
    faceEngine: new InMemoryFaceEngine(),
    fs: new NodeFileSystemPort(),
    globalCatalog,
    jobs: new InMemoryJobs(),
    media: new InMemoryMedia(),
    photos: new InMemoryPhotosStore(),
  };
};

describe('promote-home run()', () => {
  it('dry-run prints the plan and writes nothing', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);

    const sourceDirectory = path.join(source, '.ai-video-cataloger');
    const before = directoryFiles(sourceDirectory);
    const result = await run(['--source', source, '--target', target, '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.output).toContain('dry run — nothing written.');
    expect(existsSync(path.join(target, '.ai-video-cataloger'))).toBe(false);
    expect(directoryFiles(sourceDirectory)).toEqual(before);
  });

  it('without --yes and without --dry-run refuses to write', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);

    const result = await run(['--source', source, '--target', target]);

    expect(result.code).toBe(1);
    expect(result.output).toContain('Re-run with --yes');
    expect(existsSync(path.join(target, '.ai-video-cataloger'))).toBe(false);
  });

  it('backs up the existing target, installs the source, and carries over the target photos.db', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);

    const targetCatalogDir = path.join(target, '.ai-video-cataloger');
    mkdirSync(targetCatalogDir, { recursive: true });
    writeFileSync(path.join(targetCatalogDir, 'catalog.db'), 'pre-existing target catalog');
    writeFileSync(path.join(targetCatalogDir, 'photos.db'), 'owner photos catalog');

    const result = await run(['--source', source, '--target', target, '--yes']);

    expect(result.code).toBe(0);
    expect(result.output).toContain('promoted.');

    const backups = readdirSync(target).filter((name) => name.startsWith('.ai-video-cataloger.backup-'));
    expect(backups).toHaveLength(1);
    const backupName = backups[0];
    if (backupName === undefined) throw new Error('expected a backup directory');
    expect(readFileSync(path.join(target, backupName, 'catalog.db'), 'utf8')).toBe('pre-existing target catalog');

    expect(readFileSync(path.join(targetCatalogDir, 'photos.db'), 'utf8')).toBe('owner photos catalog');
    expect(existsSync(path.join(targetCatalogDir, 'promoted-from.json'))).toBe(true);

    const { size, mtimeMs } = statSync(path.join(source, '.ai-video-cataloger', 'catalog.db'));
    expect(JSON.parse(readFileSync(path.join(targetCatalogDir, 'promoted-from.json'), 'utf8'))).toMatchObject({
      sourceHomeDirectory: source,
      sourceCatalogFingerprint: `${String(size)}:${String(mtimeMs)}`,
    });
  });

  it.each(['source', 'target'])('preserves committed photos in the %s WAL when promoting', async (owner) => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    const photos = new SqlitePhotosStore({ homeDirectory: owner === 'source' ? source : target });
    try {
      expect((await photos.upsertFolder({
        folderId: 'path-photos',
        currentPath: '/photos',
        displayName: 'photos in WAL',
        firstSeenAt: '2026-08-01T00:00:00.000Z',
        lastSeenAt: '2026-08-01T00:00:00.000Z',
        defaultConfigId: null,
      })).ok).toBe(true);
      expect(photos.durabilityStatus().pendingWrites).toBe(true);

      const result = await run(['--source', source, '--target', target, '--yes']);
      expect(result.code).toBe(0);
      const client = openReadOnlyDatabase(path.join(target, '.ai-video-cataloger', 'photos.db'));
      try {
        expect(client.exec('SELECT display_name FROM photo_folders')[0]?.values).toEqual([['photos in WAL']]);
      } finally {
        client.close();
      }
    } finally {
      await photos.dispose();
    }
  });

  it('keeps the target-only home state the source does not provide, including the carried photos.db artifacts', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    writeFileSync(path.join(source, '.ai-video-cataloger', 'config.json'), '{"from":"source"}');

    const targetCatalogDir = path.join(target, '.ai-video-cataloger');
    mkdirSync(path.join(targetCatalogDir, 'photo-artifacts', 'thumbs'), { recursive: true });
    writeFileSync(path.join(targetCatalogDir, 'photo-artifacts', 'thumbs', 'ph_abc.grid.jpg'), 'owner-grid-thumb');
    writeFileSync(path.join(targetCatalogDir, 'photos.db'), 'owner photos catalog');
    writeFileSync(path.join(targetCatalogDir, 'credentials.json'), '{"key":"owner"}');
    writeFileSync(path.join(targetCatalogDir, 'config.json'), '{"from":"target"}');

    const result = await run(['--source', source, '--target', target, '--yes']);

    expect(result.code).toBe(0);
    expect(readFileSync(path.join(targetCatalogDir, 'photo-artifacts', 'thumbs', 'ph_abc.grid.jpg'), 'utf8'))
      .toBe('owner-grid-thumb');
    expect(readFileSync(path.join(targetCatalogDir, 'credentials.json'), 'utf8')).toBe('{"key":"owner"}');
    expect(readFileSync(path.join(targetCatalogDir, 'config.json'), 'utf8')).toBe('{"from":"source"}');
    expect(result.output).toContain('kept from the target: credentials.json, photo-artifacts');
    expect(result.output).toContain('overwritten by the source: config.json');
  });

  it('refuses to re-promote the identical source after a successful promotion', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);

    const first = await run(['--source', source, '--target', target, '--yes']);
    expect(first.code).toBe(0);

    const second = await run(['--source', source, '--target', target, '--yes']);
    expect(second.code).toBe(1);
    expect(second.output).toContain('already promoted');
  });

  it('re-promotes and copies a committed change that exists only in the source WAL', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    const args = ['--source', source, '--target', target, '--yes'];
    expect(await run(args)).toMatchObject({ code: 0 });

    const sourceDirectory = path.join(source, '.ai-video-cataloger');
    const sourceDbPath = path.join(sourceDirectory, 'catalog.db');
    const targetDbPath = path.join(target, '.ai-video-cataloger', 'catalog.db');
    for (const sidecar of sqliteSidecarPaths(targetDbPath)) writeFileSync(sidecar, 'stale');
    const sourceDb = openHomeDatabase(sourceDbPath);
    try {
      sourceDb.run('PRAGMA wal_autocheckpoint = 0');
      const beforeCommit = readFileSync(sourceDbPath, 'hex');
      sourceDb.run('UPDATE folders SET display_name = ? WHERE folder_id = ?', ['updated', 'folder-1']);
      expect(readFileSync(sourceDbPath, 'hex')).toBe(beforeCommit);
      expect(statSync(`${sourceDbPath}-wal`).size).toBeGreaterThan(0);
      const before = directoryFiles(sourceDirectory);

      expect(await run([...args, '--dry-run'])).toMatchObject({ code: 0 });
      expect(directoryFiles(sourceDirectory)).toEqual(before);
      expect(await run(args)).toMatchObject({ code: 0 });
      expect(directoryFiles(sourceDirectory)).toEqual(before);

      expect(sqliteSidecarPaths(targetDbPath).filter((file) => existsSync(file))).toEqual([]);
      verifySqliteIntegrity(targetDbPath);
      const targetDb = openReadOnlyDatabase(targetDbPath);
      try {
        expect(targetDb.exec('SELECT display_name FROM folders')[0]?.values).toEqual([['updated']]);
      } finally {
        targetDb.close();
      }
      expect(sqliteSidecarPaths(targetDbPath).filter((file) => existsSync(file))).toEqual([]);
    } finally {
      sourceDb.close();
    }
  });

  it('recovers a hot rollback journal in scratch without changing the source', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    const sourceDirectory = path.join(source, '.ai-video-cataloger');
    const sourceDbPath = path.join(sourceDirectory, 'catalog.db');
    const writer = openFolderDatabase(sourceDbPath);
    try {
      writer.run('PRAGMA cache_size = 1; BEGIN IMMEDIATE; UPDATE folders SET display_name = hex(zeroblob(65536))');
      const journal = readFileSync(`${sourceDbPath}-journal`);
      expect(journal.subarray(0, 8).toString('hex')).toBe('d9d505f920a163d7');
      const before = directoryFiles(sourceDirectory);
      expect(await run(['--source', source, '--target', target, '--yes'])).toMatchObject({ code: 0 });
      expect(directoryFiles(sourceDirectory)).toEqual(before);
      const targetDb = openReadOnlyDatabase(path.join(target, '.ai-video-cataloger', 'catalog.db'));
      try {
        expect(targetDb.exec('SELECT display_name FROM folders')[0]?.values).toEqual([['videos']]);
      } finally {
        targetDb.close();
      }
    } finally {
      writer.close();
    }
  });

  it('installs exactly the file used for inspection, even when inspection migrates its copy and the source changes afterward', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    const sourceDbPath = path.join(source, '.ai-video-cataloger', 'catalog.db');
    const targetDbPath = path.join(target, '.ai-video-cataloger', 'catalog.db');
    const sourceDb = openHomeDatabase(sourceDbPath);
    try {
      sourceDb.run('PRAGMA wal_autocheckpoint = 0; PRAGMA user_version = 123; PRAGMA schema_version = 4242');
      const olderVersion = GLOBAL_CATALOG_SCHEMA_VERSION - 1;
      sourceDb.run('UPDATE schema_meta SET version = ?', [olderVersion]);
      const inspections: Array<{ installPath: string; inspectionPath: string; bytes: Buffer }> = [];
      const args = ['--source', source, '--target', target, '--yes'];
      const result = await run(args, (from, to) => {
        copyFileSync(from, to);
        if (to === targetDbPath) {
          expect(inspections.map(({ installPath }) => installPath)).toEqual([from]);
          expect(inspections.map(({ bytes }) => bytes)).toEqual([readFileSync(to)]);
          const copies = inspections.map(({ inspectionPath }) => openReadOnlyDatabase(inspectionPath));
          for (const copy of copies) {
            try {
              expect(copy.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[GLOBAL_CATALOG_SCHEMA_VERSION]]);
            } finally {
              copy.close();
            }
          }
        } else if (!from.startsWith(`${source}${path.sep}`)) {
          inspections.push({ installPath: from, inspectionPath: to, bytes: readFileSync(to) });
          sourceDb.run('UPDATE folders SET display_name = ?', ['later write']);
        }
      });
      expect(result.code).toBe(0);
      expect(result.output).toContain('source counts: folders=1 files=0 analyses=0 photos=0');
      const targetDb = openReadOnlyDatabase(targetDbPath);
      try {
        expect(targetDb.exec('SELECT version FROM schema_meta')[0]?.values).toEqual([[olderVersion]]);
        expect(targetDb.exec('PRAGMA user_version')[0]?.values).toEqual([[123]]);
        expect(targetDb.exec('PRAGMA schema_version')[0]?.values).toEqual([[4242]]);
        expect(targetDb.exec('SELECT display_name FROM folders')[0]?.values).toEqual([['videos']]);
      } finally {
        targetDb.close();
      }
      expect(await run(args)).toMatchObject({ code: 0 });
    } finally {
      sourceDb.close();
    }
  });

  it('retries the whole copy after a sidecar disappears between the identity read and the file read', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    const sourceDbPath = path.join(source, '.ai-video-cataloger', 'catalog.db');
    const wal = `${sourceDbPath}-wal`;
    writeFileSync(wal, '');
    const sourceReads: string[] = [];
    const result = await run(['--source', source, '--target', target, '--yes'], (from, to) => {
      if (from.startsWith(`${source}${path.sep}`)) sourceReads.push(from);
      if (from === wal) rmSync(wal);
      copyFileSync(from, to);
    });
    expect(result.code).toBe(0);
    expect(sourceReads).toEqual([sourceDbPath, wal, sourceDbPath]);
  });

  it('refuses a source whose sidecar changes on every attempt, without backing up or writing the target', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    await seedCatalog(target);
    const sourceDbPath = path.join(source, '.ai-video-cataloger', 'catalog.db');
    const shm = `${sourceDbPath}-shm`;
    const targetDirectory = path.join(target, '.ai-video-cataloger');
    const before = directoryFiles(targetDirectory);
    const sourceReads: string[] = [];

    const result = await run(['--source', source, '--target', target, '--yes'], (from, to) => {
      sourceReads.push(from);
      copyFileSync(from, to);
      appendFileSync(shm, 'changed');
    });
    expect(result).toEqual({
      code: 1,
      output: 'promote-home: refused — source catalog.db kept changing during the copy — close the app using the source home and retry.',
    });
    expect(sourceReads).toEqual([sourceDbPath, sourceDbPath, sourceDbPath]);
    expect(readdirSync(target)).toEqual(['.ai-video-cataloger']);
    expect(directoryFiles(targetDirectory)).toEqual(before);
  });

  it.each([new Error('injected read failure'), 'injected read failure'])(
    'refuses a stable unreadable database without retrying (%s)', async (failure) => {
      const source = scratchDir();
      const target = scratchDir();
      await seedCatalog(source);
      const attempts: string[] = [];
      const result = await run(['--source', source, '--target', target, '--yes'], (from) => {
        attempts.push(from);
        throw failure;
      });
      expect(result).toEqual({ code: 1, output: 'promote-home: refused — could not verify source catalog.db: injected read failure' });
      expect(attempts).toEqual([path.join(source, '.ai-video-cataloger', 'catalog.db')]);
      expect(readdirSync(target)).toEqual([]);
    },
  );

  it.each(['catalog.db', 'photos.db'])('refuses a corrupt source %s before touching the target', async (db) => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    await seedCatalog(target);
    const sourceDbPath = path.join(source, '.ai-video-cataloger', db);
    damageTablePage(sourceDbPath);
    expect(() => verifySqliteIntegrity(sourceDbPath)).toThrow();
    const targetDirectory = path.join(target, '.ai-video-cataloger');
    const before = directoryFiles(targetDirectory);
    const result = await run(['--source', source, '--target', target, '--yes']);
    expect(result.code).toBe(1);
    expect(result.output).toContain(`promote-home: refused — could not verify source ${db}:`);
    expect(readdirSync(target)).toEqual(['.ai-video-cataloger']);
    expect(directoryFiles(targetDirectory)).toEqual(before);
  });

  it('refuses when the source catalog is missing', async () => {
    const source = scratchDir();
    const target = scratchDir();
    const result = await run(['--source', source, '--target', target, '--yes']);
    expect(result.code).toBe(1);
    expect(result.output).toContain('no catalog.db found');
    expect(readdirSync(target)).toEqual([]);
  });

  it.each([
    ['catalog.db', GLOBAL_CATALOG_SCHEMA_VERSION],
    ['photos.db', PHOTOS_SCHEMA_VERSION],
  ] as const)('refuses a source %s schema newer than the app', async (db, supportedVersion) => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    const writer = openHomeDatabase(path.join(source, '.ai-video-cataloger', db));
    try {
      writer.run('CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER PRIMARY KEY); DELETE FROM schema_meta');
      writer.run('INSERT INTO schema_meta (version) VALUES (?)', [supportedVersion + 1]);
    } finally {
      writer.close();
    }
    const result = await run(['--source', source, '--target', target, '--yes']);
    expect(result.code).toBe(1);
    expect(result.output).toContain('newer than the supported version');
    expect(readdirSync(target)).toEqual([]);
  });

  it('refuses a structurally intact source catalog whose contents cannot be inspected', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    const writer = openHomeDatabase(path.join(source, '.ai-video-cataloger', 'catalog.db'));
    try {
      writer.run('ALTER TABLE folders RENAME TO invalid_folders');
    } finally {
      writer.close();
    }
    const result = await run(['--source', source, '--target', target, '--yes']);
    expect(result.code).toBe(1);
    expect(result.output).toContain('could not verify source catalog.db');
    expect(readdirSync(target)).toEqual([]);
  });

  it('refuses when both source and target have a photos.db, and touches nothing', async () => {
    const source = scratchDir();
    const target = scratchDir();
    await seedCatalog(source);
    const sourcePhotosStore = new SqlitePhotosStore({ homeDirectory: source });
    await sourcePhotosStore.upsertFolder({
      folderId: 'photo-folder-1',
      currentPath: '/photos',
      displayName: 'photos',
      firstSeenAt: '2026-08-01T00:00:00.000Z',
      lastSeenAt: '2026-08-01T00:00:00.000Z',
      defaultConfigId: null,
    });
    await sourcePhotosStore.flush();
    await sourcePhotosStore.dispose();

    const targetCatalogDir = path.join(target, '.ai-video-cataloger');
    mkdirSync(targetCatalogDir, { recursive: true });
    writeFileSync(path.join(targetCatalogDir, 'photos.db'), 'target photos');

    const result = await run(['--source', source, '--target', target, '--yes']);

    expect(result.code).toBe(1);
    expect(result.output).toContain('out of scope');
    expect(readFileSync(path.join(targetCatalogDir, 'photos.db'), 'utf8')).toBe('target photos');
  });

  it('carries face crop files, and stored crop paths re-anchor onto the promoted home at read time', async () => {
    const source = scratchDir();
    const target = scratchDir();

    const sourceCropDir = path.join(source, '.ai-video-cataloger', 'faces', 'obs', 'fp1');
    mkdirSync(sourceCropDir, { recursive: true });
    const staleAnchoredCropPath = '/some/unrelated/old-home/.ai-video-cataloger/faces/obs/fp1/fp1-000.jpg';
    writeFileSync(path.join(sourceCropDir, 'fp1-000.jpg'), 'crop-bytes');

    const seedingStore = new SqliteGlobalCatalogStore({ homeDirectory: source });
    await seedingStore.upsertPerson({
      personId: 'person-1',
      displayName: 'Someone',
      kind: 'face',
      createdAt: '2026-08-01T00:00:00.000Z',
      centroid: Array.from({ length: 128 }, () => 0.01),
      exemplarCount: 1,
    });
    await seedingStore.upsertFaceObservation({
      obsId: 'fp1:video:0',
      fingerprint: 'fp1',
      kind: 'face',
      frameTsS: 1,
      bbox: { x: 0, y: 0, width: 10, height: 10 },
      embedding: Array.from({ length: 128 }, () => 0.01),
      quality: 1,
      personId: 'person-1',
      cropPath: staleAnchoredCropPath,
      media: 'video',
    });
    await seedingStore.flush();
    await seedingStore.dispose();

    const result = await run(['--source', source, '--target', target, '--yes']);
    expect(result.code).toBe(0);

    const promotedStore = new SqliteGlobalCatalogStore({ homeDirectory: target });
    const deps = buildFacesDeps(promotedStore);
    await deps.config.set({ kind: 'home' }, 'faces_enabled', 'true');
    const facesResult = await facesPeople(deps);
    await promotedStore.dispose();

    expect(facesResult.ok).toBe(true);
    if (!facesResult.ok) return;
    const person = facesResult.value.people.find((candidate) => candidate.personId === 'person-1');
    const expectedCropPath = path.join(target, '.ai-video-cataloger', 'faces', 'obs', 'fp1', 'fp1-000.jpg');
    expect(person?.exemplarCropPath).toBe(expectedCropPath);
    expect(existsSync(expectedCropPath)).toBe(true);
  });
});
