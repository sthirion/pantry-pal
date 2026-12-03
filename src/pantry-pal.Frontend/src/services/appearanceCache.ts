import type { HouseholdAppearance, ImageBytes } from './appearance.types';
import { appearanceService } from './appearanceService';
import { appearanceImageKey, db } from './db';

let generation = 0;

/** Called when local data is cleared, so a response still in flight cannot write to the cache after sign-out. */
export function invalidateAppearanceCache(): void {
  generation += 1;
}

/** Returns a check that turns false once the cache has been cleared. */
export function trackAppearanceCache(): () => boolean {
  const started = generation;
  return () => generation === started;
}

// The cache only makes the last known state available offline, so a storage failure never blocks the app.

export async function readStoredAppearance(
  userId: string,
): Promise<HouseholdAppearance | undefined> {
  try {
    const row = await db.appearance.get(userId);
    return row
      ? { background: row.background, revision: row.revision }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the newest revision only, and drops images the household no longer retains. */
export async function storeAppearance(
  userId: string,
  appearance: HouseholdAppearance,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  try {
    await db.transaction(
      'rw',
      [db.appearance, db.appearanceImages],
      async () => {
        if (!isCurrent()) return;
        const stored = await db.appearance.get(userId);
        if (stored && stored.revision > appearance.revision) return;
        await db.appearance.put({ userId, ...appearance });
        await db.appearanceImages
          .where('userId')
          .equals(userId)
          .filter((row) => row.imageId !== appearance.background.imageId)
          .delete();
      },
    );
  } catch {
    // Best effort.
  }
}

export async function readStoredImage(
  userId: string,
  imageId: string,
): Promise<ImageBytes | undefined> {
  try {
    const row = await db.appearanceImages.get(
      appearanceImageKey(userId, imageId),
    );
    return row ? { data: row.data, contentType: row.contentType } : undefined;
  } catch {
    return undefined;
  }
}

async function storeImage(
  userId: string,
  imageId: string,
  image: ImageBytes,
  isCurrent: () => boolean,
): Promise<void> {
  try {
    await db.transaction('rw', db.appearanceImages, async () => {
      if (!isCurrent()) return;
      await db.appearanceImages.put({
        key: appearanceImageKey(userId, imageId),
        userId,
        imageId,
        contentType: image.contentType,
        data: image.data,
        cachedAt: new Date().toISOString(),
      });
    });
  } catch {
    // Best effort.
  }
}

/** The household image from this device's cache, else from the server (and then cached for offline use). */
export async function loadImage(
  userId: string,
  imageId: string,
): Promise<ImageBytes> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cached = await readStoredImage(userId, imageId);
    if (cached) return cached;
  }
  const isCurrent = trackAppearanceCache();
  let image: ImageBytes;
  try {
    image = await appearanceService.getImage(imageId);
  } catch (error) {
    if (error instanceof TypeError) {
      const cached = await readStoredImage(userId, imageId);
      if (cached && isCurrent()) return cached;
    }
    throw error;
  }
  await storeImage(userId, imageId, image, isCurrent);
  return image;
}
