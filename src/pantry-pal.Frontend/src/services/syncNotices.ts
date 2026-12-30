import { useSyncExternalStore } from 'react';

export interface SyncNotices {
  /** HTTP status of the last change the server rejected (and the app dropped). */
  droppedStatus: number | null;
  /** True after a `401`: sending is paused until the user signs in again. */
  authRequired: boolean;
  syncError: boolean;
  transferSuccess: { action: 'copy' | 'move'; name: string } | null;
}

const INITIAL: SyncNotices = {
  droppedStatus: null,
  authRequired: false,
  syncError: false,
  transferSuccess: null,
};

let state: SyncNotices = INITIAL;
const listeners = new Set<() => void>();

function set(next: SyncNotices): void {
  state = next;
  listeners.forEach((listener) => listener());
}

export function reportDropped(status: number): void {
  set({ ...state, droppedStatus: status });
}

export function requireAuth(): void {
  if (!state.authRequired) set({ ...state, authRequired: true });
}

export function clearAuthRequired(): void {
  if (state.authRequired) set({ ...state, authRequired: false });
}

/**
 * What can fail on its own: sending or settling a change, applying a pulled response, and refreshing the saved
 * names. Each is cleared only by its own success; the alert stays while any of them is still failing.
 */
export type SyncFailureSource = 'send' | 'pull' | 'names';

const failing = new Set<SyncFailureSource>();

function publishFailures(): void {
  const syncError = failing.size > 0;
  if (state.syncError !== syncError) set({ ...state, syncError });
}

export function reportSourceFailure(source: SyncFailureSource): void {
  failing.add(source);
  publishFailures();
}

export function clearSourceFailure(source: SyncFailureSource): void {
  failing.delete(source);
  publishFailures();
}

export function hasSourceFailure(source: SyncFailureSource): boolean {
  return failing.has(source);
}

/** Takes no argument, so it can be passed straight to `catch`. */
export function reportSyncFailure(): void {
  reportSourceFailure('send');
}

export function clearSyncFailure(): void {
  clearSourceFailure('send');
}

export function reportTransferSuccess(
  action: 'copy' | 'move',
  name: string,
): void {
  set({ ...state, transferSuccess: { action, name } });
}

export function dismissDropped(): void {
  if (state.droppedStatus !== null) set({ ...state, droppedStatus: null });
}

export function resetNotices(): void {
  failing.clear();
  set(INITIAL);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSyncNotices(): SyncNotices {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => INITIAL,
  );
}
