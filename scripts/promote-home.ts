import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { z } from 'zod';

import { GLOBAL_CATALOG_SCHEMA_VERSION, type AppError, type Result } from '@core/domain/index.js';
import { PHOTOS_SCHEMA_VERSION, SqliteGlobalCatalogStore, SqlitePhotosStore } from '@adapters/db/index.js';
import {
  copySqliteDatabase,
  openFolderDatabase,
  openReadOnlyDatabase,
  removeSqliteSidecars,
  sqliteSidecarPaths,
  verifySqliteIntegrity,
} from '@adapters/db/sqlite-client.js';

import {
  buildPromotionPlan,
  CATALOG_DB_FILE,
  CATALOG_DIR_NAME,
  describeBlockReason,
  describePlan,
  PHOTOS_DB_FILE,
  PROMOTED_MARKER_FILE,
  type HomeDatabaseFile,
  type HomeSnapshot,
  type PromotionBlockReason,
  type PromotionPlan,
} from './promote-home-plan.js';

const homeDatabaseFiles = new Set([CATALOG_DB_FILE, PHOTOS_DB_FILE]);
const homeDatabaseSidecars = new Set([CATALOG_DB_FILE, PHOTOS_DB_FILE].flatMap(sqliteSidecarPaths));

const catalogDirOf = (homeDirectory: string): string => path.join(homeDirectory, CATALOG_DIR_NAME);

const catalogEntriesOf = (homeDirectory: string): readonly string[] => {
  const catalogDir = catalogDirOf(homeDirectory);
  return existsSync(catalogDir) ? readdirSync(catalogDir).filter((entry) => !homeDatabaseSidecars.has(entry)) : [];
};

const legacyMarkerMtimeMs = (stats: BigIntStats): number =>
  Number(stats.mtimeNs / 1_000_000_000n) * 1000 + Number(stats.mtimeNs % 1_000_000_000n) / 1_000_000;

const fingerprintOf = (main: BigIntStats, wal: BigIntStats | undefined): string => {
  const mainFingerprint = `${String(main.size)}:${String(legacyMarkerMtimeMs(main))}`;
  if (wal === undefined || wal.size === 0n) return mainFingerprint;
  return `${mainFingerprint}|wal:${String(wal.size)}:${String(legacyMarkerMtimeMs(wal))}`;
};

const promotedMarkerSchema = z.object({
  sourceHomeDirectory: z.string(),
  sourceCatalogFingerprint: z.string(),
  promotedAt: z.string(),
});

