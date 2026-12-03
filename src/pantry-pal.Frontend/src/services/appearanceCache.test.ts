import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdAppearance } from './appearance.types';
import {
  invalidateAppearanceCache,
  loadImage,
  readStoredAppearance,
  readStoredImage,
  storeAppearance,
  trackAppearanceCache,
} from './appearanceCache';
import { appearanceService } from './appearanceService';
import { ApiError } from './apiClient';
import { appearanceImageKey, clearAllStores, db } from './db';

const IMAGE_A = '3f2a9c1e-5b7d-4e8a-9c3d-1a2b3c4d5e6f';
const IMAGE_B = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

const state = (
  revision: number,
  imageId: string | null = null,
  mode: HouseholdAppearance['background']['mode'] = 'plain',
): HouseholdAppearance => ({ background: { mode, imageId }, revision });

const bytes = (...values: number[]) => ({
  data: new Uint8Array(values).buffer,
  contentType: 'image/png',
});

const putImage = (userId: string, imageId: string, ...values: number[]) =>
  db.appearanceImages.put({
    key: appearanceImageKey(userId, imageId),
    userId,
    imageId,
    cachedAt: '2026-12-01T00:00:00.000Z',
    ...bytes(...values),
  });

const setOnline = (value: boolean) =>
  Object.defineProperty(navigator, 'onLine', { configurable: true, value });

beforeEach(async () => {
  setOnline(true);
  await clearAllStores();
});
afterEach(() => {
  vi.restoreAllMocks();
  setOnline(true);
});

describe('storeAppearance', () => {
  it('keeps the latest state for a user, available offline', async () => {
    await storeAppearance('u1', state(3, IMAGE_A, 'uploaded'));

    expect(await readStoredAppearance('u1')).toEqual(
      state(3, IMAGE_A, 'uploaded'),
    );
  });

  it('keeps a newer stored revision when an older one arrives late', async () => {
    await storeAppearance('u1', state(5, null, 'seasonal'));

    await storeAppearance('u1', state(4, null, 'plain'));

    expect(await readStoredAppearance('u1')).toEqual(
      state(5, null, 'seasonal'),
    );
  });

  it('stores another household member separately', async () => {
    await storeAppearance('u1', state(1, null, 'seasonal'));

    expect(await readStoredAppearance('u2')).toBeUndefined();
  });

  it('drops cached images the household no longer retains, keeping the current one', async () => {
    await putImage('u1', IMAGE_A, 1);
    await putImage('u1', IMAGE_B, 2);

    await storeAppearance('u1', state(2, IMAGE_B, 'uploaded'));

    expect(await readStoredImage('u1', IMAGE_A)).toBeUndefined();
    expect(await readStoredImage('u1', IMAGE_B)).toBeDefined();
  });

  it('keeps the retained image when the household switches back to Plain', async () => {
    await putImage('u1', IMAGE_A, 1);

    await storeAppearance('u1', state(3, IMAGE_A, 'plain'));

    expect(await readStoredImage('u1', IMAGE_A)).toBeDefined();
  });

  it('leaves another user’s cached image alone', async () => {
    await putImage('u2', IMAGE_A, 1);

    await storeAppearance('u1', state(1, IMAGE_B, 'uploaded'));

    expect(await readStoredImage('u2', IMAGE_A)).toBeDefined();
  });

  it('writes nothing once the cache was cleared after the request started', async () => {
    const isCurrent = trackAppearanceCache();
    invalidateAppearanceCache();

    await storeAppearance('u1', state(1, null, 'seasonal'), isCurrent);

    expect(await readStoredAppearance('u1')).toBeUndefined();
  });

  it('does not fail the app when storage is unavailable', async () => {
    vi.spyOn(db, 'transaction').mockRejectedValue(new Error('blocked'));

    await expect(storeAppearance('u1', state(1))).resolves.toBeUndefined();
  });
});

describe('readStoredAppearance', () => {
  it('returns nothing when storage cannot be read', async () => {
    vi.spyOn(db.appearance, 'get').mockRejectedValue(new Error('blocked'));

    expect(await readStoredAppearance('u1')).toBeUndefined();
  });
});

describe('readStoredImage', () => {
  it('is namespaced by user, so the same image id is not shared across users', async () => {
    await putImage('u1', IMAGE_A, 7);

    expect(await readStoredImage('u2', IMAGE_A)).toBeUndefined();
  });
});

describe('loadImage', () => {
  it('keeps the cached image when the network fails despite the browser reporting online', async () => {
    await putImage('u1', IMAGE_A, 7, 7);
    vi.spyOn(appearanceService, 'getImage').mockRejectedValue(
      new TypeError('Failed to fetch'),
    );

    const image = await loadImage('u1', IMAGE_A);

    expect([...new Uint8Array(image.data)]).toEqual([7, 7]);
  });

  it.each([401, 403, 404])(
    'does not use cached bytes to hide a server response of %i',
    async (status) => {
      await putImage('u1', IMAGE_A, 7, 7);
      vi.spyOn(appearanceService, 'getImage').mockRejectedValue(
        new ApiError(status),
      );

      await expect(loadImage('u1', IMAGE_A)).rejects.toMatchObject({ status });
    },
  );

  it('uses the cached bytes without asking the server', async () => {
    await putImage('u1', IMAGE_A, 7, 7);
    setOnline(false);
    const getImage = vi.spyOn(appearanceService, 'getImage');

    const image = await loadImage('u1', IMAGE_A);

    expect(getImage).not.toHaveBeenCalled();
    expect([...new Uint8Array(image.data)]).toEqual([7, 7]);
  });

  it('fetches a missing image once, then serves it offline from the cache', async () => {
    const getImage = vi
      .spyOn(appearanceService, 'getImage')
      .mockResolvedValue(bytes(1, 2, 3));

    await loadImage('u1', IMAGE_A);
    await vi.waitFor(async () =>
      expect(await readStoredImage('u1', IMAGE_A)).toBeDefined(),
    );
    setOnline(false);
    getImage.mockRejectedValue(new TypeError('offline'));
    const again = await loadImage('u1', IMAGE_A);

    expect([...new Uint8Array(again.data)]).toEqual([1, 2, 3]);
    expect(getImage).toHaveBeenCalledTimes(1);
  });

  it('stores the fetched image under the signed-in user and the server image id', async () => {
    vi.spyOn(appearanceService, 'getImage').mockResolvedValue(bytes(1));

    await loadImage('u1', IMAGE_A);

    await vi.waitFor(async () =>
      expect(
        await db.appearanceImages.get(appearanceImageKey('u1', IMAGE_A)),
      ).toMatchObject({
        userId: 'u1',
        imageId: IMAGE_A,
        contentType: 'image/png',
      }),
    );
  });

  it('lets a failed fetch reach the caller and caches nothing', async () => {
    vi.spyOn(appearanceService, 'getImage').mockRejectedValue(
      new TypeError('offline'),
    );

    await expect(loadImage('u1', IMAGE_A)).rejects.toThrow('offline');
    expect(await db.appearanceImages.count()).toBe(0);
  });

  it('does not cache an image that arrives after sign-out cleared the cache', async () => {
    vi.spyOn(appearanceService, 'getImage').mockImplementation(async () => {
      invalidateAppearanceCache();
      return bytes(1);
    });

    await loadImage('u1', IMAGE_A);

    await vi.waitFor(async () =>
      expect(await db.appearanceImages.count()).toBe(0),
    );
  });
});
