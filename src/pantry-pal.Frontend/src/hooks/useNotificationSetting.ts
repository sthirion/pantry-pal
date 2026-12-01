import { useEffect, useState, useSyncExternalStore } from 'react';
import { useMutation } from '@tanstack/react-query';
import { notificationService } from '../services/notificationService';
import type { DeviceNotificationState } from '../services/notifications.types';
import {
  clearQueuedPushRemoval,
  isRetryableRemovalFailure,
  pushRemovalSnapshot,
  queuePushRemoval,
  subscribePushRemovals,
} from '../services/pendingPushRemoval';
import {
  decodeVapidKey,
  getPushRegistration,
  readDeviceState,
  toSaveRequest,
} from '../services/pushDevice';

export type NotificationPhase = 'checking' | DeviceNotificationState;

/** What went wrong with the last attempt; the switch always shows the browser's real state. */
export type NotificationProblem =
  | 'notGranted'
  | 'enableFailed'
  | 'disableFailed';

type EnableOutcome = 'enabled' | 'denied' | 'dismissed';

/** Asks permission first, so the prompt stays tied to the user's tap, then subscribes and saves on the server. */
async function enableNotifications(): Promise<EnableOutcome> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return permission === 'denied' ? 'denied' : 'dismissed';
  }
  const key = await notificationService.getPublicKey();
  const registration = await getPushRegistration();
  if (!registration) throw new Error('No service worker is registered.');
  let existing = await registration.pushManager.getSubscription();
  if (existing) {
    const settings = await notificationService.getSettings(existing.endpoint);
    if (
      settings.applicationServerKeyId &&
      settings.applicationServerKeyId !== key.applicationServerKeyId
    ) {
      await existing.unsubscribe().catch(() => false);
      existing = null;
    }
  }
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeVapidKey(key.publicKey),
    }));
  try {
    await notificationService.saveSubscription(
      toSaveRequest(subscription, key.applicationServerKeyId),
    );
  } catch (error) {
    // Drop only the subscription made here, so a retry needs no new permission prompt.
    if (!existing) await subscription.unsubscribe().catch(() => false);
    throw error;
  }
  clearQueuedPushRemoval(subscription.endpoint);
  return 'enabled';
}

/** Turns the browser subscription off at once, then removes it on the server, or queues that when it cannot be reached. */
async function disableNotifications(): Promise<void> {
  const registration = await getPushRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  const { endpoint } = subscription;
  await subscription.unsubscribe();
  if (!navigator.onLine) {
    queuePushRemoval(endpoint);
    return;
  }
  try {
    await notificationService.removeSubscription(endpoint);
  } catch (error) {
    if (!isRetryableRemovalFailure(error)) throw error;
    queuePushRemoval(endpoint);
  }
}

/** State and actions of this device's notification switch. */
export function useNotificationSetting() {
  const [phase, setPhase] = useState<NotificationPhase>('checking');
  const [problem, setProblem] = useState<NotificationProblem | null>(null);
  const pendingRemoval =
    useSyncExternalStore(subscribePushRemovals, pushRemovalSnapshot) !== '';

  useEffect(() => {
    let active = true;
    void readDeviceState().then(async (state) => {
      if (!active) return;
      if (state === 'on') {
        const registration = await getPushRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (subscription) {
          try {
            const [key, settings] = await Promise.all([
              notificationService.getPublicKey(),
              notificationService.getSettings(subscription.endpoint),
            ]);
            if (
              settings.applicationServerKeyId &&
              settings.applicationServerKeyId !== key.applicationServerKeyId
            ) {
              setPhase('off');
              return;
            }
          } catch {
            // Keep the browser state when settings cannot be checked.
          }
        }
      }
      setPhase(state);
    });
    return () => {
      active = false;
    };
  }, []);

  const syncWithBrowser = () => void readDeviceState().then(setPhase);

  const enable = useMutation({
    mutationFn: enableNotifications,
    onSuccess: (outcome) => {
      if (outcome === 'enabled') setPhase('on');
      else if (outcome === 'denied') setPhase('denied');
      else setProblem('notGranted');
    },
    onError: () => {
      setProblem('enableFailed');
      syncWithBrowser();
    },
  });

  const disable = useMutation({
    mutationFn: disableNotifications,
    onSuccess: () => setPhase('off'),
    onError: () => {
      setProblem('disableFailed');
      syncWithBrowser();
    },
  });

  return {
    phase,
    problem,
    pendingRemoval,
    busy: enable.isPending || disable.isPending,
    toggle: (turnOn: boolean) => {
      setProblem(null);
      if (turnOn) enable.mutate();
      else disable.mutate();
    },
  };
}
