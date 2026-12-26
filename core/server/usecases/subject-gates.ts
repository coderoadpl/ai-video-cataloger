import { appError, ok, type AppError, type FileArtifact, type Result, type SubjectKind } from '@core/domain/index.js';

import type { ConfigStore, FileSystemPort, GlobalCatalogStore, ModelDownloadPort } from '../ports.js';
import { resolveConfigValues } from './config-resolution.js';

const SUBJECT_GATES = {
  face: {
    configKey: 'faces_enabled',
    code: 'faces_disabled',
    message: 'Face indexing is disabled. Set faces_enabled=true to enable it.',
  },
  pet: {
    configKey: 'pets_enabled',
    code: 'pets_disabled',
    message: 'Pet indexing is disabled. Set pets_enabled=true to enable it.',
  },
} as const satisfies Record<SubjectKind, unknown>;

export interface SubjectGateDeps {
  config: ConfigStore;
  fs: FileSystemPort;
}

export const subjectEnabled = async (
  deps: SubjectGateDeps,
  kind: SubjectKind,
  folder?: string | undefined,
): Promise<Result<boolean, AppError>> => {
  const resolved = await resolveConfigValues(deps.config, folder === undefined ? undefined : deps.fs.resolve(folder));
  if (!resolved.ok) return resolved;
  const enabled = resolved.value.effective[SUBJECT_GATES[kind].configKey];
  return ok(enabled === 'true' || enabled === 'yes' || enabled === '1');
};

const subjectDisabled = (kind: SubjectKind): Result<never, AppError> =>
  ({ ok: false, error: appError(SUBJECT_GATES[kind].code, SUBJECT_GATES[kind].message) });

export const ensureSubjectEnabled = async (
  deps: SubjectGateDeps,
  kind: SubjectKind,
  folder?: string | undefined,
): Promise<Result<void, AppError>> => {
  const enabled = await subjectEnabled(deps, kind, folder);
  if (!enabled.ok) return enabled;
  return enabled.value ? ok(undefined) : subjectDisabled(kind);
};

export interface StoredSubjectGateDeps extends SubjectGateDeps {
  globalCatalog: GlobalCatalogStore;
}

export const storedSubjectsReachable = async (
  deps: StoredSubjectGateDeps,
  kind: SubjectKind,
): Promise<Result<boolean, AppError>> => {
  const enabled = await subjectEnabled(deps, kind);
  if (!enabled.ok || enabled.value || kind === 'face') return enabled;
  const stored = await deps.globalCatalog.faceStatus(kind);
  if (!stored.ok) return stored;
  return ok(stored.value.people > 0 || stored.value.observations > 0);
};

export const ensureStoredSubjectsReachable = async (
  deps: StoredSubjectGateDeps,
  kind: SubjectKind,
): Promise<Result<void, AppError>> => {
  const reachable = await storedSubjectsReachable(deps, kind);
  if (!reachable.ok) return reachable;
  return reachable.value ? ok(undefined) : subjectDisabled(kind);
};

export const artifactsInstalled = async (
  downloads: ModelDownloadPort,
  artifacts: readonly FileArtifact[],
): Promise<Result<boolean, AppError>> => {
  for (const artifact of artifacts) {
    const downloaded = await downloads.isFileArtifactDownloaded(artifact);
    if (!downloaded.ok) return downloaded;
    if (!downloaded.value) return ok(false);
  }
  return ok(true);
};
