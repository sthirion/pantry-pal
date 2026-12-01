import { ApiError } from './apiClient';
import { notificationService } from './notificationService';
import { classifyStatus } from './outbox';

const STORAGE_KEY = 'pantry-pal.pendingPushRemovals';

const listeners = new Set<() => void>();

function read(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '');
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
}

function write(endpoints: readonly string[]): void {
  if (endpoints.length === 0) localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, JSON.stringify(endpoints));
  listeners.forEach((listener) => listener());
}

/** Calls `listener` when the queue changes here or in another tab; returns the unsubscribe function. */
export function subscribePushRemovals(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** A value that is empty while nothing is queued and changes whenever the queue does, for `useSyncExternalStore`. */
export function pushRemovalSnapshot(): string {
  return localStorage.getItem(STORAGE_KEY) ?? '';
}

/** Queues the server-side removal of a subscription once per endpoint; it survives restarts. */
export function queuePushRemoval(endpoint: string): void {
  const queued = read();
  if (!queued.includes(endpoint)) write([...queued, endpoint]);
}

export function clearQueuedPushRemoval(endpoint: string): void {
  const queued = read();
  if (queued.includes(endpoint)) write(queued.filter((e) => e !== endpoint));
}

/** True when the failure may pass on its own (offline, timeout, `429`, `5xx`), so the removal is worth queueing. */
export function isRetryableRemovalFailure(error: unknown): boolean {
  return (
    !(error instanceof ApiError) || classifyStatus(error.status) === 'retry'
  );
}

let flushing: Promise<void> | undefined;

/** Sends the queued removals oldest first; it stops at the first failure that may still pass and never throws. */
export function flushPushRemovals(): Promise<void> {
  flushing ??= (async () => {
    for (const endpoint of read()) {
      try {
        await notificationService.removeSubscription(endpoint);
      } catch (error) {
        if (!(error instanceof ApiError)) return;
        const action = classifyStatus(error.status);
        if (action === 'retry' || action === 'auth') return;
      }
      clearQueuedPushRemoval(endpoint);
    }
  })().finally(() => {
    flushing = undefined;
  });
  return flushing;
}
