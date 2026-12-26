import type { BackupErrorCode, BackupPhase } from '@core/domain/index.js';

import type { AnalyzerErrorMessages } from '../lib/analyzer-error-message.js';

export type Locale = 'en' | 'pl';

export type PetCopyKey =
  | 'title'
  | 'subtitle'
  | 'indexFaces'
  | 'indexFacesNoIndexableMedia'
  | 'indexFacesFacesOff'
  | 'modelsMissingTitle'
  | 'modelsMissingBody'
  | 'modelsMissingBanner'
  | 'noFaceGroupingsTitle'
  | 'runIndexingInAnalysis'
  | 'recluster'
  | 'minObservationThreshold'
  | 'minObservationHint'
  | 'otherPeopleTile'
  | 'otherPeopleOpen'
  | 'otherPeopleScope'
  | 'backToMainPeople'
  | 'renameGrouping'
  | 'displayName'
  | 'mergeGroupings'
  | 'mergeBody'
  | 'mergeNameChoice'
  | 'mergeSelectHint'
  | 'pairReviewOpen'
  | 'pairReviewQuestion'
  | 'pairReviewDifferentCaption'
  | 'pairReviewConfirmTitle'
  | 'pairReviewConfirmBody'
  | 'pairReviewEmptyBody'
  | 'pairReviewCrop'
  | 'pairReviewScope'
  | 'mediaEmptyTitle'
  | 'mediaEmptyBody'
  | 'loadFailedTitle'
  | 'deleteFaceGrouping'
  | 'deleteFaceGroupingBody'
  | 'loadingPeople'
  | 'rename'
  | 'hidePersonFiles'
  | 'trashPersonFiles'
  | 'personSelectionSummary'
  | 'skipSharedWithOtherPeople'
  | 'hiddenPersonFilesLog'
  | 'hidePersonFilesFailedLog'
  | 'trashPersonFilesLog'
  | 'trashPersonFilesFailedLog'
  | 'personMediaEmpty'
  | 'indexingFacesLog'
  | 'indexUpdatedLog'
  | 'indexFacesFailedLog'
  | 'renamedGroupingLog'
  | 'renameGroupingFailedLog'
  | 'mergedGroupingsLog'
  | 'mergeGroupingsFailedLog'
  | 'deletedGroupingLog'
  | 'deleteGroupingFailedLog'
  | 'reclusterLog'
  | 'reclusteredLog'
  | 'reclusterFailedLog';

export interface Dictionary {
  locale: Locale;
  common: {
    save: string;
    cancel: string;
    close: string;
    back: string;
    next: string;
    saved: string;
    openSettings: string;
    ok: string;
    revealInFinder: string;
    revealFailed: string;
    aspectPortraitLabel: string;
    aspectPanoramaLabel: string;
    copyToClipboard: string;
    copied: string;
    copyFailed: string;
    retry: string;
    autocompleteClear: string;
    autocompleteOpen: string;
    autocompleteClose: string;
    autocompleteNoOptions: string;
  };
  language: {
    stepTitle: string;
    stepDescription: string;
    uiLabel: string;
    uiHelper: string;
    outputLabel: string;
    outputHelper: string;
    tagLabel: string;
    tagHelper: string;
    optionAuto: string;
    optionEnglish: string;
    optionPolish: string;
  };
  settings: {
    languageSectionTitle: string;
    savedToast: string;
  };
  appFrame: {
    sidebarHeading: string;
    sidebarHeadingPhotos: string;
    hideSidebar: string;
    showSidebar: string;
    modeLibrary: string;
    modeAnalysis: string;
    subnavCollection: string;
    subnavPeople: string;
    subnavMap: string;
    modeSwitcherLabel: string;
    subnavLabel: string;
    mediaToggleLabel: string;
    terminalTitle: string;
    terminalRaw: string;
    terminalCopy: string;
    terminalClear: string;
    terminalCollapse: string;
    terminalExpand: string;
    terminalEmpty: string;
    terminalDropped: (count: number) => string;
    terminalScrollToBottom: string;
  };
  appHeader: {
    settings: string;
    models: string;
    prerequisites: string;
  };
  batchToolbar: {
    analyzeScope: string;
    thisFolder: string;
    wholeTree: string;
    scopeToggleNoVideoSubfolders: string;
    scopeToggleNoPhotoSubfolders: string;
    scopeToggleBusy: string;
    batchWaitHint: string;
    processingCount: (current: number, total: number) => string;
    stop: string;
    analyzeAll: (count: number) => string;
    analyzeUpTo: (count: number) => string;
    analyzeSkipsErrored: (count: number) => string;
  };
  catalog: {
    noFolderSelected: string;
    openFolderHint: string;
    generatingThumbnails: string;
    lockedBy: (processName: string, pid: number) => string;
    retryLock: string;
    folderCounts: (pending: number, processed: number) => string;
    folderCountsWithDuplicates: (pending: number, processed: number, duplicates: number) => string;
    unknownFolderCounts: (videoCount: number) => string;
    duplicateBadge: string;
    duplicateTooltip: (canonicalPath: string) => string;
    largeRunWarningTitle: string;
    largeRunWarningBody: (count: number) => string;
    largeRunCommandLabel: string;
    skipped: string;
    genericScanError: string;
    scanningFolder: string;
    noVideosFound: string;
    noVideosInFolder: (subfolderCount: number) => string;
    switchToWholeTree: string;
    absentSectionTitle: string;
    absentLastSeen: (date: string) => string;
    forgetEntry: string;
    forgetEntryConfirmTitle: string;
    forgetEntryConfirmBody: (name: string) => string;
    forgetEntryConfirm: string;
  };
  details: {
    welcomeTitle: string;
    welcomeBody: string;
    photosWelcomeBody: string;
    gettingStarted: string;
    gettingStartedSteps: readonly string[];
    photosGettingStartedSteps: readonly string[];
    videoTags: string;
    videoInformation: string;
    photoInformation: string;
    duration: string;
    unknown: string;
    size: string;
    location: string;
    coordinates: string;
    showOnMap: string;
    summary: string;
    suggestedFilename: string;
    estimatedGeminiCost: (amount: number, model: string, pricingMode: string) => string;
    noSummaryAvailable: string;
    extractedFrames: (count: number) => string;
    frame: (index: number) => string;
    transcript: string;
    fullAiAnalysis: string;
    analyzeVideo: string;
    analyzeAction: string;
    analyzingButton: string;
    analyzeHint: string;
    processingIncomplete: string;
    incompleteHint: string;
    processingButton: string;
    continueAnalysis: string;
    processingFailed: string;
    retrying: string;
    retryAnalysis: string;
    duplicateTitle: string;
    duplicateExplanation: string;
    duplicateCanonicalLabel: string;
    analyzeAnyway: string;
    navigateToOriginal: string;
    variants: {
      title: string;
      count: (count: number) => string;
      selected: string;
      legacySettingsUnknown: string;
      translation: string;
      configuredLabel: (analyzer: string, transcription: string, frames: string) => string;
      nativeTranscription: string;
      localTranscription: (model: string) => string;
      apiTranscription: (model: string) => string;
      transcriptionSkipped: string;
      frameCount: (count: number) => string;
      frameRate: (intervalSeconds: number, min: number, max: number) => string;
      noFrames: string;
      frameExtractionDisabled: string;
      useAsSelected: string;
      selectionImpact: string;
      compare: string;
      compareTitle: string;
      backToDetails: string;
      configurationId: (configId: string) => string;
      outputLanguage: (language: string) => string;
      promptVersion: (version: number) => string;
      videoDuration: (duration: string) => string;
      estimatedCost: (amount: number) => string;
      notRecorded: string;
      newVariant: string;
      existingVariant: string;
      analysisState: (label: string, state: string) => string;
      createNewVariant: string;
      rerunExistingVariant: string;
      setFolderDefault: string;
      folderDefault: string;
      loading: string;
      loadError: string;
      retry: string;
      actionError: string;
    };
    status: {
      analyzing: string;
      completed: (available: { transcript: boolean; frames: boolean }) => string;
      error: string;
      pending: string;
      framesExtracted: string;
      audioExtracted: string;
      transcribed: string;
      analyzed: string;
      notTracked: string;
    };
  };
  analysisEmptyState: {
    selectVideo: string;
    selectPhoto: string;
    noVideos: string;
    noPhotos: string;
  };
  search: {
    genericError: string;
    searchingCatalog: string;
    noResultsFound: string;
    resultCount: (count: number) => string;
    resultsFor: (query: string) => string;
    driveNotConnected: string;
    fileMissing: string;
    multipleVariants: (count: number) => string;
    back: string;
  };
  wizard: {
    stepLabels: {
      welcome: string;
      language: string;
      analyzer: string;
      transcription: string;
      faces: string;
      downloads: string;
      readiness: string;
      done: string;
    };
    nextLabels: {
      getStarted: string;
      continue: string;
      installAndContinue: string;
      finish: string;
    };
    setupWizard: string;
    configureLater: string;
    back: string;
    welcome: {
      title: string;
      body: string;
      privacy: string;
    };
    analyzer: {
      title: string;
      familyLabel: string;
      local: string;
      api: string;
      harness: string;
      gemini: string;
      geminiModel: string;
      geminiPrivacy: string;
      localAppleSiliconWarning: string;
      localModel: string;
      recommendedForThisMac: string;
      installedSuffix: string;
      downloadGb: (gb: number) => string;
      baseUrl: string;
      model: string;
      apiKey: string;
      inputPrice: string;
      outputPrice: string;
      installed: string;
      installedVersion: (version: string) => string;
      notDetected: string;
      checking: string;
    };
    transcription: {
      title: string;
      managedLabel: string;
      managedDescription: string;
      ownLabel: string;
      ownDescription: string;
      apiLabel: string;
      apiDescription: string;
      skipLabel: string;
      skipDescription: string;
      nativeSkipNotice: string;
      whisperModel: string;
      installedSuffix: string;
      buildToolsWarning: (tools: string) => string;
      whisperBinaryPath: string;
      openAiApiKey: string;
      openAiApiKeyHelper: string;
    };
    faces: {
      title: string;
      localModels: string;
      peopleIndex: string;
      enableLabel: string;
    };
    downloads: {
      title: string;
      done: string;
      failed: string;
      none: string;
    };
    readiness: {
      title: string;
      checking: string;
      ready: string;
      notReady: string;
    };
    done: {
      title: string;
      incomplete: string;
      skip: string;
      ready: string;
    };
    controller: {
      noHarnessAvailable: string;
      analyzerSaved: string;
      whisperBinaryPathRequired: string;
      transcriptionSaved: string;
      facesSaved: string;
      downloadFailed: string;
      downloadingLocalModel: (tag: string) => string;
      buildingManagedWhisperRuntime: string;
      downloadingWhisperModel: (model: string) => string;
      downloadingFaceModels: string;
      whisperModelActive: (model: string) => string;
    };
    checklist: {
      dependencyNames: Record<string, string>;
      dependencyDescriptions: Record<string, string>;
      checkedSystemDependency: string;
      fixInTranscription: string;
      configuredAnalyzer: (providerId: string) => string;
      configuredAnalyzerDescription: string;
      backToAnalyzer: string;
      configuredWhisperModel: (model: string) => string;
      configuredWhisperModelDescription: string;
      useModel: (model: string) => string;
      downloadModel: (model: string) => string;
      configuredTranscriptionApi: string;
      configuredTranscriptionApiDescription: string;
    };
  };
  models: {
    managerTitle: string;
    whisperModelsTitle: string;
    checkingWhisperRuntime: string;
    runtimeStatus: (source: string | null, path: string | null) => string;
    installing: string;
    install: string;
    runtimeNotInstalled: string;
    managedBuildRequires: (tools: string) => string;
    loadingModels: string;
    retry: string;
    diskSpaceUsed: (usage: string) => string;
    active: string;
    downloaded: string;
    clickToActivate: string;
    activate: string;
    notDownloaded: string;
    delete: string;
    download: string;
    localAiTitle: string;
    localAiDescription: string;
    yourMac: string;
    appleSilicon: string;
    recommended: string;
    loadingLocalAi: string;
    compatible: string;
    needsRam: (gb: number) => string;
    appleSiliconRequired: string;
    downloadGb: (gb: number) => string;
    downloading: string;
    deleteModelTitle: string;
    deleteModelText: (modelName: string | null) => string;
    pack: {
      sectionTitle: string;
      titles: { face: string; pet: string };
      states: { installed: string; missing: string; damaged: string };
      size: (mib: number) => string;
      install: string;
      reinstall: string;
      remove: string;
      actionName: (action: string, title: string) => string;
      downloading: (title: string) => string;
      installing: (title: string) => string;
      installed: (title: string) => string;
      installFailed: (message: string) => string;
      removed: (title: string) => string;
      removePetsTitle: string;
      removePetsBody: (mib: number) => string;
      inUse: string;
    };
    terminal: {
      downloadingWhisper: (model: string) => string;
      whisperDownloaded: (model: string) => string;
      failedDownload: (model: string, message: string) => string;
      downloadedToast: (model: string) => string;
      settingActive: (model: string) => string;
      modelActive: (model: string) => string;
      failedActivate: (model: string, message: string) => string;
      deletingModel: (model: string) => string;
      modelDeleted: (model: string) => string;
      deletedToast: (model: string) => string;
      failedDelete: (model: string, message: string) => string;
      downloadingLocalAi: (tag: string, gb: number) => string;
      localAiReady: (tag: string) => string;
      failedLocalAiDownload: (tag: string, message: string) => string;
      removingLocalAi: (tag: string) => string;
      removedLocalAi: (tag: string) => string;
      failedLocalAiRemove: (tag: string, message: string) => string;
      buildingWhisperRuntime: string;
      whisperRuntimeReady: string;
      failedWhisperRuntimeInstall: (message: string) => string;
      unknownError: string;
    };
  };
  prerequisites: {
    title: string;
    checking: string;
    retry: string;
    allSatisfied: string;
    missingCount: (count: number) => string;
    selectedFolderConfiguration: string;
    selectedFolderReady: string;
    mustBeConfigured: (pieces: string, count?: number) => string;
    systemDependencies: string;
    warningsTitle: string;
    close: string;
    checkAgain: string;
    available: string;
    version: (version: string) => string;
    notFound: string;
    dependencyDisplayNames: Record<string, string>;
  };
  readinessNotice: {
    title: string;
    missing: (pieces: string, count?: number) => string;
    openSettings: string;
    openSetupWizard: string;
  };
  processing: {
    driveRunStarted: (folders: number, files: number) => string;
    driveFolderStarted: (path: string, files: number) => string;
    driveFolderDone: (path: string, done: number, skipped: number, duplicatesSkipped: number, failed: number) => string;
    driveFileSkipped: (filename: string) => string;
    driveDuplicateSkipped: (filename: string) => string;
    driveSnapshotSkipped: (folder: string) => string;
    driveRunComplete: (
      foldersDone: number,
      foldersTotal: number,
      done: number,
      skipped: number,
      duplicatesSkipped: number,
      failed: number,
      estimatedCostUsd: number | null,
      costedFiles: number,
    ) => string;
    driveBudgetCapReached: (month: string, estimatedSpendUsd: number, budgetUsd: number) => string;
    driveBatchSubmitted: (requestCount: number, reattached: boolean) => string;
    driveBatchPoll: (state: string, requestCount: number) => string;
    driveBatchCompleted: (succeeded: number, failed: number) => string;
    driveBatchUploadsRetained: (retained: number) => string;
    driveBatchOrphanJobs: (jobNames: readonly string[]) => string;
    driveBatchModelChanged: (jobModel: string, resolvedModel: string) => string;
    driveBatchWaiting: (requestCount: number) => string;
    progressLine: (percentage: number, label: string) => string;
    fileProgressLine: (current: number, total: number, label: string, filename: string) => string;
    error: (message: string) => string;
    analysisCompleted: (filename: string) => string;
    cancelledByUser: string;
    processingFailed: string;
    processingDidNotFinish: string;
    setupIncomplete: string;
    startingAnalysis: (filename: string) => string;
    noPendingVideos: string;
    analysisBusy: string;
    batchStart: (count: number) => string;
    batchCancelled: (processed: number, total: number) => string;
    batchProcessing: (current: number, total: number, filename: string) => string;
    duplicateSkipped: (filename: string) => string;
    batchComplete: string;
    successCount: (count: number) => string;
    duplicateSkippedCount: (count: number) => string;
    failedCount: (count: number) => string;
    folderTreeCompleted: string;
    driveProcessingFailed: string;
    driveProcessingDidNotFinish: string;
    driveStart: (root: string) => string;
    stoppingDrive: string;
    cancellingCurrentAndBatch: string;
    cancellingAnalysis: string;
    cancelWillApplyOnStart: string;
    cancelRequestFailed: (message: string) => string;
    stepLabels: Record<string, string>;
  };
  people: {
    disabledTitle: string;
    disabledBody: string;
    emptyTitle: string;
    emptyBody: string;
    title: string;
    subtitle: string;
    mergeSelected: string;
    indexFaces: string;
    indexFacesNoIndexableMedia: string;
    indexFacesFacesOff: string;
    localFaceGroupingOffTitle: string;
    localFaceGroupingOffBody: string;
    modelsMissingTitle: string;
    modelsMissingBody: string;
    modelsMissingBanner: string;
    installModels: string;
    noFaceGroupingsTitle: string;
    noFolderBody: string;
    runIndexingBody: string;
    runIndexingInAnalysis: string;
    dangerArea: string;
    dangerBody: string;
    recluster: string;
    reclusterDryRun: string;
    reclusterConfirm: string;
    reclusterConfirmWithNames: (count: number) => string;
    reclusterDryRunBody: string;
    reclusterNamesBody: string;
    sortFrequent: string;
    sortOrder: string;
    minObservationThreshold: (count: number) => string;
    minObservationThresholdAria: string;
    minObservationButton: (count: number) => string;
    minObservationHint: string;
    otherPeopleTile: (people: number, observations: number) => string;
    otherPeopleOpen: string;
    otherPeopleScope: string;
    backToMainPeople: string;
    reclusterPeopleBefore: string;
    reclusterPeopleAfter: string;
    reclusterReassigned: string;
    reclusterUnassigned: string;
    reclusterWithoutExemplar: string;
    reclusterNamesDropped: string;
    reclusterNamesCarried: string;
    reclusterMustLink: string;
    reclusterCannotLink: string;
    reclusterConstraintConflicts: string;
    reclusterConstraintsStale: string;
    reclusterNameConflicts: string;
    reclusterLargestClusters: string;
    reclusterNoClusters: string;
    deleteAllFaceData: string;
    renameGrouping: string;
    displayName: string;
    personName: (index: number) => string;
    mergeGroupings: string;
    mergeBody: (count: number, target: string) => string;
    mergeNameChoice: string;
    mergeSelectHint: string;
    pairReviewOpen: (count: number, more: boolean) => string;
    pairReviewQuestion: string;
    pairReviewPosition: (index: number, total: number) => string;
    pairReviewTruncated: (limit: number) => string;
    pairReviewSame: string;
    pairReviewDifferent: string;
    pairReviewSkip: string;
    pairReviewKeyHint: (key: string) => string;
    pairReviewUndo: string;
    pairReviewMerging: string;
    pairReviewSaving: string;
    pairReviewDifferentCaption: string;
    pairReviewNotUndoable: string;
    pairReviewConfirmTitle: string;
    pairReviewConfirmBody: (first: string, second: string) => string;
    pairReviewEmptyTitle: string;
    pairReviewEmptyBody: string;
    pairReviewCrop: (name: string) => string;
    pairReviewSkipCaption: string;
    pairReviewScope: string;
    pairReviewDoneTitle: string;
    pairReviewDoneBody: (count: number) => string;
    selectionCount: (count: number) => string;
    hiddenSelectionCount: (count: number) => string;
    clearSelection: string;
    mergeSelectedNames: (names: string) => string;
    mediaEmptyTitle: string;
    mediaEmptyBody: string;
    showAllMedia: string;
    loadFailedTitle: string;
    merge: string;
    deleteFaceGrouping: string;
    deleteFaceGroupingBody: string;
    deleteAllFaceDataBody: string;
    deleteAll: string;
    loadingPeople: string;
    selectPerson: (name: string) => string;
    observationCount: (count: number) => string;
    videoObservationCount: (count: number) => string;
    photoObservationCount: (count: number) => string;
    videoFileCount: (count: number) => string;
    photoFileCount: (count: number) => string;
    frameObservationCount: (count: number) => string;
    rename: string;
    delete: string;
    previewFiles: string;
    searchInLibrary: string;
    hidePersonFiles: string;
    trashPersonFiles: string;
    personSelectionTitle: (name: string) => string;
    personSelectionSummary: (total: number, shared: number) => string;
    personHideActionSummary: (count: number) => string;
    personTrashActionSummary: (count: number) => string;
    skipSharedWithOtherPeople: string;
    hidePersonConfirm: string;
    hiddenPersonFilesLog: (name: string) => string;
    hidePersonFilesFailedLog: string;
    trashPersonFilesLog: (name: string) => string;
    trashPersonFilesFailedLog: string;
    personMediaSection: string;
    personMediaEmpty: string;
    moreActions: (name: string) => string;
    installingModelsLog: string;
    modelsInstalledLog: string;
    installModelsFailedLog: string;
    indexingFacesLog: string;
    indexUpdatedLog: string;
    indexFacesFailedLog: string;
    renamedGroupingLog: (name: string) => string;
    renameGroupingFailedLog: string;
    mergedGroupingsLog: string;
    mergeGroupingsFailedLog: string;
    deletedGroupingLog: string;
    deleteGroupingFailedLog: string;
    deletedAllFaceDataLog: string;
    deleteAllFaceDataFailedLog: string;
    reclusterDryRunLog: string;
    reclusterDryRunReadyLog: string;
    reclusterDryRunFailedLog: string;
    reclusterLog: string;
    reclusteredLog: string;
    reclusterFailedLog: string;
    reclusterReportUnavailable: string;
  };
  pets: Pick<Dictionary['people'], PetCopyKey> & {
    switchLabel: string;
    petName: (index: number) => string;
    species: { dog: string; cat: string };
    groupsHint: string;
    lookingTitle: string;
    lookingBody: string;
    nothingFoundTitle: string;
    nothingFoundBody: string;
    indexOpenFolder: string;
    indexNoFolder: string;
    indexNoPack: string;
    offBanner: string;
    fileProgress: (current: number, total: number) => string;
    regroupTitle: string;
    regroupBody: string;
    mediaLoadFailed: string;
    chip: (displayName: string) => string;
  };
  map: {
    title: string;
    subtitle: string;
    loading: string;
    coverage: (located: number, total: number) => string;
    coveragePhotos: (located: number, total: number) => string;
    emptyTitle: string;
    emptyBody: string;
    canvasLabel: string;
    clusterLabel: (count: number) => string;
    zoomIn: string;
    zoomOut: string;
    resetView: string;
    showPhotosInCollection: string;
    openPreview: string;
    coordinates: string;
    source: {
      camera: string;
      timeline: string;
      manual: string;
    };
    interval: {
      visit: string;
      activity: string;
      path: string;
    };
    accuracy: (meters: number) => string;
    place: string;
    mediaFilterLabel: string;
    mediaEmptyTitle: string;
    mediaEmptyBody: string;
  };
  settingsModal: {
    title: string;
    selectFolderFirst: string;
    loadFailed: string;
    loading: string;
    secondsValue: (seconds: number) => string;
    frameSamplingMode: string;
    frameSamplingFixed: string;
    frameSamplingRate: string;
    frameRateInterval: string;
    frameRateMin: string;
    frameRateMax: string;
    frameRateIntervalInvalid: (max: number) => string;
    frameRateHelper: string;
    frameCount: string;
    frameCountValue: (count: number) => string;
    frameCountHelper: string;
    transcriptionMode: string;
    transcriptionLanguage: string;
    whisperModel: string;
    customWhisperPath: string;
    customWhisperPathHelper: string;
    whisperApiBaseUrl: string;
    whisperApiBaseUrlHelper: string;
    whisperApiModel: string;
    openAiWhisperApiKey: string;
    openAiWhisperApiKeyHelper: string;
    analyzerTimeout: string;
    analyzerTimeoutHelper: string;
    facesSectionTitle: string;
    analyzerSectionTitle: string;
    renameSectionTitle: string;
    renameHelper: string;
    apiCostUsageCharged: string;
    apiCostEstimate: (cost: string) => string;
    apiCostRateEstimate: (cost: string, max: number) => string;
    facesEnableLabel: string;
    facesHelper: string;
    facesDisableHelper: string;
    facesPairScopeLabel: string;
    facesPairScopeHelper: string;
    facesPairScopeCareful: string;
    facesPairScopeStandard: string;
    facesPairScopeWide: string;
    petsSectionTitle: string;
    petsEnableLabel: string;
    petsHelper: string;
    petsDisableHelper: string;
    petsPurge: string;
    petsPurgeBody: string;
    petsPurged: string;
    petsPurgeFailed: string;
    geminiBatchSectionTitle: string;
    geminiBatchEnableLabel: string;
    geminiBatchHelper: string;
    geminiBudgetSectionTitle: string;
    geminiBudgetLabel: string;
    geminiBudgetHelper: string;
    geminiBudgetInvalid: string;
    geminiSpendReadout: (month: string, estimatedCostUsd: string, entries: number) => string;
    geminiSpendUnknown: string;
    skipAutoRename: string;
    runSetupWizard: string;
    reset: string;
    saving: string;
    savingKeychainHint: string;
    whisperModes: {
      local: { label: string; description: string };
      api: { label: string; description: string };
      skip: { label: string; description: string };
    };
    whisperModels: {
      tiny: { label: string; description: string };
      base: { label: string; description: string };
      small: { label: string; description: string };
      medium: { label: string; description: string };
      'large-v3': { label: string; description: string };
      'large-v3-turbo': { label: string; description: string };
    };
  };
  settingsAnalyzer: {
    aiAnalyzer: string;
    claudeCli: string;
    localOllama: string;
    openAiCompatibleApi: string;
    localModel: string;
    recommendedSuffix: string;
    installedSuffix: string;
    unsupportedHint: string;
    notDownloadedHint: string;
    baseUrl: string;
    model: string;
    apiCredential: string;
    inputPrice: string;
    outputPrice: string;
    geminiNativeVideo: string;
    geminiModel: string;
    geminiPrivacy: string;
    forgetCredential: string;
  };
  credentials: {
    savedKeychain: string;
    savedFile: string;
    clearedKeychain: string;
    clearedFile: string;
    clearedBoth: string;
    keychainRetained: string;
    keychainUnavailable: string;
    notStored: string;
    entryUnreadable: string;
    entryUnreadableRetained: string;
  };
  backup: {
    sectionTitle: string;
    sectionHelper: string;
    enableLabel: string;
    statusConnected: (account: string) => string;
    statusNotConnected: string;
    lastBackup: (date: string) => string;
    lastBackupNever: string;
    nextDue: (date: string) => string;
    nextDueUnknown: string;
    runNow: string;
    running: string;
    optionalTierLabel: string;
    optionalTierHelper: string;
    keepLastLabel: string;
    keepWeeklyLabel: string;
    retentionHelper: string;
    stepperTitle: string;
    stepProvider: string;
    stepConnect: string;
    stepRecoveryKey: string;
    providerGoogle: string;
    providerGoogleHelper: string;
    providerServiceAccount: string;
    providerServiceAccountHelper: string;
    connectGoogle: string;
    connectWaiting: string;
    connectCancel: string;
    sharedDriveIdLabel: string;
    sharedDriveIdHelper: string;
    keyJsonLabel: string;
    keyJsonHelper: string;
    importKeyJson: string;
    testConnection: string;
    connectionReport: (account: string, folder: string) => string;
    recoveryKeyHelper: string;
    exportRecoveryKey: string;
    recoveryKeyExported: (path: string) => string;
    recoveryKeyFingerprint: (fingerprint: string) => string;
    recoveryKeySavedCheckbox: string;
    existingArchivesWarning: string;
    importRecoveryKeyLabel: string;
    importRecoveryKey: string;
    recoveryKeyImported: (fingerprint: string) => string;
    acknowledgeUnreadableArchives: string;
    finish: string;
    listTitle: string;
    tierFilterLabel: string;
    listEmpty: string;
    listLoading: string;
    tierFilterAll: string;
    tierCritical: string;
    tierOptional: string;
    backupRow: (date: string, size: string, appVersion: string) => string;
    restore: string;
    restoreUnsupported: (appVersion: string) => string;
    restoreDialogTitle: string;
    restoreDialogOverwrite: string;
    restoreDialogPreRestore: string;
    restoreDialogRelaunch: string;
    restoreRecoveryKeyLabel: string;
    restoreRecoveryKeyHelper: string;
    restoreRecoveryKeyMismatchHelper: string;
    restoreConfirm: string;
    restoreConfirmAgain: string;
    restoreRunning: (phase: string) => string;
    restoreFailedNothingChanged: string;
    indicatorLabel: string;
    indicatorIdle: (date: string) => string;
    indicatorFailed: string;
    phases: Record<BackupPhase, string>;
    errorMessages: Record<BackupErrorCode, string>;
  };
  durability: {
    indicatorLabel: string;
    indicatorDetail: string;
  };
  errors: AnalyzerErrorMessages;
  folderBar: {
    openFolder: string;
    checking: string;
    recentFolders: string;
    folderActions: string;
    clearRecent: string;
  };
  mediaStatus: {
    incomplete: string;
    analyzed: string;
    failed: string;
    pending: string;
    notTracked: string;
    processing: string;
  };
  nestedDbDialog: {
    title: string;
    bodyBefore: string;
    bodyAfter: string;
  };
  batchSummary: {
    title: string;
    successful: (count: number) => string;
    failed: (count: number) => string;
    duplicatesSkipped: (count: number) => string;
    failedVideos: string;
    unknownError: string;
  };
  driveSummary: {
    title: string;
    folders: (count: number) => string;
    analyzed: (count: number) => string;
    skipped: (count: number) => string;
    duplicatesSkipped: (count: number) => string;
    failed: (count: number) => string;
    estimatedCost: (files: number) => string;
  };
  harnessModelPicker: {
    model: string;
    default: string;
    customEscapeHatch: string;
    customModelId: string;
    unvalidated: string;
    reasoningEffort: string;
    effortDefault: string;
  };
  cancelDialog: {
    batchTitle: string;
    singleTitle: string;
    batchBody: string;
    batchAlert: string;
    singleBody: string;
    singleAlert: string;
    photoTitle: string;
    photoBody: string;
    photoAlert: string;
    continueProcessing: string;
    stopBatch: string;
    cancelAnalysis: string;
  };
  photos: {
    scanStartedLog: string;
    scanCompletedLog: string;
    scanFailedLog: string;
    emptyNoPhotos: string;
    generateProxiesAction: string;
    generateProxiesStartedLog: string;
    generateProxiesCompletedLog: string;
    generateProxiesFailedLog: string;
    proxiesPendingStrip: string;
    unknownDate: string;
    duplicatesBadge: (count: number) => string;
    missingBadge: string;
    proxyFailedTooltip: string;
    noProxyYet: string;
    openPreview: string;
    viewerClose: string;
    viewerPrevious: string;
    viewerNext: string;
    detailCamera: string;
    detailLens: string;
    detailDimensions: string;
    detailExposure: string;
    detailIso: string;
    detailAperture: string;
    detailRating: string;
    detailCaptured: string;
    capturedSourceExifOffset: string;
    capturedSourceExifGpsTime: string;
    capturedSourceExifLocalAssumed: string;
    capturedSourceFileMtime: string;
    detailAlsoAt: (count: number) => string;
    analyzeAction: string;
    analyzeCompletedLog: string;
    analyzeCompletedWithFailuresLog: (analysed: number, failed: number) => string;
    analyzeAllFailedLog: (failed: number) => string;
    analyzeFileFailedLog: (path: string) => string;
    analyzeFailedLog: string;
    analyzeProgress: (current: number, total: number) => string;
    analyzeProgressFolders: (folderIndex: number, foldersTotal: number, current: number, total: number) => string;
    cancelAnalysisAction: string;
    analysisCancelled: string;
    analysisNone: string;
    analysisFailedTitle: string;
    analyzeAgainAction: string;
    analyzeUnavailable: string;
    detailDescription: string;
    detailScene: string;
    detailQuality: string;
    detailTags: string;
    detailVariant: string;
    provenanceProviderLocal: string;
    provenanceProviderApi: string;
    provenanceProviderHarness: string;
    provenanceImported: string;
    provenanceLanguageAuto: string;
    provenanceLanguageEnglish: string;
    provenanceLanguagePolish: string;
    variantPickerLabel: string;
    variantAutomatic: string;
    scenePeople: string;
    sceneLandscape: string;
    sceneUrban: string;
    sceneIndoor: string;
    sceneFood: string;
    sceneDocument: string;
    sceneScreenshot: string;
    sceneAnimal: string;
    sceneVehicle: string;
    sceneEvent: string;
    sceneObject: string;
    sceneOther: string;
    qualityGood: string;
    qualityBlurry: string;
    qualityDark: string;
    qualityOverexposed: string;
    qualityOther: string;
  };
  photosSidebar: {
    noFolderTitle: string;
    noFolderBody: string;
    autoScanningBody: string;
    badgeProxyFailed: string;
    badgeExifMissing: string;
    badgeMissing: string;
    loadMore: string;
    treeFolderCounts: (photoCount: number, analysedCount: number) => string;
  };
  library: {
    title: string;
    subtitle: string;
    countHeader: (shown: number, total: number) => string;
    searchPlaceholder: string;
    broadSearch: string;
    broadSearchTooltip: string;
    recentSearches: string;
    topTags: string;
    removeRecentSearch: (label: string) => string;
    loadingLibrary: string;
    loadMore: string;
    noRecordingDate: string;
    emptyCatalogTitle: string;
    emptyCatalogBody: string;
    emptyCatalogAction: string;
    noMatchTitle: (query: string) => string;
    noMatchBody: string;
    noMatchNamed: (parts: string) => string;
    noMatchClearAction: string;
    offlineFolderBadge: string;
    missingBadge: string;
    thumbnailUnavailable: string;
    videoBadge: string;
    photoBadge: string;
    gridLabel: string;
    mediaEmptyTitle: string;
    mediaEmptyBody: string;
    showAllMedia: string;
    filterDatePresetCustom: string;
    personMediaLoadFailed: string;
    refreshingResults: string;
    openInAnalysis: string;
    copyPath: string;
    groupByDate: string;
    groupByFolder: string;
    filterTags: string;
    filterPeople: string;
    filterPlace: string;
    filterFolder: string;
    filterFrom: string;
    filterTo: string;
    filterDatePlaceholder: string;
    filterDateInvalid: string;
    filterHasGps: string;
    filterHasGpsAny: string;
    filterHasGpsWith: string;
    filterHasGpsWithout: string;
    filterClearAll: string;
    filterDatePreset: string;
    filterDatePresetAny: string;
    filterDatePresetThisYear: string;
    filterDatePresetLastYear: string;
    chipHasGps: string;
    chipNoGps: string;
    chipPerson: (displayName: string) => string;
    chipFolder: (displayName: string) => string;
    chipDateRange: (from: string, to: string) => string;
    chipDateFrom: (from: string) => string;
    chipDateTo: (to: string) => string;
    sortLabel: string;
    sortCapturedDesc: string;
    sortCapturedAsc: string;
    sortNameAsc: string;
    sortRelevance: string;
    sortRelevanceUnavailableTooltip: string;
    groupByFolderUnavailableTooltip: string;
    hideUnavailable: string;
    hideUnavailableTooltip: string;
    hiddenFilter: string;
    hiddenEmptyTitle: string;
    hiddenEmptyBody: string;
    selectAll: string;
    clearSelection: string;
    selectionCount: (count: number) => string;
    hideSelected: string;
    restoreSelected: string;
    trashSelected: string;
    hideItem: string;
    restoreItem: string;
    trashDialogTitle: string;
    trashDialogCount: (total: number, videos: number, photos: number) => string;
    trashDialogHiddenCount: (hidden: number) => string;
    trashDialogErases: string;
    trashDialogRoots: string;
    trashDialogRootCount: (count: number) => string;
    trashDialogConfirmCheckbox: string;
    trashDialogConfirm: string;
    trashDialogReadOnlyTitle: string;
    trashDialogReadOnlyBody: string;
    trashDialogOfflineTitle: string;
    trashDialogOfflineBody: string;
    trashDialogLoading: string;
    trashDialogNoPreview: string;
    trashStarted: string;
    trashFailed: string;
    trashIncompleteCounts: (trashed: number, failed: number, notAttempted: number) => string;
    hideFailed: string;
    restoreFailed: string;
    mediaAll: string;
    mediaVideo: string;
    mediaPhoto: string;
    videoOnlyFilterNotice: (parts: string) => string;
    viewerClose: string;
    viewerPrevious: string;
    viewerNext: string;
  };
  preview: {
    offline: string;
    missing: string;
    openInAnalysis: string;
  };
}

