import {
  backupConnectMutation,
  backupDisableMutation,
  backupEnableMutation,
  backupListQuery,
  backupConnectCancelMutation,
  backupRecoveryKeyConfirmMutation,
  backupRecoveryKeyExportMutation,
  backupRecoveryKeyImportMutation,
  backupRestoreMutation,
  backupRunMutation,
  backupStatusQuery,
  backupTestMutation,
  cancelJobMutation,
  catalogFolderQuery,
  catalogLocationsQuery,
  catalogLockQuery,
  catalogLockRetryMutation,
  catalogTreeAbsentQuery,
  catalogTreeFolderQuery,
  catalogTreeQuery,
  checkQuery,
  configQuery,
  createApiClient,
  deleteCredentialMutation,
  deleteWhisperModelMutation,
  doctorQuery,
  downloadWhisperModelMutation,
  faceArtifactsQuery,
  facesForgetMutation,
  facesIndexMutation,
  facesMergeMutation,
  facesNameMutation,
  facesPairsDecideMutation,
  facesPairsQuery,
  facesPairsUndoMutation,
  facesPeopleQuery,
  facesPurgeMutation,
  facesReclusterMutation,
  facesStatusQuery,
  generateThumbnailMutation,
  healthQuery,
  indexForgetMutation,
  indexStatusQuery,
  installFaceArtifactsMutation,
  installPetArtifactsMutation,
  installWhisperRuntimeMutation,
  jobQuery,
  jobsQuery,
  libraryCollectionQuery,
  libraryCollectionInfiniteQuery,
  libraryFacetsQuery,
  libraryHideMutation,
  libraryPreviewQuery,
  librarySelectionPreviewQuery,
  libraryTrashMutation,
  libraryUnhideMutation,
  localAiRequirementsQuery,
  modelsWhisperQuery,
  petArtifactsQuery,
  petsIndexMutation,
  petsPurgeMutation,
  petsReclusterMutation,
  petsStatusQuery,
  removePetArtifactsMutation,
  photosDetailQuery,
  photosForgetMutation,
  photosFolderTreeQuery,
  photosGridThumbsMutation,
  photosListQuery,
  photosProcessMutation,
  photosProxiesMutation,
  photosScanMutation,
  photosStatusQuery,
  photosTreeFolderQuery,
  photosTreeQuery,
  photosVariantsQuery,
  photosVariantsSelectMutation,
  processDriveMutation,
  processVideoMutation,
  providersQuery,
  readinessQuery,
  testProviderMutation,
  pullLocalAiModelMutation,
  removeLocalAiModelMutation,
  resetAllMutation,
  resetSingleMutation,
  scanQuery,
  searchQuery,
  selectVariantMutation,
  setConfigMutation,
  unsetConfigMutation,
  setCredentialMutation,
  setFolderDefaultVariantMutation,
  statusQuery,
  stopLocalAiDaemonMutation,
  tagsListQuery,
  thumbnailsBackfillMutation,
  variantsQuery,
  useWhisperModelMutation as bindActivateWhisperModel,
  whisperRuntimeQuery,
  type BackupListInput,
  type CatalogFolderInput,
  type CatalogTreeAbsentInput,
  type CatalogTreeInput,
  type CatalogTreeFolderInput,
  type CheckInput,
  type CollectionInput,
  type ConfigInput,
  type FacesPairsInput,
  type JobInput,
  type LibraryPreviewInput,
  type LibrarySelectionPreviewInput,
  type PhotosDetailInput,
  type PhotosListInput,
  type PhotosStatusInput,
  type PhotosTreeFolderInput,
  type PhotosVariantsListInput,
  type ScanInput,
  type SearchInput,
  type ReadinessInput,
  type StatusInput,
  type VariantsInput,
} from '@core/client/index.js';
import type { DesktopApiBridge, DesktopBridge } from '@core/contract/index.js';

import { instrumentFetch, type FetchLike } from './api-log.js';

const headerRecord = (headers: HeadersInit | undefined): Record<string, string> | undefined => {
  if (headers === undefined) return undefined;
  const record: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    record[key] = value;
  });
  return record;
};

export const bridgeFetch =
  (api: DesktopApiBridge): FetchLike =>
  (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = headerRecord(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : null;
    const signal = init?.signal;
    if (signal?.aborted === true) return Promise.reject(new DOMException('Request aborted', 'AbortError'));
    const pending = api.request({
      url,
      ...(init?.method === undefined ? {} : { method: init.method }),
      ...(headers === undefined ? {} : { headers }),
      body,
    });
    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      const abort = (): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abort);
        reject(new DOMException('Request aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted === true) abort();
      void pending.then((response) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abort);
        resolve(new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        }));
      }, (error: unknown) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abort);
        reject(error);
      });
    });
  };

