import { Hono, type Context, type ErrorHandler } from 'hono';
import { trace } from '@opentelemetry/api';
import { z } from 'zod';

import { API_ROUTES, catalogLocationsCompactOutputSchema, looseEnvelopeSchema } from '@core/contract/index.js';
import { appError, err, ok, type AppError, type Result, type SubjectKind } from '@core/domain/index.js';
import {
  cancelJob,
  acquireCatalogWriteLock,
  catalogLockStatus,
  batchFoldersOnline,
  catalogLocations,
  checkHealth,
  checkReady,
  checkNestedDatabases,
  deleteCredential,
  deleteVariantByLocator,
  deleteWhisperModel,
  downloadWhisperModel,
  enqueueProcess,
  enqueueProcessDrive,
  libraryFacets,
  libraryHide,
  librarySelectionPreview,
  libraryTrash,
  libraryUnhide,
  faceArtifactsStatus,
  facesEnabled,
  facesForget,
  facesIndex,
  facesMerge,
  facesName,
  facesPeople,
  facesPairs,
  facesPairsDecide,
  facesPairsUndo,
  facesPairsImport,
  type FacesPairsCache,
  type SubjectKindFilter,
  facesPurge,
  facesExemplars,
  facesRecluster,
  facesStatus,
  generateThumbnail,
  installFaceArtifacts,
  installPetArtifacts,
  getConfig,
  getJobStatus,
  getReadiness,
  getStatus,
  folderCatalogRecords,
  indexRebuild,
  indexStatus,
  forgetCatalogEntry,
  installWhisperRuntime,
  importTranslationVariants,
  aliasTag,
  libraryCollection,
  enqueuePhotoScan,
  enqueuePhotoGridThumbs,
  enqueuePhotoProxies,
  enqueuePhotoProcess,
  photosDetail,
  photosFolderTree,
  photosForget,
  photosGpsBackfill,
  photosImportLibra,
  photosList,
  photosSearch,
  photosStatus,
  photosTree,
  photosTreeFolder,
  photosVariantsDelete,
  photosVariantsFolderDefault,
  photosVariantsList,
  photosVariantsSelect,
  petArtifactsStatus,
  petsEnabled,
  petsIndex,
  petsPurge,
  petsRecluster,
  petsStatus,
  removePetArtifacts,
  listTags,
  suggestTagAliases,
  listJobs,
  listProviders,
  listVariants,
  listWhisperModels,
  localAiRequirements,
  enqueueMaterialize,
  pullLocalAiModel,
  relocateRoot,
  removeLocalAiModel,
  resetAll,
  resetSingle,
  requireCatalogWriteLock,
  runDoctor,
  cachedScanFolder,
  scanFolder,
  scanTree,
  scanTreeFolderDetails,
  catalogTreeAbsentFiles,
  libraryPreviewDetail,
  search,
  setConfig,
  setCredential,
  selectVariantByLocator,
  setFolderDefaultVariant,
  stopLocalAiDaemon,
  gpsBackfill,
  testProvider,
  thumbnailsBackfill,
  unsetConfig,
  useWhisperModel,
  whisperRuntimeStatus,
} from '@core/server/index.js';

import type { AppDeps } from './composition.js';
import { respond } from './respond.js';

type BodyReader = { req: { json(): Promise<unknown>; query(): Record<string, string> } };

const parseInput = <S extends z.ZodTypeAny>(schema: S, input: unknown): Result<z.output<S>, AppError> => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return err(appError('validation', 'Request does not match the contract', parsed.error.flatten()));
  return ok(parsed.data);
};

const readBody = async (context: BodyReader): Promise<Result<unknown, AppError>> => {
  try {
    return ok(await context.req.json());
  } catch {
    return ok({});
  }
};