const readMarker = (homeDirectory: string): HomeSnapshot['promotedMarker'] => {
  const markerPath = path.join(catalogDirOf(homeDirectory), PROMOTED_MARKER_FILE);
  if (!existsSync(markerPath)) return null;
  try {
    const parsed = promotedMarkerSchema.safeParse(JSON.parse(readFileSync(markerPath, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

type CopyFile = (source: string, target: string) => void;
type PreflightResult<T> = { ok: true; value: T } | { ok: false; reason: PromotionBlockReason };

interface PreparationContext {
  homeDirectory: string;
  scratch: string;
  inspectionHome: string;
  copyFile: CopyFile;
}

interface InstallFile {
  path: string;
  fingerprint: string;
}

const sourceReadFailure = (db: HomeDatabaseFile, detail: string): PreflightResult<never> => ({
  ok: false, reason: { kind: 'source_database_unreadable', db, detail },
});

const errorMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

const statsOf = (filePath: string): BigIntStats | undefined =>
  statSync(filePath, { bigint: true, throwIfNoEntry: false });

const databaseIdentity = (filePath: string) => [
  statsOf(filePath), statsOf(`${filePath}-wal`), statsOf(`${filePath}-shm`), statsOf(`${filePath}-journal`),
] as const;

const fileIdentity = (stats: BigIntStats | undefined): string | undefined => stats === undefined
  ? undefined
  : `${String(stats.dev)}:${String(stats.ino)}:${String(stats.size)}:${String(stats.mtimeNs)}`;

const copyDatabaseAttempt = (
  sourcePath: string,
  scratchPath: string,
  identity: ReturnType<typeof databaseIdentity>,
  copyFile: CopyFile,
): string | undefined => {
  const [main, wal, , journal] = identity;
  const copyWritable = (suffix: string): void => {
    copyFile(`${sourcePath}${suffix}`, `${scratchPath}${suffix}`);
    chmodSync(`${scratchPath}${suffix}`, 0o600);
  };
  try {
    if (main !== undefined) copyWritable('');
    if (wal !== undefined) copyWritable('-wal');
    if (journal !== undefined) copyWritable('-journal');
    return undefined;
  } catch (cause) {
    return errorMessage(cause);
  }
};

const finalizeInstallFile = (filePath: string): void => {
  const client = openFolderDatabase(filePath);
  try {
    // Even in DELETE mode an interrupted writer may have left a hot rollback journal.
    client.run('BEGIN IMMEDIATE; ROLLBACK');
  } finally {
    client.close();
  }
  removeSqliteSidecars(filePath);
  verifySqliteIntegrity(filePath);
};

const stageInstallFile = (
  context: PreparationContext,
  db: HomeDatabaseFile,
): PreflightResult<InstallFile | null> => {
  const sourcePath = path.join(catalogDirOf(context.homeDirectory), db);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const attemptDir = mkdtempSync(path.join(context.scratch, 'copy-'));
    const installPath = path.join(attemptDir, db);
    const before = databaseIdentity(sourcePath);
    const failure = copyDatabaseAttempt(sourcePath, installPath, before, context.copyFile);
    const after = databaseIdentity(sourcePath);
    if (before.some((stats, index) => fileIdentity(stats) !== fileIdentity(after[index]))) {
      rmSync(attemptDir, { recursive: true, force: true });
      continue;
    }
    if (failure !== undefined) return sourceReadFailure(db, failure);
    const [main, wal] = before;
    if (main === undefined) return { ok: true, value: null };
    finalizeInstallFile(installPath);
    return { ok: true, value: { path: installPath, fingerprint: fingerprintOf(main, wal) } };
  }
  return { ok: false, reason: { kind: 'source_database_changing', db } };
};

const readSchemaVersionRaw = (filePath: string): number => {
  const client = openReadOnlyDatabase(filePath);
  try {
    const result = client.exec('SELECT version FROM schema_meta ORDER BY version DESC LIMIT 1');
    const value = result[0]?.values[0]?.[0];
    return typeof value === 'number' ? value : 0;
  } catch {
    return 0;
  } finally {
    client.close();
  }
};

interface InspectedDatabase<Counts> extends InstallFile {
  schemaVersion: number;
  counts: Counts | null;
}

const prepareDatabase = async <Counts>(
  context: PreparationContext,
  db: HomeDatabaseFile,
  supportedSchemaVersion: number,
  readCounts: (homeDirectory: string) => Promise<Result<Counts, AppError>>,
): Promise<PreflightResult<InspectedDatabase<Counts> | null>> => {
  try {
    const staged = stageInstallFile(context, db);
    if (!staged.ok) return staged;
    if (staged.value === null) return { ok: true, value: null };
    const schemaVersion = readSchemaVersionRaw(staged.value.path);
    if (schemaVersion > supportedSchemaVersion) {
      return { ok: true, value: { ...staged.value, schemaVersion, counts: null } };
    }
    context.copyFile(staged.value.path, path.join(catalogDirOf(context.inspectionHome), db));
    const counts = await readCounts(context.inspectionHome);
    if (!counts.ok) return sourceReadFailure(db, counts.error.message);
    return { ok: true, value: { ...staged.value, schemaVersion, counts: counts.value } };
  } catch (cause) {
    return sourceReadFailure(db, errorMessage(cause));
  }
};

const readCatalogCounts = async (homeDirectory: string) => {
  const store = new SqliteGlobalCatalogStore({ homeDirectory });
  try {
    return await store.counts();
  } finally {
    await store.dispose();
  }
};

const readPhotosCounts = async (homeDirectory: string) => {
  const store = new SqlitePhotosStore({ homeDirectory });
  try {
    return await store.counts(null);
  } finally {
    await store.dispose();
  }
};

const readSnapshotShallow = (homeDirectory: string): HomeSnapshot => ({
  homeDirectory,
  catalogDirectoryExists: existsSync(catalogDirOf(homeDirectory)),
  catalogDb: { exists: existsSync(path.join(catalogDirOf(homeDirectory), CATALOG_DB_FILE)), schemaVersion: 0 },
  photosDb: { exists: existsSync(path.join(catalogDirOf(homeDirectory), PHOTOS_DB_FILE)), schemaVersion: 0 },
  promotedMarker: readMarker(homeDirectory),
  catalogEntries: catalogEntriesOf(homeDirectory),
  counts: { folders: 0, files: 0, analyses: 0, photos: 0 },
});

interface PreparedSource {
  snapshot: HomeSnapshot;
  catalog: InstallFile;
  photos: InstallFile | null;
}

const prepareSource = async (context: PreparationContext): Promise<PreflightResult<PreparedSource>> => {
  const { homeDirectory, inspectionHome } = context;
  mkdirSync(catalogDirOf(inspectionHome), { recursive: true });
  const catalog = await prepareDatabase(context, CATALOG_DB_FILE, GLOBAL_CATALOG_SCHEMA_VERSION, readCatalogCounts);
  if (!catalog.ok) return catalog;
  if (catalog.value === null) return { ok: false, reason: { kind: 'source_catalog_missing', sourceHomeDirectory: homeDirectory } };
  const photos = await prepareDatabase(context, PHOTOS_DB_FILE, PHOTOS_SCHEMA_VERSION, readPhotosCounts);
  if (!photos.ok) return photos;
  const catalogEntries = catalogEntriesOf(homeDirectory).filter((entry) => !homeDatabaseFiles.has(entry));
  catalogEntries.push(CATALOG_DB_FILE);
  if (photos.value !== null) catalogEntries.push(PHOTOS_DB_FILE);

  return {
    ok: true,
    value: {
      catalog: catalog.value,
      photos: photos.value,
      snapshot: {
        homeDirectory,
        catalogDirectoryExists: true,
        catalogDb: { exists: true, schemaVersion: catalog.value.schemaVersion },
        photosDb: { exists: photos.value !== null, schemaVersion: photos.value?.schemaVersion ?? 0 },
        promotedMarker: readMarker(homeDirectory),
        catalogEntries,
        counts: {
          ...(catalog.value.counts ?? { folders: 0, files: 0, analyses: 0 }),
          photos: photos.value?.counts?.photos ?? 0,
        },
      },
    },
  };
};

const backupDirectoryFor = (targetHomeDirectory: string): string =>
  `${catalogDirOf(targetHomeDirectory)}.backup-${new Date().toISOString().replaceAll(':', '-')}`;

const executePlan = (plan: PromotionPlan, install: PreparedSource, copyFile: CopyFile): void => {
  const sourceCatalogDir = catalogDirOf(plan.sourceHomeDirectory);
  const targetCatalogDir = catalogDirOf(plan.targetHomeDirectory);

  let carriedPhotosDb: string | null = null;
  if (plan.backupDirectory !== null) {
    renameSync(targetCatalogDir, plan.backupDirectory);
    if (plan.photosAction === 'carry-target') {
      const backedUpPhotosDb = path.join(plan.backupDirectory, PHOTOS_DB_FILE);
      if (existsSync(backedUpPhotosDb)) carriedPhotosDb = backedUpPhotosDb;
    }
  }

  mkdirSync(path.dirname(targetCatalogDir), { recursive: true });
  cpSync(sourceCatalogDir, targetCatalogDir, {
    recursive: true,
    filter: (entry) => {
      const relative = path.relative(sourceCatalogDir, entry);
      return !homeDatabaseFiles.has(relative) && !homeDatabaseSidecars.has(relative);
    },
  });
  copyFile(install.catalog.path, path.join(targetCatalogDir, CATALOG_DB_FILE));
  if (install.photos !== null) {
    copyFile(install.photos.path, path.join(targetCatalogDir, PHOTOS_DB_FILE));
  }

  if (carriedPhotosDb !== null) {
    copySqliteDatabase(carriedPhotosDb, path.join(targetCatalogDir, PHOTOS_DB_FILE));
  }

  if (plan.backupDirectory !== null) {
    for (const entry of plan.carriedTargetEntries) {
      cpSync(path.join(plan.backupDirectory, entry), path.join(targetCatalogDir, entry), { recursive: true });
    }
  }

  const marker = {
    sourceHomeDirectory: plan.sourceHomeDirectory,
    sourceCatalogFingerprint: plan.sourceCatalogFingerprint,
    promotedAt: new Date().toISOString(),
  };
  writeFileSync(path.join(targetCatalogDir, PROMOTED_MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`);
};

const repairChecklist = (plan: PromotionPlan): string[] => {
  const lines: string[] = [];
  if (plan.sourceCounts.photos > 0) {
    lines.push('pnpm run cli -- photos grid-thumbs');
    lines.push('pnpm run cli -- photos gps backfill <timeline.json>   # once a Timeline export is available');
  }
  if (plan.sourceCounts.files > 0) {
    lines.push('pnpm run cli -- gps backfill <timeline.json>   # once a Timeline export is available');
    lines.push('pnpm run cli -- faces recluster');
    lines.push('pnpm run cli -- faces exemplars');
  }
  return lines;
};

interface ParsedArgs {
  source: string;
  target: string;
  dryRun: boolean;
  yes: boolean;
}

const parseArgs = (argv: readonly string[]): ParsedArgs => {
  let source: string | null = null;
  let target = process.env.AVC_HOME_DIRECTORY ?? homedir();
  let dryRun = false;
  let yes = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--source') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--source requires a path');
      source = path.resolve(value);
      index += 1;
    } else if (arg === '--target') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--target requires a path');
      target = path.resolve(value);
      index += 1;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--yes') {
      yes = true;
    } else {
      throw new Error(`unrecognized argument: ${arg}`);
    }
  }
  if (source === null) throw new Error('--source <homeDirectory> is required');
  return { source, target, dryRun, yes };
};

interface RunResult {
  code: number;
  output: string;
}

const refused = (reason: PromotionBlockReason): RunResult => ({
  code: 1, output: `promote-home: refused — ${describeBlockReason(reason)}`,
});

const runWithScratch = async (args: ParsedArgs, scratch: string, copyFile: CopyFile): Promise<RunResult> => {
  const source = await prepareSource({
    homeDirectory: args.source, scratch, inspectionHome: path.join(scratch, 'inspection'), copyFile,
  });
  if (!source.ok) return refused(source.reason);

  const result = buildPromotionPlan({
    source: source.value.snapshot,
    target: readSnapshotShallow(args.target),
    sourceCatalogFingerprint: source.value.catalog.fingerprint,
    supportedGlobalCatalogSchemaVersion: GLOBAL_CATALOG_SCHEMA_VERSION,
    supportedPhotosSchemaVersion: PHOTOS_SCHEMA_VERSION,
    backupDirectoryFor,
  });

  if (!result.ok) return refused(result.reason);

  const output = [describePlan(result.plan)];

  if (args.dryRun) {
    output.push('', 'dry run — nothing written.');
    return { code: 0, output: output.join('\n') };
  }

  if (!args.yes) {
    output.push('', 'this would write to the target home. Re-run with --yes to execute, or --dry-run to only plan.');
    return { code: 1, output: output.join('\n') };
  }

  executePlan(result.plan, source.value, copyFile);

  output.push('', 'promoted.');
  const checklist = repairChecklist(result.plan);
  if (checklist.length > 0) {
    output.push('', 'post-promotion repair checklist:');
    for (const line of checklist) output.push(`  ${line}`);
  }

  return { code: 0, output: output.join('\n') };
};

export const run = async (argv: readonly string[], copyFile: CopyFile = copyFileSync): Promise<RunResult> => {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'unrecognized arguments';
    return { code: 2, output: `promote-home: ${message}` };
  }

  const scratch = mkdtempSync(path.join(tmpdir(), 'avc-promote-home-'));
  try {
    return await runWithScratch(args, scratch, copyFile);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const isMain = (): boolean => {
  const entry = process.argv[1];
  return entry !== undefined && import.meta.url === `file://${entry}`;
};

if (isMain()) {
  const { code, output } = await run(process.argv.slice(2));
  console.log(output);
  process.exit(code);
}
