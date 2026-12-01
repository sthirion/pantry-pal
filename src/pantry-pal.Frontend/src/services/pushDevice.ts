import type {
  DeviceNotificationState,
  SaveSubscriptionRequest,
} from './notifications.types';

/** Web Push needs a service worker, the Push API and the Notification API (iOS: installed home-screen app). */
export function isPushSupported(): boolean {
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** The active service worker registration, or `undefined` when none is registered (for example in development). */
export async function getPushRegistration(): Promise<
  ServiceWorkerRegistration | undefined
> {
  if (!(await navigator.serviceWorker.getRegistration())) return undefined;
  return navigator.serviceWorker.ready;
}

/** Decodes the URL-safe base64 VAPID public key into the bytes `subscribe` expects. */
export function decodeVapidKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function toSaveRequest(
  subscription: PushSubscription,
  applicationServerKeyId: string,
): SaveSubscriptionRequest {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.['p256dh'] || !keys['auth']) {
    throw new Error('The browser returned an incomplete push subscription.');
  }
  return {
    subscription: {
      endpoint,
      keys: { p256dh: keys['p256dh'], auth: keys['auth'] },
    },
    applicationServerKeyId,
  };
}

/** What the switch should show, read from the browser: a granted permission and a live subscription mean on. */
export async function readDeviceState(): Promise<DeviceNotificationState> {
  if (!isPushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const registration = await getPushRegistration();
    if (!registration) return 'unsupported';
    const subscription = await registration.pushManager.getSubscription();
    return subscription && Notification.permission === 'granted' ? 'on' : 'off';
  } catch {
    return 'off';
  }
}
