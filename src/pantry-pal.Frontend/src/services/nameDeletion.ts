import { nameKey } from '@pantry-pal/shared';
import type { NameInUseError, NameInUseList } from '@pantry-pal/shared';
import { ApiError, apiRequest } from './apiClient';
import { db, getMeta } from './db';
import { expectNoContent } from './invalidResponse';
import { compareNames } from './manageNames';
import { readNameLists } from './responses';

/** What deleting a saved item name came to. */
export type DeleteOutcome =
  | { readonly kind: 'deleted' }
  /** A live list still holds the name; `lists` are those lists, sorted by name. */
  | { readonly kind: 'inUse'; readonly lists: readonly NameInUseList[] };

const sortedLists = (lists: Iterable<NameInUseList>): NameInUseList[] =>
  [...lists].sort((a, b) => compareNames(a.name, b.name));

/** The live local lists that hold a live item with this name, crossed off or not, sorted by name. */
export async function findListsWithName(
  name: string,
): Promise<NameInUseList[]> {
  const key = nameKey(name);
  const items = await db.items.toArray();
  const listIds = new Set(
    items
      .filter((item) => item.deletedAt === null && nameKey(item.name) === key)
      .map((item) => item.listId),
  );
  if (listIds.size === 0) return [];
  const lists = await db.lists.bulkGet([...listIds]);
  return sortedLists(
    lists.flatMap((list) =>
      list !== undefined && list.deletedAt === null
        ? [{ id: list.id, name: list.name }]
        : [],
    ),
  );
}

function nameInUseLists(error: ApiError): readonly NameInUseList[] | null {
  const body = error.body as Partial<NameInUseError> | undefined;
  if (error.status !== 409 || body?.error?.code !== 'name_in_use') return null;
  return readNameLists(body.error.details?.lists);
}

/** Forgets the name in the suggestion cache and in this household's preserved names. */
export async function removeLocalName(name: string): Promise<void> {
  const key = nameKey(name);
  const household = await getMeta<string>('householdId');
  await db.transaction('rw', db.suggestions, db.preservedNames, async () => {
    await db.suggestions.delete(key);
    if (household === undefined) return;
    const preserved = await db.preservedNames
      .where('householdId')
      .equals(household)
      .toArray();
    await db.preservedNames.bulkDelete(
      preserved
        .filter((entry) => nameKey(entry.name) === key)
        .map((entry) => entry.id),
    );
  });
}

/**
 * Deletes a saved item name on the server, then forgets it on this device. A `404` counts as deleted
 * (another device got there first). Rejects for every other failure, leaving the device untouched.
 */
export async function deleteSavedName(name: string): Promise<DeleteOutcome> {
  const household = await getMeta<string>('householdId');
  if (household === undefined) throw new Error('No household is known.');
  try {
    expectNoContent(
      await apiRequest<unknown>(
        `/api/suggestions/${encodeURIComponent(name)}`,
        { method: 'DELETE', headers: { 'X-Pantry-Household': household } },
      ),
    );
  } catch (error) {
    if (error instanceof ApiError) {
      const lists = nameInUseLists(error);
      if (lists !== null) return { kind: 'inUse', lists: sortedLists(lists) };
      if (error.status !== 404) throw error;
    } else {
      throw error;
    }
  }
  await removeLocalName(name);
  return { kind: 'deleted' };
}
