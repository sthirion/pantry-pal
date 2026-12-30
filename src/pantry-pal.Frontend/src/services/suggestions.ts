import { nameKey } from '@pantry-pal/shared';
import type { ListItem, Suggestion } from '@pantry-pal/shared';
import { apiRequest } from './apiClient';
import { db } from './db';
import { expectResponse } from './invalidResponse';
import { isSuggestionsResponse } from './responses';
import { clearSourceFailure } from './syncNotices';

export const MAX_SUGGESTIONS_SHOWN = 8;

/** The most recently used names `GET /api/suggestions` returns; mirrors the server's `MAX_SUGGESTIONS`. */
export const SUGGESTIONS_SERVER_LIMIT = 2000;

/** Replaces the local suggestion cache with the server's list; rejects (cache untouched) when the request fails. */
export async function refreshSuggestions(): Promise<void> {
  const { suggestions } = expectResponse(
    await apiRequest<unknown>('/api/suggestions'),
    isSuggestionsResponse,
  );
  await db.transaction('rw', db.suggestions, async () => {
    await db.suggestions.clear();
    await db.suggestions.bulkPut(
      suggestions.map((s) => ({ ...s, nameKey: nameKey(s.name) })),
    );
  });
  clearSourceFailure('names');
}

export interface KnownNames {
  /** One entry per distinct name: cached server names first, then names only this device knows. */
  names: Suggestion[];
  /** How many of `names` came from the cached server response. */
  cachedCount: number;
}

/** Reads every name the device knows for the current household from the local store. */
export async function readKnownNames(): Promise<KnownNames> {
  const [stored, items, lists, household] = await Promise.all([
    db.suggestions.toArray(),
    db.items.toArray(),
    db.lists.toArray(),
    db.meta.get('householdId'),
  ]);
  const deletedListIds = new Set(
    lists.filter((list) => list.deletedAt !== null).map((list) => list.id),
  );
  const retained =
    typeof household?.value === 'string'
      ? await db.preservedNames
          .where('householdId')
          .equals(household.value)
          .toArray()
      : [];
  const existing = new Set(stored.map((entry) => nameKey(entry.name)));
  const localNames = retained
    .filter((entry) => !existing.has(nameKey(entry.name)))
    .map((entry) => ({
      name: entry.name,
      useCount: 1,
      lastUsedAt: entry.createdAt,
    }));
  return {
    names: buildPool([...stored, ...localNames], items, deletedListIds),
    cachedCount: stored.length,
  };
}

/**
 * Candidates to suggest: the cached server suggestions plus names that exist only
 * in live local items (for example added offline and not yet synced). Removed items
 * and items of deleted lists add nothing, so a deleted name cannot come back from them.
 */
export function buildPool(
  stored: readonly Suggestion[],
  items: readonly ListItem[],
  deletedListIds: ReadonlySet<string> = new Set(),
): Suggestion[] {
  const pool = new Map<string, Suggestion>();
  for (const s of stored) pool.set(nameKey(s.name), s);
  const local = new Map<string, Suggestion>();
  for (const item of items) {
    if (item.deletedAt !== null || deletedListIds.has(item.listId)) continue;
    const key = nameKey(item.name);
    if (pool.has(key)) continue;
    const seen = local.get(key);
    local.set(key, {
      name: seen?.name ?? item.name,
      useCount: (seen?.useCount ?? 0) + 1,
      lastUsedAt:
        seen && seen.lastUsedAt > item.updatedAt
          ? seen.lastUsedAt
          : item.updatedAt,
    });
  }
  return [...pool.values(), ...local.values()];
}

/**
 * Pool entries whose name, or any word in it, starts with what was typed. Items
 * already active on the list are left out. Highest use count first, then most recent.
 */
export function matchSuggestions(
  typed: string,
  pool: readonly Suggestion[],
  listItems: readonly ListItem[],
): Suggestion[] {
  const query = nameKey(typed);
  if (query === '') return [];
  const active = new Set(
    listItems
      .filter((item) => item.crossedOffAt === null && item.deletedAt === null)
      .map((item) => nameKey(item.name)),
  );
  return pool
    .filter((s) => {
      const key = nameKey(s.name);
      return (
        !active.has(key) && (key.startsWith(query) || key.includes(` ${query}`))
      );
    })
    .sort(
      (a, b) =>
        b.useCount - a.useCount ||
        (a.lastUsedAt < b.lastUsedAt
          ? 1
          : a.lastUsedAt > b.lastUsedAt
            ? -1
            : 0),
    )
    .slice(0, MAX_SUGGESTIONS_SHOWN);
}
