import type {
  DefaultError,
  MutationFunction,
  MutationFunctionContext,
  MutationKey,
  MutationOptions,
  QueryObserverOptions,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from '@tanstack/query-core';
import { type z } from 'zod';

import { API_ROUTES } from '@core/contract/index.js';

import { unwrap, type ApiClient, type ReadResult, type WriteResult } from './http.js';

export type QueryDescriptor<TQueryFnData, TQueryKey extends QueryKey> = QueryObserverOptions<
  TQueryFnData,
  DefaultError,
  TQueryFnData,
  TQueryFnData,
  TQueryKey
> & { queryFn: QueryFunction<TQueryFnData, TQueryKey> };

export interface InfiniteQueryDescriptor<TQueryFnData, TQueryKey extends QueryKey, TPageParam> {
  queryKey: TQueryKey;
  staleTime?: number;
  initialPageParam: TPageParam;
  queryFn: QueryFunction<TQueryFnData, TQueryKey, TPageParam>;
  getNextPageParam: (lastPage: TQueryFnData) => TPageParam | null | undefined;
}

type ReadCall<TQueryFnData, TQueryKey extends QueryKey> = (
  context: QueryFunctionContext<TQueryKey>,
) => Promise<ReadResult<TQueryFnData> | WriteResult<TQueryFnData>>;

type DefineQueryInput<TQueryFnData, TQueryKey extends QueryKey> = Omit<
  QueryDescriptor<TQueryFnData, TQueryKey>,
  'queryFn'
> & { call: ReadCall<TQueryFnData, TQueryKey> };

export const defineQuery = <TQueryFnData, TQueryKey extends QueryKey>(
  input: DefineQueryInput<TQueryFnData, TQueryKey>,
): QueryDescriptor<TQueryFnData, TQueryKey> => {
  const { call, ...rest } = input;
  return { ...rest, queryFn: async (context) => unwrap(await call(context)) };
};

export type MutationDescriptor<TData, TVariables> = MutationOptions<
  TData,
  DefaultError,
  TVariables
> & { mutationKey: MutationKey; mutationFn: MutationFunction<TData, TVariables> };

type WriteCall<TData, TVariables> = (variables: TVariables) => Promise<WriteResult<TData>>;

type DefineMutationInput<TData, TVariables> = Omit<
  MutationDescriptor<TData, TVariables>,
  'mutationFn'
> & { call: WriteCall<TData, TVariables> };

export const defineMutation = <TData, TVariables>(
  input: DefineMutationInput<TData, TVariables>,
): MutationDescriptor<TData, TVariables> => {
  const { call, ...rest } = input;
  return { ...rest, mutationFn: async (variables) => unwrap(await call(variables)) };
};

export type ScanInput = z.input<typeof API_ROUTES.scan.input>;
export type CatalogLockOutput = z.output<typeof API_ROUTES.catalogLockStatus.output>;
export type CatalogTreeInput = z.input<typeof API_ROUTES.catalogTree.input>;
export type CatalogTreeFolderInput = z.input<typeof API_ROUTES.catalogTreeFolder.input>;
export type CatalogFolderInput = z.input<typeof API_ROUTES.catalogFolder.input>;
export type StatusInput = z.input<typeof API_ROUTES.status.input>;
export type ConfigInput = z.input<typeof API_ROUTES.configGet.input>;
export type CheckInput = z.input<typeof API_ROUTES.check.input>;
export type JobInput = z.input<typeof API_ROUTES.jobStatus.input>;
export type BackupListInput = z.input<typeof API_ROUTES.backupList.input>;
export type BackupRunInput = z.input<typeof API_ROUTES.backupRun.input>;
export type BackupConnectInput = z.input<typeof API_ROUTES.backupConnect.input>;
export type BackupEnableInput = z.input<typeof API_ROUTES.backupEnable.input>;
export type BackupDisableInput = z.input<typeof API_ROUTES.backupDisable.input>;
export type BackupRestoreInput = z.input<typeof API_ROUTES.backupRestore.input>;
export type BackupRecoveryKeyImportInput = z.input<typeof API_ROUTES.backupRecoveryKeyImport.input>;
export type BackupStatusOutput = z.output<typeof API_ROUTES.backupStatus.output>;
export type BackupListOutput = z.output<typeof API_ROUTES.backupList.output>;
export type ProcessVideoInput = z.input<typeof API_ROUTES.process.input>;
export type ProcessDriveInput = z.input<typeof API_ROUTES.processDrive.input>;
export type GenerateThumbnailInput = z.input<typeof API_ROUTES.thumbnail.input>;
export type ThumbnailsBackfillInput = z.input<typeof API_ROUTES.thumbnails.input>;
export type ResetAllInput = z.input<typeof API_ROUTES.resetAll.input>;
export type ResetSingleInput = z.input<typeof API_ROUTES.resetSingle.input>;
export type SetConfigInput = z.input<typeof API_ROUTES.configSet.input>;
export type UnsetConfigInput = z.input<typeof API_ROUTES.configUnset.input>;
export type SetCredentialInput = z.input<typeof API_ROUTES.credentialSet.input>;
export type DeleteCredentialInput = z.input<typeof API_ROUTES.credentialDelete.input>;
export type DownloadWhisperModelInput = z.input<typeof API_ROUTES.whisperModelDownload.input>;
export type DeleteWhisperModelInput = z.input<typeof API_ROUTES.whisperModelDelete.input>;
export type UseWhisperModelInput = z.input<typeof API_ROUTES.whisperModelUse.input>;
export type PullLocalAiModelInput = z.input<typeof API_ROUTES.localAiPull.input>;
export type RemoveLocalAiModelInput = z.input<typeof API_ROUTES.localAiRm.input>;
export type CancelJobInput = z.input<typeof API_ROUTES.jobCancel.input>;
export type TestProviderInput = z.input<typeof API_ROUTES.providerTest.input>;
export type ReadinessInput = z.input<typeof API_ROUTES.readiness.input>;
export type SearchInput = z.input<typeof API_ROUTES.searchQuery.input>;
export type CollectionInput = z.input<typeof API_ROUTES.libraryCollection.input>;
export type LibraryPreviewInput = z.input<typeof API_ROUTES.libraryPreview.input>;
export type LibrarySelectionPreviewInput = z.input<typeof API_ROUTES.librarySelectionPreview.input>;
export type LibraryHideInput = z.input<typeof API_ROUTES.libraryHide.input>;
export type LibraryUnhideInput = z.input<typeof API_ROUTES.libraryUnhide.input>;
export type LibraryTrashInput = z.input<typeof API_ROUTES.libraryTrash.input>;
export type InstallFaceArtifactsInput = z.input<typeof API_ROUTES.faceArtifactsInstall.input>;
export type InstallPetArtifactsInput = z.input<typeof API_ROUTES.petArtifactsInstall.input>;
export type RemovePetArtifactsInput = z.input<typeof API_ROUTES.petArtifactsRemove.input>;
export type PetsIndexInput = z.input<typeof API_ROUTES.petsIndex.input>;
export type PetsReclusterInput = z.input<typeof API_ROUTES.petsRecluster.input>;
export type PetsPurgeInput = z.input<typeof API_ROUTES.petsPurge.input>;
export type FacesPeopleInput = z.input<typeof API_ROUTES.facesPeople.input>;
export type FacesIndexInput = z.input<typeof API_ROUTES.facesIndex.input>;
export type FacesNameInput = z.input<typeof API_ROUTES.facesName.input>;
export type FacesMergeInput = z.input<typeof API_ROUTES.facesMerge.input>;
export type FacesForgetInput = z.input<typeof API_ROUTES.facesForget.input>;
export type FacesPurgeInput = z.input<typeof API_ROUTES.facesPurge.input>;
export type FacesReclusterInput = z.input<typeof API_ROUTES.facesRecluster.input>;
export type FacesPairsInput = z.input<typeof API_ROUTES.facesPairs.input>;
export type FacesPairsOutput = z.output<typeof API_ROUTES.facesPairs.output>;
export type FacesPairsDecideInput = z.input<typeof API_ROUTES.facesPairsDecide.input>;
export type FacesPairsUndoInput = z.input<typeof API_ROUTES.facesPairsUndo.input>;
export type IndexForgetInput = z.input<typeof API_ROUTES.indexForget.input>;
export type VariantsInput = z.input<typeof API_ROUTES.variantsList.input>;
export type PhotosScanInput = z.input<typeof API_ROUTES.photosScan.input>;
export type PhotosStatusInput = z.input<typeof API_ROUTES.photosStatus.input>;
export type PhotosForgetInput = z.input<typeof API_ROUTES.photosForget.input>;
export type PhotosProxiesInput = z.input<typeof API_ROUTES.photosProxies.input>;
export type PhotosGridThumbsInput = z.input<typeof API_ROUTES.photosGridThumbs.input>;
export type PhotosProcessInput = z.input<typeof API_ROUTES.photosProcess.input>;
export type PhotosListInput = z.input<typeof API_ROUTES.photosList.input>;
export type PhotosTreeFolderInput = z.input<typeof API_ROUTES.photosTreeFolder.input>;
export type PhotosDetailInput = z.input<typeof API_ROUTES.photosDetail.input>;
export type SelectVariantInput = z.input<typeof API_ROUTES.variantsSelect.input>;
export type DeleteVariantInput = z.input<typeof API_ROUTES.variantsDelete.input>;
export type SetFolderDefaultVariantInput = z.input<typeof API_ROUTES.variantsFolderDefault.input>;
export type PhotosVariantsListInput = z.input<typeof API_ROUTES.photosVariantsList.input>;
export type PhotosVariantsSelectInput = z.input<typeof API_ROUTES.photosVariantsSelect.input>;
export type IndexStatusOutput = z.output<typeof API_ROUTES.indexStatus.output>;
export type JobOutput = z.output<typeof API_ROUTES.jobStatus.output>;
export type SearchOutput = z.output<typeof API_ROUTES.searchQuery.output>;
export type CollectionOutput = z.output<typeof API_ROUTES.libraryCollection.output>;
export type LibraryFacetsOutput = z.output<typeof API_ROUTES.libraryFacets.output>;
export type LibrarySelectionPreviewOutput = z.output<typeof API_ROUTES.librarySelectionPreview.output>;
export type LibraryTrashOutput = z.output<typeof API_ROUTES.libraryTrash.output>;
export type TagsListOutput = z.output<typeof API_ROUTES.tagsList.output>;
export type CatalogLocationsOutput = z.output<typeof API_ROUTES.catalogLocations.output>;

export const healthScopes = {
  all: () => ['health'] as const,
};

export const catalogLockScopes = {
  all: () => ['catalog-lock'] as const,
};

export const scanScopes = {
  all: () => ['scan'] as const,
  folder: (input: z.output<typeof API_ROUTES.scan.input>) =>
    ['scan', 'folder', input.folder, input.cached ? 'cached' : 'filesystem'] as const,
};

export const catalogTreeScopes = {
  all: () => ['catalog-tree'] as const,
  folder: (input: z.output<typeof API_ROUTES.catalogTree.input>) =>
    ['catalog-tree', 'folder', input.folder] as const,
};

export const catalogTreeFolderScopes = {
  all: () => ['catalog-tree-folder'] as const,
  folder: (input: z.output<typeof API_ROUTES.catalogTreeFolder.input>) =>
    ['catalog-tree-folder', 'folder', input.folder] as const,
};

export type CatalogTreeAbsentInput = z.input<typeof API_ROUTES.catalogTreeAbsent.input>;

export const catalogFolderScopes = {
  all: () => ['catalog-folder'] as const,
  folder: (input: z.output<typeof API_ROUTES.catalogFolder.input>) =>
    ['catalog-folder', 'folder', input.folder] as const,
};

export const catalogTreeAbsentScopes = {
  all: () => ['catalog-tree-absent'] as const,
  folder: (input: z.output<typeof API_ROUTES.catalogTreeAbsent.input>) =>
    ['catalog-tree-absent', 'folder', input.folder] as const,
};

export const statusScopes = {
  all: () => ['status'] as const,
  folder: (input: z.output<typeof API_ROUTES.status.input>) => ['status', 'folder', input.folder ?? null] as const,
};

export const configScopes = {
  all: () => ['config'] as const,
  entry: (input: z.output<typeof API_ROUTES.configGet.input>) =>
    ['config', 'folder', input.folder ?? null, input.key === null ? 'all' : 'key', input.key] as const,
};

export const providerScopes = {
  all: () => ['providers'] as const,
};

export const modelsWhisperScopes = {
  all: () => ['models', 'whisper'] as const,
};

export const whisperRuntimeScopes = {
  all: () => ['models', 'whisper-runtime'] as const,
};

export const localAiRequirementsScopes = {
  all: () => ['models', 'local-ai', 'requirements'] as const,
};

export const doctorScopes = {
  all: () => ['doctor'] as const,
};

export const readinessScopes = {
  all: () => ['readiness'] as const,
  target: (input: z.output<typeof API_ROUTES.readiness.input>) =>
    ['readiness', input.scope === 'home' ? 'home' : 'folder', input.folder ?? null] as const,
};

export const checkScopes = {
  all: () => ['check'] as const,
  folder: (input: z.output<typeof API_ROUTES.check.input>) => ['check', 'folder', input.folder] as const,
};

export const jobScopes = {
  all: () => ['jobs'] as const,
  list: () => ['jobs', 'list'] as const,
  detail: (input: z.output<typeof API_ROUTES.jobStatus.input>) => ['jobs', 'detail', input.jobId] as const,
};

export const searchScopes = {
  all: () => ['search'] as const,
  query: (input: z.output<typeof API_ROUTES.searchQuery.input>) => [
    'search',
    input.query ?? null,
    input.tags,
    input.people,
    input.place ?? null,
    input.from ?? null,
    input.to ?? null,
    input.hasGps ?? null,
    input.folderId ?? null,
    input.hidden,
    input.sort ?? null,
    input.thumbnails,
    input.limit,
    input.offset,
  ] as const,
};

export const collectionScopes = {
  all: () => ['libraryCollection'] as const,
  query: (input: z.output<typeof API_ROUTES.libraryCollection.input>) => [
    'libraryCollection',
    input.query ?? null,
    input.tags,
    input.people,
    input.place ?? null,
    input.from ?? null,
    input.to ?? null,
    input.hasGps ?? null,
    input.folderId ?? null,
    input.sort ?? null,
    input.media,
    input.hideUnavailable,
    input.hidden,
    input.limit,
    input.cursor ?? null,
  ] as const,
  infinite: (input: z.output<typeof API_ROUTES.libraryCollection.input>, pageSession?: string) => [
    'libraryCollection',
    'infinite',
    pageSession ?? null,
    input.query ?? null,
    input.tags,
    input.people,
    input.place ?? null,
    input.from ?? null,
    input.to ?? null,
    input.hasGps ?? null,
    input.folderId ?? null,
    input.sort ?? null,
    input.media,
    input.hideUnavailable,
    input.hidden,
    input.limit,
  ] as const,
};

export const invalidateCollectionQueries = (client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> }): Promise<void> =>
  client.invalidateQueries({ queryKey: collectionScopes.all() });

