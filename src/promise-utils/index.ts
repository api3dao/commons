/* eslint-disable functional/no-try-statements */

import isError from 'lodash/isError.js';
import noop from 'lodash/noop.js';

// NOTE: We use discriminated unions over "success" property
export type GoResultSuccess<T> = { data: T; success: true; error: undefined };
export type GoResultError<E extends Error = Error> = { data: undefined; error: E; success: false };
export type GoResult<T, E extends Error = Error> = GoResultSuccess<T> | GoResultError<E>;

export interface StaticDelayOptions {
  type: 'static';
  delayMs: number;
}

export interface RandomDelayOptions {
  type: 'random';
  minDelayMs: number;
  maxDelayMs: number;
}

export interface GoAsyncOptions<E extends Error = Error> {
  retries?: number; // Number of retries to attempt if the go callback is unsuccessful.
  attemptTimeoutMs?: number | number[]; // The timeout for each attempt. Can provide an array for different timeouts for each attempt. If the array is shorter than the number of retries, the last value is used for all remaining attempts, if the length of the array is longer than the number of retries, the extra values are ignored.
  totalTimeoutMs?: number; // The maximum timeout for all attempts and delays. No more retries are performed after this timeout.
  delay?: StaticDelayOptions | RandomDelayOptions; // Type of the delay before each attempt. There is no delay before the first request.
  onAttemptError?: (goRes: GoResultError<E>) => void; // Callback invoked after each failed attempt is completed. This callback does not fire for the last attempt, when a "totalTimeoutMs" is exceeded or when the "signal" is aborted (these should be handled explicitly with the result of "go" call).
  signal?: AbortSignal; // Aborts the go call. The signal passed to the in-flight attempt is aborted, no more retries are performed and the abort reason is returned as the error.
}

export class GoWrappedError extends Error {
  constructor(public reason: unknown) {
    super(String(reason));
  }
}

export class GoTimeoutError extends Error {
  override name = 'TimeoutError';
}

// NOTE: This needs to be written using 'function' syntax (cannot be arrow function)
// See: https://github.com/microsoft/TypeScript/issues/34523#issuecomment-542978853
export function assertGoSuccess<T>(result: GoResult<T>): asserts result is GoResultSuccess<T> {
  if (!result.success) {
    throw result.error;
  }
}

// NOTE: This needs to be written using 'function' syntax (cannot be arrow function)
// See: https://github.com/microsoft/TypeScript/issues/34523#issuecomment-542978853
export function assertGoError<E extends Error>(result: GoResult<any, E>): asserts result is GoResultError<E> {
  if (result.success) {
    throw new Error('Assertion failed. Expected error, but no error was thrown');
  }
}

export const success = <T>(value: T): GoResultSuccess<T> => {
  return { success: true, data: value, error: undefined };
};

// We allow the consumer to type which error is returned. The "err" parameter has weaker type ("Error") to accommodate
// for a generic error thrown by the go functions.
export const fail = <E extends Error>(err: Error): GoResultError<E> => {
  return { success: false, data: undefined, error: err as E };
};

const createGoError = <E extends Error>(err: unknown): GoResultError<E> => {
  if (isError(err)) return fail(err);
  return fail(new GoWrappedError(err));
};

export const goSync = <T, E extends Error = Error>(fn: () => T): GoResult<T, E> => {
  try {
    return success(fn());
  } catch (error) {
    return createGoError<E>(error);
  }
};

const getRandomInRange = (min: number, max: number) => {
  return Math.random() * (max - min) + min;
};

const getDelayMs = (delay: StaticDelayOptions | RandomDelayOptions) => {
  switch (delay.type) {
    case 'random': {
      return getRandomInRange(delay.minDelayMs, delay.maxDelayMs);
    }
    case 'static': {
      return delay.delayMs;
    }
  }
};

const getAttemptTimeoutMs = (attemptTimeoutMs: number | number[] | undefined, attemptIndex: number) => {
  if (!Array.isArray(attemptTimeoutMs)) return attemptTimeoutMs;
  return attemptTimeoutMs[attemptIndex] ?? attemptTimeoutMs.at(-1);
};

