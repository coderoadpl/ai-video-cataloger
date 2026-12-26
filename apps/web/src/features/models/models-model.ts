import type { z } from 'zod';

import { WHISPER_MODELS } from '@core/domain/index.js';
import type {
  dependencyStatusSchema,
  faceArtifactsStatusOutputSchema,
  jobProgressSchema,
  localAiTierSchema,
  machineSchema,
  whisperModelListEntrySchema,
} from '@core/contract/index.js';

import { type Dictionary } from '../../i18n/dictionary.js';

export type WhisperModelEntry = z.output<typeof whisperModelListEntrySchema>;
export type LocalAiTier = z.output<typeof localAiTierSchema>;
export type Machine = z.output<typeof machineSchema>;
export type ModelPackKind = 'face' | 'pet';
export type ModelPackStatus = z.output<typeof faceArtifactsStatusOutputSchema>;
type ModelPackArtifacts = ModelPackStatus['artifacts'];
export type ModelPackState = 'installed' | 'missing' | 'damaged';
export type DependencyStatus = z.output<typeof dependencyStatusSchema>;

export const whisperRowsForRuntime = (
  models: readonly WhisperModelEntry[],
  runtimeSource: 'configured' | 'managed' | 'system' | null,
): WhisperModelEntry[] =>
  models.map((model) => (runtimeSource === 'system' ? { ...model, active: false } : model));

export const whisperDiskUsageMb = (models: readonly WhisperModelEntry[]): number =>
  models
    .filter((model) => model.downloaded)
    .reduce((total, model) => total + WHISPER_MODELS[model.name].sizeMb, 0);

export const formatMb = (mb: number): string =>
  mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;

const BYTES_PER_MIB = 1024 * 1024;

const manifestBytes = (artifacts: ModelPackArtifacts): number =>
  artifacts.reduce((total, artifact) => total + (artifact.bytes ?? 0), 0);

export const modelPackState = (pack: ModelPackStatus): ModelPackState => {
  if (pack.ready) return 'installed';
  return pack.artifacts.some((artifact) => artifact.sizeBytes !== null) ? 'damaged' : 'missing';
};

export const modelPackSizeMib = (artifacts: ModelPackArtifacts): number =>
  Math.round(manifestBytes(artifacts) / BYTES_PER_MIB);

export const modelPackLicenses = (artifacts: ModelPackArtifacts): string =>
  [...new Set(artifacts.map((artifact) => artifact.license))].join(', ');

export const modelPackPercentage = (
  progress: z.output<typeof jobProgressSchema> | null,
  artifacts: ModelPackArtifacts,
): number => {
  const percentage = progress?.percentage ?? 0;
  const total = manifestBytes(artifacts);
  if (progress?.current === undefined || total === 0) return Math.round(percentage);
  const finished = manifestBytes(artifacts.slice(0, progress.current - 1));
  const current = artifacts[progress.current - 1]?.bytes ?? 0;
  return Math.round(((finished + (current * percentage) / 100) / total) * 100);
};

export const tierSupportBadge = (
  dictionary: Dictionary,
  tier: LocalAiTier,
): { text: string; token: 'completed' | 'error' } => {
  switch (tier.supportLevel) {
    case 'ok':
      return { text: dictionary.models.compatible, token: 'completed' };
    case 'insufficient-ram':
      return { text: dictionary.models.needsRam(tier.minTotalMemGB), token: 'error' };
    case 'unsupported-platform':
      return { text: dictionary.models.appleSiliconRequired, token: 'error' };
  }
};