export const invalidateLibraryVisibilityConsumers = async (
  client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> },
): Promise<void> => {
  await Promise.all([
    client.invalidateQueries({ queryKey: collectionScopes.all() }),
    client.invalidateQueries({ queryKey: searchScopes.all() }),
    client.invalidateQueries({ queryKey: scanScopes.all() }),
    client.invalidateQueries({ queryKey: catalogTreeScopes.all() }),
    client.invalidateQueries({ queryKey: catalogTreeFolderScopes.all() }),
    client.invalidateQueries({ queryKey: libraryFacetsScopes.all() }),
    client.invalidateQueries({ queryKey: catalogLocationsScopes.all() }),
    client.invalidateQueries({ queryKey: facesScopes.all() }),
    client.invalidateQueries({ queryKey: photosScopes.all() }),
  ]);
};

export const invalidatePairReviewQueue = (
  client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> },
): Promise<void> => client.invalidateQueries({ queryKey: facesScopes.all() });

export const invalidatePeopleMergeConsumers = async (
  client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> },
): Promise<void> => {
  await Promise.all([
    client.invalidateQueries({ queryKey: facesScopes.all() }),
    client.invalidateQueries({ queryKey: libraryFacetsScopes.all() }),
    client.invalidateQueries({ queryKey: collectionScopes.all() }),
  ]);
};