export const en: Dictionary = {
  locale: 'en',
  common: {
    save: 'Save',
    cancel: 'Cancel',
    close: 'Close',
    back: 'Back',
    next: 'Next',
    saved: 'Saved',
    openSettings: 'Open Settings',
    ok: 'OK',
    revealInFinder: 'Reveal in Finder',
    revealFailed: 'Could not reveal this file: it is outside every known catalog folder.',
    aspectPortraitLabel: 'Portrait orientation',
    aspectPanoramaLabel: 'Panoramic aspect ratio',
    copyToClipboard: 'Copy to clipboard',
    copied: 'Copied',
    copyFailed: 'Could not copy to the clipboard',
    retry: 'Retry',
    autocompleteClear: 'Clear',
    autocompleteOpen: 'Open',
    autocompleteClose: 'Close',
    autocompleteNoOptions: 'No options',
  },
  language: {
    stepTitle: 'Language',
    stepDescription: 'Choose the interface language and the language for generated descriptions and filenames. You can change both later in Settings.',
    uiLabel: 'App language',
    uiHelper: 'Language of the desktop app interface.',
    outputLabel: 'Description language',
    outputHelper: 'Language the AI writes descriptions and filenames in.',
    tagLabel: 'Tag language',
    tagHelper: 'Language the AI writes tags in. Follows the description language unless you set it.',
    optionAuto: 'Automatic (follows the app language)',
    optionEnglish: 'English',
    optionPolish: 'Polish',
  },
  settings: {
    languageSectionTitle: 'Language',
    savedToast: 'Settings saved',
  },
  appFrame: {
    sidebarHeading: 'Videos',
    sidebarHeadingPhotos: 'Photos',
    hideSidebar: 'Hide',
    showSidebar: 'Show',
    modeLibrary: 'Library',
    modeAnalysis: 'Analysis',
    subnavCollection: 'Collection',
    subnavPeople: 'People',
    subnavMap: 'Map',
    modeSwitcherLabel: 'App mode',
    subnavLabel: 'Library surface',
    mediaToggleLabel: 'Analysis media',
    terminalTitle: 'Terminal',
    terminalRaw: 'Raw',
    terminalCopy: 'Copy',
    terminalClear: 'Clear',
    terminalCollapse: 'Collapse',
    terminalExpand: 'Expand',
    terminalEmpty: 'No output yet. Run an analysis to see job progress here.',
    terminalDropped: (count) => `Dropped earlier lines: ${String(count)}`,
    terminalScrollToBottom: 'Scroll to bottom',
  },
  appHeader: {
    settings: 'Settings',
    models: 'Models',
    prerequisites: 'Prerequisites',
  },
  batchToolbar: {
    analyzeScope: 'Analyze scope',
    thisFolder: 'This folder',
    wholeTree: 'Whole tree',
    scopeToggleNoVideoSubfolders: 'This folder has no subfolders with videos.',
    scopeToggleNoPhotoSubfolders: 'This folder has no subfolders with photos.',
    scopeToggleBusy: 'The analysis scope cannot be changed while another task is running.',
    batchWaitHint: 'Results usually arrive in minutes, but the API allows up to 24 hours.',
    processingCount: (current, total) => `Processing ${current} of ${total}`,
    stop: 'Stop',
    analyzeAll: (count) => `Analyze All (${count})`,
    analyzeUpTo: (count) => `Analyze All (up to ${count})`,
    analyzeSkipsErrored: (count) =>
      `${count} failed ${count === 1 ? 'file is' : 'files are'} not retried here — open one and use “Analyze again”.`,
  },
  catalog: {
    noFolderSelected: 'No folder selected',
    openFolderHint: 'Open a folder to catalog its videos.',
    generatingThumbnails: 'Generating thumbnails…',
    lockedBy: (processName, pid) => `Catalog locked by ${processName} PID ${pid}`,
    retryLock: 'Retry',
    folderCounts: (pending, processed) => `${pending} pending · ${processed} done`,
    folderCountsWithDuplicates: (pending, processed, duplicates) =>
      `${pending} pending · ${processed} done · ${duplicates} ${duplicates === 1 ? 'duplicate' : 'duplicates'}`,
    unknownFolderCounts: (videoCount) => `${videoCount} ${videoCount === 1 ? 'video' : 'videos'}`,
    duplicateBadge: 'Duplicate',
    duplicateTooltip: (canonicalPath) => `Duplicate of ${canonicalPath}`,
    largeRunWarningTitle: 'Large folder tree',
    largeRunWarningBody: (count) => `${count} videos found. Analysis at this scale is better run from the CLI, and the initial scan may take a while.`,
    largeRunCommandLabel: 'Copy CLI command',
    skipped: 'Skipped',
    genericScanError: 'Could not scan this folder.',
    scanningFolder: 'Scanning folder…',
    noVideosFound: 'No videos found',
    noVideosInFolder: (subfolderCount) => `No videos in this folder — ${String(subfolderCount)} in subfolders.`,
    switchToWholeTree: 'Switch to Whole tree',
    absentSectionTitle: 'Previously cataloged, now absent',
    absentLastSeen: (date) => `Last seen ${date}`,
    forgetEntry: 'Forget',
    forgetEntryConfirmTitle: 'Forget catalog entry',
    forgetEntryConfirmBody: (name) => `Permanently remove ${name} from the catalog? This deletes its analysis and search data. It cannot be undone.`,
    forgetEntryConfirm: 'Forget',
  },
  details: {
    welcomeTitle: 'Welcome to AI Video Cataloger',
    welcomeBody: 'Select a folder containing videos to get started. The app analyzes your videos locally to generate summaries, transcriptions, and smart file names.',
    photosWelcomeBody: 'Select a folder containing photos to get started. The app scans your photos locally, builds fast previews, and generates descriptions and tags.',
    gettingStarted: 'Getting Started',
    gettingStartedSteps: [
      'Click "Open Folder" to select a folder with video files',
      'The sidebar will show all detected videos',
      'Select a video to view details and analysis results',
      'Click "Analyze" to process individual videos',
      'Terminal output shows real-time progress',
    ],
    photosGettingStartedSteps: [
      'Click "Open Folder" to select a folder with photos',
      'The sidebar will scan and list all detected photos',
      'Select a photo to inspect its preview, EXIF data, and analysis',
      'Click "Analyze" to generate descriptions and tags',
    ],
    videoTags: 'Video tags',
    videoInformation: 'Video Information',
    photoInformation: 'Photo Information',
    duration: 'Duration',
    unknown: 'Unknown',
    size: 'Size',
    location: 'Location',
    coordinates: 'Coordinates',
    showOnMap: 'Show on map',
    summary: 'Summary',
    suggestedFilename: 'Suggested filename:',
    estimatedGeminiCost: (amount, model, pricingMode) =>
      `Estimated Gemini cost: $${amount.toFixed(4)} USD · ${model} · ${pricingMode}`,
    noSummaryAvailable: 'No summary available. Run the analysis again to generate it.',
    extractedFrames: (count) => `Extracted Frames (${count})`,
    frame: (index) => `Frame ${index}`,
    transcript: 'Transcript',
    fullAiAnalysis: 'Full AI Analysis',
    analyzeVideo: 'Analyze Video',
    analyzeAction: 'Analyze',
    analyzingButton: 'Analyzing…',
    analyzeHint: 'This will extract frames, transcribe audio, and generate a summary using AI.',
    processingIncomplete: 'Processing Incomplete',
    incompleteHint: 'A previous processing attempt was interrupted. Click the button below to restart.',
    processingButton: 'Processing…',
    continueAnalysis: 'Continue Analysis',
    processingFailed: 'Processing Failed',
    retrying: 'Retrying…',
    retryAnalysis: 'Retry Analysis',
    duplicateTitle: 'Duplicate file',
    duplicateExplanation: 'This file has the same content as another video already in your catalog, so it is not analyzed automatically.',
    duplicateCanonicalLabel: 'Original file',
    analyzeAnyway: 'Analyze anyway',
    navigateToOriginal: 'Go to original',
    variants: {
      title: 'Analysis variants',
      count: (count) => `${count} ${count === 1 ? 'variant' : 'variants'}`,
      selected: 'Selected',
      legacySettingsUnknown: 'Settings partly unknown',
      translation: 'Translation',
      configuredLabel: (analyzer, transcription, frames) => `${analyzer} - ${transcription} - ${frames}`,
      nativeTranscription: 'native transcript',
      localTranscription: (model) => `Local Whisper (${model})`,
      apiTranscription: (model) => `Whisper API (${model})`,
      transcriptionSkipped: 'No transcription',
      frameCount: (count) => `${count} ${count === 1 ? 'frame' : 'frames'}`,
      frameRate: (interval, min, max) => `1 frame per ${interval} s (${min}–${max} frames)`,
      noFrames: 'no frames',
      frameExtractionDisabled: 'This variant does not extract frames',
      useAsSelected: 'Use as selected',
      selectionImpact: 'This changes search results and the frames, transcript, and summary files on disk.',
      compare: 'Compare variants',
      compareTitle: 'Compare analysis variants',
      backToDetails: 'Back to file details',
      configurationId: (configId) => `Configuration: ${configId}`,
      outputLanguage: (language) => `Output language: ${language}`,
      promptVersion: (version) => `Prompt version: ${version}`,
      videoDuration: (duration) => `Video duration: ${duration}`,
      estimatedCost: (amount) => `Estimated cost: $${amount.toFixed(4)} USD`,
      notRecorded: 'Not recorded',
      newVariant: 'Creates a new variant',
      existingVariant: 'Re-runs an existing variant with force',
      analysisState: (label, state) => `${label}. ${state}.`,
      createNewVariant: 'Analyze as new variant',
      rerunExistingVariant: 'Re-run existing variant',
      setFolderDefault: 'Use current configuration as folder default',
      folderDefault: 'Current configuration is the folder default',
      loading: 'Loading analysis variants…',
      loadError: 'Could not load analysis variants.',
      retry: 'Retry',
      actionError: 'Could not update the analysis variant.',
    },
    status: {
      analyzing: 'Video is being analyzed…',
      completed: ({ transcript, frames }) => {
        if (transcript && frames) return 'Analysis complete. Summary, transcript, and frames are available.';
        if (transcript) return 'Analysis complete. Summary and transcript are available.';
        if (frames) return 'Analysis complete. Summary and frames are available.';
        return 'Analysis complete. Summary is available.';
      },
      error: 'An error occurred during processing.',
      pending: 'Ready to be analyzed.',
      framesExtracted: 'Processing was interrupted at frames extraction step. Click Analyze to continue.',
      audioExtracted: 'Processing was interrupted at audio extraction step. Click Analyze to continue.',
      transcribed: 'Processing was interrupted at transcription step. Click Analyze to continue.',
      analyzed: 'Processing was interrupted at analysis step. Click Analyze to continue.',
      notTracked: 'This video has not been processed yet.',
    },
  },
  analysisEmptyState: {
    selectVideo: 'Select a video from the list on the left to see its details.',
    selectPhoto: 'Select a photo from the list on the left to see its details.',
    noVideos: 'No videos were found in this folder.',
    noPhotos: 'No photos were found in this folder.',
  },
  search: {
    genericError: 'Could not search the catalog.',
    searchingCatalog: 'Searching catalog…',
    noResultsFound: 'No results found',
    resultCount: (count) => `${count} ${count === 1 ? 'result' : 'results'}`,
    resultsFor: (query) => `Search results for ${query}`,
    driveNotConnected: 'drive not connected',
    fileMissing: 'file missing',
    multipleVariants: (count) => `${count} variants`,
    back: 'Back to catalog',
  },
  wizard: {
    stepLabels: {
      welcome: 'Welcome',
      language: 'Language',
      analyzer: 'Analyzer',
      transcription: 'Transcription',
      faces: 'Faces',
      downloads: 'Downloads',
      readiness: 'Readiness',
      done: 'Done',
    },
    nextLabels: {
      getStarted: 'Get started',
      continue: 'Continue',
      installAndContinue: 'Install & continue',
      finish: 'Finish',
    },
    setupWizard: 'Setup Wizard',
    configureLater: 'Configure later',
    back: 'Back',
    welcome: {
      title: 'Welcome to AI Video Cataloger',
      body: 'This guided setup configures an analyzer and transcription so your first analysis works end to end. You can change everything later in Settings.',
      privacy: 'Choose a fully local model (no account needed), an API provider, or one of your installed agent CLIs. The app itself sends nothing to the cloud. Your data — frames and transcripts — leaves this machine only if you choose to send it to your own providers: an API key you enter, or an agent CLI harness you already use (Claude Code, Codex, Cursor). A fully local model keeps everything on your Mac.',
    },
    analyzer: {
      title: 'Choose an analyzer',
      familyLabel: 'analyzer family',
      local: 'Local',
      api: 'API',
      harness: 'Agent harness',
      gemini: 'Gemini (native video)',
      geminiModel: 'Gemini model',
      geminiPrivacy: 'Gemini is the exception to local-first processing: the entire video file, including audio, is uploaded to Google. Files under about 20 MB are sent inline with the request; larger files use Google\'s Files API and are retained on Google\'s side for about 48 hours. The model produces the transcript. Cost scales with footage duration because video is charged in tokens per second, independent of resolution — expect roughly a few cents per minute. Do not use for private or confidential footage.',
      localAppleSiliconWarning: 'Local models need Apple Silicon; pick API or a harness on this machine.',
      localModel: 'Local model',
      recommendedForThisMac: ' — recommended for this Mac',
      installedSuffix: ' (installed)',
      downloadGb: (gb) => ` · ${gb} GB download`,
      baseUrl: 'Base URL',
      model: 'Model',
      apiKey: 'API key',
      inputPrice: 'Input price / 1M tokens',
      outputPrice: 'Output price / 1M tokens',
      installed: 'Installed',
      installedVersion: (version) => `Installed · ${version}`,
      notDetected: 'Not detected',
      checking: 'Checking…',
    },
    transcription: {
      title: 'Choose transcription',
      managedLabel: 'Managed whisper.cpp',
      managedDescription: 'The app downloads and builds a local whisper runtime.',
      ownLabel: 'My own whisper binary',
      ownDescription: 'Point at an existing or GPU-optimized install.',
      apiLabel: 'OpenAI Whisper API',
      apiDescription: 'Transcribe through the OpenAI API (usage is charged).',
      skipLabel: 'Skip transcription',
      skipDescription: 'Analyze frames only, no audio transcript.',
      nativeSkipNotice: 'Gemini native video reads the audio itself, so transcription stays skipped and no Whisper download is needed.',
      whisperModel: 'Whisper model',
      installedSuffix: ' (installed)',
      buildToolsWarning: (tools) => `Building whisper needs: ${tools}.`,
      whisperBinaryPath: 'Whisper binary path',
      openAiApiKey: 'OpenAI API key',
      openAiApiKeyHelper: 'Leave blank to keep an existing OpenAI credential.',
    },
    faces: {
      title: 'Choose face indexing',
      localModels: 'Face detection and recognition run fully locally. YuNet detects faces and SFace creates embeddings; both are small on-device models.',
      peopleIndex: 'This builds the people index used by the People tab. A folder-tree run indexes faces in one extra pass after it finishes analyzing (roughly 1–2 seconds per clip); you can also run it on demand from the People tab.',
      enableLabel: 'Enable face detection and recognition',
    },
    downloads: {
      title: 'Install what you chose',
      done: 'Done',
      failed: 'Failed',
      none: 'Nothing to download — your selections are already available. Continue to verify readiness.',
    },
    readiness: {
      title: 'Final check',
      checking: 'Checking your configuration…',
      ready: 'Everything is configured. You are ready to analyze videos.',
      notReady: 'Some checks need attention. Use the actions below to fix them.',
    },
    done: {
      title: 'Setup complete',
      incomplete: 'You can finish now and complete the remaining pieces from Settings or the Model Manager whenever you like.',
      skip: 'Your analyzer is ready in frames-only mode. Audio transcription will be skipped.',
      ready: 'Your analyzer and transcription are ready. Open a folder and start analyzing.',
    },
    controller: {
      noHarnessAvailable: 'No harness is available',
      analyzerSaved: 'Analyzer saved',
      whisperBinaryPathRequired: 'Whisper binary path is required',
      transcriptionSaved: 'Transcription saved',
      facesSaved: 'Face indexing saved',
      downloadFailed: 'Download failed',
      downloadingLocalModel: (tag) => `Downloading local model ${tag}`,
      buildingManagedWhisperRuntime: 'Building the managed whisper.cpp runtime',
      downloadingWhisperModel: (model) => `Downloading whisper model ${model}`,
      downloadingFaceModels: 'Downloading YuNet and SFace face models',
      whisperModelActive: (model) => `${model} is now active`,
    },
    checklist: {
      dependencyNames: {
        ffmpeg: 'FFmpeg',
        ffprobe: 'ffprobe',
        whisper: 'Whisper runtime',
        'local-ai': 'Local AI runtime',
        'api-provider': 'API provider',
        claude: 'Agent CLI harness',
        faces: 'Face grouping engine',
      },
      dependencyDescriptions: {
        ffmpeg: 'Extracts frames and audio from your videos',
        ffprobe: 'Reads video metadata such as duration and streams',
        whisper: 'Runs local whisper.cpp transcription',
        'local-ai': 'Managed on-device AI runtime (Ollama)',
        'api-provider': 'Reaches your API provider with stored credentials',
        claude: 'Runs analysis through your agent CLI',
        faces: 'Groups faces on-device (only when enabled)',
      },
      checkedSystemDependency: 'Checked system dependency',
      fixInTranscription: 'Fix in Transcription',
      configuredAnalyzer: (providerId) => `Configured analyzer (${providerId})`,
      configuredAnalyzerDescription: 'The analyzer you selected is reachable and configured',
      backToAnalyzer: 'Back to Analyzer',
      configuredWhisperModel: (model) => `Configured whisper model (${model})`,
      configuredWhisperModelDescription: 'The transcription model you configured is installed on disk',
      useModel: (model) => `Use ${model}`,
      downloadModel: (model) => `Download ${model}`,
      configuredTranscriptionApi: 'Configured transcription (OpenAI API)',
      configuredTranscriptionApiDescription: 'The transcription API is reachable with stored credentials',
    },
  },
  models: {
    managerTitle: 'Model Manager',
    whisperModelsTitle: 'Whisper transcription models',
    checkingWhisperRuntime: 'Checking whisper.cpp runtime…',
    runtimeStatus: (source, path) => `Runtime: ${source} (${path})`,
    installing: 'Installing…',
    install: 'Install',
    runtimeNotInstalled: 'whisper.cpp runtime is not installed.',
    managedBuildRequires: (tools) => `Managed build requires ${tools}.`,
    loadingModels: 'Loading models…',
    retry: 'Retry',
    diskSpaceUsed: (usage) => `Disk space used: ${usage}`,
    active: 'Active',
    downloaded: 'Downloaded',
    clickToActivate: 'Click to activate',
    activate: 'Activate',
    notDownloaded: 'Not downloaded',
    delete: 'Delete',
    download: 'Download',
    localAiTitle: 'Local AI models (Ollama)',
    localAiDescription: 'Used by the Local analyzer. The runtime installs and starts automatically.',
    yourMac: 'Your Mac',
    appleSilicon: 'Apple Silicon',
    recommended: 'recommended',
    loadingLocalAi: 'Loading local AI models…',
    compatible: 'Compatible',
    needsRam: (gb) => `Needs ${gb} GB RAM`,
    appleSiliconRequired: 'Apple Silicon required',
    downloadGb: (gb) => `${gb} GB download`,
    downloading: 'Downloading',
    deleteModelTitle: 'Delete model',
    deleteModelText: (modelName) => `Delete the ${modelName} Whisper model from disk? You can download it again later.`,
    pack: {
      sectionTitle: 'Recognition models',
      titles: { face: 'Face grouping models', pet: 'Pet recognition models' },
      states: { installed: 'Installed', missing: 'Not installed', damaged: 'Damaged' },
      size: (mib) => `about ${String(mib)} MiB`,
      install: 'Install models',
      reinstall: 'Install again',
      remove: 'Remove models',
      actionName: (action, title) => `${action}: ${title}`,
      downloading: (title) => `Downloading: ${title}`,
      installing: (title) => `${title}: downloading…`,
      installed: (title) => `${title}: installed`,
      installFailed: (message) => `Could not install the models: ${message}`,
      removed: (title) => `${title}: removed`,
      removePetsTitle: 'Remove the pet recognition models?',
      removePetsBody: (mib) => `This frees about ${String(mib)} MiB. Pets already found stay, but new photos and videos are not checked for pets until you install the models again.`,
      inUse: 'These models are being used or downloaded right now, in the app or from the command line. Try again when that finishes.',
    },
    terminal: {
      downloadingWhisper: (model) => `Downloading Whisper model: ${model}…`,
      whisperDownloaded: (model) => `Model ${model} downloaded successfully`,
      failedDownload: (model, message) => `Failed to download ${model}: ${message}`,
      downloadedToast: (model) => `Downloaded ${model}`,
      settingActive: (model) => `Setting active model: ${model}…`,
      modelActive: (model) => `Model ${model} is now active`,
      failedActivate: (model, message) => `Failed to activate ${model}: ${message}`,
      deletingModel: (model) => `Deleting model: ${model}…`,
      modelDeleted: (model) => `Model ${model} deleted`,
      deletedToast: (model) => `Deleted ${model}`,
      failedDelete: (model, message) => `Failed to delete ${model}: ${message}`,
      downloadingLocalAi: (tag, gb) => `Downloading local AI model ${tag} (${gb} GB)…`,
      localAiReady: (tag) => `Model ${tag} is ready`,
      failedLocalAiDownload: (tag, message) => `Failed to download ${tag}: ${message}`,
      removingLocalAi: (tag) => `Removing local AI model ${tag}…`,
      removedLocalAi: (tag) => `Removed ${tag}`,
      failedLocalAiRemove: (tag, message) => `Failed to remove ${tag}: ${message}`,
      buildingWhisperRuntime: 'Building the managed whisper.cpp runtime…',
      whisperRuntimeReady: 'Managed whisper.cpp runtime is ready',
      failedWhisperRuntimeInstall: (message) => `Failed to install whisper.cpp: ${message}`,
      unknownError: 'unknown error',
    },
  },
  prerequisites: {
    title: 'System Prerequisites',
    checking: 'Checking prerequisites…',
    retry: 'Retry',
    allSatisfied: 'All prerequisites are satisfied!',
    missingCount: (count) => `${count} prerequisite(s) missing`,
    selectedFolderConfiguration: 'Selected folder configuration',
    selectedFolderReady: 'The selected folder is ready for analysis.',
    mustBeConfigured: (pieces) => `${pieces} must be configured.`,
    systemDependencies: 'System dependencies',
    warningsTitle: 'Warnings',
    close: 'Close',
    checkAgain: 'Check Again',
    available: 'Available',
    version: (version) => `Version: ${version}`,
    notFound: 'Not found',
    dependencyDisplayNames: {
      ffmpeg: 'FFmpeg',
      whisper: 'Whisper',
      claude: 'Claude CLI',
      'local-ai': 'Local AI (managed Ollama)',
    },
  },
  readinessNotice: {
    title: 'Analysis setup is incomplete',
    missing: (pieces) => `${pieces} must be configured before analysis can run.`,
    openSettings: 'Open Settings',
    openSetupWizard: 'Open Setup Wizard',
  },
  processing: {
    driveRunStarted: (folders, files) => `Scanning ${String(folders)} folder(s), ${String(files)} file(s)…`,
    driveFolderStarted: (path, files) => `→ ${path} (${String(files)} file(s))`,
    driveFolderDone: (path, done, skipped, duplicatesSkipped, failed) =>
      `✓ ${path}: ${String(done)} done, ${String(skipped)} skipped (${String(duplicatesSkipped)} duplicates), ${String(failed)} failed`,
    driveFileSkipped: (filename) => `↷ Skipped (already analyzed): ${filename}`,
    driveDuplicateSkipped: (filename) => `↷ Skipped duplicate: ${filename}`,
    driveSnapshotSkipped: (folder) => `⚠ Folder read-only — snapshot skipped: ${folder}`,
    driveRunComplete: (foldersDone, foldersTotal, done, skipped, duplicatesSkipped, failed, estimatedCostUsd, costedFiles) => {
      const estimate = estimatedCostUsd === null
        ? ''
        : `, estimated Gemini cost $${estimatedCostUsd.toFixed(4)} USD (${String(costedFiles)} file(s))`;
      return `=== Drive run complete: ${String(foldersDone)}/${String(foldersTotal)} folder(s), ${String(done)} done, ${String(skipped)} skipped (${String(duplicatesSkipped)} duplicates), ${String(failed)} failed${estimate} ===`;
    },
    driveBudgetCapReached: (month, estimatedSpendUsd, budgetUsd) =>
      `Gemini budget reached for ${month}: estimated spend $${estimatedSpendUsd.toFixed(4)} USD / $${budgetUsd.toFixed(2)} USD. Drive run paused.`,
    driveBatchSubmitted: (requestCount, reattached) =>
      reattached
        ? `↻ Re-attached to the batch job already running for ${String(requestCount)} file(s)`
        : `⇪ Batch submitted: ${String(requestCount)} file(s) at half price — usually minutes, up to 24h`,
    driveBatchPoll: (state, requestCount) => `… Batch ${state} (${String(requestCount)} file(s))`,
    driveBatchCompleted: (succeeded, failed) =>
      `✓ Batch results in: ${String(succeeded)} answered, ${String(failed)} failed`,
    driveBatchUploadsRetained: (retained) =>
      `! ${String(retained)} uploaded file(s) could not be deleted from Gemini; they expire on their own after 48h`,
    driveBatchOrphanJobs: (jobNames) =>
      `! This run adopts one batch job only. Other unfinished runs for this root still hold paid-for job(s): `
      + `${jobNames.join(', ')}. Re-run this root after this run finishes to collect them.`,
    driveBatchModelChanged: (jobModel, resolvedModel) =>
      `! The batch job was bought with ${jobModel}, but the configuration now resolves to ${resolvedModel}; `
      + 'its answers are recorded under the model that produced them',
    driveBatchWaiting: (requestCount) => `Batch submitted — awaiting results (${String(requestCount)} file(s))`,
    progressLine: (percentage, label) => `[${String(percentage)}%] ${label}`,
    fileProgressLine: (current, total, label, filename) => `[${String(current)}/${String(total)}] ${label}: ${filename}`,
    error: (message) => `Error: ${message}`,
    analysisCompleted: (filename) => `✓ Analysis completed for ${filename}`,
    cancelledByUser: 'Cancelled by user',
    processingFailed: 'Processing failed',
    processingDidNotFinish: 'Processing did not finish',
    setupIncomplete: 'Analysis setup is incomplete. Open Settings or run the Setup Wizard.',
    startingAnalysis: (filename) => `Starting analysis of ${filename}…`,
    noPendingVideos: 'No pending videos to analyze',
    analysisBusy: 'Another analysis is already running. Wait for it to finish before starting a new one.',
    batchStart: (count) => `=== Starting batch analysis of ${String(count)} video(s) ===`,
    batchCancelled: (processed, total) => `Batch processing cancelled. Processed ${String(processed)} of ${String(total)} videos.`,
    batchProcessing: (current, total, filename) => `[${String(current)}/${String(total)}] Processing: ${filename}`,
    duplicateSkipped: (filename) => `↷ Skipped duplicate: ${filename}`,
    batchComplete: '=== Batch analysis complete ===',
    successCount: (count) => `Success: ${String(count)}`,
    duplicateSkippedCount: (count) => `Duplicates skipped: ${String(count)}`,
    failedCount: (count) => `Failed: ${String(count)}`,
    folderTreeCompleted: '✓ Folder tree analysis completed',
    driveProcessingFailed: 'Drive processing failed',
    driveProcessingDidNotFinish: 'Drive processing did not finish',
    driveStart: (root) => `=== Analyzing folder tree: ${root} ===`,
    stoppingDrive: 'Stopping folder tree analysis…',
    cancellingCurrentAndBatch: 'Cancelling current video and stopping batch…',
    cancellingAnalysis: 'Cancelling analysis…',
    cancelWillApplyOnStart: 'Stop requested — will cancel as soon as the run starts.',
    cancelRequestFailed: (message) => `Could not cancel: ${message}`,
    stepLabels: {
      extracting_frames: 'Extracting frames',
      extracting_audio: 'Extracting audio',
      transcribing_audio: 'Transcribing audio',
      analyzing_with_claude: 'Analyzing with AI',
      renaming_video: 'Renaming video',
      skipping_rename: 'Finalizing',
      catalog_snapshot_skipped: 'Folder read-only — snapshot skipped',
      downloading: 'Downloading',
      runtime_setup: 'Preparing runtime',
      model_download: 'Downloading model',
      faces_scanning: 'Indexing faces',
      faces_clustering: 'Grouping faces',
      faces_done: 'Face indexing complete',
      faces_pass_skipped: 'Faces not indexed',
      'photo-faces-scanning': 'Finding photos for face indexing',
      'photo-faces-detecting': 'Detecting faces in photos',
      'photo-faces-file-failed': 'Photo face indexing failed',
      'photo-faces-summary': 'Photo face indexing complete',
      'photo-faces-skipped': 'Photo faces not indexed',
      pets_scanning: 'Indexing pets',
      pets_extracting_frames: 'Extracting frames for pets',
      pets_detecting: 'Looking for pets',
      pets_file_failed: 'Pet indexing failed for a file',
      pets_clustering: 'Grouping pets',
      pets_done: 'Pet indexing complete',
      pets_pass_skipped: 'Pets not indexed',
      pets_waiting: 'Waiting for the pet models',
      'photo-pets-scanning': 'Finding photos for pet indexing',
      'photo-pets-detecting': 'Looking for pets in photos',
      'photo-pets-file-failed': 'Photo pet indexing failed',
      'photo-pets-summary': 'Photo pet indexing complete',
      'photo-pets-skipped': 'Photo pets not indexed',
    },
  },
  people: {
    disabledTitle: 'Face grouping is off',
    disabledBody: 'Turn on local face grouping in Settings to group the people who appear across your videos.',
    emptyTitle: 'No people yet',
    emptyBody: 'Index the current folder to find and group faces across your videos.',
    title: 'People',
    subtitle: 'Local face grouping from analyzed catalog videos and photos.',
    mergeSelected: 'Merge selected',
    indexFaces: 'Index faces',
    indexFacesNoIndexableMedia: 'Analyze at least one video or generate one photo proxy in this folder before indexing faces.',
    indexFacesFacesOff: 'Turn on face grouping in Settings',
    localFaceGroupingOffTitle: 'Local face grouping is off',
    localFaceGroupingOffBody: 'Turn on local face grouping in Settings to group faces on this Mac.',
    modelsMissingTitle: 'Face grouping models are not installed',
    modelsMissingBody: 'Install the local model files before indexing face groupings.',
    modelsMissingBanner: 'Face detection models are not installed. You can browse, rename, merge, and review existing people; install models only to index new photos or videos.',
    installModels: 'Install models',
    noFaceGroupingsTitle: 'No face groupings yet',
    noFolderBody: 'Select a folder, then run ai-video-cataloger faces index <folder>.',
    runIndexingBody: 'Run indexing to create local face groupings for this folder.',
    runIndexingInAnalysis: 'Open a folder in Analysis > Videos to index faces.',
    dangerArea: 'Danger area',
    dangerBody: 'Delete all local face data if you want to remove every grouping and exemplar crop.',
    recluster: 'Recluster people',
    reclusterDryRun: 'Check without changes',
    reclusterConfirm: 'Rebuild',
    reclusterConfirmWithNames: (count) => `Rebuild and drop ${String(count)} ${count === 1 ? 'name' : 'names'}`,
    reclusterDryRunBody: 'All detected faces will be grouped again from scratch. Use this after indexing many new photos or videos if the people grouping no longer matches what you see.',
    reclusterNamesBody: 'Photos and videos stay untouched, but assigned names are permanently removed when you rebuild.',
    sortFrequent: 'Most frequent',
    sortOrder: 'Order',
    minObservationThreshold: (count) => `Show people with at least ${String(count)} ${count === 1 ? 'observation' : 'observations'}`,
    minObservationThresholdAria: 'Minimum observations',
    minObservationButton: (count) => `Min. observations: ${String(count)}`,
    minObservationHint: 'People seen fewer times are folded into the Other tile.',
    otherPeopleTile: (people, observations) =>
      `Other — ${String(people)} ${people === 1 ? 'person' : 'people'} · ${String(observations)} ${observations === 1 ? 'observation' : 'observations'}`,
    otherPeopleOpen: 'Show folded people',
    otherPeopleScope: 'Other people',
    backToMainPeople: 'Back to main people',
    reclusterPeopleBefore: 'People before',
    reclusterPeopleAfter: 'People after',
    reclusterReassigned: 'Reassigned observations',
    reclusterUnassigned: 'Unassigned observations',
    reclusterWithoutExemplar: 'Without exemplar',
    reclusterNamesDropped: 'Names dropped',
    reclusterNamesCarried: 'Names carried',
    reclusterMustLink: 'Must-link constraints',
    reclusterCannotLink: 'Cannot-link constraints',
    reclusterConstraintConflicts: 'Constraint conflicts',
    reclusterConstraintsStale: 'Stale constraints',
    reclusterNameConflicts: 'Name conflicts',
    reclusterLargestClusters: 'Largest clusters',
    reclusterNoClusters: 'No clusters',
    deleteAllFaceData: 'Delete all face data',
    renameGrouping: 'Rename grouping',
    displayName: 'Display name',
    personName: (index) => `Person ${String(index + 1)}`,
    mergeGroupings: 'Merge groupings',
    mergeBody: (count, target) => `Merge ${count} people into "${target}"? The other groupings disappear. This cannot be undone.`,
    mergeNameChoice: 'Which name should be kept?',
    mergeSelectHint: 'Select at least two people.',
    pairReviewOpen: (count, more) => `Review look-alikes (${String(count)}${more ? '+' : ''})`,
    pairReviewQuestion: 'Is this the same person?',
    pairReviewPosition: (index, total) => `${String(index)} of ${String(total)}`,
    pairReviewTruncated: (limit) => `Showing the first ${String(limit)} — more appear as you answer`,
    pairReviewSame: 'Yes',
    pairReviewDifferent: 'No',
    pairReviewSkip: 'Skip',
    pairReviewKeyHint: (key) => `Key ${key}`,
    pairReviewUndo: 'Undo (Backspace)',
    pairReviewMerging: 'Merging…',
    pairReviewSaving: 'Saving…',
    pairReviewDifferentCaption: 'We will remember these are different people',
    pairReviewNotUndoable: 'A merge cannot be undone',
    pairReviewConfirmTitle: 'Merge these two people',
    pairReviewConfirmBody: (first, second) =>
      `“${first}” and “${second}” become one person, and only one of the names stays. This cannot be undone.`,
    pairReviewEmptyTitle: 'Nothing to review right now',
    pairReviewEmptyBody: 'Come back after the next analysis — new look-alikes land here on their own.',
    pairReviewCrop: (name) => `Face of ${name}`,
    pairReviewSkipCaption: 'We will ask again in 30 days',
    pairReviewScope: 'Reviewing look-alikes',
    pairReviewDoneTitle: 'All done for now',
    pairReviewDoneBody: (count) => `You answered ${String(count)} ${count === 1 ? 'question' : 'questions'}.`,
    selectionCount: (count) => `${count} selected`,
    hiddenSelectionCount: (count) => `${count} outside the current view`,
    clearSelection: 'Clear selection',
    mergeSelectedNames: (names) => `Selected: ${names}`,
    mediaEmptyTitle: 'No people for this medium',
    mediaEmptyBody: 'None of the grouped people appear in files of the selected medium.',
    showAllMedia: 'Show all media',
    loadFailedTitle: 'Could not load people',
    merge: 'Merge',
    deleteFaceGrouping: 'Delete face grouping',
    deleteFaceGroupingBody: "This permanently deletes this person's grouping, face observations (including embeddings), and exemplar crops. It cannot be undone.",
    deleteAllFaceDataBody: 'This permanently deletes all local face grouping data and exemplar crops. It cannot be undone.',
    deleteAll: 'Delete all',
    loadingPeople: 'Loading people…',
    selectPerson: (name) => `Select ${name}`,
    observationCount: (count) => `${count} ${count === 1 ? 'observation' : 'observations'}`,
    videoObservationCount: (count) => `${count} in videos`,
    photoObservationCount: (count) => `${count} in photos`,
    videoFileCount: (count) => `${count} ${count === 1 ? 'video' : 'videos'}`,
    photoFileCount: (count) => `${count} ${count === 1 ? 'photo' : 'photos'}`,
    frameObservationCount: (count) => `${count} ${count === 1 ? 'occurrence' : 'occurrences'}`,
    rename: 'Rename',
    delete: 'Delete',
    previewFiles: 'Preview files',
    searchInLibrary: 'Search in Library',
    hidePersonFiles: 'Hide this person’s files',
    trashPersonFiles: 'Move this person’s files to Trash',
    personSelectionTitle: (name) => `Files for ${name}`,
    personSelectionSummary: (total, shared) => shared === 0
      ? `${String(total)} ${total === 1 ? 'file' : 'files'}`
      : `${String(total)} ${total === 1 ? 'file' : 'files'}, including ${String(shared)} that also ${shared === 1 ? 'contains' : 'contain'} other recognized people`,
    personHideActionSummary: (count) => `${String(count)} ${count === 1 ? 'file' : 'files'} will be hidden`,
    personTrashActionSummary: (count) => `${String(count)} ${count === 1 ? 'file' : 'files'} will be moved to Trash`,
    skipSharedWithOtherPeople: 'Skip files with other people',
    hidePersonConfirm: 'Hide files',
    hiddenPersonFilesLog: (name) => `Hid files for ${name}`,
    hidePersonFilesFailedLog: 'Failed to hide files for this person',
    trashPersonFilesLog: (name) => `Moved files for ${name} to Trash`,
    trashPersonFilesFailedLog: 'Failed to move files for this person to Trash',
    personMediaSection: 'Photos and videos',
    personMediaEmpty: 'No photos or videos for this person yet.',
    moreActions: (name) => `More actions for ${name}`,
    installingModelsLog: 'Installing face grouping models…',
    modelsInstalledLog: 'Face grouping models are installed',
    installModelsFailedLog: 'Failed to install face grouping models',
    indexingFacesLog: 'Indexing faces in the current folder…',
    indexUpdatedLog: 'Face grouping index is updated',
    indexFacesFailedLog: 'Failed to index faces',
    renamedGroupingLog: (name) => `Renamed grouping to ${name}`,
    renameGroupingFailedLog: 'Failed to rename grouping',
    mergedGroupingsLog: 'Merged face groupings',
    mergeGroupingsFailedLog: 'Failed to merge face groupings',
    deletedGroupingLog: 'Deleted face grouping',
    deleteGroupingFailedLog: 'Failed to delete face grouping',
    deletedAllFaceDataLog: 'Deleted all face data',
    deleteAllFaceDataFailedLog: 'Failed to delete all face data',
    reclusterDryRunLog: 'Running people recluster dry run…',
    reclusterDryRunReadyLog: 'People recluster dry-run report is ready',
    reclusterDryRunFailedLog: 'Failed to dry-run people recluster',
    reclusterLog: 'Reclustering people…',
    reclusteredLog: 'People were reclustered',
    reclusterFailedLog: 'Failed to recluster people',
    reclusterReportUnavailable: 'dry-run report was unavailable',
  },
  pets: {
    switchLabel: 'People or pets',
    petName: (index) => `Pet ${String(index + 1)}`,
    species: { dog: 'Dog', cat: 'Cat' },
    groupsHint: 'One pet often lands in several groups. Start by naming and merging the two or three largest.',
    lookingTitle: 'Looking for dogs and cats',
    lookingBody: 'Pets appear here when the work is done.',
    nothingFoundTitle: 'No pets found',
    nothingFoundBody: 'No dog or cat was recognized at least twice in the indexed videos and photos.',
    indexOpenFolder: 'Choose Index pets to look for dogs and cats in the open folder.',
    indexNoFolder: 'Open a folder in Analysis first',
    indexNoPack: 'Install the pet recognition models in Settings',
    offBanner: 'Pet recognition is off. You can still browse, name and merge the pets already found.',
    fileProgress: (current, total) => `${String(current)} of ${String(total)}`,
    regroupTitle: 'Regroup all pets?',
    regroupBody: 'Every group is built again from scratch. Names can disappear, and groups you merged by hand can split. Your photos and videos do not change.',
    mediaLoadFailed: 'Could not load this pet\u2019s media.',
    chip: (displayName) => `Pet: ${displayName}`,
    title: 'Pets',
    subtitle: 'Dogs and cats from the videos and photos in the catalog.',
    indexFaces: 'Index pets',
    indexFacesNoIndexableMedia: 'Analyze at least one video or generate one photo proxy in this folder before indexing pets.',
    indexFacesFacesOff: 'Turn on pet recognition in Settings',
    modelsMissingTitle: 'Pet recognition models are not installed',
    modelsMissingBody: 'Download them in Settings, then index your pets.',
    modelsMissingBanner: 'Pet recognition models are not installed. Indexing and regrouping need them; you can still browse, name and merge pets.',
    noFaceGroupingsTitle: 'Pets are not indexed yet',
    runIndexingInAnalysis: 'Open a folder in Analysis, then choose Index pets here.',
    recluster: 'Regroup',
    minObservationThreshold: (count) => `Show pets with at least ${String(count)} ${count === 1 ? 'observation' : 'observations'}`,
    minObservationHint: 'Pets seen fewer times are folded into the Other tile.',
    otherPeopleTile: (pets, observations) =>
      `Other — ${String(pets)} ${pets === 1 ? 'pet' : 'pets'} · ${String(observations)} ${observations === 1 ? 'observation' : 'observations'}`,
    otherPeopleOpen: 'Show folded pets',
    otherPeopleScope: 'Other pets',
    backToMainPeople: 'Back to main pets',
    renameGrouping: 'Rename pet',
    displayName: 'Name',
    mergeGroupings: 'Merge pets',
    mergeBody: (count, target) => `Merge ${String(count)} pets into "${target}"? The other groups disappear. This cannot be undone.`,
    mergeNameChoice: 'Which name should be kept?',
    mergeSelectHint: 'Select at least two pets.',
    pairReviewOpen: (count, more) => `Review similar pets (${String(count)}${more ? '+' : ''})`,
    pairReviewQuestion: 'Same pet?',
    pairReviewDifferentCaption: 'We will remember these are different pets',
    pairReviewConfirmTitle: 'Merge these two pets',
    pairReviewConfirmBody: (first, second) =>
      `“${first}” and “${second}” become one pet, and only one of the names stays. This cannot be undone.`,
    pairReviewEmptyBody: 'Come back after the next indexing. New similar pets land here on their own.',
    pairReviewCrop: (name) => `Photo of ${name}`,
    pairReviewScope: 'Reviewing similar pets',
    mediaEmptyTitle: 'No pets for this medium',
    mediaEmptyBody: 'None of the grouped pets appear in files of the selected medium.',
    loadFailedTitle: 'Could not load pets',
    deleteFaceGrouping: 'Delete pet',
    deleteFaceGroupingBody: 'This permanently deletes this pet with its name, everything recognized about it and its image crops. Your photos and videos stay. It cannot be undone.',
    loadingPeople: 'Loading pets…',
    rename: 'Rename',
    hidePersonFiles: 'Hide this pet’s files',
    trashPersonFiles: 'Move this pet’s files to Trash',
    personSelectionSummary: (total, shared) => shared === 0
      ? `${String(total)} ${total === 1 ? 'file' : 'files'}`
      : `${String(total)} ${total === 1 ? 'file' : 'files'}, including ${String(shared)} that also ${shared === 1 ? 'shows' : 'show'} other people or pets`,
    skipSharedWithOtherPeople: 'Skip files with other people or pets',
    hiddenPersonFilesLog: (name) => `Hid files for ${name}`,
    hidePersonFilesFailedLog: 'Failed to hide files for this pet',
    trashPersonFilesLog: (name) => `Moved files for ${name} to Trash`,
    trashPersonFilesFailedLog: 'Failed to move files for this pet to Trash',
    personMediaEmpty: 'No photos or videos of this pet yet.',
    indexingFacesLog: 'Indexing pets…',
    indexUpdatedLog: 'The pet index is updated',
    indexFacesFailedLog: 'Failed to index pets',
    renamedGroupingLog: (name) => `Renamed pet to ${name}`,
    renameGroupingFailedLog: 'Failed to rename the pet',
    mergedGroupingsLog: 'Merged pets',
    mergeGroupingsFailedLog: 'Failed to merge pets',
    deletedGroupingLog: 'Deleted pet',
    deleteGroupingFailedLog: 'Failed to delete the pet',
    reclusterLog: 'Regrouping pets…',
    reclusteredLog: 'Pets were regrouped',
    reclusterFailedLog: 'Failed to regroup pets',
  },
  map: {
    title: 'Map',
    subtitle: 'Where your catalogued videos and photos were captured — offline, no map tiles are ever downloaded.',
    loading: 'Reading locations from the catalog…',
    coverage: (located, total) => `${located} of ${total} catalogued files have location`,
    coveragePhotos: (located, total) => `${located} of ${total} catalogued photos have location`,
    emptyTitle: 'No files with location yet',
    emptyBody: 'Locations come from camera GPS metadata, from an imported timeline, or from coordinates you set by hand. Analyze a folder to add its files to the catalog, then add a location to any file that has none.',
    canvasLabel: 'Map of catalogued files',
    clusterLabel: (count) => `${count} ${count === 1 ? 'item' : 'items'} in this area`,
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    resetView: 'Reset view',
    showPhotosInCollection: 'Show photos in Collection',
    openPreview: 'Preview',
    coordinates: 'Coordinates',
    source: {
      camera: 'Measured (camera)',
      timeline: 'Approximate (timeline)',
      manual: 'Set by hand',
    },
    interval: {
      visit: 'place',
      activity: 'route leg',
      path: 'route point',
    },
    accuracy: (meters) => `±${meters} m`,
    place: 'Place',
    mediaFilterLabel: 'Map media filter',
    mediaEmptyTitle: 'No locations for this medium',
    mediaEmptyBody: 'Files of the selected medium have no stored location yet.',
  },
  settingsModal: {
    title: 'Settings',
    selectFolderFirst: 'Please select a folder first to configure settings.',
    loadFailed: 'Could not load settings.',
    loading: 'Loading settings…',
    secondsValue: (seconds) => `${String(seconds)} seconds`,
    frameSamplingMode: 'Frame sampling',
    frameSamplingFixed: 'Fixed count',
    frameSamplingRate: 'By video duration',
    frameRateInterval: 'Seconds per frame',
    frameRateMin: 'Minimum frames',
    frameRateMax: 'Maximum frames',
    frameRateIntervalInvalid: (max) => `Enter a whole number from 1 to ${max}.`,
    frameRateHelper: 'Frames are spread evenly across the video.',
    frameCount: 'Frame Count',
    frameCountValue: (count) => `${count} ${count === 1 ? 'frame' : 'frames'}`,
    frameCountHelper: 'Number of frames to extract from each video for analysis.',
    transcriptionMode: 'Transcription Mode',
    transcriptionLanguage: 'Transcription language',
    whisperModel: 'Whisper Model',
    customWhisperPath: 'Custom whisper.cpp path',
    customWhisperPathHelper: 'Optional. Takes precedence over the managed and system runtimes.',
    whisperApiBaseUrl: 'Whisper API base URL',
    whisperApiBaseUrlHelper: 'OpenAI-compatible Whisper API endpoint.',
    whisperApiModel: 'Whisper API model',
    openAiWhisperApiKey: 'OpenAI Whisper API key',
    openAiWhisperApiKeyHelper: 'Leave blank to keep the stored OpenAI credential.',
    analyzerTimeout: 'Analyzer timeout',
    analyzerTimeoutHelper: 'How long to wait for the AI analyzer before giving up.',
    facesSectionTitle: 'Local face grouping (experimental)',
    analyzerSectionTitle: 'Analyzer',
    renameSectionTitle: 'File renaming',
    renameHelper: 'Keep the original filenames instead of the names the analyzer proposes.',
    apiCostUsageCharged: 'Usage will be charged by your API provider.',
    apiCostEstimate: (cost) => `About ${cost} per video (rough estimate).`,
    apiCostRateEstimate: (cost, max) => `About ${cost} per video at the maximum of ${max} ${max === 1 ? 'frame' : 'frames'} (rough estimate).`,
    facesEnableLabel: 'Enable local face grouping',
    facesHelper: 'Everything stays on this Mac; face grouping is opt-in; you can delete all face data anytime.',
    facesDisableHelper: 'Turning this off pauses face indexing and hides the people on the People tab. It keeps every person already grouped and every answer you gave; turning it back on restores them.',
    facesPairScopeLabel: 'How eagerly to propose people to compare',
    facesPairScopeHelper: 'A wider scope also asks about people that look less alike. The questions appear on the People tab.',
    facesPairScopeCareful: 'Careful',
    facesPairScopeStandard: 'Standard',
    facesPairScopeWide: 'Wide',
    petsSectionTitle: 'Pet recognition',
    petsEnableLabel: 'Enable pet recognition',
    petsHelper: 'Recognizes dogs and cats in photos and videos. Works only on this computer and needs a separate model pack. The pets appear on the People tab.',
    petsDisableHelper: 'Turning this off pauses recognition and deletes nothing: the pets already found and their names stay.',
    petsPurge: 'Delete all pet data',
    petsPurgeBody: 'This permanently deletes every recognized pet with its name, image crops and your answers about it. People are not affected. It cannot be undone.',
    petsPurged: 'Deleted all pet data',
    petsPurgeFailed: 'Failed to delete all pet data',
    geminiBatchSectionTitle: 'Gemini batch mode (whole-tree runs)',
    geminiBatchEnableLabel: 'Send whole-tree runs to the Gemini Batch API (half price)',
    geminiBatchHelper: 'Files are uploaded one by one, then the whole run waits for a single batch job. '
      + 'Results usually arrive in minutes, but Google allows up to 24 hours, so there is no per-file progress bar. '
      + 'Analyzing a single video is never batched. Quitting is safe: the run re-attaches to the same job.',
    geminiBudgetSectionTitle: 'Gemini monthly budget',
    geminiBudgetLabel: 'Monthly budget (USD)',
    geminiBudgetHelper: 'Whole-tree runs pause once this month\'s estimated Gemini spend reaches the cap. '
      + 'Leave blank for no cap. The figure is a local estimate from token counts, not a Google invoice.',
    geminiBudgetInvalid: 'Enter an amount above 0, or leave the field blank.',
    geminiSpendReadout: (month, estimatedCostUsd, entries) =>
      `Estimated spend for ${month}: ${estimatedCostUsd} across ${String(entries)} ${entries === 1 ? 'analysis' : 'analyses'}.`,
    geminiSpendUnknown: 'Estimated spend for this month is not available yet.',
    skipAutoRename: 'Skip Auto-Rename',
    runSetupWizard: 'Run Setup Wizard',
    reset: 'Reset',
    saving: 'Saving…',
    savingKeychainHint: 'Waiting for the macOS Keychain — unlock it if it is locked.',
    whisperModes: {
      local: { label: 'Local (Whisper.cpp)', description: 'Uses local whisper.cpp binary' },
      api: { label: 'API (OpenAI)', description: 'Uses OpenAI Whisper API' },
      skip: { label: 'Skip Transcription', description: 'Do not transcribe audio' },
    },
    whisperModels: {
      tiny: { label: 'Tiny', description: 'Fastest, lowest accuracy' },
      base: { label: 'Base', description: 'Good balance of speed and accuracy' },
      small: { label: 'Small', description: 'Better accuracy, slower' },
      medium: { label: 'Medium', description: 'High accuracy, slow' },
      'large-v3': { label: 'Large v3', description: 'Best accuracy, slowest' },
      'large-v3-turbo': { label: 'Large v3 turbo', description: 'Large v3 accuracy, faster and smaller' },
    },
  },
  settingsAnalyzer: {
    aiAnalyzer: 'AI Analyzer',
    claudeCli: 'Claude (CLI)',
    localOllama: 'Local (Ollama)',
    openAiCompatibleApi: 'OpenAI-compatible API',
    localModel: 'Local model',
    recommendedSuffix: ' (recommended)',
    installedSuffix: ' — installed',
    unsupportedHint: 'This model exceeds what this machine supports.',
    notDownloadedHint: 'This model is not downloaded yet — open the Models manager to download it.',
    baseUrl: 'Base URL',
    model: 'Model',
    apiCredential: 'API credential',
    inputPrice: 'Input price per 1M tokens',
    outputPrice: 'Output price per 1M tokens',
    geminiNativeVideo: 'Gemini (native video)',
    geminiModel: 'Gemini model',
    geminiPrivacy: 'Gemini is the exception to local-first processing: the entire video file, including audio, is uploaded to Google. Files under about 20 MB are sent inline with the request; larger files use Google\'s Files API and are retained on Google\'s side for about 48 hours. The model produces the transcript. Cost scales with footage duration because video is charged in tokens per second, independent of resolution — expect roughly a few cents per minute. Do not use for private or confidential footage.',
    forgetCredential: 'Forget key',
  },
  credentials: {
    savedKeychain: 'API key saved in the macOS Keychain.',
    savedFile: 'API key saved in the config file.',
    clearedKeychain: 'Key removed from the macOS Keychain.',
    clearedFile: 'Key removed from the config file.',
    clearedBoth: 'Key removed from the macOS Keychain and the config file.',
    keychainRetained: 'The macOS Keychain still holds the key — unlock the login keychain and try again.',
    keychainUnavailable: 'The macOS Keychain could not be read, so a stored key cannot be used. Unlock the login keychain and try again — this is not the same as having no key.',
    notStored: 'No key was stored for this provider.',
    entryUnreadable: 'The credentials file entry for this provider could not be read, so nothing was removed. Fix or remove that entry by hand.',
    entryUnreadableRetained: 'The credentials file entry for this provider could not be read and was left untouched. Fix or remove that entry by hand.',
  },
  backup: {
    sectionTitle: 'Backup',
    sectionHelper: 'An encrypted copy of your catalog — never your media — in your own Google Drive.',
    enableLabel: 'Back up my catalog',
    statusConnected: (account) => `Connected as ${account}`,
    statusNotConnected: 'Not connected',
    lastBackup: (date) => `Last backup: ${date}`,
    lastBackupNever: 'No backup yet',
    nextDue: (date) => `Next evaluation: ${date}`,
    nextDueUnknown: 'Next evaluation: at the next launch',
    runNow: 'Back up now',
    running: 'Backing up…',
    optionalTierLabel: 'Also back up regenerable artifacts',
    optionalTierHelper: 'Photo proxies, thumbnails and mirrored frames, as a separate archive series.',
    keepLastLabel: 'Keep last',
    keepWeeklyLabel: 'Keep weekly for (weeks)',
    retentionHelper: 'Older archives are pruned after each successful upload; the last one is never deleted.',
    stepperTitle: 'Turn on backup',
    stepProvider: 'Destination',
    stepConnect: 'Connect',
    stepRecoveryKey: 'Recovery key',
    providerGoogle: 'Google account',
    providerGoogleHelper: 'Sign in with your browser. The app only ever sees the folder it creates.',
    providerServiceAccount: 'Service account (advanced)',
    providerServiceAccountHelper: 'For a company Shared Drive. Follow the setup runbook before you continue.',
    connectGoogle: 'Connect Google Drive',
    connectWaiting: 'Waiting for your browser…',
    connectCancel: 'Cancel connecting',
    sharedDriveIdLabel: 'Shared Drive id',
    sharedDriveIdHelper: 'The last part of the Shared Drive address in your browser.',
    keyJsonLabel: 'Service-account key JSON',
    keyJsonHelper: 'Pasted here once, stored in the macOS Keychain, never written to disk.',
    importKeyJson: 'Import key and connect',
    testConnection: 'Test connection',
    connectionReport: (account, folder) => `${account} → ${folder}`,
    recoveryKeyHelper: 'Without this key, and without this Mac, your backups cannot be read. Save it where you keep passwords.',
    exportRecoveryKey: 'Save recovery key…',
    recoveryKeyExported: (path) => `Saved to ${path}`,
    recoveryKeyFingerprint: (fingerprint) => `Fingerprint: ${fingerprint}`,
    recoveryKeySavedCheckbox: 'I saved my recovery key',
    existingArchivesWarning: 'This destination already holds backups written on another Mac. Paste that recovery key to keep them readable, or confirm that they stay unreadable.',
    importRecoveryKeyLabel: 'Recovery key from the other Mac',
    importRecoveryKey: 'Use this key',
    recoveryKeyImported: (fingerprint) => `Key accepted: ${fingerprint}`,
    acknowledgeUnreadableArchives: 'I understand the existing backups will stay unreadable',
    finish: 'Finish',
    listTitle: 'Backups',
    tierFilterLabel: 'Backup type',
    listEmpty: 'No backups yet.',
    listLoading: 'Loading backups…',
    tierFilterAll: 'All',
    tierCritical: 'Catalog',
    tierOptional: 'Artifacts',
    backupRow: (date, size, appVersion) => `${date} · ${size} · app ${appVersion}`,
    restore: 'Restore',
    restoreUnsupported: (appVersion) => `Requires app version ≥ ${appVersion}`,
    restoreDialogTitle: 'Restore this backup?',
    restoreDialogOverwrite: 'Your catalog, photo database, app settings, per-folder settings and face crops will be replaced by the ones in this backup.',
    restoreDialogPreRestore: 'A local copy of the current catalog is taken first, so nothing is lost if the restore fails.',
    restoreDialogRelaunch: 'The app restarts when the restore finishes.',
    restoreRecoveryKeyLabel: 'Recovery key',
    restoreRecoveryKeyHelper: 'Needed when this Mac never held the key that encrypted this backup.',
    restoreRecoveryKeyMismatchHelper: 'Required because this backup was encrypted with a different recovery key than the one stored on this Mac.',
    restoreConfirm: 'Restore',
    restoreConfirmAgain: 'Yes, restore now',
    restoreRunning: (phase) => `Restoring: ${phase}`,
    restoreFailedNothingChanged: 'Nothing on your Mac was changed.',
    indicatorLabel: 'Backup',
    indicatorIdle: (date) => `Last backup: ${date}`,
    indicatorFailed: 'The last backup failed. Open Settings > Backup.',
    phases: {
      idle: 'Idle',
      fingerprinting: 'Checking for changes',
      snapshotting: 'Preparing snapshot',
      archiving: 'Compressing',
      encrypting: 'Encrypting',
      uploading: 'Uploading',
      pruning: 'Pruning old backups',
      verifying: 'Verifying',
      downloading: 'Downloading',
      decrypting: 'Decrypting',
      restoring: 'Restoring',
    },
    errorMessages: {
      backup_disabled: 'Backup is switched off.',
      backup_auth_required: 'The destination needs to be connected again.',
      backup_destination_error: 'Google Drive returned an error.',
      backup_quota_exceeded: 'The Drive storage quota is exhausted.',
      backup_encryption_failed: 'The archive could not be encrypted or decrypted.',
      backup_integrity_failed: 'The archive did not pass its integrity check.',
      restore_incomplete: 'Restore did not finish. Restart the app so it can roll back from the local pre-restore copy.',
      restore_refused: 'Restore is blocked while another catalog job is running.',
      recovery_key_required: 'The recovery key is required.',
      recovery_key_mismatch: 'This recovery key does not match any archive in this destination. Paste the key from the Mac that wrote them.',
      recovery_key_conflict: 'This Mac already holds a key that wrote some of the backups here. Paste that key when restoring them, or confirm that they stay unreadable.',
    },
  },
  durability: {
    indicatorLabel: 'Unsaved changes',
    indicatorDetail: 'Catalog changes could not be written to disk. Check the free space and the permissions of '
      + '~/.ai-video-cataloger, and keep the app open until it saves.',
  },
  errors: {
    analyzerFailed: 'Analysis failed.',
    analyzerFailedWithCode: (code) => `Analysis failed (exit code ${String(code)}).`,
    analyzerCommandNotFound: 'Analyzer command was not found.',
    analyzerCommandNotStarted: 'Analyzer command could not be started.',
    analyzerTimedOut: 'Analysis timed out.',
    analyzerCancelled: 'Analysis was cancelled.',
    localAiUnavailable: 'Local AI runtime is unavailable.',
    modelNotInstalled: 'The selected model is not installed.',
    providerAuthFailed: 'The provider rejected the stored credential.',
    providerRateLimited: 'The provider rate limit was reached.',
    providerTimedOut: 'The provider request timed out.',
    providerRequestFailed: 'The provider request failed.',
    providerEmptyResponse: 'The provider returned an empty response.',
    photoResponseInvalid: 'The analyzer response did not match the expected format. Try again.',
    rootNotFound: (path) => `Root not found: ${path}`,
    catalogRootEmpty: 'No analyzed catalog data is available for this folder.',
  },
  folderBar: {
    openFolder: 'Open Folder',
    checking: 'Checking…',
    recentFolders: 'recent folders',
    folderActions: 'folder actions',
    clearRecent: 'Clear recent',
  },
  mediaStatus: {
    incomplete: 'Incomplete',
    analyzed: 'Analyzed',
    failed: 'Analysis failed',
    pending: 'Pending',
    notTracked: 'Not Tracked',
    processing: 'Analyzing…',
  },
  nestedDbDialog: {
    title: 'Nested Databases Detected',
    bodyBefore: 'The selected folder contains nested ',
    bodyAfter: ' folders. This can cause data conflicts and unexpected behavior. Please remove or merge these nested databases before continuing:',
  },
  batchSummary: {
    title: 'Batch Analysis Complete',
    successful: (count) => `successful ${count === 1 ? 'video' : 'videos'}`,
    failed: (count) => `failed ${count === 1 ? 'video' : 'videos'}`,
    duplicatesSkipped: (count) => `${count === 1 ? 'duplicate' : 'duplicates'} skipped`,
    failedVideos: 'Failed videos:',
    unknownError: 'Unknown error',
  },
  driveSummary: {
    title: 'Folder Analysis Complete',
    folders: (count) => count === 1 ? 'folder' : 'folders',
    analyzed: (count) => `analyzed ${count === 1 ? 'file' : 'files'}`,
    skipped: (count) => `skipped ${count === 1 ? 'file' : 'files'}`,
    duplicatesSkipped: (count) => `${count === 1 ? 'duplicate' : 'duplicates'} skipped`,
    failed: (count) => `failed ${count === 1 ? 'file' : 'files'}`,
    estimatedCost: (files) => `estimated Gemini cost · ${String(files)} priced ${files === 1 ? 'file' : 'files'}`,
  },
  harnessModelPicker: {
    model: 'Model',
    default: 'Default (CLI-configured)',
    customEscapeHatch: 'Advanced: custom model id…',
    customModelId: 'Custom model id',
    unvalidated: 'Unvalidated — this id is passed to the CLI as-is and is not checked against a known list.',
    reasoningEffort: 'Reasoning effort',
    effortDefault: 'Default',
  },
  cancelDialog: {
    batchTitle: 'Cancel Batch Processing?',
    singleTitle: 'Cancel Processing?',
    batchBody: 'Are you sure you want to cancel the batch analysis? This will stop after the current video finishes processing.',
    batchAlert: 'The current video may be left in an incomplete state. Already processed videos will keep their results.',
    singleBody: 'Are you sure you want to cancel the current video analysis?',
    singleAlert: 'This may leave the video in an incomplete state. Partial data (extracted frames, audio, etc.) may remain and you may need to re-analyze the video from the beginning.',
    photoTitle: 'Cancel photo analysis?',
    photoBody: 'Are you sure you want to cancel the current photo analysis?',
    photoAlert: 'Photos already analyzed will keep their results. The current photo may need to be analyzed again.',
    continueProcessing: 'Continue Analysis',
    stopBatch: 'Stop Batch',
    cancelAnalysis: 'Cancel Analysis',
  },
  photos: {
    scanStartedLog: 'Scanning photos…',
    scanCompletedLog: 'Photo scan complete',
    scanFailedLog: 'Photo scan failed',
    emptyNoPhotos: 'No photos found under this root.',
    generateProxiesAction: 'Generate proxies',
    generateProxiesStartedLog: 'Generating proxies…',
    generateProxiesCompletedLog: 'Proxies generated',
    generateProxiesFailedLog: 'Proxy generation failed',
    proxiesPendingStrip: 'Proxies are still pending for this root.',
    unknownDate: 'Unknown date',
    duplicatesBadge: (count) => `${count} copies`,
    missingBadge: 'Missing',
    proxyFailedTooltip: 'Proxy generation failed for this photo',
    noProxyYet: 'No proxy yet',
    openPreview: 'Open photo preview',
    viewerClose: 'Close viewer',
    viewerPrevious: 'Previous photo',
    viewerNext: 'Next photo',
    detailCamera: 'Camera',
    detailLens: 'Lens',
    detailDimensions: 'Dimensions',
    detailExposure: 'Exposure',
    detailIso: 'ISO',
    detailAperture: 'Aperture',
    detailRating: 'Rating',
    detailCaptured: 'Captured',
    capturedSourceExifOffset: 'EXIF (UTC offset)',
    capturedSourceExifGpsTime: 'EXIF (GPS time)',
    capturedSourceExifLocalAssumed: 'EXIF (local time assumed)',
    capturedSourceFileMtime: 'File modified time',
    detailAlsoAt: (count) => `Also at: ${count} path${count === 1 ? '' : 's'}`,
    analyzeAction: 'Analyze',
    analyzeCompletedLog: 'Photo analysis complete',
    analyzeCompletedWithFailuresLog: (analysed, failed) =>
      `Photo analysis complete: ${analysed} analyzed, ${failed} failed`,
    analyzeAllFailedLog: (failed) =>
      `Photo analysis failed: ${failed} ${failed === 1 ? 'file' : 'files'} failed`,
    analyzeFileFailedLog: (path) => `Photo analysis failed for ${path}`,
    analyzeFailedLog: 'Photo analysis failed',
    analyzeProgress: (current, total) => `Analyzing ${current} of ${total}…`,
    analyzeProgressFolders: (folderIndex, foldersTotal, current, total) =>
      `Folder ${folderIndex} of ${foldersTotal} — analyzing ${current} of ${total}…`,
    cancelAnalysisAction: 'Cancel analysis',
    analysisCancelled: 'Analysis cancelled by user',
    analysisNone: 'Not analyzed yet.',
    analysisFailedTitle: 'Analysis failed',
    analyzeAgainAction: 'Analyze again',
    analyzeUnavailable: 'Select a photo whose folder has been scanned before analyzing.',
    detailDescription: 'Description',
    detailScene: 'Scene',
    detailQuality: 'Quality',
    detailTags: 'Tags',
    detailVariant: 'Analysis',
    provenanceProviderLocal: 'Local',
    provenanceProviderApi: 'API',
    provenanceProviderHarness: 'Agent harness',
    provenanceImported: 'Imported',
    provenanceLanguageAuto: 'app language (auto)',
    provenanceLanguageEnglish: 'English',
    provenanceLanguagePolish: 'Polish',
    variantPickerLabel: 'Analysis variant',
    variantAutomatic: 'Automatic',
    scenePeople: 'People',
    sceneLandscape: 'Landscape',
    sceneUrban: 'Urban',
    sceneIndoor: 'Indoor',
    sceneFood: 'Food',
    sceneDocument: 'Document',
    sceneScreenshot: 'Screenshot',
    sceneAnimal: 'Animal',
    sceneVehicle: 'Vehicle',
    sceneEvent: 'Event',
    sceneObject: 'Object',
    sceneOther: 'Other',
    qualityGood: 'Good',
    qualityBlurry: 'Blurry',
    qualityDark: 'Dark',
    qualityOverexposed: 'Overexposed',
    qualityOther: 'Other',
  },
  photosSidebar: {
    noFolderTitle: 'No folder open',
    noFolderBody: 'Open a folder to see its photos.',
    autoScanningBody: 'Indexing photos in this folder…',
    badgeProxyFailed: 'Preview failed',
    badgeExifMissing: 'No EXIF',
    badgeMissing: 'File missing',
    loadMore: 'Load more',
    treeFolderCounts: (photoCount, analysedCount) => `${photoCount} ${photoCount === 1 ? 'photo' : 'photos'} · ${analysedCount} analyzed`,
  },
  library: {
    title: 'Collection',
    subtitle: 'Browse everything ever analyzed, across every catalogued folder.',
    countHeader: (shown, total) => shown === total
      ? `${total} ${total === 1 ? 'file' : 'files'}`
      : `${shown} of ${total} ${total === 1 ? 'file' : 'files'}`,
    searchPlaceholder: 'Search the library…',
    broadSearch: 'Broad search',
    broadSearchTooltip: 'Also matches prefixes of longer words — e.g. "car" also matches "caravan" and "carpet".',
    recentSearches: 'Recent searches',
    topTags: 'Top tags',
    removeRecentSearch: (label: string) => `Remove ${label}`,
    loadingLibrary: 'Loading library…',
    loadMore: 'Load more',
    noRecordingDate: 'No recording date',
    emptyCatalogTitle: 'Nothing analyzed yet',
    emptyCatalogBody: 'Analyze a folder of videos or photos to start building your library.',
    emptyCatalogAction: 'Go to Videos',
    noMatchTitle: (query) => query.length === 0 ? 'No results' : `No results for "${query}"`,
    noMatchBody: 'Try a different search or clear the filters.',
    noMatchNamed: (parts) => `No files match ${parts}`,
    noMatchClearAction: 'Clear search',
    offlineFolderBadge: 'Drive not connected',
    missingBadge: 'Missing',
    thumbnailUnavailable: 'Thumbnail unavailable',
    videoBadge: 'Video',
    photoBadge: 'Photo',
    gridLabel: 'Collection results',
    mediaEmptyTitle: 'Nothing here for this medium',
    mediaEmptyBody: 'The collection has files, but none of them match the selected medium.',
    showAllMedia: 'Show all media',
    filterDatePresetCustom: 'Custom range',
    personMediaLoadFailed: 'Could not load this person\u2019s media.',
    refreshingResults: 'Refreshing results…',
    openInAnalysis: 'Open in Analysis',
    copyPath: 'Copy path',
    groupByDate: 'Date',
    groupByFolder: 'Folder',
    filterTags: 'Tags',
    filterPeople: 'People',
    filterPlace: 'Place',
    filterFolder: 'Folder',
    filterFrom: 'From',
    filterTo: 'To',
    filterDatePlaceholder: 'mm/dd/yyyy',
    filterDateInvalid: 'Enter a valid date (mm/dd/yyyy).',
    filterHasGps: 'GPS',
    filterHasGpsAny: 'Any',
    filterHasGpsWith: 'With GPS',
    filterHasGpsWithout: 'Without GPS',
    filterClearAll: 'Clear filters',
    filterDatePreset: 'Quick range',
    filterDatePresetAny: 'Any',
    filterDatePresetThisYear: 'This year',
    filterDatePresetLastYear: 'Last year',
    chipHasGps: 'With GPS',
    chipNoGps: 'Without GPS',
    chipPerson: (displayName) => `Person: ${displayName}`,
    chipFolder: (displayName) => `Folder: ${displayName}`,
    chipDateRange: (from, to) => `${from} – ${to}`,
    chipDateFrom: (from) => `From ${from}`,
    chipDateTo: (to) => `Until ${to}`,
    sortLabel: 'Sort',
    sortCapturedDesc: 'Newest first',
    sortCapturedAsc: 'Oldest first',
    sortNameAsc: 'Name',
    sortRelevance: 'Relevance',
    sortRelevanceUnavailableTooltip: 'Relevance sort needs a single media type — choose Videos or Photos.',
    groupByFolderUnavailableTooltip: 'Folder grouping is only available for Videos.',
    hideUnavailable: 'Hide unavailable',
    hideUnavailableTooltip: 'Hide items whose drive is disconnected or whose file is missing.',
    hiddenFilter: 'Hidden',
    hiddenEmptyTitle: 'Nothing is hidden',
    hiddenEmptyBody: 'No hidden files match this view.',
    selectAll: 'Select all',
    clearSelection: 'Clear selection',
    selectionCount: (count) => `${String(count)} ${count === 1 ? 'file selected' : 'files selected'}`,
    hideSelected: 'Hide',
    restoreSelected: 'Restore selected',
    trashSelected: 'Move to Trash',
    hideItem: 'Hide',
    restoreItem: 'Restore',
    trashDialogTitle: 'Move files to Trash',
    trashDialogCount: (total, videos, photos) => `${String(total)} ${total === 1 ? 'file' : 'files'}: ${String(videos)} ${videos === 1 ? 'video' : 'videos'}, ${String(photos)} ${photos === 1 ? 'photo' : 'photos'}`,
    trashDialogHiddenCount: (hidden) => `Including ${String(hidden)} hidden ${hidden === 1 ? 'file' : 'files'}`,
    trashDialogErases: 'The files will be moved to the macOS Trash. Analyses, tags, faces, places, thumbnails and proxies for them will be erased from the app.',
    trashDialogRoots: 'Affected roots',
    trashDialogRootCount: (count) => `${String(count)} ${count === 1 ? 'sighting' : 'sightings'}`,
    trashDialogConfirmCheckbox: 'I understand this removes the files from the app and moves them to the macOS Trash.',
    trashDialogConfirm: 'Move to Trash',
    trashDialogReadOnlyTitle: 'Read-only root',
    trashDialogReadOnlyBody: 'Move to Trash is unavailable because at least one affected root is read-only.',
    trashDialogOfflineTitle: 'Offline root',
    trashDialogOfflineBody: 'Move to Trash is unavailable because at least one affected root is not connected.',
    trashDialogLoading: 'Preparing trash plan…',
    trashDialogNoPreview: 'The trash plan is not available.',
    trashStarted: 'Move to Trash started',
    trashFailed: 'Move to Trash failed',
    trashIncompleteCounts: (trashed, failed, notAttempted) =>
      `Moved: ${String(trashed)}. Failed: ${String(failed)}. Not attempted: ${String(notAttempted)}.`,
    hideFailed: 'Hide failed',
    restoreFailed: 'Restore failed',
    mediaAll: 'All',
    mediaVideo: 'Videos',
    mediaPhoto: 'Photos',
    videoOnlyFilterNotice: (parts) => `Filtering by ${parts} applies only to videos — photos are hidden while it is active.`,
    viewerClose: 'Close viewer',
    viewerPrevious: 'Previous item',
    viewerNext: 'Next item',
  },
  preview: {
    offline: 'This file is on a drive that is not connected.',
    missing: 'This file is no longer at its catalogued path.',
    openInAnalysis: 'Open in Analysis',
  },
};

