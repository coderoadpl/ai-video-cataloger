import { appError, type AppError, type Result } from '@core/domain/index.js';
import { MediaStoppedError } from '@core/server/index.js';

export interface ProcessLimits {
  versionTimeoutMs: number;
  probeTimeoutMs: number;
  frameTimeoutMs: number;
  audioStallTimeoutMs: number;
  terminateGraceMs: number;
  killGraceMs: number;
}

export const DEFAULT_PROCESS_LIMITS: ProcessLimits = {
  versionTimeoutMs: 15_000,
  probeTimeoutMs: 60_000,
  frameTimeoutMs: 120_000,
  audioStallTimeoutMs: 600_000,
  terminateGraceMs: 5_000,
  killGraceMs: 2_000,
};

export type StopSignal = 'SIGTERM' | 'SIGKILL';

export interface SupervisedProcess {
  kill(signal: StopSignal): void;
  abandon?(): void;
}

export interface SupervisionInput<T> {
  label: string;
  timeoutMs: number;
  limits: ProcessLimits;
  signal?: AbortSignal | undefined;
  start(handle: { settle(result: Result<T, AppError>): void; recordActivity(): void }): SupervisedProcess;
}

export const processAborted = (label: string): Result<never, AppError> => stopped(`${label} was cancelled`, 'cancelled');

export const ignoringErrors = (action: () => void): void => {
  try {
    action();
  } catch {
    return;
  }
};

export const supervise = <T>(input: SupervisionInput<T>): Promise<Result<T, AppError>> => {
  if (input.signal?.aborted === true) return Promise.resolve(processAborted(input.label));
  return new Promise((resolve) => {
    let child: SupervisedProcess | null = null;
    let settled = false;
    let stopResult: Result<never, AppError> | null = null;
    let timer: NodeJS.Timeout | null = null;

    const schedule = (action: () => void, delayMs: number): void => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(action, delayMs);
    };
    const settle = (result: Result<T, AppError>): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      input.signal?.removeEventListener('abort', abort);
      resolve(stopResult ?? result);
    };
    const stop = (result: Result<never, AppError>): void => {
      if (settled || stopResult !== null) return;
      stopResult = result;
      schedule(() => {
        schedule(() => {
          ignoringErrors(() => child?.abandon?.());
          settle(result);
        }, input.limits.killGraceMs);
        ignoringErrors(() => child?.kill('SIGKILL'));
      }, input.limits.terminateGraceMs);
      ignoringErrors(() => child?.kill('SIGTERM'));
    };
    const abort = (): void => stop(processAborted(input.label));
    const armTimeout = (): void => schedule(
      () => stop(stopped(`${input.label} did not respond within ${String(input.timeoutMs / 1_000)} s and was stopped`, 'timeout')),
      input.timeoutMs,
    );
    const recordActivity = (): void => {
      if (!settled && stopResult === null) armTimeout();
    };

    input.signal?.addEventListener('abort', abort, { once: true });
    armTimeout();
    try {
      child = input.start({ settle, recordActivity });
    } catch (cause) {
      settle({
        ok: false,
        error: appError('processing_error', cause instanceof Error ? cause.message : `Failed to run ${input.label}`, cause),
      });
    }
  });
};

const stopped = (message: string, reason: MediaStoppedError['reason']): Result<never, AppError> => ({
  ok: false,
  error: appError('processing_error', message, new MediaStoppedError(message, reason)),
});
