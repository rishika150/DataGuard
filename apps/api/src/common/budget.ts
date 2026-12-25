import { errorTag, log } from './logger';

export class BudgetExceededError extends Error {
  constructor() {
    super('Time budget exceeded');
    this.name = 'BudgetExceededError';
  }
}

/** How long to wait for cancelled reads to release their connections before moving on. */
export const CLEANUP_GRACE_MS = 2000;

/**
 * Runs work under an absolute deadline on the monotonic clock. On expiry, or if the caller aborts the controller, the
 * signal cancels the work and this waits briefly for its cleanup. A value that arrives late is always discarded.
 *
 * A timer cannot interrupt synchronous code: work that blocks the event loop runs to its end, and only then is its
 * value refused. The deadline is therefore also checked when the work returns.
 */
export async function withBudget<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
  controller = new AbortController(),
): Promise<T> {
  const { signal } = controller;
  signal.throwIfAborted();
  const deadline = performance.now() + ms;
  const expire = () => controller.abort(new BudgetExceededError());
  const timer = setTimeout(expire, ms);
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  // Handled through the race below; this covers an abort raised before the race is set up.
  aborted.catch(() => undefined);
  try {
    const task = start(work, controller);
    try {
      const value = await Promise.race([task, aborted]);
      // An earlier abort keeps its own reason.
      if (!signal.aborted && performance.now() >= deadline) expire();
      signal.throwIfAborted();
      return value;
    } catch (e) {
      if (signal.aborted && !(await settles(task, CLEANUP_GRACE_MS))) {
        log.warn('cancelled work did not stop within the cleanup grace period', { reason: errorTag(signal.reason) });
      }
      throw e;
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/** Work that throws before returning its promise may already have started something, so the signal cancels that. */
function start<T>(work: (signal: AbortSignal) => Promise<T>, controller: AbortController): Promise<T> {
  try {
    return work(controller.signal);
  } catch (e) {
    controller.abort(e);
    throw e;
  }
}

async function settles(task: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const done = task.then(
    () => true,
    () => true,
  );
  const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  try {
    return await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}