export const invalidatePetConsumers = async (
  client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> },
): Promise<void> => {
  await invalidateQueryKeys(client, [
    petsScopes.all(),
    facesScopes.all(),
    collectionScopes.all(),
    searchScopes.all(),
    libraryFacetsScopes.all(),
    libraryPreviewScopes.all(),
    photosScopes.all(),
  ]);
};

export const tagsScopes = {
  all: () => ['tags'] as const,
};

export const catalogLocationsScopes = {
  all: () => ['catalog', 'locations'] as const,
};

export const libraryFacetsScopes = {
  all: () => ['library', 'facets'] as const,
};

export const libraryPreviewScopes = {
  all: () => ['libraryPreview'] as const,
  detail: (input: z.output<typeof API_ROUTES.libraryPreview.input>) => ['libraryPreview', input.fingerprint] as const,
};

export const librarySelectionPreviewScopes = {
  all: () => ['librarySelectionPreview'] as const,
  scope: (input: z.output<typeof API_ROUTES.librarySelectionPreview.input>) => ['librarySelectionPreview', input.scope] as const,
};

export const variantsScopes = {
  all: () => ['variants'] as const,
  target: (input: z.output<typeof API_ROUTES.variantsList.input>) => input.fingerprint === undefined
    ? ['variants', 'video-path', input.videoPath] as const
    : ['variants', 'fingerprint', input.fingerprint] as const,
};

export const faceArtifactsScopes = {
  all: () => ['models', 'faces'] as const,
};

