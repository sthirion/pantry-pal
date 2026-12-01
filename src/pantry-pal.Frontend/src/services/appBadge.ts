import { db } from './db';

interface BadgeApi {
  setAppBadge?: (count: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

/** Active, non-crossed-off items across lists that are not deleted. */
export async function countBadgeItems(): Promise<number> {
  const liveListIds = new Set(
    await db.lists.filter((list) => list.deletedAt === null).primaryKeys(),
  );
  return db.items
    .filter(
      (item) =>
        item.deletedAt === null &&
        item.crossedOffAt === null &&
        liveListIds.has(item.listId),
    )
    .count();
}

/** Shows `count` on the app icon and clears the badge at zero; a missing or failing Badging API is ignored. */
export async function updateAppBadge(count: number): Promise<void> {
  const badge = navigator as Navigator & BadgeApi;
  try {
    if (count > 0) await badge.setAppBadge?.(count);
    else await badge.clearAppBadge?.();
  } catch {
    // The platform refused the badge (for example, no permission); the app works without it.
  }
}