const withFaceCatalogWriteLock = async <T>(deps: AppDeps, context: Context, run: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> => {
  let applied = false;
  const result = await withCatalogWriteLock(deps, context, async () => {
    const mutation = await run();
    applied = mutation.ok;
    return mutation;
  });
  if (!result.ok && applied) return err(appError(result.error.code, result.error.message, { applied: true, phase: 'durability' }));
  return result;
};

const withCatalogWriteLock = async <T>(
  deps: AppDeps,
  context: Context,
  run: () => Promise<Result<T, AppError>>,
): Promise<Result<T, AppError>> => {
  const acquired = await deps.jobs.acquireResource('catalog-write', context.req.raw.signal);
  if (!acquired.ok) return acquired;
  try {
    const lock = await requireCatalogWriteLock(deps);
    if (!lock.ok) return lock;
    const result = await run();
    const releasedCatalog = await deps.globalCatalog.flush();
    const releasedPhotos = await deps.photos.flush();
    if (result.ok && !releasedCatalog.ok) return releasedCatalog;
    if (result.ok && !releasedPhotos.ok) return releasedPhotos;
    return result;
  } finally {
    acquired.value();
  }
};

const withCatalogWriteLockForJob = async (
  deps: AppDeps,
  run: () => Promise<Result<{ jobId: string }, AppError>>,
): Promise<Result<{ jobId: string }, AppError>> => {
  const lease = await deps.globalCatalog.acquireLease();
  if (!lease.ok) return lease;
  const result = await run();
  if (!result.ok) {
    await deps.globalCatalog.releaseLease();
    return result;
  }
  deps.jobs.onSettled(result.value.jobId, async () => {
    await deps.globalCatalog.releaseLease();
  });
  return result;
};

const queryInput = (context: BodyReader): Record<string, string> => context.req.query();

// Hono's default handler returns bare text on a thrown error, breaking every client's envelope contract.
export const handleUnhandledError: ErrorHandler = (error) =>
  respond(
    err(appError('internal', error instanceof Error ? error.message : 'Unhandled server error')),
    z.unknown(),
  );

export const buildApp = (deps: AppDeps): Hono => {
  const facesPairsCaches: Record<SubjectKind, FacesPairsCache> = {
    face: { revision: null, output: null },
    pet: { revision: null, output: null },
  };
  let locationsCache: {
    revision: string;
    folders: { path: string; online: boolean }[];
    body: Uint8Array<ArrayBuffer>;
  } | null = null;
  const facesPeopleCache = new Map<SubjectKindFilter, { revision: string; body: Uint8Array<ArrayBuffer> }>();
  const storesRevision = (): string | null => {
    const catalogRev = deps.globalCatalog.stateRevision?.() ?? null;
    const photosRev = deps.photos.stateRevision?.() ?? null;
    return catalogRev !== null && photosRev !== null ? `${catalogRev}|${photosRev}` : null;
  };
  const peopleRevision = async (): Promise<string | null> => {
    const stores = storesRevision();
    if (stores === null) return null;
    const faces = await facesEnabled(deps);
    const pets = await petsEnabled(deps);
    return faces.ok && pets.ok ? `${stores}|${String(faces.value)}|${String(pets.value)}` : null;
  };
  const app = new Hono();
  const tracer = trace.getTracer('ai-video-cataloger');
  let pendingBackupConnect: AbortController | null = null;

  app.onError(handleUnhandledError);

  app.use('*', async (context, next) =>
    tracer.startActiveSpan('http.request', async (span) => {
      const startedAt = performance.now();
      try {
        await next();
      } finally {
        if (context.req.method !== 'GET' && context.req.method !== 'HEAD') {
          deps.folderProbeCache?.invalidateAll();
        }
        const durationMs = Math.round(performance.now() - startedAt);
        const errorCode = await responseErrorCode(context.res);
        span.setAttributes({
          route: context.req.routePath,
          durationMs,
          ...(errorCode === null ? {} : { errorCode }),
        });
        span.end();
      }
    }),
  );

  const beforeRequest = deps.beforeRequest;
  if (beforeRequest !== undefined) {
    app.use('*', async (_context, next) => {
      const ready = await beforeRequest();
      if (!ready.ok) return respond(ready, z.unknown());
      await next();
    });
  }

  app.get(API_ROUTES.health.path, () =>
    respond(checkHealth({ version: deps.version }), API_ROUTES.health.output),
  );

  app.get(API_ROUTES.healthLive.path, () =>
    respond(checkHealth({ version: deps.version }), API_ROUTES.healthLive.output),
  );

  app.get(API_ROUTES.healthReady.path, async () =>
    respond(
      await checkReady({ version: deps.version, globalCatalog: deps.globalCatalog, config: deps.config }),
      API_ROUTES.healthReady.output,
    ),
  );

  app.get(API_ROUTES.catalogLockStatus.path, async () =>
    respond(await catalogLockStatus(deps), API_ROUTES.catalogLockStatus.output),
  );

  app.post(API_ROUTES.catalogLockRetry.path, async () =>
    respond(await acquireCatalogWriteLock(deps), API_ROUTES.catalogLockRetry.output),
  );

  app.get(API_ROUTES.scan.path, async (context) => {
    const input = parseInput(API_ROUTES.scan.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.scan.output);
    return respond(
      input.value.cached
        ? await cachedScanFolder(deps, input.value)
        : await scanFolder(deps, input.value),
      API_ROUTES.scan.output,
    );
  });

  app.get(API_ROUTES.catalogTree.path, async (context) => {
    const input = parseInput(API_ROUTES.catalogTree.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.catalogTree.output);
    return respond(await scanTree(deps, input.value), API_ROUTES.catalogTree.output);
  });

  app.get(API_ROUTES.catalogTreeFolder.path, async (context) => {
    const input = parseInput(API_ROUTES.catalogTreeFolder.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.catalogTreeFolder.output);
    return respond(await scanTreeFolderDetails(deps, input.value), API_ROUTES.catalogTreeFolder.output);
  });

  app.get(API_ROUTES.catalogFolder.path, async (context) => {
    const input = parseInput(API_ROUTES.catalogFolder.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.catalogFolder.output);
    return respond(await folderCatalogRecords(deps, input.value), API_ROUTES.catalogFolder.output);
  });

  app.get(API_ROUTES.catalogLocations.path, async () => {
    const revision = storesRevision();
    if (revision !== null && locationsCache !== null && locationsCache.revision === revision) {
      const onlineMap = await batchFoldersOnline(
        deps.fs,
        locationsCache.folders.map((entry) => entry.path),
        deps.folderProbeCache,
      );
      if (onlineMap.ok && locationsCache.folders.every((entry) => (onlineMap.value.get(entry.path) ?? false) === entry.online)) {
        return new Response(locationsCache.body, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
    }
    const result = await catalogLocations(deps);
    const response = respond(result, catalogLocationsCompactOutputSchema);
    if (revision !== null && result.ok && response.status === 200) {
      const body = new Uint8Array(await response.clone().arrayBuffer());
      const seen = new Set<string>();
      const folders: { path: string; online: boolean }[] = [];
      for (const folder of Object.values(result.value.folders)) {
        if (seen.has(folder.currentPath)) continue;
        seen.add(folder.currentPath);
        folders.push({ path: folder.currentPath, online: folder.online });
      }
      locationsCache = { revision, folders, body };
    }
    return response;
  });

  app.get(API_ROUTES.libraryFacets.path, async () =>
    respond(await libraryFacets(deps), API_ROUTES.libraryFacets.output));

  app.get(API_ROUTES.catalogTreeAbsent.path, async (context) => {
    const input = parseInput(API_ROUTES.catalogTreeAbsent.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.catalogTreeAbsent.output);
    return respond(await catalogTreeAbsentFiles(deps, input.value), API_ROUTES.catalogTreeAbsent.output);
  });

  app.post(API_ROUTES.process.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.process.output);
    const input = parseInput(API_ROUTES.process.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.process.output);
    return respond(await withCatalogWriteLockForJob(deps, () => enqueueProcess(deps, input.value)), API_ROUTES.process.output);
  });

  app.post(API_ROUTES.processDrive.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.processDrive.output);
    const input = parseInput(API_ROUTES.processDrive.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.processDrive.output);
    return respond(await withCatalogWriteLockForJob(deps, () => enqueueProcessDrive(deps, input.value)), API_ROUTES.processDrive.output);
  });

  app.post(API_ROUTES.materialize.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.materialize.output);
    const input = parseInput(API_ROUTES.materialize.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.materialize.output);
    return respond(await withCatalogWriteLockForJob(deps, () => enqueueMaterialize(deps, input.value)), API_ROUTES.materialize.output);
  });

  app.post(API_ROUTES.thumbnail.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.thumbnail.output);
    const input = parseInput(API_ROUTES.thumbnail.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.thumbnail.output);
    return respond(await generateThumbnail(deps, input.value), API_ROUTES.thumbnail.output);
  });

  app.post(API_ROUTES.thumbnails.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.thumbnails.output);
    const input = parseInput(API_ROUTES.thumbnails.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.thumbnails.output);
    return respond(await thumbnailsBackfill(deps, input.value), API_ROUTES.thumbnails.output);
  });

  app.post(API_ROUTES.gpsBackfill.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.gpsBackfill.output);
    const input = parseInput(API_ROUTES.gpsBackfill.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.gpsBackfill.output);
    return respond(
      await withCatalogWriteLockForJob(deps, () => gpsBackfill(deps, {
        timelinePath: input.value.timelinePath,
        root: input.value.root ?? null,
        dryRun: input.value.dryRun,
        toleranceMinutes: input.value.toleranceMinutes,
        maxVisitHours: input.value.maxVisitHours,
        reresolvePlaces: input.value.reresolvePlaces,
      })),
      API_ROUTES.gpsBackfill.output,
    );
  });

  app.get(API_ROUTES.status.path, async (context) => {
    const input = parseInput(API_ROUTES.status.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.status.output);
    return respond(await getStatus(deps, input.value), API_ROUTES.status.output);
  });

  app.post(API_ROUTES.resetAll.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.resetAll.output);
    const input = parseInput(API_ROUTES.resetAll.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.resetAll.output);
    return respond(await withCatalogWriteLock(deps, context, () => resetAll(deps, input.value)), API_ROUTES.resetAll.output);
  });

  app.post(API_ROUTES.resetSingle.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.resetSingle.output);
    const input = parseInput(API_ROUTES.resetSingle.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.resetSingle.output);
    return respond(await withCatalogWriteLock(deps, context, () => resetSingle(deps, input.value)), API_ROUTES.resetSingle.output);
  });

  app.get(API_ROUTES.configGet.path, async (context) => {
    const input = parseInput(API_ROUTES.configGet.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.configGet.output);
    return respond(await getConfig(deps, input.value), API_ROUTES.configGet.output);
  });

  app.post(API_ROUTES.configSet.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.configSet.output);
    const input = parseInput(API_ROUTES.configSet.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.configSet.output);
    return respond(await setConfig(deps, input.value), API_ROUTES.configSet.output);
  });

  app.delete(API_ROUTES.configUnset.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.configUnset.output);
    const input = parseInput(API_ROUTES.configUnset.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.configUnset.output);
    return respond(await unsetConfig(deps, input.value), API_ROUTES.configUnset.output);
  });

  app.post(API_ROUTES.credentialSet.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.credentialSet.output);
    const input = parseInput(API_ROUTES.credentialSet.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.credentialSet.output);
    return respond(await setCredential(deps, input.value), API_ROUTES.credentialSet.output);
  });

  app.delete(API_ROUTES.credentialDelete.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.credentialDelete.output);
    const input = parseInput(API_ROUTES.credentialDelete.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.credentialDelete.output);
    return respond(await deleteCredential(deps, input.value), API_ROUTES.credentialDelete.output);
  });

  app.get(API_ROUTES.providersList.path, () =>
    respond(listProviders(), API_ROUTES.providersList.output),
  );

  app.post(API_ROUTES.providerTest.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.providerTest.output);
    const input = parseInput(API_ROUTES.providerTest.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.providerTest.output);
    return respond(await testProvider(deps, input.value), API_ROUTES.providerTest.output);
  });

  app.get(API_ROUTES.whisperModelsList.path, async () =>
    respond(await listWhisperModels(deps), API_ROUTES.whisperModelsList.output),
  );

  app.post(API_ROUTES.whisperModelDownload.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.whisperModelDownload.output);
    const input = parseInput(API_ROUTES.whisperModelDownload.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.whisperModelDownload.output);
    return respond(await downloadWhisperModel(deps, input.value), API_ROUTES.whisperModelDownload.output);
  });

  app.delete(API_ROUTES.whisperModelDelete.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.whisperModelDelete.output);
    const input = parseInput(API_ROUTES.whisperModelDelete.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.whisperModelDelete.output);
    return respond(await deleteWhisperModel(deps, input.value), API_ROUTES.whisperModelDelete.output);
  });

  app.post(API_ROUTES.whisperModelUse.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.whisperModelUse.output);
    const input = parseInput(API_ROUTES.whisperModelUse.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.whisperModelUse.output);
    return respond(await useWhisperModel(deps, input.value), API_ROUTES.whisperModelUse.output);
  });

  app.get(API_ROUTES.whisperRuntimeStatus.path, async () =>
    respond(await whisperRuntimeStatus(deps), API_ROUTES.whisperRuntimeStatus.output),
  );

  app.post(API_ROUTES.whisperRuntimeInstall.path, async () =>
    respond(await installWhisperRuntime(deps), API_ROUTES.whisperRuntimeInstall.output),
  );

  app.get(API_ROUTES.localAiRequirements.path, async () =>
    respond(await localAiRequirements(deps), API_ROUTES.localAiRequirements.output),
  );

  app.post(API_ROUTES.localAiPull.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.localAiPull.output);
    const input = parseInput(API_ROUTES.localAiPull.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.localAiPull.output);
    return respond(await pullLocalAiModel(deps, input.value), API_ROUTES.localAiPull.output);
  });

  app.delete(API_ROUTES.localAiRm.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.localAiRm.output);
    const input = parseInput(API_ROUTES.localAiRm.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.localAiRm.output);
    return respond(await removeLocalAiModel(deps, input.value), API_ROUTES.localAiRm.output);
  });

  app.post(API_ROUTES.localAiDaemonStop.path, async () =>
    respond(await stopLocalAiDaemon(deps), API_ROUTES.localAiDaemonStop.output),
  );

  app.get(API_ROUTES.doctor.path, async () =>
    respond(await runDoctor(deps), API_ROUTES.doctor.output),
  );

  app.get(API_ROUTES.readiness.path, async (context) => {
    const input = parseInput(API_ROUTES.readiness.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.readiness.output);
    return respond(await getReadiness(deps, input.value), API_ROUTES.readiness.output);
  });

  app.get(API_ROUTES.check.path, async (context) => {
    const input = parseInput(API_ROUTES.check.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.check.output);
    return respond(await checkNestedDatabases(deps, input.value), API_ROUTES.check.output);
  });

  app.get(API_ROUTES.jobStatus.path, async (context) => {
    const input = parseInput(API_ROUTES.jobStatus.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.jobStatus.output);
    return respond(await getJobStatus(deps, input.value), API_ROUTES.jobStatus.output);
  });

  app.get(API_ROUTES.jobsList.path, async () =>
    respond(await listJobs(deps), API_ROUTES.jobsList.output),
  );

  app.post(API_ROUTES.jobCancel.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.jobCancel.output);
    const input = parseInput(API_ROUTES.jobCancel.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.jobCancel.output);
    return respond(await cancelJob(deps, input.value), API_ROUTES.jobCancel.output);
  });

  app.get(API_ROUTES.backupList.path, async (context) => {
    const input = parseInput(API_ROUTES.backupList.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.backupList.output);
    const controller = new AbortController();
    const result = await deps.listBackups(input.value.tier, controller.signal);
    return respond(result, API_ROUTES.backupList.output);
  });

  app.post(API_ROUTES.backupRestore.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.backupRestore.output);
    const input = parseInput(API_ROUTES.backupRestore.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.backupRestore.output);
    return respond(
      await withCatalogWriteLockForJob(deps, () => deps.restoreBackup(input.value)),
      API_ROUTES.backupRestore.output,
    );
  });

  app.post(API_ROUTES.backupRun.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.backupRun.output);
    const input = parseInput(API_ROUTES.backupRun.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.backupRun.output);
    return respond(await deps.runBackup(input.value), API_ROUTES.backupRun.output);
  });

  app.get(API_ROUTES.backupStatus.path, async (context) => {
    const input = parseInput(API_ROUTES.backupStatus.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.backupStatus.output);
    return respond(await deps.backupStatus(input.value), API_ROUTES.backupStatus.output);
  });

  app.post(API_ROUTES.backupConnect.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.backupConnect.output);
    const input = parseInput(API_ROUTES.backupConnect.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.backupConnect.output);
    if (pendingBackupConnect !== null) {
      return respond(
        { ok: false, error: appError('conflict', 'A backup destination connection is already waiting for the browser') },
        API_ROUTES.backupConnect.output,
      );
    }
    const controller = new AbortController();
    pendingBackupConnect = controller;
    const abort = (): void => controller.abort();
    context.req.raw.signal.addEventListener('abort', abort, { once: true });
    try {
      return respond(await deps.connectBackup(input.value, controller.signal), API_ROUTES.backupConnect.output);
    } finally {
      context.req.raw.signal.removeEventListener('abort', abort);
      pendingBackupConnect = null;
    }
  });

  app.post(API_ROUTES.backupConnectCancel.path, () => {
    const pending = pendingBackupConnect;
    pending?.abort();
    return respond(ok({ cancelled: pending !== null }), API_ROUTES.backupConnectCancel.output);
  });

  app.post(API_ROUTES.backupTest.path, async () => {
    const controller = new AbortController();
    return respond(await deps.testBackup(controller.signal), API_ROUTES.backupTest.output);
  });

  app.post(API_ROUTES.backupEnable.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.backupEnable.output);
    const input = parseInput(API_ROUTES.backupEnable.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.backupEnable.output);
    return respond(await deps.enableBackup(input.value), API_ROUTES.backupEnable.output);
  });

  app.post(API_ROUTES.backupDisable.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.backupDisable.output);
    const input = parseInput(API_ROUTES.backupDisable.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.backupDisable.output);
    return respond(await deps.disableBackup(input.value), API_ROUTES.backupDisable.output);
  });

  app.post(API_ROUTES.backupRecoveryKeyExport.path, async () =>
    respond(await deps.exportBackupRecoveryKey(), API_ROUTES.backupRecoveryKeyExport.output),
  );

  app.post(API_ROUTES.backupRecoveryKeyConfirm.path, async () =>
    respond(await deps.confirmBackupRecoveryKey(), API_ROUTES.backupRecoveryKeyConfirm.output),
  );

  app.post(API_ROUTES.backupRecoveryKeyImport.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.backupRecoveryKeyImport.output);
    const input = parseInput(API_ROUTES.backupRecoveryKeyImport.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.backupRecoveryKeyImport.output);
    return respond(await deps.importBackupRecoveryKey(input.value), API_ROUTES.backupRecoveryKeyImport.output);
  });

  app.get(API_ROUTES.indexStatus.path, async () =>
    respond(await indexStatus(deps), API_ROUTES.indexStatus.output),
  );

  app.post(API_ROUTES.indexRebuild.path, async (context) => {
    return respond(await withCatalogWriteLock(deps, context, () => indexRebuild(deps)), API_ROUTES.indexRebuild.output);
  });

  app.post(API_ROUTES.indexForget.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.indexForget.output);
    const input = parseInput(API_ROUTES.indexForget.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.indexForget.output);
    return respond(await withCatalogWriteLock(deps, context, () => forgetCatalogEntry(deps, input.value)), API_ROUTES.indexForget.output);
  });

  app.post(API_ROUTES.indexRelocateRoot.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.indexRelocateRoot.output);
    const input = parseInput(API_ROUTES.indexRelocateRoot.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.indexRelocateRoot.output);
    if (!input.value.apply) return respond(await relocateRoot(deps, input.value), API_ROUTES.indexRelocateRoot.output);
    return respond(await withCatalogWriteLock(deps, context, () => relocateRoot(deps, input.value)), API_ROUTES.indexRelocateRoot.output);
  });

  app.get(API_ROUTES.tagsList.path, async () =>
    respond(await listTags(deps), API_ROUTES.tagsList.output),
  );

  app.post(API_ROUTES.tagsAlias.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.tagsAlias.output);
    const input = parseInput(API_ROUTES.tagsAlias.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.tagsAlias.output);
    return respond(await withCatalogWriteLock(deps, context, () => aliasTag(deps, input.value)), API_ROUTES.tagsAlias.output);
  });

  app.get(API_ROUTES.tagsSuggestAliases.path, async () =>
    respond(await suggestTagAliases(deps), API_ROUTES.tagsSuggestAliases.output),
  );

  app.get(API_ROUTES.searchQuery.path, async (context) => {
    const input = parseInput(API_ROUTES.searchQuery.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.searchQuery.output);
    return respond(await search(deps, {
      query: input.value.query ?? null,
      broad: input.value.broad,
      filters: {
        tags: input.value.tags,
        people: input.value.people,
        place: input.value.place ?? null,
        from: input.value.from ?? null,
        to: input.value.to ?? null,
        hasGps: input.value.hasGps ?? null,
        folderId: input.value.folderId ?? null,
        hidden: input.value.hidden,
      },
      sort: input.value.sort,
      thumbnails: input.value.thumbnails,
      limit: input.value.limit,
      offset: input.value.offset,
    }), API_ROUTES.searchQuery.output);
  });

  app.get(API_ROUTES.libraryPreview.path, async (context) => {
    const input = parseInput(API_ROUTES.libraryPreview.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.libraryPreview.output);
    return respond(await libraryPreviewDetail(deps, input.value), API_ROUTES.libraryPreview.output);
  });

  app.post(API_ROUTES.librarySelectionPreview.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.librarySelectionPreview.output);
    const input = parseInput(API_ROUTES.librarySelectionPreview.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.librarySelectionPreview.output);
    return respond(await librarySelectionPreview(deps, input.value), API_ROUTES.librarySelectionPreview.output);
  });

  app.post(API_ROUTES.libraryHide.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.libraryHide.output);
    const input = parseInput(API_ROUTES.libraryHide.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.libraryHide.output);
    return respond(await withCatalogWriteLock(deps, context, () => libraryHide(deps, input.value)), API_ROUTES.libraryHide.output);
  });

  app.post(API_ROUTES.libraryUnhide.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.libraryUnhide.output);
    const input = parseInput(API_ROUTES.libraryUnhide.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.libraryUnhide.output);
    return respond(await withCatalogWriteLock(deps, context, () => libraryUnhide(deps, input.value)), API_ROUTES.libraryUnhide.output);
  });

  app.post(API_ROUTES.libraryTrash.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.libraryTrash.output);
    const input = parseInput(API_ROUTES.libraryTrash.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.libraryTrash.output);
    const lease = await deps.globalCatalog.acquireLease();
    if (!lease.ok) return respond(lease, API_ROUTES.libraryTrash.output);
    const result = await libraryTrash(deps, input.value);
    if (!result.ok) {
      await deps.globalCatalog.releaseLease();
      return respond(result, API_ROUTES.libraryTrash.output);
    }
    if (result.value.kind === 'job') {
      deps.jobs.onSettled(result.value.jobId, async () => {
        await deps.globalCatalog.releaseLease();
      });
    } else {
      await deps.globalCatalog.releaseLease();
    }
    return respond(result, API_ROUTES.libraryTrash.output);
  });

  app.get(API_ROUTES.libraryCollection.path, async (context) => {
    const input = parseInput(API_ROUTES.libraryCollection.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.libraryCollection.output);
    return respond(await libraryCollection(deps, {
      query: input.value.query ?? null,
      broad: input.value.broad,
      filters: {
        tags: input.value.tags,
        people: input.value.people,
        place: input.value.place ?? null,
        from: input.value.from ?? null,
        to: input.value.to ?? null,
        hasGps: input.value.hasGps ?? null,
        folderId: input.value.folderId ?? null,
        hideUnavailable: input.value.hideUnavailable,
        hidden: input.value.hidden,
      },
      sort: input.value.sort,
      media: input.value.media,
      limit: input.value.limit,
      cursor: input.value.cursor ?? null,
    }), API_ROUTES.libraryCollection.output);
  });

  app.get(API_ROUTES.variantsList.path, async (context) => {
    const input = parseInput(API_ROUTES.variantsList.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.variantsList.output);
    return respond(await listVariants(deps, input.value), API_ROUTES.variantsList.output);
  });

  app.post(API_ROUTES.variantsSelect.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.variantsSelect.output);
    const input = parseInput(API_ROUTES.variantsSelect.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.variantsSelect.output);
    return respond(
      await withCatalogWriteLock(deps, context, () => selectVariantByLocator(deps, input.value)),
      API_ROUTES.variantsSelect.output,
    );
  });

  app.post(API_ROUTES.variantsDelete.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.variantsDelete.output);
    const input = parseInput(API_ROUTES.variantsDelete.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.variantsDelete.output);
    return respond(
      await withCatalogWriteLock(deps, context, () => deleteVariantByLocator(deps, input.value)),
      API_ROUTES.variantsDelete.output,
    );
  });

  app.post(API_ROUTES.variantsFolderDefault.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.variantsFolderDefault.output);
    const input = parseInput(API_ROUTES.variantsFolderDefault.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.variantsFolderDefault.output);
    return respond(
      await withCatalogWriteLock(deps, context, () => setFolderDefaultVariant(deps, input.value)),
      API_ROUTES.variantsFolderDefault.output,
    );
  });

  app.post(API_ROUTES.variantsImportTranslation.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.variantsImportTranslation.output);
    const input = parseInput(API_ROUTES.variantsImportTranslation.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.variantsImportTranslation.output);
    return respond(
      await withCatalogWriteLock(deps, context, () => importTranslationVariants(deps, input.value)),
      API_ROUTES.variantsImportTranslation.output,
    );
  });

  app.get(API_ROUTES.faceArtifactsStatus.path, async () =>
    respond(await faceArtifactsStatus(deps), API_ROUTES.faceArtifactsStatus.output),
  );

  app.post(API_ROUTES.faceArtifactsInstall.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.faceArtifactsInstall.output);
    const input = parseInput(API_ROUTES.faceArtifactsInstall.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.faceArtifactsInstall.output);
    return respond(await installFaceArtifacts(deps, input.value), API_ROUTES.faceArtifactsInstall.output);
  });

  app.get(API_ROUTES.petArtifactsStatus.path, async () =>
    respond(await petArtifactsStatus(deps), API_ROUTES.petArtifactsStatus.output),
  );

  app.post(API_ROUTES.petArtifactsInstall.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.petArtifactsInstall.output);
    const input = parseInput(API_ROUTES.petArtifactsInstall.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.petArtifactsInstall.output);
    return respond(await installPetArtifacts(deps, input.value), API_ROUTES.petArtifactsInstall.output);
  });

  app.delete(API_ROUTES.petArtifactsRemove.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.petArtifactsRemove.output);
    const input = parseInput(API_ROUTES.petArtifactsRemove.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.petArtifactsRemove.output);
    return respond(await removePetArtifacts(deps, input.value), API_ROUTES.petArtifactsRemove.output);
  });

  app.post(API_ROUTES.facesIndex.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesIndex.output);
    const input = parseInput(API_ROUTES.facesIndex.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesIndex.output);
    return respond(await withCatalogWriteLockForJob(deps, () => facesIndex(deps, input.value)), API_ROUTES.facesIndex.output);
  });

  app.post(API_ROUTES.facesPairsDecide.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesPairsDecide.output);
    const input = parseInput(API_ROUTES.facesPairsDecide.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesPairsDecide.output);
    return respond(await withFaceCatalogWriteLock(deps, context, () => facesPairsDecide(deps, input.value)), API_ROUTES.facesPairsDecide.output);
  });

  app.post(API_ROUTES.facesPairsUndo.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesPairsUndo.output);
    const input = parseInput(API_ROUTES.facesPairsUndo.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesPairsUndo.output);
    return respond(await withFaceCatalogWriteLock(deps, context, () => facesPairsUndo(deps, input.value)), API_ROUTES.facesPairsUndo.output);
  });

  app.post(API_ROUTES.facesPairsImport.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesPairsImport.output);
    const input = parseInput(API_ROUTES.facesPairsImport.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesPairsImport.output);
    return respond(await withFaceCatalogWriteLock(deps, context, () => facesPairsImport(deps, input.value)), API_ROUTES.facesPairsImport.output);
  });

  app.get(API_ROUTES.facesPairs.path, async (context) => {
    const input = parseInput(API_ROUTES.facesPairs.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.facesPairs.output);
    return respond(await facesPairs(deps, input.value, facesPairsCaches[input.value.kind]), API_ROUTES.facesPairs.output);
  });

  app.get(API_ROUTES.facesPeople.path, async (context) => {
    const input = parseInput(API_ROUTES.facesPeople.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.facesPeople.output);
    const revision = await peopleRevision();
    const cached = facesPeopleCache.get(input.value.kind);
    if (revision !== null && cached?.revision === revision) {
      return new Response(cached.body, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const result = await facesPeople(deps, input.value);
    const response = respond(result, API_ROUTES.facesPeople.output);
    if (revision !== null && result.ok && response.status === 200) {
      facesPeopleCache.set(input.value.kind, { revision, body: new Uint8Array(await response.clone().arrayBuffer()) });
    }
    return response;
  });

  app.post(API_ROUTES.facesName.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesName.output);
    const input = parseInput(API_ROUTES.facesName.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesName.output);
    return respond(await withFaceCatalogWriteLock(deps, context, () => facesName(deps, input.value)), API_ROUTES.facesName.output);
  });

  app.post(API_ROUTES.facesMerge.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesMerge.output);
    const input = parseInput(API_ROUTES.facesMerge.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesMerge.output);
    return respond(await withFaceCatalogWriteLock(deps, context, () => facesMerge(deps, input.value)), API_ROUTES.facesMerge.output);
  });

  app.post(API_ROUTES.facesForget.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesForget.output);
    const input = parseInput(API_ROUTES.facesForget.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesForget.output);
    return respond(await withFaceCatalogWriteLock(deps, context, () => facesForget(deps, input.value)), API_ROUTES.facesForget.output);
  });

  app.post(API_ROUTES.facesPurge.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesPurge.output);
    const input = parseInput(API_ROUTES.facesPurge.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesPurge.output);
    return respond(await withFaceCatalogWriteLock(deps, context, () => facesPurge(deps, input.value)), API_ROUTES.facesPurge.output);
  });

  app.get(API_ROUTES.facesStatus.path, async () =>
    respond(await facesStatus(deps), API_ROUTES.facesStatus.output),
  );

  app.post(API_ROUTES.facesRecluster.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesRecluster.output);
    const input = parseInput(API_ROUTES.facesRecluster.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesRecluster.output);
    return respond(await withCatalogWriteLockForJob(deps, () => facesRecluster(deps, input.value)), API_ROUTES.facesRecluster.output);
  });

  app.post(API_ROUTES.facesExemplars.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.facesExemplars.output);
    const input = parseInput(API_ROUTES.facesExemplars.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.facesExemplars.output);
    return respond(await withCatalogWriteLockForJob(deps, () => facesExemplars(deps, input.value)), API_ROUTES.facesExemplars.output);
  });

  app.get(API_ROUTES.petsStatus.path, async () =>
    respond(await petsStatus(deps), API_ROUTES.petsStatus.output),
  );

  app.post(API_ROUTES.petsIndex.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.petsIndex.output);
    const input = parseInput(API_ROUTES.petsIndex.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.petsIndex.output);
    return respond(await withCatalogWriteLockForJob(deps, () => petsIndex(deps, input.value)), API_ROUTES.petsIndex.output);
  });

  app.post(API_ROUTES.petsRecluster.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.petsRecluster.output);
    const input = parseInput(API_ROUTES.petsRecluster.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.petsRecluster.output);
    return respond(await withCatalogWriteLockForJob(deps, () => petsRecluster(deps, input.value)), API_ROUTES.petsRecluster.output);
  });

  app.post(API_ROUTES.petsPurge.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.petsPurge.output);
    const input = parseInput(API_ROUTES.petsPurge.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.petsPurge.output);
    return respond(await withFaceCatalogWriteLock(deps, context, () => petsPurge(deps, input.value)), API_ROUTES.petsPurge.output);
  });

  app.post(API_ROUTES.photosScan.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosScan.output);
    const input = parseInput(API_ROUTES.photosScan.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosScan.output);
    return respond(await withCatalogWriteLockForJob(deps, () => enqueuePhotoScan(deps, input.value)), API_ROUTES.photosScan.output);
  });

  app.get(API_ROUTES.photosStatus.path, async (context) => {
    const input = parseInput(API_ROUTES.photosStatus.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.photosStatus.output);
    return respond(await photosStatus(deps, input.value), API_ROUTES.photosStatus.output);
  });

  app.post(API_ROUTES.photosForget.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosForget.output);
    const input = parseInput(API_ROUTES.photosForget.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosForget.output);
    return respond(await withCatalogWriteLock(deps, context, () => photosForget(deps, input.value)), API_ROUTES.photosForget.output);
  });

  app.post(API_ROUTES.photosProxies.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosProxies.output);
    const input = parseInput(API_ROUTES.photosProxies.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosProxies.output);
    return respond(await withCatalogWriteLockForJob(deps, () => enqueuePhotoProxies(deps, input.value)), API_ROUTES.photosProxies.output);
  });

  app.post(API_ROUTES.photosGridThumbs.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosGridThumbs.output);
    const input = parseInput(API_ROUTES.photosGridThumbs.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosGridThumbs.output);
    return respond(await withCatalogWriteLockForJob(deps, () => enqueuePhotoGridThumbs(deps, input.value)), API_ROUTES.photosGridThumbs.output);
  });

  app.post(API_ROUTES.photosProcess.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosProcess.output);
    const input = parseInput(API_ROUTES.photosProcess.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosProcess.output);
    return respond(
      await withCatalogWriteLockForJob(deps, () => enqueuePhotoProcess(deps, {
        ...input.value,
        root: input.value.root ?? null,
        batchSize: input.value.batchSize ?? null,
        fingerprints: input.value.fingerprints ?? null,
      })),
      API_ROUTES.photosProcess.output,
    );
  });

  app.post(API_ROUTES.photosGpsBackfill.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosGpsBackfill.output);
    const input = parseInput(API_ROUTES.photosGpsBackfill.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosGpsBackfill.output);
    return respond(
      await withCatalogWriteLockForJob(deps, () => photosGpsBackfill(deps, {
        timelinePath: input.value.timelinePath,
        root: input.value.root ?? null,
        dryRun: input.value.dryRun,
        toleranceMinutes: input.value.toleranceMinutes,
        maxVisitHours: input.value.maxVisitHours,
        reresolvePlaces: input.value.reresolvePlaces,
      })),
      API_ROUTES.photosGpsBackfill.output,
    );
  });

  app.post(API_ROUTES.photosImportLibra.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosImportLibra.output);
    const input = parseInput(API_ROUTES.photosImportLibra.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosImportLibra.output);
    return respond(
      await withCatalogWriteLockForJob(deps, () => photosImportLibra(deps, {
        artifactsDir: input.value.artifactsDir,
        manifestPath: input.value.manifestPath,
        dryRun: input.value.dryRun,
      })),
      API_ROUTES.photosImportLibra.output,
    );
  });

  app.get(API_ROUTES.photosTree.path, async () => {
    return respond(await photosTree(deps), API_ROUTES.photosTree.output);
  });

  app.get(API_ROUTES.photosFolderTree.path, async () => {
    return respond(await photosFolderTree(deps), API_ROUTES.photosFolderTree.output);
  });

  app.get(API_ROUTES.photosTreeFolder.path, async (context) => {
    const input = parseInput(API_ROUTES.photosTreeFolder.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.photosTreeFolder.output);
    return respond(await photosTreeFolder(deps, input.value), API_ROUTES.photosTreeFolder.output);
  });

  app.get(API_ROUTES.photosList.path, async (context) => {
    const input = parseInput(API_ROUTES.photosList.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.photosList.output);
    return respond(await photosList(deps, input.value), API_ROUTES.photosList.output);
  });

  app.get(API_ROUTES.photosDetail.path, async (context) => {
    const input = parseInput(API_ROUTES.photosDetail.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.photosDetail.output);
    const detail = await photosDetail(deps, input.value);
    if (!detail.ok) return respond(detail, API_ROUTES.photosDetail.output);
    if (detail.value === null) {
      return respond(err(appError('not_found', `Photo not found: ${input.value.fingerprint}`)), API_ROUTES.photosDetail.output);
    }
    return respond(ok(detail.value), API_ROUTES.photosDetail.output);
  });

  app.get(API_ROUTES.photosSearch.path, async (context) => {
    const input = parseInput(API_ROUTES.photosSearch.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.photosSearch.output);
    return respond(await photosSearch(deps, input.value), API_ROUTES.photosSearch.output);
  });

  app.get(API_ROUTES.photosVariantsList.path, async (context) => {
    const input = parseInput(API_ROUTES.photosVariantsList.input, queryInput(context));
    if (!input.ok) return respond(input, API_ROUTES.photosVariantsList.output);
    return respond(await photosVariantsList(deps, input.value), API_ROUTES.photosVariantsList.output);
  });

  app.post(API_ROUTES.photosVariantsSelect.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosVariantsSelect.output);
    const input = parseInput(API_ROUTES.photosVariantsSelect.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosVariantsSelect.output);
    return respond(
      await withCatalogWriteLock(deps, context, () => photosVariantsSelect(deps, input.value)),
      API_ROUTES.photosVariantsSelect.output,
    );
  });

  app.post(API_ROUTES.photosVariantsDelete.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosVariantsDelete.output);
    const input = parseInput(API_ROUTES.photosVariantsDelete.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosVariantsDelete.output);
    return respond(
      await withCatalogWriteLock(deps, context, () => photosVariantsDelete(deps, input.value)),
      API_ROUTES.photosVariantsDelete.output,
    );
  });

  app.post(API_ROUTES.photosVariantsFolderDefault.path, async (context) => {
    const body = await readBody(context);
    if (!body.ok) return respond(body, API_ROUTES.photosVariantsFolderDefault.output);
    const input = parseInput(API_ROUTES.photosVariantsFolderDefault.input, body.value);
    if (!input.ok) return respond(input, API_ROUTES.photosVariantsFolderDefault.output);
    return respond(
      await withCatalogWriteLock(deps, context, () => photosVariantsFolderDefault(deps, input.value)),
      API_ROUTES.photosVariantsFolderDefault.output,
    );
  });

  return app;
};

const responseErrorCode = async (response: Response): Promise<string | null> => {
  if (response.status < 400) return null;
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) return null;
  try {
    const payload: unknown = await response.clone().json();
    const parsed = looseEnvelopeSchema.safeParse(payload);
    if (!parsed.success || parsed.data.ok) return null;
    return parsed.data.error.code;
  } catch {
    return null;
  }
};