export const petArtifactsScopes = {
  all: () => ['models', 'pets'] as const,
};

export const petsScopes = {
  all: () => ['pets'] as const,
  status: () => ['pets', 'status'] as const,
};

export const facesScopes = {
  all: () => ['faces'] as const,
  status: () => ['faces', 'status'] as const,
  people: (kind: z.output<typeof API_ROUTES.facesPeople.input>['kind']) => ['faces', 'people', kind] as const,
  pairs: (input: z.output<typeof API_ROUTES.facesPairs.input>) => ['faces', 'pairs', input.kind, input.limit] as const,
};

export const indexScopes = {
  all: () => ['index'] as const,
  status: () => ['index', 'status'] as const,
};

export const photosScopes = {
  all: () => ['photos'] as const,
  status: (root?: string | undefined) => ['photos', 'status', root ?? null] as const,
  tree: () => ['photos', 'tree'] as const,
  folderTree: () => ['photos', 'folder-tree'] as const,
  treeFolder: (folder: string) => ['photos', 'tree-folder', folder] as const,
  list: (root: string | undefined, offset: number) => ['photos', 'list', root ?? null, offset] as const,
  detail: (fingerprint: string) => ['photos', 'detail', fingerprint] as const,
  variants: (fingerprint: string) => ['photos', 'variants', fingerprint] as const,
};

export const invalidatePhotosQueries = (client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> }): Promise<void> =>
  client.invalidateQueries({ queryKey: photosScopes.all() });

export const backupScopes = {
  all: () => ['backup'] as const,
  status: () => ['backup', 'status'] as const,
  lists: () => ['backup', 'list'] as const,
  list: (tier: 'critical' | 'optional' | null) => ['backup', 'list', tier] as const,
};

export const invalidateBackupQueries = (client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> }): Promise<void> =>
  client.invalidateQueries({ queryKey: backupScopes.all() });

export const invalidateBackupList = (client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> }): Promise<void> =>
  client.invalidateQueries({ queryKey: backupScopes.lists() });

export const mutationScopes = {
  processVideo: () => ['processVideo'] as const,
  processDrive: () => ['processDrive'] as const,
  generateThumbnail: () => ['generateThumbnail'] as const,
  thumbnailsBackfill: () => ['thumbnailsBackfill'] as const,
  resetAll: () => ['resetAll'] as const,
  resetSingle: () => ['resetSingle'] as const,
  setConfig: () => ['setConfig'] as const,
  unsetConfig: () => ['unsetConfig'] as const,
  setCredential: () => ['setCredential'] as const,
  deleteCredential: () => ['deleteCredential'] as const,
  downloadWhisperModel: () => ['downloadWhisperModel'] as const,
  deleteWhisperModel: () => ['deleteWhisperModel'] as const,
  useWhisperModel: () => ['useWhisperModel'] as const,
  installWhisperRuntime: () => ['installWhisperRuntime'] as const,
  pullLocalAiModel: () => ['pullLocalAiModel'] as const,
  removeLocalAiModel: () => ['removeLocalAiModel'] as const,
  stopLocalAiDaemon: () => ['stopLocalAiDaemon'] as const,
  cancelJob: () => ['cancelJob'] as const,
  testProvider: () => ['testProvider'] as const,
  catalogLockRetry: () => ['catalogLockRetry'] as const,
  installFaceArtifacts: () => ['installFaceArtifacts'] as const,
  installPetArtifacts: () => ['installPetArtifacts'] as const,
  removePetArtifacts: () => ['removePetArtifacts'] as const,
  petsIndex: () => ['petsIndex'] as const,
  petsRecluster: () => ['petsRecluster'] as const,
  petsPurge: () => ['petsPurge'] as const,
  facesIndex: () => ['facesIndex'] as const,
  facesName: () => ['facesName'] as const,
  facesMerge: () => ['facesMerge'] as const,
  facesForget: () => ['facesForget'] as const,
  facesPurge: () => ['facesPurge'] as const,
  facesRecluster: () => ['facesRecluster'] as const,
  facesPairsDecide: () => ['facesPairsDecide'] as const,
  facesPairsUndo: () => ['facesPairsUndo'] as const,
  indexForget: () => ['indexForget'] as const,
  photosScan: () => ['photosScan'] as const,
  photosForget: () => ['photosForget'] as const,
  photosProxies: () => ['photosProxies'] as const,
  photosGridThumbs: () => ['photosGridThumbs'] as const,
  photosProcess: () => ['photosProcess'] as const,
  selectVariant: () => ['variants', 'select'] as const,
  deleteVariant: () => ['variants', 'delete'] as const,
  setFolderDefaultVariant: () => ['variants', 'folder-default'] as const,
  photosVariantsSelect: () => ['photos', 'variants', 'select'] as const,
  libraryHide: () => ['library', 'hide'] as const,
  libraryUnhide: () => ['library', 'unhide'] as const,
  libraryTrash: () => ['library', 'trash'] as const,
  backupRun: () => ['backup', 'run'] as const,
  backupConnect: () => ['backup', 'connect'] as const,
  backupTest: () => ['backup', 'test'] as const,
  backupEnable: () => ['backup', 'enable'] as const,
  backupDisable: () => ['backup', 'disable'] as const,
  backupRestore: () => ['backup', 'restore'] as const,
  backupRecoveryKeyExport: () => ['backup', 'recovery-key', 'export'] as const,
  backupRecoveryKeyConfirm: () => ['backup', 'recovery-key', 'confirm'] as const,
  backupRecoveryKeyImport: () => ['backup', 'recovery-key', 'import'] as const,
  backupConnectCancel: () => ['backup', 'connect', 'cancel'] as const,
};

const invalidateVariantConsumers = async (
  context: MutationFunctionContext,
): Promise<void> => {
  await Promise.all([
    context.client.invalidateQueries({ queryKey: scanScopes.all() }),
    context.client.invalidateQueries({ queryKey: searchScopes.all() }),
  ]);
};

type VariantsOutput = z.output<typeof API_ROUTES.variantsList.output>;

