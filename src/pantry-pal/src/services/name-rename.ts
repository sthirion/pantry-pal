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

  const renamedItems = items.filter(({ item }) => item.name !== name);
  const pairings = tx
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
  const version =
    renamedItems.length + pairings.length > 0 ? nextVersion(tx) : undefined;

  if (version !== undefined) {
    for (const { item } of renamedItems) {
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

  return {
    result: { status: 'renamed', suggestion: renameSaved(tx, saved, name) },
    version,
  };
}