const plPlural = (count: number, one: string, few: string, many: string): string => {
  if (count === 1) return one;
  const lastTwo = count % 100;
  const last = count % 10;
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return few;
  return many;
};

export const pl: Dictionary = {
  locale: 'pl',
  common: {
    save: 'Zapisz',
    cancel: 'Anuluj',
    close: 'Zamknij',
    back: 'Wstecz',
    next: 'Dalej',
    saved: 'Zapisano',
    openSettings: 'Otwórz ustawienia',
    ok: 'OK',
    revealInFinder: 'Pokaż w Finderze',
    aspectPortraitLabel: 'Orientacja pionowa',
    aspectPanoramaLabel: 'Proporcje panoramiczne',
    revealFailed: 'Nie można pokazać tego pliku: jest poza wszystkimi znanymi folderami katalogu.',
    copyToClipboard: 'Kopiuj do schowka',
    copied: 'Skopiowano',
    copyFailed: 'Nie udało się skopiować do schowka',
    retry: 'Ponów',
    autocompleteClear: 'Wyczyść',
    autocompleteOpen: 'Otwórz',
    autocompleteClose: 'Zamknij',
    autocompleteNoOptions: 'Brak opcji',
  },
  language: {
    stepTitle: 'Język',
    stepDescription: 'Wybierz język interfejsu oraz język generowanych opisów i nazw plików. Oba możesz później zmienić w Ustawieniach.',
    uiLabel: 'Język aplikacji',
    uiHelper: 'Język interfejsu aplikacji na komputerze.',
    outputLabel: 'Język opisów',
    outputHelper: 'Język, w którym AI pisze opisy i nazwy plików.',
    tagLabel: 'Język tagów',
    tagHelper: 'Język, w którym AI zapisuje tagi. Domyślnie taki jak język opisów.',
    optionAuto: 'Automatycznie (język aplikacji)',
    optionEnglish: 'Angielski',
    optionPolish: 'Polski',
  },
  settings: {
    languageSectionTitle: 'Język',
    savedToast: 'Zapisano ustawienia',
  },
  appFrame: {
    sidebarHeading: 'Filmy',
    sidebarHeadingPhotos: 'Zdjęcia',
    hideSidebar: 'Ukryj',
    showSidebar: 'Pokaż',
    modeLibrary: 'Biblioteka',
    modeAnalysis: 'Analiza',
    subnavCollection: 'Kolekcja',
    subnavPeople: 'Osoby',
    subnavMap: 'Mapa',
    modeSwitcherLabel: 'Tryb aplikacji',
    subnavLabel: 'Sekcja biblioteki',
    mediaToggleLabel: 'Rodzaj mediów w analizie',
    terminalTitle: 'Terminal',
    terminalRaw: 'Surowe',
    terminalCopy: 'Kopiuj',
    terminalClear: 'Wyczyść',
    terminalCollapse: 'Zwiń',
    terminalExpand: 'Rozwiń',
    terminalEmpty: 'Brak danych wyjściowych. Uruchom analizę, aby zobaczyć postęp zadania.',
    terminalDropped: (count) => `Pominięte wcześniejsze wiersze: ${String(count)}`,
    terminalScrollToBottom: 'Przewiń na dół',
  },
  appHeader: {
    settings: 'Ustawienia',
    models: 'Modele',
    prerequisites: 'Wymagania',
  },
  batchToolbar: {
    analyzeScope: 'Zakres analizy',
    thisFolder: 'Ten folder',
    wholeTree: 'Całe drzewo',
    scopeToggleNoVideoSubfolders: 'Ten folder nie ma podfolderów z filmami.',
    scopeToggleNoPhotoSubfolders: 'Ten folder nie ma podfolderów ze zdjęciami.',
    scopeToggleBusy: 'Nie można zmienić zakresu analizy, gdy trwa inne zadanie.',
    batchWaitHint: 'Wyniki zwykle przychodzą w kilka minut, ale API dopuszcza do 24 godzin.',
    processingCount: (current, total) => `Analizowanie ${current} z ${total}`,
    stop: 'Stop',
    analyzeAll: (count) => `Analizuj wszystko (${count})`,
    analyzeUpTo: (count) => `Analizuj wszystko (do ${count})`,
    analyzeSkipsErrored: (count) =>
      `${count} ${plPlural(count, 'nieudany plik nie zostanie ponowiony', 'nieudane pliki nie zostaną ponowione', 'nieudanych plików nie zostanie ponowionych')} — otwórz plik i użyj „Analizuj ponownie”.`,
  },
  catalog: {
    noFolderSelected: 'Nie wybrano folderu',
    openFolderHint: 'Otwórz folder, aby skatalogować jego filmy.',
    generatingThumbnails: 'Generowanie miniatur…',
    lockedBy: (processName, pid) => `Katalog zablokowany przez ${processName} PID ${pid}`,
    retryLock: 'Ponów',
    folderCounts: (pending, processed) =>
      `${pending} ${plPlural(pending, 'oczekuje', 'oczekują', 'oczekuje')} · ${processed} ${plPlural(processed, 'gotowy', 'gotowe', 'gotowych')}`,
    folderCountsWithDuplicates: (pending, processed, duplicates) =>
      `${pending} ${plPlural(pending, 'oczekuje', 'oczekują', 'oczekuje')} · ${processed} ${plPlural(processed, 'gotowy', 'gotowe', 'gotowych')} · ${duplicates} ${plPlural(duplicates, 'duplikat', 'duplikaty', 'duplikatów')}`,
    unknownFolderCounts: (videoCount) => `${videoCount} ${plPlural(videoCount, 'film', 'filmy', 'filmów')}`,
    duplicateBadge: 'Duplikat',
    duplicateTooltip: (canonicalPath) => `Duplikat pliku ${canonicalPath}`,
    largeRunWarningTitle: 'Duże drzewo folderów',
    largeRunWarningBody: (count) => `Znaleziono ${count} ${plPlural(count, 'film', 'filmy', 'filmów')}. Analizę w tej skali lepiej uruchomić z CLI, a początkowe skanowanie może chwilę potrwać.`,
    largeRunCommandLabel: 'Kopiuj polecenie CLI',
    skipped: 'Pominięto',
    genericScanError: 'Nie udało się przeskanować tego folderu.',
    scanningFolder: 'Skanowanie folderu…',
    noVideosFound: 'Nie znaleziono filmów',
    noVideosInFolder: (subfolderCount) => `Brak filmów w tym folderze — ${String(subfolderCount)} w podfolderach.`,
    switchToWholeTree: 'Przełącz na całe drzewo',
    absentSectionTitle: 'Wcześniej skatalogowane, obecnie nieobecne',
    absentLastSeen: (date) => `Ostatnio widziano ${date}`,
    forgetEntry: 'Zapomnij',
    forgetEntryConfirmTitle: 'Zapomnij wpis katalogu',
    forgetEntryConfirmBody: (name) => `Trwale usunąć ${name} z katalogu? Spowoduje to usunięcie danych analizy i wyszukiwania. Tego nie można cofnąć.`,
    forgetEntryConfirm: 'Zapomnij',
  },
  details: {
    welcomeTitle: 'Witaj w AI Video Cataloger',
    welcomeBody: 'Wybierz folder z filmami, aby rozpocząć. Aplikacja analizuje filmy lokalnie i generuje streszczenia, transkrypcje oraz inteligentne nazwy plików.',
    photosWelcomeBody: 'Wybierz folder ze zdjęciami, aby rozpocząć. Aplikacja skanuje zdjęcia lokalnie, generuje szybkie podglądy oraz opisy i tagi.',
    gettingStarted: 'Pierwsze kroki',
    gettingStartedSteps: [
      'Kliknij „Otwórz folder”, aby wybrać folder z plikami wideo',
      'Pasek boczny pokaże wszystkie wykryte filmy',
      'Wybierz film, aby zobaczyć szczegóły i wyniki analizy',
      'Kliknij „Analizuj”, aby przeanalizować pojedyncze filmy',
      'Terminal pokazuje postęp w czasie rzeczywistym',
    ],
    photosGettingStartedSteps: [
      'Kliknij „Otwórz folder”, aby wybrać folder ze zdjęciami',
      'Pasek boczny zeskanuje i pokaże wykryte zdjęcia',
      'Wybierz zdjęcie, aby zobaczyć podgląd, metadane EXIF i wyniki analizy',
      'Kliknij „Analizuj”, aby wygenerować opisy i tagi',
    ],
    videoTags: 'Tagi filmu',
    videoInformation: 'Informacje o filmie',
    photoInformation: 'Informacje o zdjęciu',
    duration: 'Czas trwania',
    unknown: 'Nieznany',
    size: 'Rozmiar',
    location: 'Lokalizacja',
    coordinates: 'Współrzędne',
    showOnMap: 'Pokaż na mapie',
    summary: 'Streszczenie',
    suggestedFilename: 'Sugerowana nazwa pliku:',
    estimatedGeminiCost: (amount, model, pricingMode) =>
      `Szacowany koszt Gemini: ${amount.toFixed(4)} USD · ${model} · ${pricingMode}`,
    noSummaryAvailable: 'Brak streszczenia. Uruchom analizę ponownie, aby je wygenerować.',
    extractedFrames: (count) => `Wyodrębnione klatki (${count})`,
    frame: (index) => `Klatka ${index}`,
    transcript: 'Transkrypcja',
    fullAiAnalysis: 'Pełna analiza AI',
    analyzeVideo: 'Analizuj film',
    analyzeAction: 'Analizuj',
    analyzingButton: 'Analizowanie…',
    analyzeHint: 'Wyodrębni klatki, przepisze audio i wygeneruje streszczenie przy użyciu AI.',
    processingIncomplete: 'Analiza nieukończona',
    incompleteHint: 'Poprzednia próba analizy została przerwana. Kliknij przycisk poniżej, aby ją wznowić.',
    processingButton: 'Analizowanie…',
    continueAnalysis: 'Kontynuuj analizę',
    processingFailed: 'Analiza nie powiodła się',
    retrying: 'Ponawianie…',
    retryAnalysis: 'Ponów analizę',
    duplicateTitle: 'Plik zduplikowany',
    duplicateExplanation: 'Ten plik ma tę samą zawartość co inny film już w katalogu, więc nie jest analizowany automatycznie.',
    duplicateCanonicalLabel: 'Plik oryginalny',
    analyzeAnyway: 'Analizuj mimo to',
    navigateToOriginal: 'Przejdź do oryginału',
    variants: {
      title: 'Warianty analizy',
      count: (count) => `${count} ${plPlural(count, 'wariant', 'warianty', 'wariantów')}`,
      selected: 'Wybrany',
      legacySettingsUnknown: 'Ustawienia częściowo nieznane',
      translation: 'Tłumaczenie',
      configuredLabel: (analyzer, transcription, frames) => `${analyzer} - ${transcription} - ${frames}`,
      nativeTranscription: 'transkrypcja natywna',
      localTranscription: (model) => `Lokalny Whisper (${model})`,
      apiTranscription: (model) => `Whisper API (${model})`,
      transcriptionSkipped: 'Bez transkrypcji',
      frameCount: (count) => `${count} ${plPlural(count, 'klatka', 'klatki', 'klatek')}`,
      frameRate: (interval, min, max) => `1 klatka co ${interval} s (od ${min} do ${max} klatek)`,
      noFrames: 'bez klatek',
      frameExtractionDisabled: 'Ten wariant nie wyodrębnia klatek',
      useAsSelected: 'Użyj jako wybranego',
      selectionImpact: 'Zmienia wyniki wyszukiwania oraz pliki klatek, transkrypcji i streszczenia na dysku.',
      compare: 'Porównaj warianty',
      compareTitle: 'Porównaj warianty analizy',
      backToDetails: 'Wróć do szczegółów pliku',
      configurationId: (configId) => `Konfiguracja: ${configId}`,
      outputLanguage: (language) => `Język wyniku: ${language}`,
      promptVersion: (version) => `Wersja promptu: ${version}`,
      videoDuration: (duration) => `Czas trwania filmu: ${duration}`,
      estimatedCost: (amount) => `Szacowany koszt: ${amount.toFixed(4)} USD`,
      notRecorded: 'Nie zapisano',
      newVariant: 'Utworzy nowy wariant',
      existingVariant: 'Ponownie uruchomi istniejący wariant z wymuszeniem',
      analysisState: (label, state) => `${label}. ${state}.`,
      createNewVariant: 'Analizuj jako nowy wariant',
      rerunExistingVariant: 'Uruchom istniejący wariant ponownie',
      setFolderDefault: 'Ustaw bieżącą konfigurację jako domyślną folderu',
      folderDefault: 'Bieżąca konfiguracja jest domyślna dla folderu',
      loading: 'Wczytywanie wariantów analizy…',
      loadError: 'Nie udało się wczytać wariantów analizy.',
      retry: 'Ponów',
      actionError: 'Nie udało się zaktualizować wariantu analizy.',
    },
    status: {
      analyzing: 'Film jest analizowany…',
      completed: ({ transcript, frames }) => {
        if (transcript && frames) return 'Analiza zakończona. Streszczenie, transkrypcja i klatki są dostępne.';
        if (transcript) return 'Analiza zakończona. Streszczenie i transkrypcja są dostępne.';
        if (frames) return 'Analiza zakończona. Streszczenie i klatki są dostępne.';
        return 'Analiza zakończona. Streszczenie jest dostępne.';
      },
      error: 'Podczas analizy wystąpił błąd.',
      pending: 'Gotowe do analizy.',
      framesExtracted: 'Analizę przerwano na etapie wyodrębniania klatek. Kliknij Analizuj, aby kontynuować.',
      audioExtracted: 'Analizę przerwano na etapie wyodrębniania audio. Kliknij Analizuj, aby kontynuować.',
      transcribed: 'Analizę przerwano na etapie transkrypcji. Kliknij Analizuj, aby kontynuować.',
      analyzed: 'Analizę przerwano na etapie analizy. Kliknij Analizuj, aby kontynuować.',
      notTracked: 'Ten film nie został jeszcze przeanalizowany.',
    },
  },
  analysisEmptyState: {
    selectVideo: 'Wybierz film z listy po lewej, aby zobaczyć szczegóły.',
    selectPhoto: 'Wybierz zdjęcie z listy po lewej, aby zobaczyć szczegóły.',
    noVideos: 'W tym folderze nie znaleziono filmów.',
    noPhotos: 'W tym folderze nie znaleziono zdjęć.',
  },
  search: {
    genericError: 'Nie udało się przeszukać katalogu.',
    searchingCatalog: 'Przeszukiwanie katalogu…',
    noResultsFound: 'Brak wyników',
    resultCount: (count) => `${count} ${plPlural(count, 'wynik', 'wyniki', 'wyników')}`,
    resultsFor: (query) => `Wyniki wyszukiwania dla ${query}`,
    driveNotConnected: 'dysk niepodłączony',
    fileMissing: 'brak pliku',
    multipleVariants: (count) => `${count} ${plPlural(count, 'wariant', 'warianty', 'wariantów')}`,
    back: 'Powrót do katalogu',
  },
  wizard: {
    stepLabels: {
      welcome: 'Witaj',
      language: 'Język',
      analyzer: 'Analizator',
      transcription: 'Transkrypcja',
      faces: 'Twarze',
      downloads: 'Pobieranie',
      readiness: 'Gotowość',
      done: 'Koniec',
    },
    nextLabels: {
      getStarted: 'Rozpocznij',
      continue: 'Kontynuuj',
      installAndContinue: 'Zainstaluj i kontynuuj',
      finish: 'Zakończ',
    },
    setupWizard: 'Kreator konfiguracji',
    configureLater: 'Skonfiguruj później',
    back: 'Wstecz',
    welcome: {
      title: 'Witaj w AI Video Cataloger',
      body: 'Ten kreator konfiguruje analizator i transkrypcję, aby pierwsza analiza działała od początku do końca. Wszystko możesz później zmienić w Ustawieniach.',
      privacy: 'Wybierz w pełni lokalny model (bez konta), dostawcę API albo jednego z zainstalowanych agentów CLI. Sama aplikacja niczego nie wysyła do chmury. Twoje dane — klatki i transkrypcje — opuszczają ten komputer tylko wtedy, gdy wybierzesz własnych dostawców: wpisany klucz API albo harness agenta CLI, którego już używasz (Claude Code, Codex, Cursor). W pełni lokalny model trzyma wszystko na Macu.',
    },
    analyzer: {
      title: 'Wybierz analizator',
      familyLabel: 'rodzaj analizatora',
      local: 'Lokalny',
      api: 'API',
      harness: 'Agent harness',
      gemini: 'Gemini (natywne wideo)',
      geminiModel: 'Model Gemini',
      geminiPrivacy: 'Gemini jest wyjątkiem od lokalnego przetwarzania: cały plik wideo, wraz z dźwiękiem, jest wysyłany do Google. Pliki poniżej ok. 20 MB trafiają bezpośrednio w żądaniu; większe korzystają z Google Files API i są przechowywane po stronie Google przez ok. 48 godzin. Transkrypcję tworzy model. Koszt rośnie wraz z długością nagrania, bo wideo jest rozliczane w tokenach na sekundę, niezależnie od rozdzielczości — orientacyjnie to kilka centów za minutę. Nie używaj do prywatnych ani poufnych nagrań.',
      localAppleSiliconWarning: 'Modele lokalne wymagają Apple Silicon; na tym komputerze wybierz API albo harness.',
      localModel: 'Model lokalny',
      recommendedForThisMac: ' — zalecany dla tego Maca',
      installedSuffix: ' (zainstalowany)',
      downloadGb: (gb) => ` · ${gb} GB do pobrania`,
      baseUrl: 'Bazowy URL',
      model: 'Model',
      apiKey: 'Klucz API',
      inputPrice: 'Cena wejścia / 1M tokenów',
      outputPrice: 'Cena wyjścia / 1M tokenów',
      installed: 'Zainstalowany',
      installedVersion: (version) => `Zainstalowany · ${version}`,
      notDetected: 'Nie wykryto',
      checking: 'Sprawdzanie…',
    },
    transcription: {
      title: 'Wybierz transkrypcję',
      managedLabel: 'Zarządzany whisper.cpp',
      managedDescription: 'Aplikacja pobierze i zbuduje lokalny whisper runtime.',
      ownLabel: 'Własny plik whisper',
      ownDescription: 'Wskaż istniejącą albo zoptymalizowaną pod GPU instalację.',
      apiLabel: 'OpenAI Whisper API',
      apiDescription: 'Transkrybuj przez OpenAI API (naliczane opłaty za użycie).',
      skipLabel: 'Pomiń transkrypcję',
      skipDescription: 'Analizuj tylko klatki, bez transkrypcji audio.',
      nativeSkipNotice: 'Gemini native video sam czyta ścieżkę dźwiękową, więc transkrypcja pozostaje pominięta i pobieranie Whispera jest zbędne.',
      whisperModel: 'Model whisper',
      installedSuffix: ' (zainstalowany)',
      buildToolsWarning: (tools) => `Budowanie whisper wymaga: ${tools}.`,
      whisperBinaryPath: 'Ścieżka do pliku whisper',
      openAiApiKey: 'Klucz OpenAI API',
      openAiApiKeyHelper: 'Pozostaw puste, aby zachować istniejące dane OpenAI.',
    },
    faces: {
      title: 'Wybierz indeksowanie twarzy',
      localModels: 'Wykrywanie i rozpoznawanie twarzy działa wyłącznie lokalnie. YuNet wykrywa twarze, a SFace tworzy embeddingi; oba są małymi modelami działającymi na urządzeniu.',
      peopleIndex: 'Tworzy to indeks osób używany przez kartę Osoby. Analiza drzewa folderów indeksuje twarze w dodatkowym przebiegu po zakończeniu analizy (około 1–2 sekundy na klip); możesz też uruchomić go na żądanie z karty Osoby.',
      enableLabel: 'Włącz wykrywanie i rozpoznawanie twarzy',
    },
    downloads: {
      title: 'Zainstaluj wybrane elementy',
      done: 'Gotowe',
      failed: 'Niepowodzenie',
      none: 'Nie ma nic do pobrania — wybrane elementy są już dostępne. Kontynuuj, aby sprawdzić gotowość.',
    },
    readiness: {
      title: 'Ostatnie sprawdzenie',
      checking: 'Sprawdzanie konfiguracji…',
      ready: 'Wszystko skonfigurowane. Możesz analizować filmy.',
      notReady: 'Niektóre elementy wymagają uwagi. Użyj akcji poniżej, aby je naprawić.',
    },
    done: {
      title: 'Konfiguracja zakończona',
      incomplete: 'Możesz zakończyć teraz i dokończyć pozostałe elementy później w Ustawieniach albo Menedżerze modeli.',
      skip: 'Analizator jest gotowy w trybie tylko klatek. Transkrypcja audio będzie pomijana.',
      ready: 'Analizator i transkrypcja są gotowe. Otwórz folder i rozpocznij analizę.',
    },
    controller: {
      noHarnessAvailable: 'Brak dostępnego harness',
      analyzerSaved: 'Zapisano analizator',
      whisperBinaryPathRequired: 'Ścieżka do pliku whisper jest wymagana',
      transcriptionSaved: 'Zapisano transkrypcję',
      facesSaved: 'Zapisano indeksowanie twarzy',
      downloadFailed: 'Pobieranie nie powiodło się',
      downloadingLocalModel: (tag) => `Pobieranie modelu lokalnego ${tag}`,
      buildingManagedWhisperRuntime: 'Budowanie zarządzanego whisper.cpp runtime',
      downloadingWhisperModel: (model) => `Pobieranie modelu whisper ${model}`,
      downloadingFaceModels: 'Pobieranie modeli twarzy YuNet i SFace',
      whisperModelActive: (model) => `${model} jest teraz aktywny`,
    },
    checklist: {
      dependencyNames: {
        ffmpeg: 'FFmpeg',
        ffprobe: 'ffprobe',
        whisper: 'Whisper runtime',
        'local-ai': 'Lokalny AI runtime',
        'api-provider': 'Dostawca API',
        claude: 'Agent CLI harness',
        faces: 'Silnik grupowania twarzy',
      },
      dependencyDescriptions: {
        ffmpeg: 'Wyodrębnia klatki i audio z filmów',
        ffprobe: 'Odczytuje metadane wideo, takie jak czas trwania i strumienie',
        whisper: 'Uruchamia lokalną transkrypcję whisper.cpp',
        'local-ai': 'Zarządzany lokalny AI runtime (Ollama)',
        'api-provider': 'Łączy się z dostawcą API przy użyciu zapisanych danych',
        claude: 'Uruchamia analizę przez agent CLI',
        faces: 'Grupuje twarze lokalnie (tylko po włączeniu)',
      },
      checkedSystemDependency: 'Sprawdzona zależność systemowa',
      fixInTranscription: 'Napraw w Transkrypcji',
      configuredAnalyzer: (providerId) => `Skonfigurowany analizator (${providerId})`,
      configuredAnalyzerDescription: 'Wybrany analizator jest osiągalny i skonfigurowany',
      backToAnalyzer: 'Wróć do Analizatora',
      configuredWhisperModel: (model) => `Skonfigurowany model whisper (${model})`,
      configuredWhisperModelDescription: 'Skonfigurowany model transkrypcji jest zainstalowany na dysku',
      useModel: (model) => `Użyj ${model}`,
      downloadModel: (model) => `Pobierz ${model}`,
      configuredTranscriptionApi: 'Skonfigurowana transkrypcja (OpenAI API)',
      configuredTranscriptionApiDescription: 'API transkrypcji jest osiągalne przy użyciu zapisanych danych',
    },
  },
  models: {
    managerTitle: 'Menedżer modeli',
    whisperModelsTitle: 'Modele transkrypcji Whisper',
    checkingWhisperRuntime: 'Sprawdzanie whisper.cpp runtime…',
    runtimeStatus: (source, path) => `Runtime: ${source} (${path})`,
    installing: 'Instalowanie…',
    install: 'Instaluj',
    runtimeNotInstalled: 'whisper.cpp runtime nie jest zainstalowany.',
    managedBuildRequires: (tools) => `Zarządzany build wymaga ${tools}.`,
    loadingModels: 'Ładowanie modeli…',
    retry: 'Ponów',
    diskSpaceUsed: (usage) => `Zajęte miejsce: ${usage}`,
    active: 'Aktywny',
    downloaded: 'Pobrany',
    clickToActivate: 'Kliknij, aby aktywować',
    activate: 'Aktywuj',
    notDownloaded: 'Niepobrany',
    delete: 'Usuń',
    download: 'Pobierz',
    localAiTitle: 'Lokalne modele AI (Ollama)',
    localAiDescription: 'Używane przez lokalny analizator. Runtime instaluje się i uruchamia automatycznie.',
    yourMac: 'Twój Mac',
    appleSilicon: 'Apple Silicon',
    recommended: 'zalecany',
    loadingLocalAi: 'Ładowanie lokalnych modeli AI…',
    compatible: 'Zgodny',
    needsRam: (gb) => `Wymaga ${gb} GB RAM`,
    appleSiliconRequired: 'Wymagany Apple Silicon',
    downloadGb: (gb) => `${gb} GB do pobrania`,
    downloading: 'Pobieranie',
    deleteModelTitle: 'Usuń model',
    deleteModelText: (modelName) => `Usunąć model Whisper ${modelName} z dysku? Możesz pobrać go ponownie później.`,
    pack: {
      sectionTitle: 'Modele rozpoznawania',
      titles: { face: 'Modele grupowania twarzy', pet: 'Modele rozpoznawania zwierząt' },
      states: { installed: 'Zainstalowane', missing: 'Niezainstalowane', damaged: 'Uszkodzone' },
      size: (mib) => `ok. ${String(mib)} MiB`,
      install: 'Zainstaluj modele',
      reinstall: 'Zainstaluj ponownie',
      remove: 'Usuń modele',
      actionName: (action, title) => `${action}: ${title}`,
      downloading: (title) => `Pobieranie: ${title}`,
      installing: (title) => `${title}: pobieranie…`,
      installed: (title) => `${title}: zainstalowano`,
      installFailed: (message) => `Nie udało się zainstalować modeli: ${message}`,
      removed: (title) => `${title}: usunięto`,
      removePetsTitle: 'Usunąć modele rozpoznawania zwierząt?',
      removePetsBody: (mib) => `Zwolni to ok. ${String(mib)} MiB. Znalezione zwierzęta zostaną, ale na nowych zdjęciach i filmach nie będą rozpoznawane, dopóki nie zainstalujesz modeli ponownie.`,
      inUse: 'Te modele są teraz używane lub pobierane, w aplikacji albo z wiersza poleceń. Spróbuj ponownie, gdy to się skończy.',
    },
    terminal: {
      downloadingWhisper: (model) => `Pobieranie modelu Whisper: ${model}…`,
      whisperDownloaded: (model) => `Model ${model} pobrany`,
      failedDownload: (model, message) => `Nie udało się pobrać ${model}: ${message}`,
      downloadedToast: (model) => `Pobrano ${model}`,
      settingActive: (model) => `Ustawianie aktywnego modelu: ${model}…`,
      modelActive: (model) => `Model ${model} jest teraz aktywny`,
      failedActivate: (model, message) => `Nie udało się aktywować ${model}: ${message}`,
      deletingModel: (model) => `Usuwanie modelu: ${model}…`,
      modelDeleted: (model) => `Model ${model} usunięty`,
      deletedToast: (model) => `Usunięto ${model}`,
      failedDelete: (model, message) => `Nie udało się usunąć ${model}: ${message}`,
      downloadingLocalAi: (tag, gb) => `Pobieranie lokalnego modelu AI ${tag} (${gb} GB)…`,
      localAiReady: (tag) => `Model ${tag} jest gotowy`,
      failedLocalAiDownload: (tag, message) => `Nie udało się pobrać ${tag}: ${message}`,
      removingLocalAi: (tag) => `Usuwanie lokalnego modelu AI ${tag}…`,
      removedLocalAi: (tag) => `Usunięto ${tag}`,
      failedLocalAiRemove: (tag, message) => `Nie udało się usunąć ${tag}: ${message}`,
      buildingWhisperRuntime: 'Budowanie zarządzanego whisper.cpp runtime…',
      whisperRuntimeReady: 'Zarządzany whisper.cpp runtime jest gotowy',
      failedWhisperRuntimeInstall: (message) => `Nie udało się zainstalować whisper.cpp: ${message}`,
      unknownError: 'nieznany błąd',
    },
  },
  prerequisites: {
    title: 'Wymagania systemowe',
    checking: 'Sprawdzanie wymagań…',
    retry: 'Ponów',
    allSatisfied: 'Wszystkie wymagania są spełnione!',
    missingCount: (count) => `Brakujące wymagania: ${count}`,
    selectedFolderConfiguration: 'Konfiguracja wybranego folderu',
    selectedFolderReady: 'Wybrany folder jest gotowy do analizy.',
    mustBeConfigured: (pieces, count) =>
      `${pieces} ${(count !== undefined ? count >= 2 : pieces.includes(', ')) ? 'wymagają' : 'wymaga'} konfiguracji.`,
    systemDependencies: 'Zależności systemowe',
    warningsTitle: 'Ostrzeżenia',
    close: 'Zamknij',
    checkAgain: 'Sprawdź ponownie',
    available: 'Dostępne',
    version: (version) => `Wersja: ${version}`,
    notFound: 'Nie znaleziono',
    dependencyDisplayNames: {
      ffmpeg: 'FFmpeg',
      whisper: 'Whisper',
      claude: 'Claude CLI',
      'local-ai': 'Lokalne AI (zarządzana Ollama)',
    },
  },
  readinessNotice: {
    title: 'Konfiguracja analizy jest niepełna',
    missing: (pieces, count) =>
      `${pieces} ${(count !== undefined ? count >= 2 : pieces.includes(', ')) ? 'muszą' : 'musi'} być skonfigurowane przed uruchomieniem analizy.`,
    openSettings: 'Otwórz ustawienia',
    openSetupWizard: 'Otwórz kreator konfiguracji',
  },
  processing: {
    driveRunStarted: (folders, files) =>
      `Skanowanie: ${String(folders)} ${plPlural(folders, 'folder', 'foldery', 'folderów')}, ${String(files)} ${plPlural(files, 'plik', 'pliki', 'plików')}…`,
    driveFolderStarted: (path, files) =>
      `→ ${path} (${String(files)} ${plPlural(files, 'plik', 'pliki', 'plików')})`,
    driveFolderDone: (path, done, skipped, duplicatesSkipped, failed) =>
      `✓ ${path}: ${String(done)} ${plPlural(done, 'gotowy', 'gotowe', 'gotowych')}, ${String(skipped)} ${plPlural(skipped, 'pominięty', 'pominięte', 'pominiętych')} (${String(duplicatesSkipped)} ${plPlural(duplicatesSkipped, 'duplikat', 'duplikaty', 'duplikatów')}), ${String(failed)} ${plPlural(failed, 'nieudany', 'nieudane', 'nieudanych')}`,
    driveFileSkipped: (filename) => `↷ Pominięto (już przeanalizowano): ${filename}`,
    driveDuplicateSkipped: (filename) => `↷ Pominięto duplikat: ${filename}`,
    driveSnapshotSkipped: (folder) => `⚠ Folder tylko do odczytu — pominięto migawkę: ${folder}`,
    driveRunComplete: (foldersDone, foldersTotal, done, skipped, duplicatesSkipped, failed, estimatedCostUsd, costedFiles) => {
      const estimate = estimatedCostUsd === null
        ? ''
        : `, szacowany koszt Gemini ${estimatedCostUsd.toFixed(4)} USD (${String(costedFiles)} ${plPlural(costedFiles, 'wyceniony plik', 'wycenione pliki', 'wycenionych plików')})`;
      return `=== Analiza drzewa ukończona: ${String(foldersDone)}/${String(foldersTotal)} ${plPlural(foldersTotal, 'folder', 'foldery', 'folderów')}, ${String(done)} ${plPlural(done, 'gotowy', 'gotowe', 'gotowych')}, ${String(skipped)} ${plPlural(skipped, 'pominięty', 'pominięte', 'pominiętych')} (${String(duplicatesSkipped)} ${plPlural(duplicatesSkipped, 'duplikat', 'duplikaty', 'duplikatów')}), ${String(failed)} ${plPlural(failed, 'nieudany', 'nieudane', 'nieudanych')}${estimate} ===`;
    },
    driveBudgetCapReached: (month, estimatedSpendUsd, budgetUsd) =>
      `Osiągnięto budżet Gemini za ${month}: szacowane wydatki ${estimatedSpendUsd.toFixed(4)} USD / ${budgetUsd.toFixed(2)} USD. Analiza dysku została wstrzymana.`,
    driveBatchSubmitted: (requestCount, reattached) =>
      reattached
        ? `↻ Podpięto do już uruchomionego zadania wsadowego dla ${String(requestCount)} ${plPlural(requestCount, 'pliku', 'plików', 'plików')}`
        : `⇪ Wysłano wsad: ${String(requestCount)} ${plPlural(requestCount, 'plik', 'pliki', 'plików')} za pół ceny — zwykle minuty, do 24 h`,
    driveBatchPoll: (state, requestCount) =>
      `… Wsad: ${state} (${String(requestCount)} ${plPlural(requestCount, 'plik', 'pliki', 'plików')})`,
    driveBatchCompleted: (succeeded, failed) =>
      `✓ Wyniki wsadu: ${String(succeeded)} ${plPlural(succeeded, 'odpowiedź', 'odpowiedzi', 'odpowiedzi')}, ${String(failed)} ${plPlural(failed, 'błąd', 'błędy', 'błędów')}`,
    driveBatchUploadsRetained: (retained) =>
      `! Nie udało się usunąć ${String(retained)} ${plPlural(retained, 'przesłanego pliku', 'przesłanych plików', 'przesłanych plików')} z Gemini; wygasną same po 48 h`,
    driveBatchOrphanJobs: (jobNames) =>
      '! Ten przebieg podpina się tylko do jednego zadania wsadowego. Inne niedokończone przebiegi tego katalogu '
      + `wciąż trzymają opłacone zadania: ${jobNames.join(', ')}. Uruchom ten katalog ponownie po zakończeniu `
      + 'tego przebiegu, żeby je odebrać.',
    driveBatchModelChanged: (jobModel, resolvedModel) =>
      `! Zadanie wsadowe kupiono na modelu ${jobModel}, a konfiguracja wskazuje teraz ${resolvedModel}; `
      + 'jego odpowiedzi zapisujemy pod modelem, który je wygenerował',
    driveBatchWaiting: (requestCount) =>
      `Wysłano wsad — czekamy na wyniki (${String(requestCount)} ${plPlural(requestCount, 'plik', 'pliki', 'plików')})`,
    progressLine: (percentage, label) => `[${String(percentage)}%] ${label}`,
    fileProgressLine: (current, total, label, filename) => `[${String(current)}/${String(total)}] ${label}: ${filename}`,
    error: (message) => `Błąd: ${message}`,
    analysisCompleted: (filename) => `✓ Analiza ukończona dla ${filename}`,
    cancelledByUser: 'Anulowano przez użytkownika',
    processingFailed: 'Analiza nie powiodła się',
    processingDidNotFinish: 'Analiza nie została ukończona',
    setupIncomplete: 'Konfiguracja analizy jest niepełna. Otwórz Ustawienia albo uruchom Kreator konfiguracji.',
    startingAnalysis: (filename) => `Rozpoczynanie analizy ${filename}…`,
    noPendingVideos: 'Brak oczekujących filmów do analizy',
    analysisBusy: 'Inna analiza jest już w toku. Poczekaj na jej zakończenie przed rozpoczęciem nowej.',
    batchStart: (count) =>
      `=== Rozpoczynanie analizy wsadowej ${String(count)} ${plPlural(count, 'filmu', 'filmów', 'filmów')} ===`,
    batchCancelled: (processed, total) => `Analiza wsadowa anulowana. Przeanalizowano ${String(processed)} z ${String(total)} filmów.`,
    batchProcessing: (current, total, filename) => `[${String(current)}/${String(total)}] Analizowanie: ${filename}`,
    duplicateSkipped: (filename) => `↷ Pominięto duplikat: ${filename}`,
    batchComplete: '=== Analiza wsadowa ukończona ===',
    successCount: (count) => `Sukces: ${String(count)}`,
    duplicateSkippedCount: (count) => `Pominięte duplikaty: ${String(count)}`,
    failedCount: (count) => `Błędy: ${String(count)}`,
    folderTreeCompleted: '✓ Analiza drzewa folderów ukończona',
    driveProcessingFailed: 'Analiza dysku nie powiodła się',
    driveProcessingDidNotFinish: 'Analiza dysku nie została ukończona',
    driveStart: (root) => `=== Analiza drzewa folderów: ${root} ===`,
    stoppingDrive: 'Zatrzymywanie analizy drzewa folderów…',
    cancellingCurrentAndBatch: 'Anulowanie bieżącego filmu i zatrzymywanie wsadu…',
    cancellingAnalysis: 'Anulowanie analizy…',
    cancelWillApplyOnStart: 'Zażądano zatrzymania — zostanie anulowane, gdy tylko uruchomi się przebieg.',
    cancelRequestFailed: (message) => `Nie udało się anulować: ${message}`,
    stepLabels: {
      extracting_frames: 'Wyodrębnianie klatek',
      extracting_audio: 'Wyodrębnianie dźwięku',
      transcribing_audio: 'Transkrypcja dźwięku',
      analyzing_with_claude: 'Analiza przez AI',
      renaming_video: 'Zmiana nazwy filmu',
      skipping_rename: 'Finalizowanie',
      catalog_snapshot_skipped: 'Folder tylko do odczytu — pominięto migawkę',
      downloading: 'Pobieranie',
      runtime_setup: 'Przygotowywanie runtime',
      model_download: 'Pobieranie modelu',
      faces_scanning: 'Indeksowanie twarzy',
      faces_clustering: 'Grupowanie twarzy',
      faces_done: 'Indeksowanie twarzy zakończone',
      faces_pass_skipped: 'Twarze nie zostały zindeksowane',
      'photo-faces-scanning': 'Wyszukiwanie zdjęć do indeksowania twarzy',
      'photo-faces-detecting': 'Wykrywanie twarzy na zdjęciach',
      'photo-faces-file-failed': 'Indeksowanie twarzy na zdjęciu nie powiodło się',
      'photo-faces-summary': 'Indeksowanie twarzy na zdjęciach zakończone',
      'photo-faces-skipped': 'Twarze na zdjęciach nie zostały zindeksowane',
      pets_scanning: 'Indeksowanie zwierząt',
      pets_extracting_frames: 'Wyodrębnianie klatek dla zwierząt',
      pets_detecting: 'Szukanie zwierząt',
      pets_file_failed: 'Nie udało się zindeksować zwierząt w pliku',
      pets_clustering: 'Grupowanie zwierząt',
      pets_done: 'Indeksowanie zwierząt zakończone',
      pets_pass_skipped: 'Zwierzęta nie zostały zindeksowane',
      pets_waiting: 'Oczekiwanie na modele zwierząt',
      'photo-pets-scanning': 'Wyszukiwanie zdjęć do indeksowania zwierząt',
      'photo-pets-detecting': 'Szukanie zwierząt na zdjęciach',
      'photo-pets-file-failed': 'Indeksowanie zwierząt na zdjęciu nie powiodło się',
      'photo-pets-summary': 'Indeksowanie zwierząt na zdjęciach zakończone',
      'photo-pets-skipped': 'Zwierzęta na zdjęciach nie zostały zindeksowane',
    },
  },
  people: {
    disabledTitle: 'Grupowanie twarzy jest wyłączone',
    disabledBody: 'Włącz lokalne grupowanie twarzy w Ustawieniach, aby grupować osoby pojawiające się w Twoich filmach.',
    emptyTitle: 'Brak osób',
    emptyBody: 'Zindeksuj bieżący folder, aby znaleźć i pogrupować twarze w Twoich filmach.',
    title: 'Osoby',
    subtitle: 'Lokalne grupowanie twarzy z przeanalizowanych filmów i zdjęć katalogu.',
    mergeSelected: 'Scal wybrane',
    indexFaces: 'Indeksuj twarze',
    indexFacesNoIndexableMedia: 'Przeanalizuj co najmniej jeden film lub wygeneruj jeden plik proxy zdjęcia w tym folderze przed indeksowaniem twarzy.',
    indexFacesFacesOff: 'Włącz grupowanie twarzy w Ustawieniach',
    localFaceGroupingOffTitle: 'Lokalne grupowanie twarzy jest wyłączone',
    localFaceGroupingOffBody: 'Włącz lokalne grupowanie twarzy w Ustawieniach, aby grupować twarze na tym Macu.',
    modelsMissingTitle: 'Modele grupowania twarzy nie są zainstalowane',
    modelsMissingBody: 'Zainstaluj lokalne pliki modeli przed indeksowaniem grup twarzy.',
    modelsMissingBanner: 'Modele detekcji twarzy nie są zainstalowane. Możesz przeglądać, nazywać, łączyć i weryfikować istniejące osoby; modele są potrzebne tylko do indeksowania nowych zdjęć lub filmów.',
    installModels: 'Zainstaluj modele',
    noFaceGroupingsTitle: 'Brak grup twarzy',
    noFolderBody: 'Wybierz folder, a potem uruchom ai-video-cataloger faces index <folder>.',
    runIndexingBody: 'Uruchom indeksowanie, aby utworzyć lokalne grupy twarzy dla tego folderu.',
    runIndexingInAnalysis: 'Otwórz folder w Analiza > Filmy, aby zindeksować twarze.',
    dangerArea: 'Strefa ryzyka',
    dangerBody: 'Usuń wszystkie lokalne dane twarzy, jeśli chcesz usunąć każdą grupę i przykładowe wycinki.',
    recluster: 'Przebuduj osoby',
    reclusterDryRun: 'Sprawdź bez zmian',
    reclusterConfirm: 'Przebuduj',
    reclusterConfirmWithNames: (count) => `Przebuduj i usuń ${String(count)} ${plPlural(count, 'imię', 'imiona', 'imion')}`,
    reclusterDryRunBody: 'Wszystkie wykryte twarze zostaną pogrupowane od początku. Użyj tego po zindeksowaniu wielu nowych zdjęć lub filmów, jeśli grupowanie osób przestało pasować do tego, co widzisz.',
    reclusterNamesBody: 'Zdjęcia i filmy pozostaną bez zmian, ale przypisane imiona zostaną trwale usunięte podczas przebudowy.',
    sortFrequent: 'Najczęstsze',
    sortOrder: 'Kolejność',
    minObservationThreshold: (count) => `Pokaż osoby z co najmniej ${String(count)} ${plPlural(count, 'wystąpieniem', 'wystąpieniami', 'wystąpieniami')}`,
    minObservationThresholdAria: 'Minimalna liczba wystąpień',
    minObservationButton: (count) => `Min. wystąpień: ${String(count)}`,
    minObservationHint: 'Osoby widziane rzadziej chowamy w kafelku Inne.',
    otherPeopleTile: (people, observations) =>
      `Inne — ${String(people)} ${plPlural(people, 'osoba', 'osoby', 'osób')} · ${String(observations)} ${plPlural(observations, 'wystąpienie', 'wystąpienia', 'wystąpień')}`,
    otherPeopleOpen: 'Pokaż zwinięte osoby',
    otherPeopleScope: 'Inne osoby',
    backToMainPeople: 'Wróć do głównych',
    reclusterPeopleBefore: 'Osoby przed',
    reclusterPeopleAfter: 'Osoby po',
    reclusterReassigned: 'Przypisane ponownie',
    reclusterUnassigned: 'Nieprzypisane obserwacje',
    reclusterWithoutExemplar: 'Bez przykładu',
    reclusterNamesDropped: 'Usunięte nazwy',
    reclusterNamesCarried: 'Zachowane nazwy',
    reclusterMustLink: 'Nakazy połączenia',
    reclusterCannotLink: 'Zakazy połączenia',
    reclusterConstraintConflicts: 'Konflikty decyzji',
    reclusterConstraintsStale: 'Nieaktualne decyzje',
    reclusterNameConflicts: 'Konflikty nazw',
    reclusterLargestClusters: 'Największe klastry',
    reclusterNoClusters: 'Brak klastrów',
    deleteAllFaceData: 'Usuń wszystkie dane twarzy',
    renameGrouping: 'Zmień nazwę grupy',
    displayName: 'Nazwa wyświetlana',
    personName: (index) => `Osoba ${String(index + 1)}`,
    mergeGroupings: 'Scal grupy',
    mergeBody: (count, target) => `Scal ${count} ${plPlural(count, 'osobę', 'osoby', 'osób')} w „${target}”? Pozostałe grupy znikną. Tego nie można cofnąć.`,
    mergeNameChoice: 'Którą nazwę zachować?',
    mergeSelectHint: 'Zaznacz co najmniej dwie osoby.',
    pairReviewOpen: (count, more) => `Sprawdź podobne osoby (${String(count)}${more ? '+' : ''})`,
    pairReviewQuestion: 'Czy to ta sama osoba?',
    pairReviewPosition: (index, total) => `${String(index)} z ${String(total)}`,
    pairReviewTruncated: (limit) => `Pokazujemy pierwsze ${String(limit)} — kolejne pojawią się w miarę odpowiadania`,
    pairReviewSame: 'Tak',
    pairReviewDifferent: 'Nie',
    pairReviewSkip: 'Pomiń',
    pairReviewKeyHint: (key) => `Klawisz ${key}`,
    pairReviewUndo: 'Cofnij (Backspace)',
    pairReviewMerging: 'Scalanie…',
    pairReviewSaving: 'Zapisywanie…',
    pairReviewDifferentCaption: 'Zapamiętamy, że to różne osoby',
    pairReviewNotUndoable: 'Scalenia nie da się cofnąć',
    pairReviewConfirmTitle: 'Scal te dwie osoby',
    pairReviewConfirmBody: (first, second) =>
      `„${first}” i „${second}” staną się jedną osobą, a zostanie tylko jedno z imion. Tego nie można cofnąć.`,
    pairReviewEmptyTitle: 'Na razie nie ma o co pytać',
    pairReviewEmptyBody: 'Wróć tu po kolejnej analizie — nowe podobieństwa pojawią się same.',
    pairReviewCrop: (name) => `Twarz: ${name}`,
    pairReviewSkipCaption: 'Zapytamy ponownie za 30 dni',
    pairReviewScope: 'Sprawdzanie podobnych osób',
    pairReviewDoneTitle: 'Gotowe na teraz',
    pairReviewDoneBody: (count) => `Odpowiedziano na ${String(count)} ${plPlural(count, 'pytanie', 'pytania', 'pytań')}.`,
    selectionCount: (count) => `Zaznaczono: ${count}`,
    hiddenSelectionCount: (count) => `${count} poza bieżącym widokiem`,
    clearSelection: 'Wyczyść zaznaczenie',
    mergeSelectedNames: (names) => `Zaznaczone: ${names}`,
    mediaEmptyTitle: 'Brak osób dla tego rodzaju mediów',
    mediaEmptyBody: 'Żadna z pogrupowanych osób nie występuje w plikach wybranego rodzaju mediów.',
    showAllMedia: 'Pokaż wszystkie media',
    loadFailedTitle: 'Nie udało się wczytać osób',
    merge: 'Scal',
    deleteFaceGrouping: 'Usuń grupę twarzy',
    deleteFaceGroupingBody: 'To trwale usuwa grupę tej osoby, obserwacje twarzy (w tym embeddingi) i przykładowe wycinki. Tego nie można cofnąć.',
    deleteAllFaceDataBody: 'To trwale usuwa wszystkie lokalne dane grupowania twarzy i przykładowe wycinki. Tego nie można cofnąć.',
    deleteAll: 'Usuń wszystko',
    loadingPeople: 'Ładowanie osób…',
    selectPerson: (name) => `Wybierz: ${name}`,
    observationCount: (count) => `${count} ${plPlural(count, 'obserwacja', 'obserwacje', 'obserwacji')}`,
    videoObservationCount: (count) => `${count} w filmach`,
    photoObservationCount: (count) => `${count} w zdjęciach`,
    videoFileCount: (count) => `${count} ${plPlural(count, 'film', 'filmy', 'filmów')}`,
    photoFileCount: (count) => `${count} ${plPlural(count, 'zdjęcie', 'zdjęcia', 'zdjęć')}`,
    frameObservationCount: (count) => `${count} ${plPlural(count, 'wystąpienie', 'wystąpienia', 'wystąpień')}`,
    rename: 'Zmień nazwę',
    delete: 'Usuń',
    previewFiles: 'Podgląd plików',
    searchInLibrary: 'Szukaj w Bibliotece',
    hidePersonFiles: 'Ukryj pliki tej osoby',
    trashPersonFiles: 'Przenieś do Kosza pliki tej osoby',
    personSelectionTitle: (name) => `Pliki: ${name}`,
    personSelectionSummary: (total, shared) => shared === 0
      ? `${String(total)} ${plPlural(total, 'plik', 'pliki', 'plików')}`
      : `${String(total)} ${plPlural(total, 'plik', 'pliki', 'plików')}, w tym ${String(shared)} z innymi osobami`,
    personHideActionSummary: (count) => `${plPlural(count, 'Zostanie ukryty', 'Zostaną ukryte', 'Zostanie ukrytych')} ${String(count)} ${plPlural(count, 'plik', 'pliki', 'plików')}`,
    personTrashActionSummary: (count) => `Do Kosza ${plPlural(count, 'trafi', 'trafią', 'trafi')} ${String(count)} ${plPlural(count, 'plik', 'pliki', 'plików')}`,
    skipSharedWithOtherPeople: 'Pomiń pliki z innymi osobami',
    hidePersonConfirm: 'Ukryj pliki',
    hiddenPersonFilesLog: (name) => `Ukryto pliki osoby ${name}`,
    hidePersonFilesFailedLog: 'Nie udało się ukryć plików tej osoby',
    trashPersonFilesLog: (name) => `Przeniesiono do Kosza pliki osoby ${name}`,
    trashPersonFilesFailedLog: 'Nie udało się przenieść plików tej osoby do Kosza',
    personMediaSection: 'Zdjęcia i filmy',
    personMediaEmpty: 'Brak zdjęć i filmów dla tej osoby.',
    moreActions: (name) => `Więcej działań dla ${name}`,
    installingModelsLog: 'Instalowanie modeli grupowania twarzy…',
    modelsInstalledLog: 'Modele grupowania twarzy zostały zainstalowane',
    installModelsFailedLog: 'Nie udało się zainstalować modeli grupowania twarzy',
    indexingFacesLog: 'Indeksowanie twarzy w bieżącym folderze…',
    indexUpdatedLog: 'Indeks grupowania twarzy został zaktualizowany',
    indexFacesFailedLog: 'Nie udało się zindeksować twarzy',
    renamedGroupingLog: (name) => `Zmieniono nazwę grupy na ${name}`,
    renameGroupingFailedLog: 'Nie udało się zmienić nazwy grupy',
    mergedGroupingsLog: 'Scalono grupy twarzy',
    mergeGroupingsFailedLog: 'Nie udało się scalić grup twarzy',
    deletedGroupingLog: 'Usunięto grupę twarzy',
    deleteGroupingFailedLog: 'Nie udało się usunąć grupy twarzy',
    deletedAllFaceDataLog: 'Usunięto wszystkie dane twarzy',
    deleteAllFaceDataFailedLog: 'Nie udało się usunąć wszystkich danych twarzy',
    reclusterDryRunLog: 'Uruchamianie próby przebudowy osób bez zapisu…',
    reclusterDryRunReadyLog: 'Raport próby przebudowy osób jest gotowy',
    reclusterDryRunFailedLog: 'Nie udało się wykonać próby przebudowy osób',
    reclusterLog: 'Przebudowywanie osób…',
    reclusteredLog: 'Przebudowano osoby',
    reclusterFailedLog: 'Nie udało się przebudować osób',
    reclusterReportUnavailable: 'raport próby bez zapisu jest niedostępny',
  },
  pets: {
    switchLabel: 'Osoby lub zwierzęta',
    petName: (index) => `Zwierzak ${String(index + 1)}`,
    species: { dog: 'Pies', cat: 'Kot' },
    groupsHint: 'Jedno zwierzę często trafia do kilku grup. Zacznij od nazwania i scalenia dwóch lub trzech największych.',
    lookingTitle: 'Szukamy psów i kotów',
    lookingBody: 'Zwierzęta pojawią się tutaj po zakończeniu pracy.',
    nothingFoundTitle: 'Nie znaleziono zwierząt',
    nothingFoundBody: 'W zindeksowanych filmach i zdjęciach żaden pies ani kot nie został rozpoznany co najmniej dwa razy.',
    indexOpenFolder: 'Wybierz „Indeksuj zwierzęta”, aby poszukać psów i kotów w otwartym folderze.',
    indexNoFolder: 'Najpierw otwórz folder w Analizie',
    indexNoPack: 'Zainstaluj modele rozpoznawania zwierząt w Ustawieniach',
    offBanner: 'Rozpoznawanie zwierząt jest wyłączone. Znalezione zwierzęta nadal możesz przeglądać, nazywać i scalać.',
    fileProgress: (current, total) => `${String(current)} z ${String(total)}`,
    regroupTitle: 'Przegrupować wszystkie zwierzęta?',
    regroupBody: 'Wszystkie grupy powstaną od nowa. Imiona mogą zniknąć, a ręcznie scalone grupy mogą się rozdzielić. Zdjęcia i filmy pozostaną bez zmian.',
    mediaLoadFailed: 'Nie udało się wczytać mediów tego zwierzaka.',
    chip: (displayName) => `Zwierzę: ${displayName}`,
    title: 'Zwierzęta',
    subtitle: 'Psy i koty z filmów i zdjęć w katalogu.',
    indexFaces: 'Indeksuj zwierzęta',
    indexFacesNoIndexableMedia: 'Przeanalizuj co najmniej jeden film lub wygeneruj jeden plik proxy zdjęcia w tym folderze przed indeksowaniem zwierząt.',
    indexFacesFacesOff: 'Włącz rozpoznawanie zwierząt w Ustawieniach',
    modelsMissingTitle: 'Modele rozpoznawania zwierząt nie są zainstalowane',
    modelsMissingBody: 'Pobierz je w Ustawieniach, a potem zindeksuj zwierzęta.',
    modelsMissingBanner: 'Modele rozpoznawania zwierząt nie są zainstalowane. Są potrzebne do indeksowania i przegrupowania; zwierzęta nadal możesz przeglądać, nazywać i scalać.',
    noFaceGroupingsTitle: 'Zwierzęta nie są jeszcze zindeksowane',
    runIndexingInAnalysis: 'Otwórz folder w Analizie, a potem wybierz tutaj „Indeksuj zwierzęta”.',
    recluster: 'Przegrupuj',
    minObservationThreshold: (count) => `Pokaż zwierzęta z co najmniej ${String(count)} ${plPlural(count, 'wystąpieniem', 'wystąpieniami', 'wystąpieniami')}`,
    minObservationHint: 'Zwierzęta widziane rzadziej chowamy w kafelku Inne.',
    otherPeopleTile: (pets, observations) =>
      `Inne — ${String(pets)} ${plPlural(pets, 'zwierzę', 'zwierzęta', 'zwierząt')} · ${String(observations)} ${plPlural(observations, 'wystąpienie', 'wystąpienia', 'wystąpień')}`,
    otherPeopleOpen: 'Pokaż zwinięte zwierzęta',
    otherPeopleScope: 'Inne zwierzęta',
    backToMainPeople: 'Wróć do głównych',
    renameGrouping: 'Zmień imię zwierzaka',
    displayName: 'Imię',
    mergeGroupings: 'Scal zwierzęta',
    mergeBody: (count, target) => `Scalić ${String(count)} ${plPlural(count, 'zwierzę', 'zwierzęta', 'zwierząt')} w „${target}”? Pozostałe grupy znikną. Tego nie można cofnąć.`,
    mergeNameChoice: 'Które imię zachować?',
    mergeSelectHint: 'Zaznacz co najmniej dwa zwierzaki.',
    pairReviewOpen: (count, more) => `Sprawdź podobne zwierzęta (${String(count)}${more ? '+' : ''})`,
    pairReviewQuestion: 'Ten sam zwierzak?',
    pairReviewDifferentCaption: 'Zapamiętamy, że to różne zwierzęta',
    pairReviewConfirmTitle: 'Scal te dwa zwierzaki',
    pairReviewConfirmBody: (first, second) =>
      `„${first}” i „${second}” staną się jednym zwierzakiem, a zostanie tylko jedno z imion. Tego nie można cofnąć.`,
    pairReviewEmptyBody: 'Wróć tu po kolejnym indeksowaniu. Nowe podobne zwierzęta pojawią się same.',
    pairReviewCrop: (name) => `Zdjęcie: ${name}`,
    pairReviewScope: 'Sprawdzanie podobnych zwierząt',
    mediaEmptyTitle: 'Brak zwierząt dla tego rodzaju mediów',
    mediaEmptyBody: 'Żadne z pogrupowanych zwierząt nie występuje w plikach wybranego rodzaju mediów.',
    loadFailedTitle: 'Nie udało się wczytać zwierząt',
    deleteFaceGrouping: 'Usuń zwierzaka',
    deleteFaceGroupingBody: 'To trwale usuwa tego zwierzaka, jego imię, wszystkie rozpoznania i wycinki obrazów. Twoje zdjęcia i filmy zostaną. Tego nie można cofnąć.',
    loadingPeople: 'Ładowanie zwierząt…',
    rename: 'Zmień imię',
    hidePersonFiles: 'Ukryj pliki tego zwierzaka',
    trashPersonFiles: 'Przenieś do Kosza pliki tego zwierzaka',
    personSelectionSummary: (total, shared) => shared === 0
      ? `${String(total)} ${plPlural(total, 'plik', 'pliki', 'plików')}`
      : `${String(total)} ${plPlural(total, 'plik', 'pliki', 'plików')}, w tym ${String(shared)} z innymi osobami lub zwierzętami`,
    skipSharedWithOtherPeople: 'Pomiń pliki z innymi osobami lub zwierzętami',
    hiddenPersonFilesLog: (name) => `Ukryto pliki zwierzaka ${name}`,
    hidePersonFilesFailedLog: 'Nie udało się ukryć plików tego zwierzaka',
    trashPersonFilesLog: (name) => `Przeniesiono do Kosza pliki zwierzaka ${name}`,
    trashPersonFilesFailedLog: 'Nie udało się przenieść plików tego zwierzaka do Kosza',
    personMediaEmpty: 'Brak zdjęć i filmów tego zwierzaka.',
    indexingFacesLog: 'Indeksowanie zwierząt…',
    indexUpdatedLog: 'Zaktualizowano indeks zwierząt',
    indexFacesFailedLog: 'Nie udało się zindeksować zwierząt',
    renamedGroupingLog: (name) => `Zmieniono imię zwierzaka na ${name}`,
    renameGroupingFailedLog: 'Nie udało się zmienić imienia zwierzaka',
    mergedGroupingsLog: 'Scalono zwierzęta',
    mergeGroupingsFailedLog: 'Nie udało się scalić zwierząt',
    deletedGroupingLog: 'Usunięto zwierzaka',
    deleteGroupingFailedLog: 'Nie udało się usunąć zwierzaka',
    reclusterLog: 'Przegrupowywanie zwierząt…',
    reclusteredLog: 'Przegrupowano zwierzęta',
    reclusterFailedLog: 'Nie udało się przegrupować zwierząt',
  },
  map: {
    title: 'Mapa',
    subtitle: 'Gdzie powstały skatalogowane nagrania i zdjęcia — offline, bez pobierania kafelków mapy.',
    loading: 'Wczytywanie lokalizacji z katalogu…',
    coverage: (located, total) => `${located} z ${total} skatalogowanych plików ma lokalizację`,
    coveragePhotos: (located, total) => `${located} z ${total} skatalogowanych zdjęć ma lokalizację`,
    emptyTitle: 'Brak plików z lokalizacją',
    emptyBody: 'Lokalizacje pochodzą z metadanych GPS aparatu, z zaimportowanej osi czasu lub ze współrzędnych ustawionych ręcznie. Przeanalizuj folder, aby dodać jego pliki do katalogu, a następnie uzupełnij lokalizację plików, które jej nie mają.',
    canvasLabel: 'Mapa skatalogowanych plików',
    clusterLabel: (count) => `${count} ${plPlural(count, 'plik', 'pliki', 'plików')} w tym obszarze`,
    zoomIn: 'Przybliż',
    zoomOut: 'Oddal',
    resetView: 'Zresetuj widok',
    showPhotosInCollection: 'Pokaż zdjęcia w Kolekcji',
    openPreview: 'Podgląd',
    coordinates: 'Współrzędne',
    source: {
      camera: 'Zmierzone (aparat)',
      timeline: 'Przybliżone (oś czasu)',
      manual: 'Ustawione ręcznie',
    },
    interval: {
      visit: 'miejsce',
      activity: 'odcinek trasy',
      path: 'punkt trasy',
    },
    accuracy: (meters) => `±${meters} m`,
    place: 'Miejsce',
    mediaFilterLabel: 'Filtr mediów na mapie',
    mediaEmptyTitle: 'Brak lokalizacji dla tego rodzaju mediów',
    mediaEmptyBody: 'Pliki wybranego rodzaju mediów nie mają jeszcze zapisanej lokalizacji.',
  },
  settingsModal: {
    title: 'Ustawienia',
    selectFolderFirst: 'Najpierw wybierz folder, aby skonfigurować ustawienia.',
    loadFailed: 'Nie udało się wczytać ustawień.',
    loading: 'Ładowanie ustawień…',
    secondsValue: (seconds) => `${String(seconds)} s`,
    frameSamplingMode: 'Dobór klatek',
    frameSamplingFixed: 'Stała liczba',
    frameSamplingRate: 'Według długości filmu',
    frameRateInterval: 'Sekundy na klatkę',
    frameRateMin: 'Minimalna liczba klatek',
    frameRateMax: 'Maksymalna liczba klatek',
    frameRateIntervalInvalid: (max) => `Wpisz liczbę całkowitą od 1 do ${max}.`,
    frameRateHelper: 'Klatki są pobierane z całego filmu w równych odstępach.',
    frameCount: 'Liczba klatek',
    frameCountValue: (count) => `${count} ${plPlural(count, 'klatka', 'klatki', 'klatek')}`,
    frameCountHelper: 'Liczba klatek wyodrębnianych z każdego filmu do analizy.',
    transcriptionMode: 'Tryb transkrypcji',
    transcriptionLanguage: 'Język transkrypcji',
    whisperModel: 'Model Whisper',
    customWhisperPath: 'Własna ścieżka whisper.cpp',
    customWhisperPathHelper: 'Opcjonalne. Ma pierwszeństwo przed zarządzanym i systemowym runtime.',
    whisperApiBaseUrl: 'Bazowy URL API Whisper',
    whisperApiBaseUrlHelper: 'Punkt końcowy API Whisper zgodny z OpenAI.',
    whisperApiModel: 'Model API Whisper',
    openAiWhisperApiKey: 'Klucz OpenAI Whisper API',
    openAiWhisperApiKeyHelper: 'Pozostaw puste, aby zachować zapisane dane OpenAI.',
    analyzerTimeout: 'Limit czasu analizatora',
    analyzerTimeoutHelper: 'Jak długo czekać na analizator AI, zanim zostanie przerwany.',
    facesSectionTitle: 'Lokalne grupowanie twarzy (eksperymentalne)',
    analyzerSectionTitle: 'Analizator',
    renameSectionTitle: 'Zmiana nazw plików',
    renameHelper: 'Zachowaj oryginalne nazwy plików zamiast nazw proponowanych przez analizator.',
    apiCostUsageCharged: 'Za użycie naliczy opłatę Twój dostawca API.',
    apiCostEstimate: (cost) => `Około ${cost} za film (szacunek orientacyjny).`,
    apiCostRateEstimate: (cost, max) => `Około ${cost} za film przy maksymalnie ${max} ${max === 1 ? 'klatce' : 'klatkach'} (szacunek orientacyjny).`,
    facesEnableLabel: 'Włącz lokalne grupowanie twarzy',
    facesHelper: 'Wszystko pozostaje na tym Macu; grupowanie twarzy jest opcjonalne; w każdej chwili możesz usunąć wszystkie dane twarzy.',
    facesDisableHelper: 'Wyłączenie wstrzymuje indeksowanie twarzy i ukrywa osoby na karcie Osoby, ale nie usuwa żadnej rozpoznanej osoby ani Twoich odpowiedzi — po ponownym włączeniu wszystko wraca.',
    facesPairScopeLabel: 'Jak chętnie proponować osoby do porównania',
    facesPairScopeHelper: 'Szerszy zakres pyta też o osoby mniej do siebie podobne. Pytania pojawiają się na karcie Osoby.',
    facesPairScopeCareful: 'Ostrożnie',
    facesPairScopeStandard: 'Standardowo',
    facesPairScopeWide: 'Szeroko',
    petsSectionTitle: 'Rozpoznawanie zwierząt',
    petsEnableLabel: 'Włącz rozpoznawanie zwierząt',
    petsHelper: 'Rozpoznaje psy i koty na zdjęciach i filmach. Działa tylko na tym komputerze i wymaga osobnego pakietu modeli. Zwierzęta znajdziesz na karcie Osoby.',
    petsDisableHelper: 'Wyłączenie wstrzymuje rozpoznawanie i niczego nie usuwa: znalezione zwierzęta i ich imiona zostają.',
    petsPurge: 'Usuń wszystkie dane o zwierzętach',
    petsPurgeBody: 'To trwale usuwa wszystkie rozpoznane zwierzęta, ich imiona, wycinki obrazów i Twoje odpowiedzi na ich temat. Dane osób pozostaną bez zmian. Tego nie można cofnąć.',
    petsPurged: 'Usunięto wszystkie dane o zwierzętach',
    petsPurgeFailed: 'Nie udało się usunąć wszystkich danych o zwierzętach',
    geminiBatchSectionTitle: 'Tryb wsadowy Gemini (analiza drzewa folderów)',
    geminiBatchEnableLabel: 'Wysyłaj analizę drzewa przez Gemini Batch API (połowa ceny)',
    geminiBatchHelper: 'Pliki są wysyłane po kolei, a potem cały przebieg czeka na jedno zadanie wsadowe. '
      + 'Wyniki zwykle są w kilka minut, ale Google dopuszcza do 24 godzin, więc nie ma paska postępu per plik. '
      + 'Analiza pojedynczego filmu nigdy nie idzie wsadowo. Zamknięcie aplikacji jest bezpieczne: przebieg podepnie się do tego samego zadania.',
    geminiBudgetSectionTitle: 'Miesięczny budżet Gemini',
    geminiBudgetLabel: 'Budżet miesięczny (USD)',
    geminiBudgetHelper: 'Analiza drzewa zatrzyma się, gdy szacowane wydatki Gemini w tym miesiącu osiągną limit. '
      + 'Puste pole oznacza brak limitu. Kwota to lokalny szacunek z liczby tokenów, a nie faktura od Google.',
    geminiBudgetInvalid: 'Podaj kwotę większą od 0 albo zostaw pole puste.',
    geminiSpendReadout: (month, estimatedCostUsd, entries) =>
      `Szacowane wydatki za ${month}: ${estimatedCostUsd} w ${String(entries)} ${plPlural(entries, 'analizie', 'analizach', 'analizach')}.`,
    geminiSpendUnknown: 'Szacowane wydatki za ten miesiąc nie są jeszcze dostępne.',
    skipAutoRename: 'Pomiń automatyczną zmianę nazw',
    runSetupWizard: 'Uruchom kreatora konfiguracji',
    reset: 'Resetuj',
    saving: 'Zapisywanie…',
    savingKeychainHint: 'Czekam na pęk kluczy macOS — odblokuj go, jeśli jest zablokowany.',
    whisperModes: {
      local: { label: 'Lokalnie (Whisper.cpp)', description: 'Używa lokalnego pliku whisper.cpp' },
      api: { label: 'API (OpenAI)', description: 'Używa API OpenAI Whisper' },
      skip: { label: 'Pomiń transkrypcję', description: 'Nie transkrybuj dźwięku' },
    },
    whisperModels: {
      tiny: { label: 'Tiny', description: 'Najszybszy, najniższa dokładność' },
      base: { label: 'Base', description: 'Dobry balans szybkości i dokładności' },
      small: { label: 'Small', description: 'Lepsza dokładność, wolniejszy' },
      medium: { label: 'Medium', description: 'Wysoka dokładność, wolny' },
      'large-v3': { label: 'Large v3', description: 'Najlepsza dokładność, najwolniejszy' },
      'large-v3-turbo': { label: 'Large v3 turbo', description: 'Dokładność Large v3, szybszy i mniejszy' },
    },
  },
  settingsAnalyzer: {
    aiAnalyzer: 'Analizator AI',
    claudeCli: 'Claude (CLI)',
    localOllama: 'Lokalny (Ollama)',
    openAiCompatibleApi: 'API zgodne z OpenAI',
    localModel: 'Model lokalny',
    recommendedSuffix: ' (zalecane)',
    installedSuffix: ' — zainstalowany',
    unsupportedHint: 'Ten model przekracza możliwości tego komputera.',
    notDownloadedHint: 'Ten model nie został jeszcze pobrany — otwórz Menedżer modeli, aby go pobrać.',
    baseUrl: 'Bazowy URL',
    model: 'Model',
    apiCredential: 'Dane logowania API',
    inputPrice: 'Cena wejścia za 1M tokenów',
    outputPrice: 'Cena wyjścia za 1M tokenów',
    geminiNativeVideo: 'Gemini (natywne wideo)',
    geminiModel: 'Model Gemini',
    geminiPrivacy: 'Gemini jest wyjątkiem od lokalnego przetwarzania: cały plik wideo, wraz z dźwiękiem, jest wysyłany do Google. Pliki poniżej ok. 20 MB trafiają bezpośrednio w żądaniu; większe korzystają z Google Files API i są przechowywane po stronie Google przez ok. 48 godzin. Transkrypcję tworzy model. Koszt rośnie wraz z długością nagrania, bo wideo jest rozliczane w tokenach na sekundę, niezależnie od rozdzielczości — orientacyjnie to kilka centów za minutę. Nie używaj do prywatnych ani poufnych nagrań.',
    forgetCredential: 'Usuń klucz',
  },
  credentials: {
    savedKeychain: 'Klucz API zapisano w pęku kluczy macOS.',
    savedFile: 'Klucz API zapisano w pliku konfiguracyjnym.',
    clearedKeychain: 'Klucz usunięty z pęku kluczy macOS.',
    clearedFile: 'Klucz usunięty z pliku konfiguracyjnego.',
    clearedBoth: 'Klucz usunięty z pęku kluczy macOS i pliku konfiguracyjnego.',
    keychainRetained: 'Pęk kluczy macOS nadal przechowuje klucz — odblokuj pęk kluczy logowania i spróbuj ponownie.',
    keychainUnavailable: 'Nie udało się odczytać pęku kluczy macOS, więc zapisany klucz jest niedostępny. Odblokuj pęk kluczy logowania i spróbuj ponownie — to nie znaczy, że klucza nie ma.',
    notStored: 'Dla tego dostawcy nie zapisano żadnego klucza.',
    entryUnreadable: 'Nie udało się odczytać wpisu tego dostawcy w pliku poświadczeń, więc nic nie zostało usunięte. Popraw lub usuń ten wpis ręcznie.',
    entryUnreadableRetained: 'Nie udało się odczytać wpisu tego dostawcy w pliku poświadczeń i został on nietknięty. Popraw lub usuń ten wpis ręcznie.',
  },
  backup: {
    sectionTitle: 'Kopia zapasowa',
    sectionHelper: 'Zaszyfrowana kopia katalogu — nigdy Twoich zdjęć ani filmów — na Twoim własnym Dysku Google.',
    enableLabel: 'Rób kopię zapasową katalogu',
    statusConnected: (account) => `Połączono jako ${account}`,
    statusNotConnected: 'Brak połączenia',
    lastBackup: (date) => `Ostatnia kopia: ${date}`,
    lastBackupNever: 'Jeszcze bez kopii',
    nextDue: (date) => `Następne sprawdzenie: ${date}`,
    nextDueUnknown: 'Następne sprawdzenie: przy kolejnym uruchomieniu',
    runNow: 'Kopia teraz',
    running: 'Trwa kopia…',
    optionalTierLabel: 'Kopiuj też pliki pochodne (można je wygenerować ponownie)',
    optionalTierHelper: 'Podglądy zdjęć, miniatury i lustrzane klatki, jako osobna seria archiwów.',
    keepLastLabel: 'Ostatnie kopie (liczba)',
    keepWeeklyLabel: 'Kopie tygodniowe (tygodni)',
    retentionHelper: 'Starsze archiwa są usuwane po każdej udanej wysyłce; ostatnie nigdy nie znika.',
    stepperTitle: 'Włącz kopię zapasową',
    stepProvider: 'Miejsce docelowe',
    stepConnect: 'Połączenie',
    stepRecoveryKey: 'Klucz odzyskiwania',
    providerGoogle: 'Konto Google',
    providerGoogleHelper: 'Logowanie w Twojej przeglądarce. Aplikacja widzi tylko folder, który sama utworzy.',
    providerServiceAccount: 'Konto serwisowe (zaawansowane)',
    providerServiceAccountHelper: 'Dla firmowego Dysku współdzielonego. Najpierw wykonaj instrukcję konfiguracji.',
    connectGoogle: 'Połącz z Dyskiem Google',
    connectWaiting: 'Czekam na przeglądarkę…',
    connectCancel: 'Anuluj łączenie',
    sharedDriveIdLabel: 'Identyfikator Dysku współdzielonego',
    sharedDriveIdHelper: 'Ostatni fragment adresu Dysku współdzielonego w przeglądarce.',
    keyJsonLabel: 'Klucz konta serwisowego (JSON)',
    keyJsonHelper: 'Wklejasz go raz, trafia do pęku kluczy macOS i nigdy do plików aplikacji.',
    importKeyJson: 'Zaimportuj klucz i połącz',
    testConnection: 'Testuj połączenie',
    connectionReport: (account, folder) => `${account} → ${folder}`,
    recoveryKeyHelper: 'Bez tego klucza i bez tego Maca kopie są nie do odczytania. Zapisz go tam, gdzie trzymasz hasła.',
    exportRecoveryKey: 'Zapisz klucz odzyskiwania…',
    recoveryKeyExported: (path) => `Zapisano w ${path}`,
    recoveryKeyFingerprint: (fingerprint) => `Odcisk klucza: ${fingerprint}`,
    recoveryKeySavedCheckbox: 'Mam zapisany klucz odzyskiwania',
    existingArchivesWarning: 'W tym miejscu docelowym są już kopie z innego Maca. Wklej tamten klucz odzyskiwania, żeby dało się je odczytać, albo potwierdź, że pozostaną nieczytelne.',
    importRecoveryKeyLabel: 'Klucz odzyskiwania z tamtego Maca',
    importRecoveryKey: 'Użyj tego klucza',
    recoveryKeyImported: (fingerprint) => `Klucz przyjęty: ${fingerprint}`,
    acknowledgeUnreadableArchives: 'Rozumiem, że stare kopie pozostaną nieczytelne',
    finish: 'Zakończ',
    listTitle: 'Kopie zapasowe',
    tierFilterLabel: 'Rodzaj kopii',
    listEmpty: 'Nie ma jeszcze żadnej kopii.',
    listLoading: 'Wczytywanie kopii…',
    tierFilterAll: 'Wszystkie',
    tierCritical: 'Katalog',
    tierOptional: 'Pliki pochodne',
    backupRow: (date, size, appVersion) => `${date} · ${size} · wersja ${appVersion}`,
    restore: 'Przywróć',
    restoreUnsupported: (appVersion) => `Wymaga aplikacji w wersji ≥ ${appVersion}`,
    restoreDialogTitle: 'Przywrócić tę kopię?',
    restoreDialogOverwrite: 'Katalog, baza zdjęć, ustawienia aplikacji, ustawienia folderów i wycinki twarzy zostaną zastąpione tymi z kopii.',
    restoreDialogPreRestore: 'Najpierw powstanie lokalna kopia obecnego katalogu, więc nic nie przepadnie, jeśli przywracanie się nie uda.',
    restoreDialogRelaunch: 'Po zakończeniu aplikacja uruchomi się ponownie.',
    restoreRecoveryKeyLabel: 'Klucz odzyskiwania',
    restoreRecoveryKeyHelper: 'Potrzebny, gdy ten Mac nigdy nie miał klucza, którym zaszyfrowano tę kopię.',
    restoreRecoveryKeyMismatchHelper: 'Wymagany, bo tę kopię zaszyfrowano innym kluczem odzyskiwania niż zapisany na tym Macu.',
    restoreConfirm: 'Przywróć',
    restoreConfirmAgain: 'Tak, przywróć teraz',
    restoreRunning: (phase) => `Przywracanie: ${phase}`,
    restoreFailedNothingChanged: 'Nic na Twoim Macu nie zostało zmienione.',
    indicatorLabel: 'Kopia zapasowa',
    indicatorIdle: (date) => `Ostatnia kopia: ${date}`,
    indicatorFailed: 'Ostatnia kopia się nie udała. Otwórz Ustawienia > Kopia zapasowa.',
    phases: {
      idle: 'Bezczynna',
      fingerprinting: 'Sprawdzanie zmian',
      snapshotting: 'Przygotowanie migawki',
      archiving: 'Kompresja',
      encrypting: 'Szyfrowanie',
      uploading: 'Wysyłanie',
      pruning: 'Usuwanie starych kopii',
      verifying: 'Weryfikacja',
      downloading: 'Pobieranie',
      decrypting: 'Odszyfrowywanie',
      restoring: 'Przywracanie',
    },
    errorMessages: {
      backup_disabled: 'Kopia zapasowa jest wyłączona.',
      backup_auth_required: 'Trzeba ponownie połączyć miejsce docelowe.',
      backup_destination_error: 'Dysk Google zwrócił błąd.',
      backup_quota_exceeded: 'Skończyło się miejsce na Dysku.',
      backup_encryption_failed: 'Nie udało się zaszyfrować lub odszyfrować archiwum.',
      backup_integrity_failed: 'Archiwum nie przeszło kontroli spójności.',
      restore_incomplete: 'Przywracanie nie zakończyło się. Uruchom aplikację ponownie, żeby mogła wycofać zmiany z lokalnej kopii sprzed przywracania.',
      restore_refused: 'Przywracanie jest zablokowane, dopóki trwa inne zadanie katalogu.',
      recovery_key_required: 'Wymagany jest klucz odzyskiwania.',
      recovery_key_mismatch: 'Ten klucz odzyskiwania nie pasuje do żadnej kopii w tym miejscu docelowym. Wklej klucz z Maca, który je zapisał.',
      recovery_key_conflict: 'Ten Mac ma już inny klucz, którym zapisano część kopii w tym miejscu docelowym. Zachowaj dotychczasowy klucz i wklej go przy przywracaniu tamtych kopii albo potwierdź, że pozostaną nieczytelne.',
    },
  },
  durability: {
    indicatorLabel: 'Niezapisane zmiany',
    indicatorDetail: 'Nie udało się zapisać zmian katalogu na dysku. Sprawdź wolne miejsce i uprawnienia do '
      + 'katalogu ~/.ai-video-cataloger i nie zamykaj aplikacji, aż zapisze zmiany.',
  },
  errors: {
    analyzerFailed: 'Analiza nie powiodła się.',
    analyzerFailedWithCode: (code) => `Analiza nie powiodła się (kod wyjścia ${String(code)}).`,
    analyzerCommandNotFound: 'Nie znaleziono polecenia analizatora.',
    analyzerCommandNotStarted: 'Nie udało się uruchomić polecenia analizatora.',
    analyzerTimedOut: 'Przekroczono limit czasu analizy.',
    analyzerCancelled: 'Analiza została anulowana.',
    localAiUnavailable: 'Lokalny model AI jest niedostępny.',
    modelNotInstalled: 'Wybrany model nie jest zainstalowany.',
    providerAuthFailed: 'Dostawca odrzucił zapisane poświadczenia.',
    providerRateLimited: 'Osiągnięto limit zapytań dostawcy.',
    providerTimedOut: 'Przekroczono czas odpowiedzi dostawcy.',
    providerRequestFailed: 'Żądanie do dostawcy nie powiodło się.',
    providerEmptyResponse: 'Dostawca zwrócił pustą odpowiedź.',
    photoResponseInvalid: 'Odpowiedź analizatora nie pasowała do oczekiwanego formatu. Spróbuj ponownie.',
    rootNotFound: (path) => `Nie znaleziono folderu: ${path}`,
    catalogRootEmpty: 'W tym folderze nie ma przeanalizowanych danych katalogu.',
  },
  folderBar: {
    openFolder: 'Otwórz folder',
    checking: 'Sprawdzanie…',
    recentFolders: 'ostatnie foldery',
    folderActions: 'akcje folderu',
    clearRecent: 'Wyczyść ostatnie',
  },
  mediaStatus: {
    incomplete: 'Nieukończony',
    analyzed: 'Przeanalizowane',
    failed: 'Błąd analizy',
    pending: 'Oczekuje',
    notTracked: 'Nieśledzone',
    processing: 'Analizowanie…',
  },
  nestedDbDialog: {
    title: 'Wykryto zagnieżdżone bazy danych',
    bodyBefore: 'Wybrany folder zawiera zagnieżdżone foldery ',
    bodyAfter: '. Może to powodować konflikty danych i nieoczekiwane zachowanie. Usuń lub scal te zagnieżdżone bazy danych przed kontynuowaniem:',
  },
  batchSummary: {
    title: 'Analiza wsadowa ukończona',
    successful: (count) => plPlural(count, 'udany film', 'udane filmy', 'udanych filmów'),
    failed: (count) => plPlural(count, 'nieudany film', 'nieudane filmy', 'nieudanych filmów'),
    duplicatesSkipped: (count) => plPlural(count, 'pominięty duplikat', 'pominięte duplikaty', 'pominiętych duplikatów'),
    failedVideos: 'Nieudane filmy:',
    unknownError: 'Nieznany błąd',
  },
  driveSummary: {
    title: 'Analiza folderu ukończona',
    folders: (count) => plPlural(count, 'folder', 'foldery', 'folderów'),
    analyzed: (count) => plPlural(count, 'przeanalizowany plik', 'przeanalizowane pliki', 'przeanalizowanych plików'),
    skipped: (count) => plPlural(count, 'pominięty plik', 'pominięte pliki', 'pominiętych plików'),
    duplicatesSkipped: (count) => plPlural(count, 'pominięty duplikat', 'pominięte duplikaty', 'pominiętych duplikatów'),
    failed: (count) => plPlural(count, 'nieudany plik', 'nieudane pliki', 'nieudanych plików'),
    estimatedCost: (files) =>
      `szacowany koszt Gemini · ${String(files)} ${plPlural(files, 'wyceniony plik', 'wycenione pliki', 'wycenionych plików')}`,
  },
  harnessModelPicker: {
    model: 'Model',
    default: 'Domyślny (konfiguracja CLI)',
    customEscapeHatch: 'Zaawansowane: własny identyfikator modelu…',
    customModelId: 'Własny identyfikator modelu',
    unvalidated: 'Niezweryfikowany — ten identyfikator jest przekazywany do CLI bez zmian i nie jest sprawdzany względem znanej listy.',
    reasoningEffort: 'Wysiłek rozumowania',
    effortDefault: 'Domyślny',
  },
  cancelDialog: {
    batchTitle: 'Anulować analizę wsadową?',
    singleTitle: 'Anulować analizę?',
    batchBody: 'Czy na pewno chcesz anulować analizę wsadową? Zatrzyma się po zakończeniu analizy bieżącego filmu.',
    batchAlert: 'Bieżący film może pozostać w stanie nieukończonym. Już przeanalizowane filmy zachowają swoje wyniki.',
    singleBody: 'Czy na pewno chcesz anulować analizę bieżącego filmu?',
    singleAlert: 'Może to pozostawić film w stanie nieukończonym. Częściowe dane (wyodrębnione klatki, audio itp.) mogą pozostać i konieczne może być ponowne przeanalizowanie filmu od początku.',
    photoTitle: 'Anulować analizę zdjęć?',
    photoBody: 'Czy na pewno chcesz anulować bieżącą analizę zdjęć?',
    photoAlert: 'Już przeanalizowane zdjęcia zachowają wyniki. Bieżące zdjęcie może wymagać ponownej analizy.',
    continueProcessing: 'Kontynuuj analizę',
    stopBatch: 'Zatrzymaj wsad',
    cancelAnalysis: 'Anuluj analizę',
  },
  photos: {
    scanStartedLog: 'Skanowanie zdjęć…',
    scanCompletedLog: 'Skanowanie zdjęć zakończone',
    scanFailedLog: 'Skanowanie zdjęć nie powiodło się',
    emptyNoPhotos: 'Nie znaleziono zdjęć w tym folderze.',
    generateProxiesAction: 'Wygeneruj podglądy',
    generateProxiesStartedLog: 'Generowanie podglądów…',
    generateProxiesCompletedLog: 'Podglądy wygenerowane',
    generateProxiesFailedLog: 'Generowanie podglądów nie powiodło się',
    proxiesPendingStrip: 'Podglądy dla tego folderu wciąż oczekują na wygenerowanie.',
    unknownDate: 'Nieznana data',
    duplicatesBadge: (count) => `${count} ${plPlural(count, 'kopia', 'kopie', 'kopii')}`,
    missingBadge: 'Brak pliku',
    proxyFailedTooltip: 'Nie udało się wygenerować podglądu dla tego zdjęcia',
    noProxyYet: 'Podgląd jeszcze niedostępny',
    openPreview: 'Otwórz podgląd zdjęcia',
    viewerClose: 'Zamknij podgląd',
    viewerPrevious: 'Poprzednie zdjęcie',
    viewerNext: 'Następne zdjęcie',
    detailCamera: 'Aparat',
    detailLens: 'Obiektyw',
    detailDimensions: 'Wymiary',
    detailExposure: 'Czas naświetlania',
    detailIso: 'ISO',
    detailAperture: 'Przysłona',
    detailRating: 'Ocena',
    detailCaptured: 'Data wykonania',
    capturedSourceExifOffset: 'EXIF (przesunięcie UTC)',
    capturedSourceExifGpsTime: 'EXIF (czas GPS)',
    capturedSourceExifLocalAssumed: 'EXIF (założony czas lokalny)',
    capturedSourceFileMtime: 'Czas modyfikacji pliku',
    detailAlsoAt: (count) => `Także w: ${count} ${plPlural(count, 'ścieżce', 'ścieżkach', 'ścieżkach')}`,
    analyzeAction: 'Analizuj',
    analyzeCompletedLog: 'Analiza zdjęć zakończona',
    analyzeCompletedWithFailuresLog: (analysed, failed) =>
      `Analiza zdjęć zakończona: ${analysed} ${plPlural(analysed, 'przeanalizowane zdjęcie', 'przeanalizowane zdjęcia', 'przeanalizowanych zdjęć')}, ${failed} ${plPlural(failed, 'nieudane zdjęcie', 'nieudane zdjęcia', 'nieudanych zdjęć')}`,
    analyzeAllFailedLog: (failed) =>
      `Analiza zdjęć nie powiodła się: ${failed} ${plPlural(failed, 'nieudane zdjęcie', 'nieudane zdjęcia', 'nieudanych zdjęć')}`,
    analyzeFileFailedLog: (path) => `Analiza zdjęcia nie powiodła się: ${path}`,
    analyzeFailedLog: 'Analiza zdjęć nie powiodła się',
    analyzeProgress: (current, total) => `Analizowanie ${current} z ${total}…`,
    analyzeProgressFolders: (folderIndex, foldersTotal, current, total) =>
      `Folder ${folderIndex} z ${foldersTotal} — analizowanie ${current} z ${total}…`,
    cancelAnalysisAction: 'Anuluj analizę',
    analysisCancelled: 'Analiza anulowana przez użytkownika',
    analysisNone: 'Jeszcze nie przeanalizowano.',
    analysisFailedTitle: 'Błąd analizy',
    analyzeAgainAction: 'Analizuj ponownie',
    analyzeUnavailable: 'Wybierz zdjęcie, którego folder został już zeskanowany, aby rozpocząć analizę.',
    detailDescription: 'Opis',
    detailScene: 'Scena',
    detailQuality: 'Jakość',
    detailTags: 'Tagi',
    detailVariant: 'Analiza',
    provenanceProviderLocal: 'Lokalny',
    provenanceProviderApi: 'API',
    provenanceProviderHarness: 'Agent harness',
    provenanceImported: 'Zaimportowano',
    provenanceLanguageAuto: 'język aplikacji (auto)',
    provenanceLanguageEnglish: 'angielski',
    provenanceLanguagePolish: 'polski',
    variantPickerLabel: 'Wariant analizy',
    variantAutomatic: 'Automatycznie',
    scenePeople: 'Ludzie',
    sceneLandscape: 'Krajobraz',
    sceneUrban: 'Miasto',
    sceneIndoor: 'Wnętrze',
    sceneFood: 'Jedzenie',
    sceneDocument: 'Dokument',
    sceneScreenshot: 'Zrzut ekranu',
    sceneAnimal: 'Zwierzę',
    sceneVehicle: 'Pojazd',
    sceneEvent: 'Wydarzenie',
    sceneObject: 'Przedmiot',
    sceneOther: 'Inne',
    qualityGood: 'Dobra',
    qualityBlurry: 'Rozmazana',
    qualityDark: 'Ciemna',
    qualityOverexposed: 'Prześwietlona',
    qualityOther: 'Inna',
  },
  photosSidebar: {
    noFolderTitle: 'Brak otwartego folderu',
    noFolderBody: 'Otwórz folder, aby zobaczyć jego zdjęcia.',
    autoScanningBody: 'Indeksowanie zdjęć w tym folderze…',
    badgeProxyFailed: 'Podgląd nieudany',
    badgeExifMissing: 'Brak EXIF',
    badgeMissing: 'Brak pliku',
    loadMore: 'Wczytaj więcej',
    treeFolderCounts: (photoCount, analysedCount) =>
      `${photoCount} ${plPlural(photoCount, 'zdjęcie', 'zdjęcia', 'zdjęć')} · ${analysedCount} ${plPlural(analysedCount, 'przeanalizowane', 'przeanalizowane', 'przeanalizowanych')}`,
  },
  library: {
    title: 'Kolekcja',
    subtitle: 'Przeglądaj wszystko, co kiedykolwiek przeanalizowano, ze wszystkich skatalogowanych folderów.',
    countHeader: (shown, total) => shown === total
      ? `${total} ${plPlural(total, 'plik', 'pliki', 'plików')}`
      : `${shown} z ${total} ${plPlural(total, 'pliku', 'plików', 'plików')}`,
    searchPlaceholder: 'Szukaj w bibliotece…',
    broadSearch: 'Szukaj szeroko',
    broadSearchTooltip: 'Dopasowuje także początki dłuższych słów — np. „koń” znajdzie „konie” i „konny”, ale też „konferencja”.',
    recentSearches: 'Ostatnie wyszukiwania',
    topTags: 'Najczęstsze tagi',
    removeRecentSearch: (label: string) => `Usuń ${label}`,
    loadingLibrary: 'Ładowanie biblioteki…',
    loadMore: 'Wczytaj więcej',
    noRecordingDate: 'Bez daty nagrania',
    emptyCatalogTitle: 'Jeszcze nic nie przeanalizowano',
    emptyCatalogBody: 'Przeanalizuj folder z filmami lub zdjęciami, aby zacząć budować bibliotekę.',
    emptyCatalogAction: 'Przejdź do Filmów',
    noMatchTitle: (query) => query.length === 0 ? 'Brak wyników' : `Brak wyników dla „${query}”`,
    noMatchBody: 'Spróbuj innego wyszukiwania lub wyczyść filtry.',
    noMatchNamed: (parts) => `Żaden plik nie pasuje do ${parts}`,
    noMatchClearAction: 'Wyczyść wyszukiwanie',
    offlineFolderBadge: 'Dysk niepodłączony',
    missingBadge: 'Brak pliku',
    thumbnailUnavailable: 'Miniatura niedostępna',
    videoBadge: 'Wideo',
    photoBadge: 'Zdjęcie',
    gridLabel: 'Wyniki kolekcji',
    mediaEmptyTitle: 'Brak plików dla tego rodzaju mediów',
    mediaEmptyBody: 'Kolekcja zawiera pliki, ale żaden nie pasuje do wybranego rodzaju mediów.',
    showAllMedia: 'Pokaż wszystkie media',
    filterDatePresetCustom: 'Zakres własny',
    personMediaLoadFailed: 'Nie udało się wczytać mediów tej osoby.',
    refreshingResults: 'Odświeżanie wyników…',
    openInAnalysis: 'Otwórz w Analizie',
    copyPath: 'Kopiuj ścieżkę',
    groupByDate: 'Data',
    groupByFolder: 'Folder',
    filterTags: 'Tagi',
    filterPeople: 'Osoby',
    filterPlace: 'Miejsce',
    filterFolder: 'Folder',
    filterFrom: 'Od',
    filterTo: 'Do',
    filterDatePlaceholder: 'dd.mm.rrrr',
    filterDateInvalid: 'Wpisz poprawną datę (dd.mm.rrrr).',
    filterHasGps: 'GPS',
    filterHasGpsAny: 'Dowolne',
    filterHasGpsWith: 'Z GPS',
    filterHasGpsWithout: 'Bez GPS',
    filterClearAll: 'Wyczyść filtry',
    filterDatePreset: 'Szybki zakres',
    filterDatePresetAny: 'Dowolny',
    filterDatePresetThisYear: 'Ten rok',
    filterDatePresetLastYear: 'Poprzedni rok',
    chipHasGps: 'Z GPS',
    chipNoGps: 'Bez GPS',
    chipPerson: (displayName) => `Osoba: ${displayName}`,
    chipFolder: (displayName) => `Folder: ${displayName}`,
    chipDateRange: (from, to) => `${from} – ${to}`,
    chipDateFrom: (from) => `Od ${from}`,
    chipDateTo: (to) => `Do ${to}`,
    sortLabel: 'Sortuj',
    sortCapturedDesc: 'Od najnowszych',
    sortCapturedAsc: 'Od najstarszych',
    sortNameAsc: 'Nazwa',
    sortRelevance: 'Trafność',
    sortRelevanceUnavailableTooltip: 'Sortowanie po trafności wymaga jednego typu mediów — wybierz Filmy lub Zdjęcia.',
    groupByFolderUnavailableTooltip: 'Grupowanie po folderze jest dostępne tylko dla filmów.',
    hideUnavailable: 'Ukryj niedostępne',
    hideUnavailableTooltip: 'Ukrywa pozycje z odłączonego dysku oraz te, których plik zniknął.',
    hiddenFilter: 'Ukryte',
    hiddenEmptyTitle: 'Nic nie jest ukryte',
    hiddenEmptyBody: 'Żadne ukryte pliki nie pasują do tego widoku.',
    selectAll: 'Zaznacz wszystko',
    clearSelection: 'Wyczyść zaznaczenie',
    selectionCount: (count) => `${String(count)} ${plPlural(count, 'zaznaczony plik', 'zaznaczone pliki', 'zaznaczonych plików')}`,
    hideSelected: 'Ukryj',
    restoreSelected: 'Przywróć zaznaczone',
    trashSelected: 'Przenieś do Kosza',
    hideItem: 'Ukryj',
    restoreItem: 'Przywróć',
    trashDialogTitle: 'Przenieś pliki do Kosza',
    trashDialogCount: (total, videos, photos) =>
      `${String(total)} ${plPlural(total, 'plik', 'pliki', 'plików')}: ${String(videos)} ${plPlural(videos, 'film', 'filmy', 'filmów')}, ${String(photos)} ${plPlural(photos, 'zdjęcie', 'zdjęcia', 'zdjęć')}`,
    trashDialogHiddenCount: (hidden) => `W tym ${String(hidden)} ${plPlural(hidden, 'ukryty plik', 'ukryte pliki', 'ukrytych plików')}`,
    trashDialogErases: 'Pliki trafią do Kosza macOS. Analizy, tagi, twarze, miejsca, miniatury i proxy tych plików zostaną usunięte z aplikacji.',
    trashDialogRoots: 'Dotknięte foldery',
    trashDialogRootCount: (count) => `${String(count)} ${plPlural(count, 'wystąpienie', 'wystąpienia', 'wystąpień')}`,
    trashDialogConfirmCheckbox: 'Rozumiem, że to usuwa pliki z aplikacji i przenosi je do Kosza macOS.',
    trashDialogConfirm: 'Przenieś do Kosza',
    trashDialogReadOnlyTitle: 'Folder tylko do odczytu',
    trashDialogReadOnlyBody: 'Przeniesienie do Kosza jest niedostępne, ponieważ co najmniej jeden dotknięty folder jest tylko do odczytu.',
    trashDialogOfflineTitle: 'Folder offline',
    trashDialogOfflineBody: 'Przeniesienie do Kosza jest niedostępne, ponieważ co najmniej jeden dotknięty folder nie jest podłączony.',
    trashDialogLoading: 'Przygotowywanie planu przeniesienia do Kosza…',
    trashDialogNoPreview: 'Plan przeniesienia do Kosza jest niedostępny.',
    trashStarted: 'Rozpoczęto przenoszenie do Kosza',
    trashFailed: 'Przeniesienie do Kosza nie powiodło się',
    trashIncompleteCounts: (trashed, failed, notAttempted) =>
      `Przeniesiono: ${String(trashed)}. Nieudane: ${String(failed)}. Nierozpoczęte: ${String(notAttempted)}.`,
    hideFailed: 'Ukrywanie nie powiodło się',
    restoreFailed: 'Przywracanie nie powiodło się',
    mediaAll: 'Wszystko',
    mediaVideo: 'Filmy',
    mediaPhoto: 'Zdjęcia',
    videoOnlyFilterNotice: (parts) => `Filtrowanie według ${parts} dotyczy tylko filmów — zdjęcia są ukryte, gdy jest aktywne.`,
    viewerClose: 'Zamknij podgląd',
    viewerPrevious: 'Poprzedni element',
    viewerNext: 'Następny element',
  },
  preview: {
    offline: 'Ten plik znajduje się na dysku, który nie jest podłączony.',
    missing: 'Tego pliku nie ma już w skatalogowanej lokalizacji.',
    openInAnalysis: 'Otwórz w Analizie',
  },
};

export const getDict = (locale: Locale): Dictionary => (locale === 'pl' ? pl : en);