const updateSelectedVariant = (
  context: MutationFunctionContext,
  fingerprint: string,
  configId: string,
): void => {
  context.client.setQueriesData<VariantsOutput>({ queryKey: variantsScopes.all() }, (current) => {
    if (current === undefined || current.fingerprint !== fingerprint) return current;
    return {
      ...current,
      variants: current.variants.map((variant) => ({
        ...variant,
        selected: variant.configId === configId,
      })),
    };
  });
};

const removeCachedVariant = (
  context: MutationFunctionContext,
  fingerprint: string,
  configId: string,
  selectedConfigId: string,
): void => {
  context.client.setQueriesData<VariantsOutput>({ queryKey: variantsScopes.all() }, (current) => {
    if (current === undefined || current.fingerprint !== fingerprint) return current;
    return {
      ...current,
      variants: current.variants
        .filter((variant) => variant.configId !== configId)
        .map((variant) => ({ ...variant, selected: variant.configId === selectedConfigId })),
    };
  });
};

const updateCachedFolderDefault = (
  context: MutationFunctionContext,
  folderPath: string,
  configId: string | null,
): void => {
  context.client.setQueriesData<VariantsOutput>({ queryKey: variantsScopes.all() }, (current) => {
    if (current === undefined || current.folderPath !== folderPath || configId === null) return current;
    return { ...current, folderDefaultConfigId: configId };
  });
};

interface RefetchQuery<TData> {
  state: {
    data: TData | undefined;
  };
}

export const isTerminalJobStatus = (status: JobOutput['status'] | undefined): boolean => {
  switch (status) {
    case 'completed':
    case 'failed':
    case 'cancelled':
      return true;
    case 'queued':
    case 'running':
    case undefined:
      return false;
  }
};

export const jobProgressRefetchInterval =
  (intervalMs = 1_000) =>
  (query: RefetchQuery<JobOutput>): number | false =>
    isTerminalJobStatus(query.state.data?.status) ? false : intervalMs;

export const healthQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: healthScopes.all(),
    call: ({ signal }) => api.health(signal),
  });

export const catalogLockRefetchInterval =
  (intervalMs = 5_000) =>
  (query: RefetchQuery<CatalogLockOutput>): number | false =>
    query.state.data?.blockedBy != null ? intervalMs : false;

export const catalogLockQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: catalogLockScopes.all(),
    staleTime: 0,
    refetchInterval: catalogLockRefetchInterval(),
    call: ({ signal }) => api.catalogLockStatus(signal),
  });

export const catalogLockRetryMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.catalogLockRetry(),
    call: () => api.catalogLockRetry(),
  });

export const scanQuery = (api: ApiClient, input: ScanInput) => {
  const parsed = API_ROUTES.scan.input.parse(input);
  return defineQuery({
    queryKey: scanScopes.folder(parsed),
    call: ({ signal }) => api.scan(parsed, signal),
  });
};

export const catalogTreeQuery = (api: ApiClient, input: CatalogTreeInput) => {
  const parsed = API_ROUTES.catalogTree.input.parse(input);
  return defineQuery({
    queryKey: catalogTreeScopes.folder(parsed),
    call: ({ signal }) => api.catalogTree(parsed, signal),
  });
};

export const catalogTreeFolderQuery = (api: ApiClient, input: CatalogTreeFolderInput) => {
  const parsed = API_ROUTES.catalogTreeFolder.input.parse(input);
  return defineQuery({
    queryKey: catalogTreeFolderScopes.folder(parsed),
    call: ({ signal }) => api.catalogTreeFolder(parsed, signal),
  });
};

export const catalogFolderQuery = (api: ApiClient, input: CatalogFolderInput) => {
  const parsed = API_ROUTES.catalogFolder.input.parse(input);
  return defineQuery({
    queryKey: catalogFolderScopes.folder(parsed),
    call: ({ signal }) => api.catalogFolder(parsed, signal),
  });
};

export const catalogTreeAbsentQuery = (api: ApiClient, input: CatalogTreeAbsentInput) => {
  const parsed = API_ROUTES.catalogTreeAbsent.input.parse(input);
  return defineQuery({
    queryKey: catalogTreeAbsentScopes.folder(parsed),
    call: ({ signal }) => api.catalogTreeAbsent(parsed, signal),
  });
};

export const statusQuery = (api: ApiClient, input: StatusInput = {}) => {
  const parsed = API_ROUTES.status.input.parse(input);
  return defineQuery({
    queryKey: statusScopes.folder(parsed),
    call: ({ signal }) => api.status(parsed, signal),
  });
};

export const configQuery = (api: ApiClient, input: ConfigInput = {}) => {
  const parsed = API_ROUTES.configGet.input.parse(input);
  return defineQuery({
    queryKey: configScopes.entry(parsed),
    call: ({ signal }) => api.config(parsed, signal),
  });
};

export const providersQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: providerScopes.all(),
    call: ({ signal }) => api.providers(signal),
  });

export const modelsWhisperQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: modelsWhisperScopes.all(),
    call: ({ signal }) => api.modelsWhisper(signal),
  });

export const whisperRuntimeQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: whisperRuntimeScopes.all(),
    call: ({ signal }) => api.whisperRuntimeStatus(signal),
  });

export const localAiRequirementsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: localAiRequirementsScopes.all(),
    call: ({ signal }) => api.localAiRequirements(signal),
  });

export const doctorQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: doctorScopes.all(),
    call: ({ signal }) => api.doctor(signal),
  });

export const readinessQuery = (api: ApiClient, input: ReadinessInput = {}) => {
  const parsed = API_ROUTES.readiness.input.parse(input);
  const requestInput: ReadinessInput = {
    ...(parsed.folder === undefined ? {} : { folder: parsed.folder }),
    ...(parsed.scope === undefined ? {} : { scope: parsed.scope }),
    refresh: parsed.refresh ? 'true' : 'false',
  };
  return defineQuery({
    queryKey: readinessScopes.target(parsed),
    staleTime: 0,
    call: ({ signal }) => api.readiness(requestInput, signal),
  });
};

