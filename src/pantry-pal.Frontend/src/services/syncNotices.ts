import { useSyncExternalStore } from 'react';
import { liveQuery, type Subscription } from 'dexie';
import { db } from './db';

export interface SyncNotices {
  /** HTTP status of the last change the server rejected (and the app dropped). */
  droppedStatus: number | null;
  /** True after a `401`: sending is paused until the user signs in again. */
  authRequired: boolean;
  syncError: boolean;
  /** A sync response could not be read; takes precedence over `syncError`. */
  unreadable: boolean;
  transferSuccess: { action: 'copy' | 'move'; name: string } | null;
}

const INITIAL: SyncNotices = {
  droppedStatus: null,
  authRequired: false,
  syncError: false,
  unreadable: false,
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

/** Ids of the queued changes and preserved names whose last answer was unreadable. */
const unreadableAcks = new Set<string>();
const unreadableNames = new Set<string>();
let unreadablePull = false;
let watcher: Subscription | undefined;

function publishUnreadable(): void {
  const tracked = unreadableAcks.size > 0 || unreadableNames.size > 0;
  if (!tracked) {
    watcher?.unsubscribe();
    watcher = undefined;
  }
  const unreadable = tracked || unreadablePull;
  if (state.unreadable !== unreadable) set({ ...state, unreadable });
}

function remove(tracked: Set<string>, ids: Iterable<string>): void {
  for (const id of ids) tracked.delete(id);
  publishUnreadable();
}

/**
 * Drops an id once its change left the queue or was blocked, or its name stopped being pending, whatever
 * removed it. A new subscription reads the store afresh, so a removal made before the report counts too.
 */
function watchTracked(): void {
  watcher?.unsubscribe();
  watcher = liveQuery(async () => {
    const [entries, names] = await Promise.all([
      db.outbox.toArray(),
      db.preservedNames.toArray(),
    ]);
    return {
      queued: new Set(
        entries
          .filter((entry) => !entry.blocked)
          .map((entry) => entry.mutation.id),
      ),
      pending: new Set(
        names.filter((row) => row.state === 'pending').map((row) => row.id),
      ),
    };
  }).subscribe({
    next: ({ queued, pending }) => {
      remove(
        unreadableAcks,
        [...unreadableAcks].filter((id) => !queued.has(id)),
      );
      remove(
        unreadableNames,
        [...unreadableNames].filter((id) => !pending.has(id)),
      );
    },
  });
}

function track(tracked: Set<string>, ids: readonly string[]): void {
  const added = ids.filter((id) => !tracked.has(id));
  if (added.length === 0) return;
  for (const id of added) tracked.add(id);
  publishUnreadable();
  watchTracked();
}

export function reportUnreadableAck(mutationId: string): void {
  track(unreadableAcks, [mutationId]);
}

export function clearUnreadableAck(mutationId: string): void {
  remove(unreadableAcks, [mutationId]);
}

export function reportUnreadableNames(ids: readonly string[]): void {
  track(unreadableNames, ids);
}

export function clearUnreadableNames(ids: readonly string[]): void {
  remove(unreadableNames, ids);
}

export function reportUnreadablePull(): void {
  unreadablePull = true;
  publishUnreadable();
}

export function clearUnreadablePull(): void {
  unreadablePull = false;
  publishUnreadable();
}

/** Forgets every unreadable response: the session they belong to has ended. */
export function clearUnreadable(): void {
  unreadableAcks.clear();
  unreadableNames.clear();
  unreadablePull = false;
  publishUnreadable();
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
  clearUnreadable();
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