// Returns a function that stops the forwarding, so that a long-lived source signal does not accumulate listeners.
const forwardAbort = (source: AbortSignal, target: AbortController) => {
  if (source.aborted) {
    target.abort(source.reason);
    return noop;
  }

  const abortTarget = () => target.abort(source.reason);
  source.addEventListener('abort', abortTarget, { once: true });
  return () => source.removeEventListener('abort', abortTarget);
};

const abortAfterTimeout = (controller: AbortController, timeoutMs: number, message: string) => {
  const timeoutId = setTimeout(() => controller.abort(new GoTimeoutError(message)), timeoutMs);
  return () => clearTimeout(timeoutId);
};

// Must be called before anything can abort the signal, because an already aborted signal never fires the event.
const waitForAbort = async (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });

// Resolves after the given time, or earlier when the signal is aborted.
const sleep = async (ms: number, signal: AbortSignal) => {
  const sleepController = new AbortController();
  const sleepEnd = waitForAbort(sleepController.signal);
  const stopForwardingAbort = forwardAbort(signal, sleepController);
  const timeoutId = setTimeout(() => sleepController.abort(), ms);

  await sleepEnd;
  clearTimeout(timeoutId);
  stopForwardingAbort();
};

// An async function turns a synchronous throw of "fn" into a rejection, so it is handled like any other failure.
const callAsync = async <T>(fn: () => T) => fn();

const attempt = async <T, E extends Error>(
  fn: (signal: AbortSignal) => T | PromiseLike<T>,
  goSignal: AbortSignal,
  attemptTimeoutMs: number | undefined
): Promise<GoResult<Awaited<T>, E>> => {
  if (goSignal.aborted) return createGoError<E>(goSignal.reason);

  const attemptController = new AbortController();
  const attemptSignal = attemptController.signal;
  const abortRejection = waitForAbort(attemptSignal).then(() => {
    throw attemptSignal.reason;
  });

  const stopForwardingAbort = forwardAbort(goSignal, attemptController);
  const clearAttemptTimeout =
    attemptTimeoutMs === undefined
      ? noop
      : abortAfterTimeout(attemptController, attemptTimeoutMs, `Attempt timed out after ${attemptTimeoutMs} ms`);

  const goResult = await Promise.race([callAsync(() => fn(attemptSignal)), abortRejection])
    .then(success)
    // The function may reject first after noticing the aborted signal, but the abort reason describes the failure better.
    .catch((error) => createGoError<E>(attemptSignal.aborted ? attemptSignal.reason : error));

  clearAttemptTimeout();
  stopForwardingAbort();
  return goResult;
};

const attemptWithRetries = async <T, E extends Error>(
  fn: (signal: AbortSignal) => T | PromiseLike<T>,
  goSignal: AbortSignal,
  options: GoAsyncOptions<E>
): Promise<GoResult<Awaited<T>, E>> => {
  const { retries = 0, attemptTimeoutMs, delay, onAttemptError } = options;

  for (let attemptIndex = 0; ; attemptIndex++) {
    const goResult = await attempt<T, E>(fn, goSignal, getAttemptTimeoutMs(attemptTimeoutMs, attemptIndex));
    // Every comparison with NaN is false, so comparing this way makes NaN retries mean no retries instead of endless ones.
    const hasRetriesLeft = attemptIndex < retries;
    if (!hasRetriesLeft || goResult.success || goSignal.aborted) return goResult;

    if (onAttemptError) goSync(() => onAttemptError(goResult));
    if (delay) await sleep(getDelayMs(delay), goSignal);
  }
};

export const go = async <T, E extends Error = Error>(
  fn: (signal: AbortSignal) => T | PromiseLike<T>,
  options: GoAsyncOptions<E> = {}
): Promise<GoResult<Awaited<T>, E>> => {
  const { signal, totalTimeoutMs } = options;

  const goController = new AbortController();
  const stopForwardingAbort = signal ? forwardAbort(signal, goController) : noop;
  const clearTotalTimeout =
    totalTimeoutMs === undefined
      ? noop
      : abortAfterTimeout(goController, totalTimeoutMs, `Total timeout of ${totalTimeoutMs} ms exceeded`);

  try {
    return await attemptWithRetries(fn, goController.signal, options);
  } finally {
    clearTotalTimeout();
    stopForwardingAbort();
  }
};