export const checkQuery = (api: ApiClient, input: CheckInput) => {
  const parsed = API_ROUTES.check.input.parse(input);
  return defineQuery({
    queryKey: checkScopes.folder(parsed),
    call: ({ signal }) => api.check(parsed, signal),
  });
};

export const jobQuery = (api: ApiClient, input: JobInput) => {
  const parsed = API_ROUTES.jobStatus.input.parse(input);
  return defineQuery({
    queryKey: jobScopes.detail(parsed),
    staleTime: 0,
    refetchInterval: jobProgressRefetchInterval(),
    call: ({ signal }) => api.job(parsed, signal),
  });
};

export const jobsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: jobScopes.list(),
    call: ({ signal }) => api.jobs(signal),
  });

export const searchQuery = (api: ApiClient, input: SearchInput) => {
  const parsed = API_ROUTES.searchQuery.input.parse(input);
  return defineQuery({
    queryKey: searchScopes.query(parsed),
    staleTime: 0,
    call: ({ signal }) => api.search(parsed, signal),
  });
};

export const libraryPreviewQuery = (api: ApiClient, input: LibraryPreviewInput) => {
  const result = API_ROUTES.libraryPreview.input.safeParse(input);
  return defineQuery({
    queryKey: result.success ? libraryPreviewScopes.detail(result.data) : ['libraryPreview', input.fingerprint] as const,
    call: ({ signal }) => api.libraryPreview(API_ROUTES.libraryPreview.input.parse(input), signal),
  });
};

export const librarySelectionPreviewQuery = (api: ApiClient, input: LibrarySelectionPreviewInput) => {
  const result = API_ROUTES.librarySelectionPreview.input.safeParse(input);
  return defineQuery({
    queryKey: result.success ? librarySelectionPreviewScopes.scope(result.data) : ['librarySelectionPreview', input.scope] as const,
    staleTime: 0,
    call: ({ signal }) => api.librarySelectionPreview(API_ROUTES.librarySelectionPreview.input.parse(input), signal),
  });
};

export const libraryHideMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.libraryHide(),
    call: (variables: LibraryHideInput) => api.libraryHide(variables),
    onSuccess: (_data, _variables, _context, mutationContext) =>
      invalidateLibraryVisibilityConsumers(mutationContext.client),
  });

export const libraryUnhideMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.libraryUnhide(),
    call: (variables: LibraryUnhideInput) => api.libraryUnhide(variables),
    onSuccess: (_data, _variables, _context, mutationContext) =>
      invalidateLibraryVisibilityConsumers(mutationContext.client),
  });

export const libraryTrashMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.libraryTrash(),
    call: (variables: LibraryTrashInput) => api.libraryTrash(variables),
  });

export const libraryCollectionQuery = (api: ApiClient, input: CollectionInput) => {
  const parsed = API_ROUTES.libraryCollection.input.parse(input);
  return defineQuery({
    queryKey: collectionScopes.query(parsed),
    staleTime: 0,
    call: ({ signal }) => api.libraryCollection(parsed, signal),
  });
};

export const libraryCollectionInfiniteQuery = (
  api: ApiClient,
  input: CollectionInput,
  pageSession?: string,
): InfiniteQueryDescriptor<
  CollectionOutput,
  ReturnType<typeof collectionScopes.infinite>,
  string | null
> => {
  const parsed = API_ROUTES.libraryCollection.input.parse(input);
  const scoped = API_ROUTES.libraryCollection.input.parse({ ...parsed, cursor: undefined });
  return {
    queryKey: collectionScopes.infinite(scoped, pageSession),
    staleTime: 0,
    initialPageParam: null,
    queryFn: async ({ signal, pageParam }) => {
      const pageInput = API_ROUTES.libraryCollection.input.parse({
        ...parsed,
        ...(pageParam === null ? {} : { cursor: pageParam }),
      });
      return unwrap(await api.libraryCollection(pageInput, signal));
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  };
};

export const tagsListQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tagsScopes.all(),
    call: ({ signal }) => api.listTags(signal),
  });

export const catalogLocationsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: catalogLocationsScopes.all(),
    call: ({ signal }) => api.catalogLocations(signal),
  });

export const libraryFacetsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: libraryFacetsScopes.all(),
    call: ({ signal }) => api.libraryFacets(signal),
  });

export const variantsQuery = (api: ApiClient, input: VariantsInput) => {
  const parsed = API_ROUTES.variantsList.input.parse(input);
  return defineQuery({
    queryKey: variantsScopes.target(parsed),
    staleTime: Number.POSITIVE_INFINITY,
    call: ({ signal }) => api.listVariants(parsed, signal),
  });
};

export const faceArtifactsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: faceArtifactsScopes.all(),
    call: ({ signal }) => api.faceArtifactsStatus(signal),
  });

export const petArtifactsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: petArtifactsScopes.all(),
    call: ({ signal }) => api.petArtifactsStatus(signal),
  });

export const petsStatusQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: petsScopes.status(),
    staleTime: 0,
    call: ({ signal }) => api.petsStatus(signal),
  });

export const facesStatusQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: facesScopes.status(),
    staleTime: 0,
    call: ({ signal }) => api.facesStatus(signal),
  });

export const photosStatusQuery = (api: ApiClient, input: PhotosStatusInput = {}) =>
  defineQuery({
    queryKey: photosScopes.status(input.root),
    staleTime: 0,
    call: ({ signal }) => api.photosStatus(input, signal),
  });

export const photosTreeQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: photosScopes.tree(),
    staleTime: 0,
    call: ({ signal }) => api.photosTree(signal),
  });

export const photosFolderTreeQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: photosScopes.folderTree(),
    staleTime: 0,
    call: ({ signal }) => api.photosFolderTree(signal),
  });

export const photosTreeFolderQuery = (api: ApiClient, input: PhotosTreeFolderInput) => {
  const parsed = API_ROUTES.photosTreeFolder.input.parse(input);
  return defineQuery({
    queryKey: photosScopes.treeFolder(parsed.folder),
    staleTime: 0,
    call: ({ signal }) => api.photosTreeFolder(parsed, signal),
  });
};

