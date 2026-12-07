import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { nameKey } from '@pantry-pal/shared';
import type { NameInUseList, Suggestion } from '@pantry-pal/shared';
import { nextVersion } from '../db/change-counter.js';
import type { AppTransaction } from '../db/database.js';
import {
  barcodePairing,
  itemSuggestion,
  listItem,
  shoppingList,
} from '../db/schema.js';
import { recordSuggestion } from './item-access.js';
import type { Outcome } from './item-access.js';
import { recordItemChange } from './item-journal.js';

export type RenameSuggestionResult =
  | { status: 'renamed'; suggestion: Suggestion }
  | { status: 'notFound' }
  /** A list holds both names, so renaming would put the new one on it twice. */
  | { status: 'onList'; lists: NameInUseList[] };

function findSaved(tx: AppTransaction, householdId: string, key: string) {
  return tx
    .select()
    .from(itemSuggestion)
    .where(
      and(
        eq(itemSuggestion.householdId, householdId),
        eq(itemSuggestion.nameKey, key),
      ),
    )
    .get();
}

/** The live items with this name key on the household's live lists. */
function liveItems(tx: AppTransaction, householdId: string, key: string) {
  return tx
    .select({ item: listItem, listName: shoppingList.name })
    .from(listItem)
    .innerJoin(shoppingList, eq(listItem.listId, shoppingList.id))
    .where(
      and(
        eq(listItem.householdId, householdId),
        eq(listItem.nameKey, key),
        isNull(listItem.deletedAt),
        eq(shoppingList.householdId, householdId),
        isNull(shoppingList.deletedAt),
      ),
    )
    .orderBy(shoppingList.nameKey, shoppingList.id)
    .all();
}

/** The live barcode pairings whose name has this key but is not already written as `name`. */
function findPairings(
  tx: AppTransaction,
  householdId: string,
  key: string,
  name: string,
) {
  return tx
    .select()
    .from(barcodePairing)
    .where(
      and(
        eq(barcodePairing.householdId, householdId),
        isNull(barcodePairing.deletedAt),
      ),
    )
    .all()
    .filter((row) => nameKey(row.name) === key && row.name !== name);
}

/** Writes `name` to the items under `version` and journals each as a name change; items already so named are skipped. */
function renameLiveItems(
  tx: AppTransaction,
  now: number,
  householdId: string,
  items: (typeof listItem.$inferSelect)[],
  name: string,
  version: number,
): void {
  const newKey = nameKey(name);
  for (const item of items.filter((row) => row.name !== name)) {
    const itemRevision = item.itemRevision + 1;
    tx.update(listItem)
      .set({
        name,
        nameKey: newKey,
        version,
        itemRevision,
        updatedAt: Math.max(now, item.updatedAt),
      })
      .where(
        and(eq(listItem.id, item.id), eq(listItem.householdId, householdId)),
      )
      .run();
    recordItemChange(tx, {
      householdId,
      itemId: item.id,
      itemRevision,
      mutationId: randomUUID(),
      fields: ['name'],
      createdAt: now,
    });
  }
}

function renamePairings(
  tx: AppTransaction,
  now: number,
  householdId: string,
  pairings: (typeof barcodePairing.$inferSelect)[],
  name: string,
  version: number,
): void {
  for (const pairing of pairings) {
    tx.update(barcodePairing)
      .set({ name, version, updatedAt: now })
      .where(
        and(
          eq(barcodePairing.householdId, householdId),
          eq(barcodePairing.barcode, pairing.barcode),
        ),
      )
      .run();
  }
}

/** Moves the saved name to its new key, folding in the usage of a name already saved under that key. */
function renameSaved(
  tx: AppTransaction,
  saved: typeof itemSuggestion.$inferSelect,
  name: string,
): Suggestion {
  const key = nameKey(name);
  const target =
    key === saved.nameKey ? undefined : findSaved(tx, saved.householdId, key);
  const row = {
    householdId: saved.householdId,
    nameKey: key,
    name,
    useCount: saved.useCount + (target?.useCount ?? 0),
    lastUsedAt: Math.max(saved.lastUsedAt, target?.lastUsedAt ?? 0),
  };
  for (const old of [saved.nameKey, key]) {
    tx.delete(itemSuggestion)
      .where(
        and(
          eq(itemSuggestion.householdId, saved.householdId),
          eq(itemSuggestion.nameKey, old),
        ),
      )
      .run();
  }
  tx.insert(itemSuggestion).values(row).run();
  return {
    name,
    useCount: row.useCount,
    lastUsedAt: new Date(row.lastUsedAt).toISOString(),
  };
}

/**
 * Carries an in-list rename of `renamedItemId` (already written under `version`, from `oldKey` to `name`) to the
 * household's managed item: every other live entry with the old key, the saved name and the barcode pairings.
 * A list that already holds the new name keeps its old entry; the old saved name and pairings then stay because
 * they are still in use, and only the new saved name is recorded as a use.
 */
export function propagateItemRename(
  tx: AppTransaction,
  now: number,
  householdId: string,
  renamedItemId: string,
  oldKey: string,
  name: string,
  version: number,
): void {
  const newKey = nameKey(name);
  const others = liveItems(tx, householdId, oldKey).filter(
    ({ item }) => item.id !== renamedItemId,
  );
  const taken =
    newKey === oldKey
      ? new Set<string>()
      : new Set(
          liveItems(tx, householdId, newKey).map(({ item }) => item.listId),
        );
  const renamable = others.filter(({ item }) => !taken.has(item.listId));
  const stillInUse = renamable.length < others.length;

  renameLiveItems(
    tx,
    now,
    householdId,
    renamable.map(({ item }) => item),
    name,
    version,
  );

  if (stillInUse) {
    recordSuggestion(tx, householdId, newKey, name, now);
    return;
  }
  renamePairings(
    tx,
    now,
    householdId,
    findPairings(tx, householdId, oldKey, name),
    name,
    version,
  );
  const saved = findSaved(tx, householdId, oldKey);
  if (saved) renameSaved(tx, saved, name);
  else recordSuggestion(tx, householdId, newKey, name, now);
}

/**
 * Renames one saved name inside a write transaction: the suggestion, every live item with that name on a live
 * list (crossed off or not) and every live barcode pairing for it. All changed rows share one new version.
 * `notFound` also covers a key that only exists in another household.
 */
export function renameName(
  tx: AppTransaction,
  now: number,
  householdId: string,
  key: string,
  name: string,
): Outcome<RenameSuggestionResult> {
  const saved = findSaved(tx, householdId, key);
  if (!saved) return { result: { status: 'notFound' } };

  const newKey = nameKey(name);
  const items = liveItems(tx, householdId, key);
  if (newKey !== key) {
    const taken = new Set(
      liveItems(tx, householdId, newKey).map(({ item }) => item.listId),
    );
    const clashes = items.filter(({ item }) => taken.has(item.listId));
    if (clashes.length > 0) {
      return {
        result: {
          status: 'onList',
          lists: clashes.map(({ item, listName }) => ({
            id: item.listId,
            name: listName,
          })),
        },
      };
    }
  }

  const renamedItems = items
    .map(({ item }) => item)
    .filter((item) => item.name !== name);
  const pairings = findPairings(tx, householdId, key, name);
  const version =
    renamedItems.length + pairings.length > 0 ? nextVersion(tx) : undefined;

  if (version !== undefined) {
    renameLiveItems(tx, now, householdId, renamedItems, name, version);
    renamePairings(tx, now, householdId, pairings, name, version);
  }

  return {
    result: { status: 'renamed', suggestion: renameSaved(tx, saved, name) },
    version,
  };
}
