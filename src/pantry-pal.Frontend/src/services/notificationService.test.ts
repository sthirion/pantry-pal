import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './apiClient';
import { notificationService } from './notificationService';

let fetchMock: ReturnType<typeof vi.fn>;

function respond(status: number, body?: unknown) {
  fetchMock.mockResolvedValue(
    new Response(body === undefined ? null : JSON.stringify(body), { status }),
  );
}

const lastRequest = () => {
  const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return {
    path,
    init,
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
};

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('notificationService', () => {
  it('fetches the public VAPID key with a same-origin GET', async () => {
    respond(200, { publicKey: 'PUB', applicationServerKeyId: 'k1' });

    const key = await notificationService.getPublicKey();

    expect(key).toEqual({ publicKey: 'PUB', applicationServerKeyId: 'k1' });
    const { path, init } = lastRequest();
    expect(path).toBe('/api/notifications/vapid-public-key');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
  });

  it('posts the subscription as JSON', async () => {
    respond(201, { subscriptionId: 's1', enabled: true });
    const request = {
      subscription: {
        endpoint: 'https://p/e',
        keys: { p256dh: 'P', auth: 'A' },
      },
      applicationServerKeyId: 'k1',
    };

    const saved = await notificationService.saveSubscription(request);

    expect(saved).toEqual({ subscriptionId: 's1', enabled: true });
    const { path, init, body } = lastRequest();
    expect(path).toBe('/api/notifications/subscriptions');
    expect(init.method).toBe('POST');
    expect(body).toEqual(request);
  });

  it('deletes a subscription by endpoint and accepts an empty 204 response', async () => {
    respond(204);

    await expect(
      notificationService.removeSubscription('https://p/e'),
    ).resolves.toBeUndefined();

    const { path, init, body } = lastRequest();
    expect(path).toBe('/api/notifications/subscriptions');
    expect(init.method).toBe('DELETE');
    expect(body).toEqual({ endpoint: 'https://p/e' });
  });

  it('rejects with the status when the server refuses', async () => {
    respond(403, { error: 'forbidden' });

    await expect(notificationService.getPublicKey()).rejects.toMatchObject({
      status: 403,
    });
    await expect(notificationService.getPublicKey()).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});