export const photosListQuery = (api: ApiClient, input: PhotosListInput) =>
  defineQuery({
    queryKey: photosScopes.list(input.root, input.offset === undefined ? 0 : Number(input.offset)),
    staleTime: 0,
    call: ({ signal }) => api.photosList(input, signal),
  });

export const photosDetailQuery = (api: ApiClient, input: PhotosDetailInput) =>
  defineQuery({
    queryKey: photosScopes.detail(input.fingerprint),
    staleTime: 0,
    call: ({ signal }) => api.photosDetail(input, signal),
  });

export const photosVariantsQuery = (api: ApiClient, input: PhotosVariantsListInput) =>
  defineQuery({
    queryKey: photosScopes.variants(input.fingerprint),
    staleTime: 0,
    call: ({ signal }) => api.photosVariantsList(input, signal),
  });

export const facesPeopleQuery = (api: ApiClient, input: FacesPeopleInput) => {
  const parsed = API_ROUTES.facesPeople.input.parse(input);
  return defineQuery({
    queryKey: facesScopes.people(parsed.kind),
    staleTime: 0,
    call: ({ signal }) => api.facesPeople(parsed, signal),
  });
};

export const facesPairsQuery = (api: ApiClient, input: FacesPairsInput = {}) => {
  const parsed = API_ROUTES.facesPairs.input.parse(input);
  return defineQuery({
    queryKey: facesScopes.pairs(parsed),
    staleTime: 0,
    call: ({ signal }) => api.facesPairs(parsed, signal),
  });
};

export const indexStatusQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: indexScopes.status(),
    staleTime: 0,
    call: ({ signal }) => api.indexStatus(signal),
  });

export const processVideoMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.processVideo(),
    call: (variables: ProcessVideoInput) => api.processVideo(variables),
  });

export const processDriveMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.processDrive(),
    call: (variables: ProcessDriveInput) => api.processDrive(variables),
  });

export const generateThumbnailMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.generateThumbnail(),
    call: (variables: GenerateThumbnailInput) => api.generateThumbnail(variables),
  });

export const thumbnailsBackfillMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.thumbnailsBackfill(),
    call: (variables: ThumbnailsBackfillInput) => api.thumbnails(variables),
  });

export const resetAllMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.resetAll(),
    call: (variables: ResetAllInput) => api.resetAll(variables),
  });

export const resetSingleMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.resetSingle(),
    call: (variables: ResetSingleInput) => api.resetSingle(variables),
  });

export const setConfigMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.setConfig(),
    call: (variables: SetConfigInput) => api.setConfig(variables),
  });

export const unsetConfigMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.unsetConfig(),
    call: (variables: UnsetConfigInput) => api.unsetConfig(variables),
  });

export const setCredentialMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.setCredential(),
    call: (variables: SetCredentialInput) => api.setCredential(variables),
  });

export const deleteCredentialMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.deleteCredential(),
    call: (variables: DeleteCredentialInput) => api.deleteCredential(variables),
  });

export const testProviderMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.testProvider(),
    call: (variables: TestProviderInput) => api.testProvider(variables),
  });

export const downloadWhisperModelMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.downloadWhisperModel(),
    call: (variables: DownloadWhisperModelInput) => api.downloadWhisperModel(variables),
  });

export const deleteWhisperModelMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.deleteWhisperModel(),
    call: (variables: DeleteWhisperModelInput) => api.deleteWhisperModel(variables),
  });

export const useWhisperModelMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.useWhisperModel(),
    call: (variables: UseWhisperModelInput) => api.useWhisperModel(variables),
  });

export const installWhisperRuntimeMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.installWhisperRuntime(),
    call: () => api.installWhisperRuntime(),
  });

export const pullLocalAiModelMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.pullLocalAiModel(),
    call: (variables: PullLocalAiModelInput) => api.pullLocalAiModel(variables),
  });

export const removeLocalAiModelMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.removeLocalAiModel(),
    call: (variables: RemoveLocalAiModelInput) => api.removeLocalAiModel(variables),
  });

export const stopLocalAiDaemonMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.stopLocalAiDaemon(),
    call: () => api.stopLocalAiDaemon(),
  });

export const BACKUP_RUNNING_REFETCH_MS = 2_000;

export const backupStatusRefetchInterval =
  (idleMs = 60_000, runningMs = BACKUP_RUNNING_REFETCH_MS) =>
  (query: RefetchQuery<BackupStatusOutput>): number | false => {
    const indicator = query.state.data?.indicator;
    if (indicator === undefined || indicator === 'disabled') return idleMs;
    return indicator === 'running' ? runningMs : idleMs;
  };

export const backupStatusQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: backupScopes.status(),
    staleTime: 0,
    refetchInterval: backupStatusRefetchInterval(),
    call: ({ signal }) => api.backupStatus({}, signal),
  });

export const backupListQuery = (api: ApiClient, input: BackupListInput = {}) => {
  const parsed = API_ROUTES.backupList.input.parse(input);
  return defineQuery({
    queryKey: backupScopes.list(parsed.tier),
    staleTime: 0,
    call: ({ signal }) => api.backupList(parsed, signal),
  });
};

export const backupRunMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupRun(),
    call: (variables: BackupRunInput) => api.backupRun(variables),
    onSuccess: (_data, _variables, _context, mutationContext) => invalidateBackupQueries(mutationContext.client),
  });

export const backupConnectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupConnect(),
    call: (variables: BackupConnectInput) => api.backupConnect(variables),
    onSuccess: (_data, _variables, _context, mutationContext) => invalidateBackupQueries(mutationContext.client),
  });

export const backupTestMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupTest(),
    call: () => api.backupTest(),
  });

export const backupEnableMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupEnable(),
    call: (variables: BackupEnableInput) => api.backupEnable(variables),
    onSuccess: (_data, _variables, _context, mutationContext) => invalidateBackupQueries(mutationContext.client),
  });

export const backupDisableMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupDisable(),
    call: (variables: BackupDisableInput) => api.backupDisable(variables),
    onSuccess: (_data, _variables, _context, mutationContext) => invalidateBackupQueries(mutationContext.client),
  });

