import { type z } from 'zod';

import {
  API_ROUTES,
  backupConnectOutputSchema,
  backupDisableOutputSchema,
  backupEnableOutputSchema,
  backupListOutputSchema,
  backupConnectCancelOutputSchema,
  backupRecoveryKeyConfirmOutputSchema,
  backupRecoveryKeyExportOutputSchema,
  backupRecoveryKeyImportOutputSchema,
  backupStatusOutputSchema,
  backupTestOutputSchema,
  catalogFolderOutputSchema,
  catalogLocationsOutputSchema,
  catalogLockOutputSchema,
  catalogTreeAbsentOutputSchema,
  catalogTreeFolderOutputSchema,
  catalogTreeOutputSchema,
  checkOutputSchema,
  collectionOutputSchema,
  configGetOutputSchema,
  configSetOutputSchema,
  configUnsetOutputSchema,
  credentialDeleteOutputSchema,
  credentialSetOutputSchema,
  doctorOutputSchema,
  faceArtifactsStatusOutputSchema,
  facesForgetOutputSchema,
  facesMergeOutputSchema,
  facesNameOutputSchema,
  facesPeopleOutputSchema,
  facesPurgeOutputSchema,
  facesStatusOutputSchema,
  healthLiveOutputSchema,
  healthOutputSchema,
  healthReadyOutputSchema,
  indexForgetOutputSchema,
  indexRelocateRootOutputSchema,
  indexRebuildOutputSchema,
  indexStatusOutputSchema,
  jobAcceptedOutputSchema,
  jobCancelOutputSchema,
  jobOutputSchema,
  jobsListOutputSchema,
  libraryFacetsOutputSchema,
  libraryHideOutputSchema,
  libraryPreviewOutputSchema,
  librarySelectionPreviewOutputSchema,
  libraryTrashOutputSchema,
  libraryUnhideOutputSchema,
  localAiDaemonStopOutputSchema,
  localAiRequirementsOutputSchema,
  providersListOutputSchema,
  readinessOutputSchema,
  providerTestOutputSchema,
  localAiRmOutputSchema,
  looseEnvelopeSchema,
  photosDetailOutputSchema,
  photosFolderTreeOutputSchema,
  photosForgetOutputSchema,
  photosListOutputSchema,
  photosSearchOutputSchema,
  photosStatusOutputSchema,
  photosTreeFolderOutputSchema,
  photosTreeOutputSchema,
  photosVariantsDeleteOutputSchema,
  photosVariantsFolderDefaultOutputSchema,
  photosVariantsListOutputSchema,
  photosVariantsSelectOutputSchema,
  resetAllOutputSchema,
  resetSingleOutputSchema,
  scanOutputSchema,
  searchOutputSchema,
  statusOutputSchema,
  tagsAliasOutputSchema,
  tagsListOutputSchema,
  tagsSuggestAliasesOutputSchema,
  thumbnailOutputSchema,
  variantDeleteOutputSchema,
  variantFolderDefaultOutputSchema,
  translationImportOutputSchema,
  variantSelectOutputSchema,
  variantsListOutputSchema,
  type HttpMethod,
  type ReadMethod,
  type WriteMethod,
  whisperModelDeleteOutputSchema,
  whisperModelUseOutputSchema,
  whisperModelsListOutputSchema,
  whisperRuntimeStatusOutputSchema,
} from '@core/contract/index.js';
import { err, internal, ok, validation, type AppError, type Result } from '@core/domain/index.js';

declare const HTTP_METHOD_BRAND: unique symbol;

type Branded<T, M extends HttpMethod> = T & { readonly [HTTP_METHOD_BRAND]?: M };
export type ReadResult<T> = Branded<Result<T, AppError>, ReadMethod>;
export type WriteResult<T> = Branded<Result<T, AppError>, WriteMethod>;

export interface ApiClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  headers?: () => Record<string, string>;
}

const request = async <S extends z.ZodTypeAny, M extends HttpMethod>(
  options: ApiClientOptions,
  method: M,
  path: string,
  outputSchema: S,
  body?: unknown,
  signal?: AbortSignal,
): Promise<Branded<Result<z.output<S>, AppError>, M>> => {
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${options.baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...options.headers?.(),
      },
      body: body === undefined ? null : JSON.stringify(body),
      signal: signal ?? null,
    });
  } catch (cause) {
    return err(internal(`Network error calling ${path}: ${String(cause)}`));
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return err(internal(`Non-JSON response from ${path} (HTTP ${response.status})`));
  }

  const envelope = looseEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    return err(internal(`Response from ${path} does not match the contract envelope`));
  }
  if (!envelope.data.ok) return err(envelope.data.error);

  const data = outputSchema.safeParse(envelope.data.data);
  if (!data.success) {
    return err(internal(`Response data from ${path} does not match the contract`));
  }
  return ok(data.data);
};

