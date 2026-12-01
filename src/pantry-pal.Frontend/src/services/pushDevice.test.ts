import { afterEach, describe, expect, it } from 'vitest';
import { installPushBrowser, removePushBrowser } from '../test/pushBrowser';
import {
  decodeVapidKey,
  getPushRegistration,
  isPushSupported,
  readDeviceState,
  toSaveRequest,
} from './pushDevice';

afterEach(() => {
  removePushBrowser();
});

describe('isPushSupported', () => {
  it('is false in a browser without a service worker', () => {
    expect(isPushSupported()).toBe(false);
  });

  it('is true when the service worker, Push and Notification APIs exist', () => {
    installPushBrowser();

    expect(isPushSupported()).toBe(true);
  });

  it('is false without the Push API', () => {
    installPushBrowser();
    Reflect.deleteProperty(window, 'PushManager');

    expect(isPushSupported()).toBe(false);
  });

  it('is false without the Notification API', () => {
    installPushBrowser();
    Reflect.deleteProperty(window, 'Notification');

    expect(isPushSupported()).toBe(false);
  });
});

describe('getPushRegistration', () => {
  it('returns the ready registration', async () => {
    const { pushManager } = installPushBrowser();

    const registration = await getPushRegistration();

    expect(registration?.pushManager).toBe(pushManager);
  });

  it('returns nothing when no service worker is registered', async () => {
    installPushBrowser({ registered: false });

    expect(await getPushRegistration()).toBeUndefined();
  });
});

describe('decodeVapidKey', () => {
  it('decodes URL-safe base64 without padding', () => {
    expect(decodeVapidKey('AQID_w')).toEqual(new Uint8Array([1, 2, 3, 255]));
  });

  it('decodes the URL-safe alphabet back to standard base64 characters', () => {
    expect(decodeVapidKey('-_-_')).toEqual(new Uint8Array([251, 255, 191]));
  });

  it('decodes input that already has padding', () => {
    expect(decodeVapidKey('AQID_w==')).toEqual(new Uint8Array([1, 2, 3, 255]));
  });

  it('rejects text that is not base64', () => {
    expect(() => decodeVapidKey('***')).toThrow();
  });
});

describe('toSaveRequest', () => {
  const withJson = (json: object) =>
    ({ toJSON: () => json }) as unknown as PushSubscription;

  it('builds the request body from the subscription and key id', () => {
    const request = toSaveRequest(
      withJson({ endpoint: 'https://p/e', keys: { p256dh: 'P', auth: 'A' } }),
      'key-9',
    );

    expect(request).toEqual({
      subscription: {
        endpoint: 'https://p/e',
        keys: { p256dh: 'P', auth: 'A' },
      },
      applicationServerKeyId: 'key-9',
    });
  });

  it('sends nothing beyond the three subscription fields', () => {
    const request = toSaveRequest(
      withJson({
        endpoint: 'https://p/e',
        expirationTime: 1,
        keys: { p256dh: 'P', auth: 'A', extra: 'X' },
      }),
      'k',
    );

    expect(request.subscription).toEqual({
      endpoint: 'https://p/e',
      keys: { p256dh: 'P', auth: 'A' },
    });
  });

  it.each([
    ['no endpoint', { keys: { p256dh: 'P', auth: 'A' } }],
    ['no keys', { endpoint: 'https://p/e' }],
    ['no p256dh key', { endpoint: 'https://p/e', keys: { auth: 'A' } }],
    ['no auth key', { endpoint: 'https://p/e', keys: { p256dh: 'P' } }],
  ])('rejects a subscription with %s', (_label, json) => {
    expect(() => toSaveRequest(withJson(json), 'k')).toThrow(
      'incomplete push subscription',
    );
  });
});

describe('readDeviceState', () => {
  it('is unsupported without push support', async () => {
    expect(await readDeviceState()).toBe('unsupported');
  });

  it('is unsupported without a registered service worker', async () => {
    installPushBrowser({ registered: false });

    expect(await readDeviceState()).toBe('unsupported');
  });

  it('is denied when notifications are blocked, even with a subscription', async () => {
    installPushBrowser({ permission: 'denied', subscribed: 'https://p/e' });

    expect(await readDeviceState()).toBe('denied');
  });

  it('is on with granted permission and a subscription', async () => {
    installPushBrowser({ permission: 'granted', subscribed: 'https://p/e' });

    expect(await readDeviceState()).toBe('on');
  });

  it('is off with granted permission and no subscription', async () => {
    installPushBrowser({ permission: 'granted' });

    expect(await readDeviceState()).toBe('off');
  });

  it('is off with a subscription but no granted permission', async () => {
    installPushBrowser({ permission: 'default', subscribed: 'https://p/e' });

    expect(await readDeviceState()).toBe('off');
  });

  it('is off when the browser cannot report its subscription', async () => {
    const { pushManager } = installPushBrowser({ permission: 'granted' });
    pushManager.getSubscription.mockRejectedValue(new Error('boom'));

    expect(await readDeviceState()).toBe('off');
  });
});