export const backupRestoreMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupRestore(),
    call: (variables: BackupRestoreInput) => api.backupRestore(variables),
    onSuccess: (_data, _variables, _context, mutationContext) => invalidateBackupQueries(mutationContext.client),
  });

export const backupRecoveryKeyExportMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupRecoveryKeyExport(),
    call: () => api.backupRecoveryKeyExport(),
  });

export const backupRecoveryKeyConfirmMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupRecoveryKeyConfirm(),
    call: () => api.backupRecoveryKeyConfirm(),
  });

export const backupRecoveryKeyImportMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupRecoveryKeyImport(),
    call: (variables: BackupRecoveryKeyImportInput) => api.backupRecoveryKeyImport(variables),
    onSuccess: (_data, _variables, _context, mutationContext) => invalidateBackupQueries(mutationContext.client),
  });

export const backupConnectCancelMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.backupConnectCancel(),
    call: () => api.backupConnectCancel(),
  });

export const cancelJobMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.cancelJob(),
    call: (variables: CancelJobInput) => api.cancelJob(variables),
  });

export const installFaceArtifactsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.installFaceArtifacts(),
    call: (variables: InstallFaceArtifactsInput) => api.installFaceArtifacts(variables),
  });

export const installPetArtifactsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.installPetArtifacts(),
    call: (variables: InstallPetArtifactsInput) => api.installPetArtifacts(variables),
  });

export const removePetArtifactsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.removePetArtifacts(),
    call: (variables: RemovePetArtifactsInput) => api.removePetArtifacts(variables),
    onSuccess: (_data, _variables, _onMutateResult, context) =>
      invalidateQueryKeys(context.client, [petArtifactsScopes.all(), petsScopes.all(), doctorScopes.all()]),
  });

export const petsIndexMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.petsIndex(),
    call: (variables: PetsIndexInput) => api.petsIndex(variables),
  });

export const petsReclusterMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.petsRecluster(),
    call: (variables: PetsReclusterInput) => api.petsRecluster(variables),
  });

export const petsPurgeMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.petsPurge(),
    call: (variables: PetsPurgeInput) => api.petsPurge(variables),
    onSettled: (_data, _error, _variables, _onMutateResult, context) => invalidatePetConsumers(context.client),
  });

export const facesIndexMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.facesIndex(),
    call: (variables: FacesIndexInput) => api.facesIndex(variables),
  });

export const facesNameMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.facesName(),
    call: (variables: FacesNameInput) => api.facesName(variables),
  });

export const facesMergeMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.facesMerge(),
    call: (variables: FacesMergeInput) => api.facesMerge(variables),
  });

export const facesForgetMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.facesForget(),
    call: (variables: FacesForgetInput) => api.facesForget(variables),
  });

export const photosScanMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.photosScan(),
    call: (variables: PhotosScanInput) => api.photosScan(variables),
    onSettled: (_data, _error, _variables, _onMutateResult, context) => {
      void context.client.invalidateQueries({ queryKey: photosScopes.all() });
    },
  });

export const photosForgetMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.photosForget(),
    call: (variables: PhotosForgetInput) => api.photosForget(variables),
  });

export const photosProxiesMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.photosProxies(),
    call: (variables: PhotosProxiesInput) => api.photosProxies(variables),
    onSettled: (_data, _error, _variables, _onMutateResult, context) => {
      void context.client.invalidateQueries({ queryKey: photosScopes.all() });
    },
  });

export const photosGridThumbsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.photosGridThumbs(),
    call: (variables: PhotosGridThumbsInput) => api.photosGridThumbs(variables),
  });

export const photosProcessMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.photosProcess(),
    call: (variables: PhotosProcessInput) => api.photosProcess(variables),
    onSettled: (_data, _error, _variables, _onMutateResult, context) => {
      void context.client.invalidateQueries({ queryKey: photosScopes.all() });
    },
  });

export const photosVariantsSelectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.photosVariantsSelect(),
    call: (variables: PhotosVariantsSelectInput) => api.photosVariantsSelect(variables),
    onSettled: (_data, _error, _variables, _onMutateResult, context) => {
      void context.client.invalidateQueries({ queryKey: photosScopes.all() });
    },
  });

export const facesPurgeMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.facesPurge(),
    call: (variables: FacesPurgeInput) => api.facesPurge(variables),
  });

export const facesReclusterMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.facesRecluster(),
    call: (variables: FacesReclusterInput) => api.facesRecluster(variables),
  });

export const facesPairsDecideMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.facesPairsDecide(),
    call: (variables: FacesPairsDecideInput) => api.facesPairsDecide(variables),
  });

export const facesPairsUndoMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.facesPairsUndo(),
    call: (variables: FacesPairsUndoInput) => api.facesPairsUndo(variables),
  });

export const indexForgetMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.indexForget(),
    call: (variables: IndexForgetInput) => api.indexForget(variables),
  });

export const selectVariantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.selectVariant(),
    call: (variables: SelectVariantInput) => api.selectVariant(variables),
    onSuccess: (data, _variables, _onMutateResult, context) => {
      updateSelectedVariant(context, data.fingerprint, data.configId);
      void invalidateVariantConsumers(context);
    },
  });

export const deleteVariantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.deleteVariant(),
    call: (variables: DeleteVariantInput) => api.deleteVariant(variables),
    onSuccess: (data, _variables, _onMutateResult, context) => {
      removeCachedVariant(context, data.fingerprint, data.configId, data.selectedConfigId);
      void invalidateVariantConsumers(context);
    },
  });

export const setFolderDefaultVariantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: mutationScopes.setFolderDefaultVariant(),
    call: (variables: SetFolderDefaultVariantInput) => api.setFolderDefaultVariant(variables),
    onSuccess: (data, variables, _onMutateResult, context) => {
      updateCachedFolderDefault(context, variables.folderPath, data.defaultConfigId);
      void invalidateVariantConsumers(context);
    },
  });


export const invalidateQueryKeys = async (
  client: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<void> },
  keys: readonly QueryKey[],
): Promise<void> => {
  await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
};
