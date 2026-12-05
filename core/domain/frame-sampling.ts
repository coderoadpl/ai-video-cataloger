import { z } from 'zod';

export const FRAME_SAMPLING_MODES = ['fixed', 'rate'] as const;
export const MAX_RATE_FRAMES = 24;
export const MAX_FRAME_INTERVAL_SECONDS = 3600;
export const DEFAULT_FRAME_RATE = { interval_seconds: 30, min: 3, max: MAX_RATE_FRAMES } as const;

export const frameSamplingModeSchema = z.enum(FRAME_SAMPLING_MODES);
export const rateFrameCountSchema = z.number().int().min(1).max(MAX_RATE_FRAMES);
export const frameRateSchema = z.strictObject({
  interval_seconds: z.number().int().min(1).max(MAX_FRAME_INTERVAL_SECONDS),
  min: rateFrameCountSchema,
  max: rateFrameCountSchema,
}).refine(({ min, max }) => min <= max, { path: ['max'], message: 'Maximum must be at least the minimum' });

export type FrameSamplingMode = z.output<typeof frameSamplingModeSchema>;
export type FrameRate = z.output<typeof frameRateSchema>;
export type FrameSampling = { mode: 'fixed'; frames: number } | { mode: 'rate'; rate: FrameRate };

export const effectiveFrameCount = (sampling: FrameSampling, durationSeconds?: number | null): number => {
  if (sampling.mode === 'fixed') return sampling.frames;
  const { interval_seconds, min, max } = sampling.rate;
  if (durationSeconds == null || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return min;
  return Math.min(max, Math.max(min, Math.ceil(durationSeconds / interval_seconds)));
};