const parseInput = <S extends z.ZodTypeAny>(
  schema: S,
  input: z.input<S>,
): Result<z.output<S>, AppError> => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return err(validation('Client input does not match the contract', parsed.error.flatten()));
  return ok(parsed.data);
};

const queryPath = (path: string, entries: ReadonlyArray<readonly [string, string | null | undefined]>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of entries) {
    if (value !== null && value !== undefined) params.set(key, value);
  }
  const query = params.toString();
  return query.length === 0 ? path : `${path}?${query}`;
};

export const createApiClient = (options: ApiClientOptions) => ({
  health: (signal?: AbortSignal) =>
    request(options, API_ROUTES.health.method, API_ROUTES.health.path, healthOutputSchema, undefined, signal),
  healthLive: (signal?: AbortSignal) =>
    request(options, API_ROUTES.healthLive.method, API_ROUTES.healthLive.path, healthLiveOutputSchema, undefined, signal),
  healthReady: (signal?: AbortSignal) =>
    request(options, API_ROUTES.healthReady.method, API_ROUTES.healthReady.path, healthReadyOutputSchema, undefined, signal),
  catalogLockStatus: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.catalogLockStatus.method,
      API_ROUTES.catalogLockStatus.path,
      catalogLockOutputSchema,
      undefined,
      signal,
    ),
  catalogLockRetry: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.catalogLockRetry.method,
      API_ROUTES.catalogLockRetry.path,
      catalogLockOutputSchema,
      {},
      signal,
    ),
  scan: (input: z.input<typeof API_ROUTES.scan.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.scan.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.scan.method,
      queryPath(API_ROUTES.scan.path, [
        ['folder', parsed.value.folder],
        ['cached', String(parsed.value.cached)],
      ]),
      scanOutputSchema,
      undefined,
      signal,
    );
  },
  catalogTree: (input: z.input<typeof API_ROUTES.catalogTree.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.catalogTree.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.catalogTree.method,
      queryPath(API_ROUTES.catalogTree.path, [['folder', parsed.value.folder]]),
      catalogTreeOutputSchema,
      undefined,
      signal,
    );
  },
  catalogTreeFolder: (input: z.input<typeof API_ROUTES.catalogTreeFolder.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.catalogTreeFolder.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.catalogTreeFolder.method,
      queryPath(API_ROUTES.catalogTreeFolder.path, [['folder', parsed.value.folder]]),
      catalogTreeFolderOutputSchema,
      undefined,
      signal,
    );
  },
  catalogFolder: (input: z.input<typeof API_ROUTES.catalogFolder.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.catalogFolder.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.catalogFolder.method,
      queryPath(API_ROUTES.catalogFolder.path, [['folder', parsed.value.folder]]),
      catalogFolderOutputSchema,
      undefined,
      signal,
    );
  },
  catalogTreeAbsent: (input: z.input<typeof API_ROUTES.catalogTreeAbsent.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.catalogTreeAbsent.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.catalogTreeAbsent.method,
      queryPath(API_ROUTES.catalogTreeAbsent.path, [['folder', parsed.value.folder]]),
      catalogTreeAbsentOutputSchema,
      undefined,
      signal,
    );
  },
  status: (input: z.input<typeof API_ROUTES.status.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.status.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.status.method,
      queryPath(API_ROUTES.status.path, [['folder', parsed.value.folder]]),
      statusOutputSchema,
      undefined,
      signal,
    );
  },
  config: (input: z.input<typeof API_ROUTES.configGet.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.configGet.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.configGet.method,
      queryPath(API_ROUTES.configGet.path, [
        ['folder', parsed.value.folder],
        ['key', parsed.value.key],
      ]),
      configGetOutputSchema,
      undefined,
      signal,
    );
  },
  providers: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.providersList.method,
      API_ROUTES.providersList.path,
      providersListOutputSchema,
      undefined,
      signal,
    ),
  testProvider: (input: z.input<typeof API_ROUTES.providerTest.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.providerTest.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.providerTest.method,
      API_ROUTES.providerTest.path,
      providerTestOutputSchema,
      parsed.value,
      signal,
    );
  },
  modelsWhisper: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.whisperModelsList.method,
      API_ROUTES.whisperModelsList.path,
      whisperModelsListOutputSchema,
      undefined,
      signal,
    ),
  whisperRuntimeStatus: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.whisperRuntimeStatus.method,
      API_ROUTES.whisperRuntimeStatus.path,
      whisperRuntimeStatusOutputSchema,
      undefined,
      signal,
    ),
  localAiRequirements: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.localAiRequirements.method,
      API_ROUTES.localAiRequirements.path,
      localAiRequirementsOutputSchema,
      undefined,
      signal,
    ),
  doctor: (signal?: AbortSignal) =>
    request(options, API_ROUTES.doctor.method, API_ROUTES.doctor.path, doctorOutputSchema, undefined, signal),
  readiness: (input: z.input<typeof API_ROUTES.readiness.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.readiness.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.readiness.method,
      queryPath(API_ROUTES.readiness.path, [
        ['folder', parsed.value.folder],
        ['scope', parsed.value.scope],
        ['refresh', String(parsed.value.refresh)],
      ]),
      readinessOutputSchema,
      undefined,
      signal,
    );
  },
  check: (input: z.input<typeof API_ROUTES.check.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.check.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.check.method,
      queryPath(API_ROUTES.check.path, [['folder', parsed.value.folder]]),
      checkOutputSchema,
      undefined,
      signal,
    );
  },
  job: (input: z.input<typeof API_ROUTES.jobStatus.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.jobStatus.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.jobStatus.method,
      queryPath(API_ROUTES.jobStatus.path, [['jobId', parsed.value.jobId]]),
      jobOutputSchema,
      undefined,
      signal,
    );
  },
  jobs: (signal?: AbortSignal) =>
    request(options, API_ROUTES.jobsList.method, API_ROUTES.jobsList.path, jobsListOutputSchema, undefined, signal),
  backupList: (input: z.input<typeof API_ROUTES.backupList.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.backupList.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.backupList.method,
      queryPath(API_ROUTES.backupList.path, [['tier', parsed.value.tier]]),
      backupListOutputSchema,
      undefined,
      signal,
    );
  },
  backupRestore: (input: z.input<typeof API_ROUTES.backupRestore.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.backupRestore.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.backupRestore.method,
      API_ROUTES.backupRestore.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  backupRun: (input: z.input<typeof API_ROUTES.backupRun.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.backupRun.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.backupRun.method,
      API_ROUTES.backupRun.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  backupStatus: (input: z.input<typeof API_ROUTES.backupStatus.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.backupStatus.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.backupStatus.method,
      queryPath(API_ROUTES.backupStatus.path, [['testConnection', parsed.value.testConnection ? 'true' : null]]),
      backupStatusOutputSchema,
      undefined,
      signal,
    );
  },
  backupConnect: (input: z.input<typeof API_ROUTES.backupConnect.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.backupConnect.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.backupConnect.method,
      API_ROUTES.backupConnect.path,
      backupConnectOutputSchema,
      parsed.value,
      signal,
    );
  },
  backupTest: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.backupTest.method,
      API_ROUTES.backupTest.path,
      backupTestOutputSchema,
      {},
      signal,
    ),
  backupEnable: (input: z.input<typeof API_ROUTES.backupEnable.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.backupEnable.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.backupEnable.method,
      API_ROUTES.backupEnable.path,
      backupEnableOutputSchema,
      parsed.value,
      signal,
    );
  },
  backupDisable: (input: z.input<typeof API_ROUTES.backupDisable.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.backupDisable.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.backupDisable.method,
      API_ROUTES.backupDisable.path,
      backupDisableOutputSchema,
      parsed.value,
      signal,
    );
  },
  backupRecoveryKeyExport: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.backupRecoveryKeyExport.method,
      API_ROUTES.backupRecoveryKeyExport.path,
      backupRecoveryKeyExportOutputSchema,
      {},
      signal,
    ),
  backupRecoveryKeyConfirm: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.backupRecoveryKeyConfirm.method,
      API_ROUTES.backupRecoveryKeyConfirm.path,
      backupRecoveryKeyConfirmOutputSchema,
      {},
      signal,
    ),
  backupRecoveryKeyImport: (
    input: z.input<typeof API_ROUTES.backupRecoveryKeyImport.input>,
    signal?: AbortSignal,
  ) => {
    const parsed = parseInput(API_ROUTES.backupRecoveryKeyImport.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.backupRecoveryKeyImport.method,
      API_ROUTES.backupRecoveryKeyImport.path,
      backupRecoveryKeyImportOutputSchema,
      parsed.value,
      signal,
    );
  },
  backupConnectCancel: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.backupConnectCancel.method,
      API_ROUTES.backupConnectCancel.path,
      backupConnectCancelOutputSchema,
      {},
      signal,
    ),
  processVideo: (input: z.input<typeof API_ROUTES.process.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.process.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.process.method,
      API_ROUTES.process.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  processDrive: (input: z.input<typeof API_ROUTES.processDrive.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.processDrive.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.processDrive.method,
      API_ROUTES.processDrive.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  materialize: (input: z.input<typeof API_ROUTES.materialize.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.materialize.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.materialize.method,
      API_ROUTES.materialize.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  generateThumbnail: (input: z.input<typeof API_ROUTES.thumbnail.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.thumbnail.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.thumbnail.method,
      API_ROUTES.thumbnail.path,
      thumbnailOutputSchema,
      parsed.value,
      signal,
    );
  },
  thumbnails: (input: z.input<typeof API_ROUTES.thumbnails.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.thumbnails.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.thumbnails.method,
      API_ROUTES.thumbnails.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  gpsBackfill: (input: z.input<typeof API_ROUTES.gpsBackfill.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.gpsBackfill.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.gpsBackfill.method,
      API_ROUTES.gpsBackfill.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  resetAll: (input: z.input<typeof API_ROUTES.resetAll.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.resetAll.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.resetAll.method,
      API_ROUTES.resetAll.path,
      resetAllOutputSchema,
      parsed.value,
      signal,
    );
  },
  resetSingle: (input: z.input<typeof API_ROUTES.resetSingle.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.resetSingle.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.resetSingle.method,
      API_ROUTES.resetSingle.path,
      resetSingleOutputSchema,
      parsed.value,
      signal,
    );
  },
  setConfig: (input: z.input<typeof API_ROUTES.configSet.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.configSet.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.configSet.method,
      API_ROUTES.configSet.path,
      configSetOutputSchema,
      parsed.value,
      signal,
    );
  },
  unsetConfig: (input: z.input<typeof API_ROUTES.configUnset.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.configUnset.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.configUnset.method,
      API_ROUTES.configUnset.path,
      configUnsetOutputSchema,
      parsed.value,
      signal,
    );
  },
  setCredential: (input: z.input<typeof API_ROUTES.credentialSet.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.credentialSet.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.credentialSet.method,
      API_ROUTES.credentialSet.path,
      credentialSetOutputSchema,
      parsed.value,
      signal,
    );
  },
  deleteCredential: (input: z.input<typeof API_ROUTES.credentialDelete.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.credentialDelete.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.credentialDelete.method,
      API_ROUTES.credentialDelete.path,
      credentialDeleteOutputSchema,
      parsed.value,
      signal,
    );
  },
  downloadWhisperModel: (input: z.input<typeof API_ROUTES.whisperModelDownload.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.whisperModelDownload.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.whisperModelDownload.method,
      API_ROUTES.whisperModelDownload.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  deleteWhisperModel: (input: z.input<typeof API_ROUTES.whisperModelDelete.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.whisperModelDelete.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.whisperModelDelete.method,
      API_ROUTES.whisperModelDelete.path,
      whisperModelDeleteOutputSchema,
      parsed.value,
      signal,
    );
  },
  useWhisperModel: (input: z.input<typeof API_ROUTES.whisperModelUse.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.whisperModelUse.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.whisperModelUse.method,
      API_ROUTES.whisperModelUse.path,
      whisperModelUseOutputSchema,
      parsed.value,
      signal,
    );
  },
  installWhisperRuntime: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.whisperRuntimeInstall.method,
      API_ROUTES.whisperRuntimeInstall.path,
      jobAcceptedOutputSchema,
      {},
      signal,
    ),
  pullLocalAiModel: (input: z.input<typeof API_ROUTES.localAiPull.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.localAiPull.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.localAiPull.method,
      API_ROUTES.localAiPull.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  removeLocalAiModel: (input: z.input<typeof API_ROUTES.localAiRm.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.localAiRm.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.localAiRm.method,
      API_ROUTES.localAiRm.path,
      localAiRmOutputSchema,
      parsed.value,
      signal,
    );
  },
  stopLocalAiDaemon: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.localAiDaemonStop.method,
      API_ROUTES.localAiDaemonStop.path,
      localAiDaemonStopOutputSchema,
      {},
      signal,
    ),
  cancelJob: (input: z.input<typeof API_ROUTES.jobCancel.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.jobCancel.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.jobCancel.method,
      API_ROUTES.jobCancel.path,
      jobCancelOutputSchema,
      parsed.value,
      signal,
    );
  },
  indexStatus: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.indexStatus.method,
      API_ROUTES.indexStatus.path,
      indexStatusOutputSchema,
      undefined,
      signal,
    ),
  indexRebuild: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.indexRebuild.method,
      API_ROUTES.indexRebuild.path,
      indexRebuildOutputSchema,
      {},
      signal,
    ),
  indexForget: (input: z.input<typeof API_ROUTES.indexForget.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.indexForget.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.indexForget.method,
      API_ROUTES.indexForget.path,
      indexForgetOutputSchema,
      parsed.value,
      signal,
    );
  },
  indexRelocateRoot: (input: z.input<typeof API_ROUTES.indexRelocateRoot.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.indexRelocateRoot.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.indexRelocateRoot.method,
      API_ROUTES.indexRelocateRoot.path,
      indexRelocateRootOutputSchema,
      parsed.value,
      signal,
    );
  },
  listTags: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tagsList.method,
      API_ROUTES.tagsList.path,
      tagsListOutputSchema,
      undefined,
      signal,
    ),
  catalogLocations: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.catalogLocations.method,
      API_ROUTES.catalogLocations.path,
      catalogLocationsOutputSchema,
      undefined,
      signal,
    ),
  libraryFacets: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.libraryFacets.method,
      API_ROUTES.libraryFacets.path,
      libraryFacetsOutputSchema,
      undefined,
      signal,
    ),
  search: (input: z.input<typeof API_ROUTES.searchQuery.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.searchQuery.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.searchQuery.method,
      queryPath(API_ROUTES.searchQuery.path, [
        ['query', parsed.value.query ?? null],
        ['broad', parsed.value.broad ? 'true' : null],
        ['tags', parsed.value.tags.length > 0 ? parsed.value.tags.join(',') : null],
        ['people', parsed.value.people.length > 0 ? parsed.value.people.join(',') : null],
        ['place', parsed.value.place ?? null],
        ['from', parsed.value.from ?? null],
        ['to', parsed.value.to ?? null],
        ['hasGps', parsed.value.hasGps === undefined ? null : String(parsed.value.hasGps)],
        ['folderId', parsed.value.folderId ?? null],
        ['hidden', parsed.value.hidden],
        ['sort', parsed.value.sort ?? null],
        ['thumbnails', parsed.value.thumbnails],
        ['limit', String(parsed.value.limit)],
        ['offset', String(parsed.value.offset)],
      ]),
      searchOutputSchema,
      undefined,
      signal,
    );
  },
  libraryCollection: (input: z.input<typeof API_ROUTES.libraryCollection.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.libraryCollection.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.libraryCollection.method,
      queryPath(API_ROUTES.libraryCollection.path, [
        ['query', parsed.value.query ?? null],
        ['broad', parsed.value.broad ? 'true' : null],
        ['tags', parsed.value.tags.length > 0 ? parsed.value.tags.join(',') : null],
        ['people', parsed.value.people.length > 0 ? parsed.value.people.join(',') : null],
        ['place', parsed.value.place ?? null],
        ['from', parsed.value.from ?? null],
        ['to', parsed.value.to ?? null],
        ['hasGps', parsed.value.hasGps === undefined ? null : String(parsed.value.hasGps)],
        ['folderId', parsed.value.folderId ?? null],
        ['sort', parsed.value.sort ?? null],
        ['media', parsed.value.media],
        ['hideUnavailable', String(parsed.value.hideUnavailable)],
        ['hidden', parsed.value.hidden],
        ['limit', String(parsed.value.limit)],
        ['cursor', parsed.value.cursor ?? null],
      ]),
      collectionOutputSchema,
      undefined,
      signal,
    );
  },
  libraryPreview: (input: z.input<typeof API_ROUTES.libraryPreview.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.libraryPreview.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.libraryPreview.method,
      queryPath(API_ROUTES.libraryPreview.path, [['fingerprint', parsed.value.fingerprint]]),
      libraryPreviewOutputSchema,
      undefined,
      signal,
    );
  },
  librarySelectionPreview: (input: z.input<typeof API_ROUTES.librarySelectionPreview.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.librarySelectionPreview.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.librarySelectionPreview.method,
      API_ROUTES.librarySelectionPreview.path,
      librarySelectionPreviewOutputSchema,
      parsed.value,
      signal,
    );
  },
  libraryHide: (input: z.input<typeof API_ROUTES.libraryHide.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.libraryHide.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.libraryHide.method,
      API_ROUTES.libraryHide.path,
      libraryHideOutputSchema,
      parsed.value,
      signal,
    );
  },
  libraryUnhide: (input: z.input<typeof API_ROUTES.libraryUnhide.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.libraryUnhide.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.libraryUnhide.method,
      API_ROUTES.libraryUnhide.path,
      libraryUnhideOutputSchema,
      parsed.value,
      signal,
    );
  },
  libraryTrash: (input: z.input<typeof API_ROUTES.libraryTrash.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.libraryTrash.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.libraryTrash.method,
      API_ROUTES.libraryTrash.path,
      libraryTrashOutputSchema,
      parsed.value,
      signal,
    );
  },
  listVariants: (input: z.input<typeof API_ROUTES.variantsList.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.variantsList.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.variantsList.method,
      queryPath(API_ROUTES.variantsList.path, [
        ['videoPath', parsed.value.videoPath],
        ['fingerprint', parsed.value.fingerprint],
      ]),
      variantsListOutputSchema,
      undefined,
      signal,
    );
  },
  selectVariant: (input: z.input<typeof API_ROUTES.variantsSelect.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.variantsSelect.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.variantsSelect.method,
      API_ROUTES.variantsSelect.path,
      variantSelectOutputSchema,
      parsed.value,
      signal,
    );
  },
  deleteVariant: (input: z.input<typeof API_ROUTES.variantsDelete.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.variantsDelete.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.variantsDelete.method,
      API_ROUTES.variantsDelete.path,
      variantDeleteOutputSchema,
      parsed.value,
      signal,
    );
  },
  setFolderDefaultVariant: (
    input: z.input<typeof API_ROUTES.variantsFolderDefault.input>,
    signal?: AbortSignal,
  ) => {
    const parsed = parseInput(API_ROUTES.variantsFolderDefault.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.variantsFolderDefault.method,
      API_ROUTES.variantsFolderDefault.path,
      variantFolderDefaultOutputSchema,
      parsed.value,
      signal,
    );
  },
  importTranslationVariants: (
    input: z.input<typeof API_ROUTES.variantsImportTranslation.input>,
    signal?: AbortSignal,
  ) => {
    const parsed = parseInput(API_ROUTES.variantsImportTranslation.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.variantsImportTranslation.method,
      API_ROUTES.variantsImportTranslation.path,
      translationImportOutputSchema,
      parsed.value,
      signal,
    );
  },
  aliasTag: (input: z.input<typeof API_ROUTES.tagsAlias.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.tagsAlias.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.tagsAlias.method,
      API_ROUTES.tagsAlias.path,
      tagsAliasOutputSchema,
      parsed.value,
      signal,
    );
  },
  suggestTagAliases: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tagsSuggestAliases.method,
      API_ROUTES.tagsSuggestAliases.path,
      tagsSuggestAliasesOutputSchema,
      undefined,
      signal,
    ),
  faceArtifactsStatus: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.faceArtifactsStatus.method,
      API_ROUTES.faceArtifactsStatus.path,
      faceArtifactsStatusOutputSchema,
      undefined,
      signal,
    ),
  installFaceArtifacts: (input: z.input<typeof API_ROUTES.faceArtifactsInstall.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.faceArtifactsInstall.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.faceArtifactsInstall.method,
      API_ROUTES.faceArtifactsInstall.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  petArtifactsStatus: (signal?: AbortSignal) =>
    request(options, API_ROUTES.petArtifactsStatus.method, API_ROUTES.petArtifactsStatus.path, API_ROUTES.petArtifactsStatus.output, undefined, signal),
  installPetArtifacts: (input: z.input<typeof API_ROUTES.petArtifactsInstall.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.petArtifactsInstall.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.petArtifactsInstall.method, API_ROUTES.petArtifactsInstall.path, API_ROUTES.petArtifactsInstall.output, parsed.value, signal);
  },
  removePetArtifacts: (input: z.input<typeof API_ROUTES.petArtifactsRemove.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.petArtifactsRemove.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.petArtifactsRemove.method, API_ROUTES.petArtifactsRemove.path, API_ROUTES.petArtifactsRemove.output, parsed.value, signal);
  },
  petsStatus: (signal?: AbortSignal) =>
    request(options, API_ROUTES.petsStatus.method, API_ROUTES.petsStatus.path, API_ROUTES.petsStatus.output, undefined, signal),
  petsIndex: (input: z.input<typeof API_ROUTES.petsIndex.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.petsIndex.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.petsIndex.method, API_ROUTES.petsIndex.path, API_ROUTES.petsIndex.output, parsed.value, signal);
  },
  petsRecluster: (input: z.input<typeof API_ROUTES.petsRecluster.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.petsRecluster.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.petsRecluster.method, API_ROUTES.petsRecluster.path, API_ROUTES.petsRecluster.output, parsed.value, signal);
  },
  petsPurge: (input: z.input<typeof API_ROUTES.petsPurge.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.petsPurge.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.petsPurge.method, API_ROUTES.petsPurge.path, API_ROUTES.petsPurge.output, parsed.value, signal);
  },
  facesIndex: (input: z.input<typeof API_ROUTES.facesIndex.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesIndex.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.facesIndex.method,
      API_ROUTES.facesIndex.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  facesPairs: (input: z.input<typeof API_ROUTES.facesPairs.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesPairs.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.facesPairs.method, queryPath(API_ROUTES.facesPairs.path, [['limit', String(parsed.value.limit)], ['kind', parsed.value.kind]]), API_ROUTES.facesPairs.output, undefined, signal);
  },
  facesPairsDecide: (input: z.input<typeof API_ROUTES.facesPairsDecide.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesPairsDecide.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.facesPairsDecide.method, API_ROUTES.facesPairsDecide.path, API_ROUTES.facesPairsDecide.output, parsed.value, signal);
  },
  facesPairsUndo: (input: z.input<typeof API_ROUTES.facesPairsUndo.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesPairsUndo.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.facesPairsUndo.method, API_ROUTES.facesPairsUndo.path, API_ROUTES.facesPairsUndo.output, parsed.value, signal);
  },
  facesPairsImport: (input: z.input<typeof API_ROUTES.facesPairsImport.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesPairsImport.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(options, API_ROUTES.facesPairsImport.method, API_ROUTES.facesPairsImport.path, API_ROUTES.facesPairsImport.output, parsed.value, signal);
  },
  facesPeople: (input: z.input<typeof API_ROUTES.facesPeople.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesPeople.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.facesPeople.method,
      queryPath(API_ROUTES.facesPeople.path, [['kind', parsed.value.kind]]),
      facesPeopleOutputSchema,
      undefined,
      signal,
    );
  },
  facesName: (input: z.input<typeof API_ROUTES.facesName.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesName.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.facesName.method,
      API_ROUTES.facesName.path,
      facesNameOutputSchema,
      parsed.value,
      signal,
    );
  },
  facesMerge: (input: z.input<typeof API_ROUTES.facesMerge.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesMerge.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.facesMerge.method,
      API_ROUTES.facesMerge.path,
      facesMergeOutputSchema,
      parsed.value,
      signal,
    );
  },
  facesForget: (input: z.input<typeof API_ROUTES.facesForget.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesForget.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.facesForget.method,
      API_ROUTES.facesForget.path,
      facesForgetOutputSchema,
      parsed.value,
      signal,
    );
  },
  facesPurge: (input: z.input<typeof API_ROUTES.facesPurge.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesPurge.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.facesPurge.method,
      API_ROUTES.facesPurge.path,
      facesPurgeOutputSchema,
      parsed.value,
      signal,
    );
  },
  facesStatus: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.facesStatus.method,
      API_ROUTES.facesStatus.path,
      facesStatusOutputSchema,
      undefined,
      signal,
    ),
  facesRecluster: (input: z.input<typeof API_ROUTES.facesRecluster.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesRecluster.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.facesRecluster.method,
      API_ROUTES.facesRecluster.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosScan: (input: z.input<typeof API_ROUTES.photosScan.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosScan.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosScan.method,
      API_ROUTES.photosScan.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosStatus: (input: z.input<typeof API_ROUTES.photosStatus.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosStatus.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosStatus.method,
      queryPath(API_ROUTES.photosStatus.path, [['root', parsed.value.root]]),
      photosStatusOutputSchema,
      undefined,
      signal,
    );
  },
  photosForget: (input: z.input<typeof API_ROUTES.photosForget.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosForget.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosForget.method,
      API_ROUTES.photosForget.path,
      photosForgetOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosProxies: (input: z.input<typeof API_ROUTES.photosProxies.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosProxies.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosProxies.method,
      API_ROUTES.photosProxies.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosGridThumbs: (input: z.input<typeof API_ROUTES.photosGridThumbs.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosGridThumbs.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosGridThumbs.method,
      API_ROUTES.photosGridThumbs.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosProcess: (input: z.input<typeof API_ROUTES.photosProcess.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosProcess.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosProcess.method,
      API_ROUTES.photosProcess.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosGpsBackfill: (input: z.input<typeof API_ROUTES.photosGpsBackfill.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosGpsBackfill.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosGpsBackfill.method,
      API_ROUTES.photosGpsBackfill.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosImportLibra: (input: z.input<typeof API_ROUTES.photosImportLibra.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosImportLibra.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosImportLibra.method,
      API_ROUTES.photosImportLibra.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosTree: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.photosTree.method,
      API_ROUTES.photosTree.path,
      photosTreeOutputSchema,
      undefined,
      signal,
    ),
  photosFolderTree: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.photosFolderTree.method,
      API_ROUTES.photosFolderTree.path,
      photosFolderTreeOutputSchema,
      undefined,
      signal,
    ),
  photosTreeFolder: (input: z.input<typeof API_ROUTES.photosTreeFolder.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosTreeFolder.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosTreeFolder.method,
      queryPath(API_ROUTES.photosTreeFolder.path, [['folder', parsed.value.folder]]),
      photosTreeFolderOutputSchema,
      undefined,
      signal,
    );
  },
  photosList: (input: z.input<typeof API_ROUTES.photosList.input> = {}, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosList.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosList.method,
      queryPath(API_ROUTES.photosList.path, [
        ['root', parsed.value.root ?? null],
        ['offset', String(parsed.value.offset)],
        ['limit', String(parsed.value.limit)],
      ]),
      photosListOutputSchema,
      undefined,
      signal,
    );
  },
  photosDetail: (input: z.input<typeof API_ROUTES.photosDetail.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosDetail.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosDetail.method,
      queryPath(API_ROUTES.photosDetail.path, [['fingerprint', parsed.value.fingerprint]]),
      photosDetailOutputSchema,
      undefined,
      signal,
    );
  },
  photosSearch: (input: z.input<typeof API_ROUTES.photosSearch.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosSearch.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosSearch.method,
      queryPath(API_ROUTES.photosSearch.path, [
        ['query', parsed.value.query],
        ['hidden', parsed.value.hidden],
        ['limit', String(parsed.value.limit)],
        ['offset', String(parsed.value.offset)],
      ]),
      photosSearchOutputSchema,
      undefined,
      signal,
    );
  },
  photosVariantsList: (input: z.input<typeof API_ROUTES.photosVariantsList.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosVariantsList.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosVariantsList.method,
      queryPath(API_ROUTES.photosVariantsList.path, [['fingerprint', parsed.value.fingerprint]]),
      photosVariantsListOutputSchema,
      undefined,
      signal,
    );
  },
  photosVariantsSelect: (input: z.input<typeof API_ROUTES.photosVariantsSelect.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosVariantsSelect.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosVariantsSelect.method,
      API_ROUTES.photosVariantsSelect.path,
      photosVariantsSelectOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosVariantsDelete: (input: z.input<typeof API_ROUTES.photosVariantsDelete.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.photosVariantsDelete.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosVariantsDelete.method,
      API_ROUTES.photosVariantsDelete.path,
      photosVariantsDeleteOutputSchema,
      parsed.value,
      signal,
    );
  },
  photosVariantsFolderDefault: (
    input: z.input<typeof API_ROUTES.photosVariantsFolderDefault.input>,
    signal?: AbortSignal,
  ) => {
    const parsed = parseInput(API_ROUTES.photosVariantsFolderDefault.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.photosVariantsFolderDefault.method,
      API_ROUTES.photosVariantsFolderDefault.path,
      photosVariantsFolderDefaultOutputSchema,
      parsed.value,
      signal,
    );
  },
  facesExemplars: (input: z.input<typeof API_ROUTES.facesExemplars.input>, signal?: AbortSignal) => {
    const parsed = parseInput(API_ROUTES.facesExemplars.input, input);
    if (!parsed.ok) return Promise.resolve(err(parsed.error));
    return request(
      options,
      API_ROUTES.facesExemplars.method,
      API_ROUTES.facesExemplars.path,
      jobAcceptedOutputSchema,
      parsed.value,
      signal,
    );
  },
});

export type ApiClient = ReturnType<typeof createApiClient>;

export const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new ApiError(result.error);
  return result.value;
};

export class ApiError extends Error {
  readonly appError: AppError;

  constructor(appError: AppError) {
    super(appError.message);
    this.name = 'ApiError';
    this.appError = appError;
  }
}
