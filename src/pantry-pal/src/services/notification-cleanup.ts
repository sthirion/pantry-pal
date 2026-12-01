import type { PushSubscriptionStore } from './push-subscription-store.js';

export const NOTIFICATION_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export interface NotificationCleanupResult {
  handoffs: number;
  subscriptions: number;
}

/**
 * Deletes handoff ledger rows older than the rolling limit window and, once `keyIds` are known, subscriptions made
 * with a key pair that is no longer configured (a rotation overlap that has ended).
 */
export function cleanUpNotifications(
  store: PushSubscriptionStore,
  keyIds?: string[],
): NotificationCleanupResult {
  return {
    handoffs: store.pruneHandoffs(),
    subscriptions: keyIds?.length ? store.removeUnusableKeys(keyIds) : 0,
  };
}

/** Cleans up at startup and then every hour. Returns a function that stops it. */
export function startNotificationCleanup(
  store: PushSubscriptionStore,
  {
    keyIds,
    intervalMs = NOTIFICATION_CLEANUP_INTERVAL_MS,
    onError = console.error,
  }: {
    keyIds?: string[];
    intervalMs?: number;
    onError?: (error: unknown) => void;
  } = {},
): () => void {
  const run = () => {
    try {
      cleanUpNotifications(store, keyIds);
    } catch (error) {
      try {
        onError(error);
      } catch {
        // A failing error handler must never break the scheduler.
      }
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
