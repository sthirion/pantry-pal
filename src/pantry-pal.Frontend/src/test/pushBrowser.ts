import { vi } from 'vitest';

export interface FakeSubscription {
  endpoint: string;
  unsubscribe: ReturnType<typeof vi.fn>;
  toJSON: () => {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
}

export interface PushOptions {
  permission?: NotificationPermission;
  /** What the permission prompt resolves to when the user answers it. */
  promptResult?: NotificationPermission;
  /** Endpoint of a browser subscription that already exists. */
  subscribed?: string;
  registered?: boolean;
}

/** Fakes the browser's service worker, Push API and Notification API; undo it with `removePushBrowser`. */
export function installPushBrowser(options: PushOptions = {}) {
  const state: { subscription: FakeSubscription | null } = {
    subscription: null,
  };
  const makeSubscription = (endpoint: string): FakeSubscription => ({
    endpoint,
    unsubscribe: vi.fn(() => {
      state.subscription = null;
      return Promise.resolve(true);
    }),
    toJSON: () => ({
      endpoint,
      keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
    }),
  });
  if (options.subscribed) {
    state.subscription = makeSubscription(options.subscribed);
  }
  const pushManager = {
    getSubscription: vi.fn(() => Promise.resolve(state.subscription)),
    subscribe: vi.fn(() => {
      state.subscription = makeSubscription('https://push.example/new');
      return Promise.resolve(state.subscription);
    }),
  };
  const registration = { pushManager };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: vi.fn(() =>
        Promise.resolve(
          options.registered === false ? undefined : registration,
        ),
      ),
      ready: Promise.resolve(registration),
    },
  });
  vi.stubGlobal('PushManager', class {});
  const notification = {
    permission: options.permission ?? 'default',
    requestPermission: vi.fn(() => {
      notification.permission = options.promptResult ?? 'granted';
      return Promise.resolve(notification.permission);
    }),
  };
  vi.stubGlobal('Notification', notification);
  return { state, pushManager, notification };
}

export function removePushBrowser(): void {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  vi.unstubAllGlobals();
}
