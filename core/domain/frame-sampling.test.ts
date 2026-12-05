import { describe, expect, it } from 'vitest';

import { DEFAULT_FRAME_RATE, MAX_RATE_FRAMES, effectiveFrameCount, frameRateSchema } from './frame-sampling.js';

const rate = { mode: 'rate', rate: DEFAULT_FRAME_RATE } as const;

describe('frame sampling', () => {
  it('does not use duration for fixed sampling', () => {
    for (const duration of [undefined, null, 0, 120, 10_000]) {
      expect(effectiveFrameCount({ mode: 'fixed', frames: 6 }, duration)).toBe(6);
    }
  });

  it.each([[10, 3], [120, 4], [120.01, 5], [30_000, MAX_RATE_FRAMES]])('maps %s seconds to %s frames', (duration, count) => {
    expect(effectiveFrameCount(rate, duration)).toBe(count);
  });

  it.each([undefined, null, 0, -1, NaN, Infinity, -Infinity])('uses the minimum for duration %s', (duration) => {
    expect(effectiveFrameCount(rate, duration)).toBe(DEFAULT_FRAME_RATE.min);
  });

  it('supports equal bounds', () => {
    const profile = frameRateSchema.parse({ interval_seconds: 10, min: 7, max: 7 });
    expect(effectiveFrameCount({ mode: 'rate', rate: profile }, 900)).toBe(7);
  });

  it.each([
    { interval_seconds: 0 }, { interval_seconds: 3601 }, { interval_seconds: '30' },
    { interval_seconds: 1.5 }, { interval_seconds: NaN }, { interval_seconds: Infinity },
    { min: 0 }, { min: 25 }, { min: '3' }, { min: 2.5 },
    { max: 0 }, { max: 25 }, { max: '24' }, { max: 3.5 }, { max: 2 },
    { max: undefined }, { interval_seconds: undefined }, { min: undefined }, { extra: 'unexpected' },
  ])('rejects invalid profiles containing %j', (override) => {
    expect(frameRateSchema.safeParse({ ...DEFAULT_FRAME_RATE, ...override }).success).toBe(false);
  });
});