const noopUnsubscribe = () => undefined;

const devBridge: DesktopBridge = {
  platform: 'web',
  getAppVersion: () => Promise.resolve('dev'),
  api: { request: () => Promise.reject(new Error('desktop bridge unavailable in the browser')) },
  folder: {
    showPicker: () => Promise.resolve(null),
    getCurrent: () => Promise.resolve(null),
    setCurrent: () => Promise.resolve(),
    getRecent: () => Promise.resolve([]),
    removeRecent: () => Promise.resolve(),
    clearRecent: () => Promise.resolve(),
    onChanged: () => noopUnsubscribe,
  },
  revealInFinder: () => Promise.resolve(true),
  window: { close: () => undefined, minimize: () => undefined, maximize: () => undefined },
  menu: { on: () => noopUnsubscribe },
  onboarding: { getCompleted: () => Promise.resolve(true), setCompleted: () => Promise.resolve() },
  app: { relaunch: () => Promise.resolve() },
};

const realBridge: DesktopBridge | undefined =
  typeof window === 'undefined' || typeof window.desktopBridge === 'undefined'
    ? undefined
    : window.desktopBridge;

export const bridge: DesktopBridge = realBridge ?? devBridge;

const rawFetch: FetchLike =
  realBridge === undefined ? (input, init) => fetch(input, init) : bridgeFetch(realBridge.api);

const apiClient = createApiClient({ baseUrl: '', fetchImpl: instrumentFetch(rawFetch) });

