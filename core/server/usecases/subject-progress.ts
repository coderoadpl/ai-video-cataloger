import { appError, ok, type AppError, type Result } from '@core/domain/index.js';

import { JOB_CANCELLED_ERROR_MESSAGE, type JobExecutionContext, type JobProgress } from '../ports.js';

const COOPERATIVE_SLICE_MS = 8;

export const cancelled = (progress: JobExecutionContext | undefined): Result<void, AppError> => {
  if (progress?.signal.aborted === true) {
    return { ok: false, error: appError('processing_error', JOB_CANCELLED_ERROR_MESSAGE) };
  }
  return ok(undefined);
};

export const cancelledOr = (
  progress: JobExecutionContext | undefined,
  failure: Result<never, AppError>,
): Result<never, AppError> => {
  const cancellation = cancelled(progress);
  return cancellation.ok ? failure : cancellation;
};

export const isCancellation = (progress: JobExecutionContext | undefined, error: AppError): boolean =>
  progress?.signal.aborted === true || error.message === JOB_CANCELLED_ERROR_MESSAGE;

export const report = (
  progress: JobExecutionContext | undefined,
  progressInput: JobProgress,
): Promise<Result<void, AppError>> =>
  progress === undefined ? Promise.resolve(ok(undefined)) : progress.reportProgress(progressInput);

export const drainCooperatively = async <Phase, T>(
  steps: Generator<Phase, T>,
  progress: JobExecutionContext | undefined,
  onSlice: (phase: Phase) => Promise<Result<void, AppError>> = () => Promise.resolve(ok(undefined)),
): Promise<Result<T, AppError>> => {
  let step = steps.next();
  let lastYield = Date.now();
  while (step.done !== true) {
    if (Date.now() - lastYield >= COOPERATIVE_SLICE_MS) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const sliced = await onSlice(step.value);
      if (!sliced.ok) return sliced;
      lastYield = Date.now();
    }
    const cancellation = cancelled(progress);
    if (!cancellation.ok) return cancellation;
    step = steps.next();
  }
  return ok(step.value);
};