export const actions = {
  health: healthQuery(apiClient),
  status: (input?: StatusInput) => statusQuery(apiClient, input),
  catalogLock: catalogLockQuery(apiClient),
  catalogLockRetry: catalogLockRetryMutation(apiClient),
  modelsWhisper: modelsWhisperQuery(apiClient),
  faceArtifacts: faceArtifactsQuery(apiClient),
  petArtifacts: petArtifactsQuery(apiClient),
  whisperRuntime: whisperRuntimeQuery(apiClient),
  localAiRequirements: localAiRequirementsQuery(apiClient),
  doctor: doctorQuery(apiClient),
  providers: providersQuery(apiClient),
  testProvider: testProviderMutation(apiClient),
  readiness: (input?: ReadinessInput) => readinessQuery(apiClient, input),
  jobs: jobsQuery(apiClient),
  backupStatus: backupStatusQuery(apiClient),
  backupList: (input: BackupListInput = {}) => backupListQuery(apiClient, input),
  backupRun: backupRunMutation(apiClient),
  backupConnect: backupConnectMutation(apiClient),
  backupTest: backupTestMutation(apiClient),
  backupEnable: backupEnableMutation(apiClient),
  backupDisable: backupDisableMutation(apiClient),
  backupRestore: backupRestoreMutation(apiClient),
  backupRecoveryKeyExport: backupRecoveryKeyExportMutation(apiClient),
  backupRecoveryKeyConfirm: backupRecoveryKeyConfirmMutation(apiClient),
  backupRecoveryKeyImport: backupRecoveryKeyImportMutation(apiClient),
  backupConnectCancel: backupConnectCancelMutation(apiClient),
  scan: (input: ScanInput) => scanQuery(apiClient, input),
  catalogTree: (input: CatalogTreeInput) => catalogTreeQuery(apiClient, input),
  catalogTreeFolder: (input: CatalogTreeFolderInput) => catalogTreeFolderQuery(apiClient, input),
  catalogFolder: (input: CatalogFolderInput) => catalogFolderQuery(apiClient, input),
  catalogLocations: catalogLocationsQuery(apiClient),
  catalogTreeAbsent: (input: CatalogTreeAbsentInput) => catalogTreeAbsentQuery(apiClient, input),
  search: (input: SearchInput) => searchQuery(apiClient, input),
  libraryCollection: (input: CollectionInput) => libraryCollectionQuery(apiClient, input),
  libraryCollectionInfinite: (input: CollectionInput, pageSession?: string) =>
    libraryCollectionInfiniteQuery(apiClient, input, pageSession),
  libraryFacets: libraryFacetsQuery(apiClient),
  libraryPreview: (input: LibraryPreviewInput) => libraryPreviewQuery(apiClient, input),
  librarySelectionPreview: (input: LibrarySelectionPreviewInput) => librarySelectionPreviewQuery(apiClient, input),
  libraryHide: libraryHideMutation(apiClient),
  libraryUnhide: libraryUnhideMutation(apiClient),
  libraryTrash: libraryTrashMutation(apiClient),
  variants: (input: VariantsInput) => variantsQuery(apiClient, input),
  selectVariant: selectVariantMutation(apiClient),
  setFolderDefaultVariant: setFolderDefaultVariantMutation(apiClient),
  tagsList: tagsListQuery(apiClient),
  facesStatus: facesStatusQuery(apiClient),
  indexStatus: indexStatusQuery(apiClient),
  facesPeople: facesPeopleQuery(apiClient, { kind: 'face' }),
  petsPeople: facesPeopleQuery(apiClient, { kind: 'pet' }),
  petsStatus: petsStatusQuery(apiClient),
  facesPairs: (input: FacesPairsInput = {}) => facesPairsQuery(apiClient, input),
  config: (input?: ConfigInput) => configQuery(apiClient, input),
  check: (input: CheckInput) => checkQuery(apiClient, input),
  job: (input: JobInput) => jobQuery(apiClient, input),
  processVideo: processVideoMutation(apiClient),
  processDrive: processDriveMutation(apiClient),
  generateThumbnail: generateThumbnailMutation(apiClient),
  thumbnailsBackfill: thumbnailsBackfillMutation(apiClient),
  resetAll: resetAllMutation(apiClient),
  resetSingle: resetSingleMutation(apiClient),
  setConfig: setConfigMutation(apiClient),
  unsetConfig: unsetConfigMutation(apiClient),
  setCredential: setCredentialMutation(apiClient),
  deleteCredential: deleteCredentialMutation(apiClient),
  downloadWhisperModel: downloadWhisperModelMutation(apiClient),
  deleteWhisperModel: deleteWhisperModelMutation(apiClient),
  useWhisperModel: bindActivateWhisperModel(apiClient),
  installWhisperRuntime: installWhisperRuntimeMutation(apiClient),
  installFaceArtifacts: installFaceArtifactsMutation(apiClient),
  facesIndex: facesIndexMutation(apiClient),
  facesName: facesNameMutation(apiClient),
  facesMerge: facesMergeMutation(apiClient),
  facesForget: facesForgetMutation(apiClient),
  facesPurge: facesPurgeMutation(apiClient),
  facesRecluster: facesReclusterMutation(apiClient),
  facesPairsDecide: facesPairsDecideMutation(apiClient),
  facesPairsUndo: facesPairsUndoMutation(apiClient),
  installPetArtifacts: installPetArtifactsMutation(apiClient),
  removePetArtifacts: removePetArtifactsMutation(apiClient),
  petsIndex: petsIndexMutation(apiClient),
  petsRecluster: petsReclusterMutation(apiClient),
  petsPurge: petsPurgeMutation(apiClient),
  pullLocalAiModel: pullLocalAiModelMutation(apiClient),
  removeLocalAiModel: removeLocalAiModelMutation(apiClient),
  stopLocalAiDaemon: stopLocalAiDaemonMutation(apiClient),
  cancelJob: cancelJobMutation(apiClient),
  indexForget: indexForgetMutation(apiClient),
  photosStatus: (input?: PhotosStatusInput) => photosStatusQuery(apiClient, input),
  photosTree: photosTreeQuery(apiClient),
  photosFolderTree: photosFolderTreeQuery(apiClient),
  photosTreeFolder: (input: PhotosTreeFolderInput) => photosTreeFolderQuery(apiClient, input),
  photosList: (input: PhotosListInput) => photosListQuery(apiClient, input),
  photosDetail: (input: PhotosDetailInput) => photosDetailQuery(apiClient, input),
  photosScan: photosScanMutation(apiClient),
  photosProxies: photosProxiesMutation(apiClient),
  photosGridThumbs: photosGridThumbsMutation(apiClient),
  photosForget: photosForgetMutation(apiClient),
  photosProcess: photosProcessMutation(apiClient),
  photosVariants: (input: PhotosVariantsListInput) => photosVariantsQuery(apiClient, input),
  photosVariantsSelect: photosVariantsSelectMutation(apiClient),
};

declare global {
  interface Window {
    desktopBridge: DesktopBridge;
  }
}
