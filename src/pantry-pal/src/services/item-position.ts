import { randomUUID } from 'node:crypto';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { AppTransaction } from '../db/database.js';
import { listItem } from '../db/schema.js';
import { recordItemChange } from './item-journal.js';
import { planPlacement } from './position-rules.js';
import type { Landing } from './position-rules.js';

/**
 * Chooses the position of an active item inside its list's favourite group (crossed-off items are not part
 * of it) and writes the keys of any other item a rebalance had to renumber, under the caller's `version`.
 * Returns the key for the item itself, which the caller writes with the rest of its update.
 */
export function placeItem(
  tx: AppTransaction,
  now: number,
  householdId: string,
  listId: string,
  itemId: string,
  favorite: boolean,
  landing: Landing,
  version: number,
): string {
  const others = tx
    .select({ id: listItem.id, position: listItem.position })
    .from(listItem)
    .where(
      and(
        eq(listItem.householdId, householdId),
        eq(listItem.listId, listId),
        eq(listItem.favorite, favorite),
        isNull(listItem.crossedOffAt),
        isNull(listItem.deletedAt),
        ne(listItem.id, itemId),
      ),
    )
    .all();
  const plan = planPlacement(others, itemId, landing);
  for (const [id, position] of plan) {
    if (id === itemId) continue;
    const row = tx
      .update(listItem)
      .set({
        position,
        version,
        itemRevision: sql`${listItem.itemRevision} + 1`,
      })
      .where(and(eq(listItem.id, id), eq(listItem.householdId, householdId)))
      .returning({ itemRevision: listItem.itemRevision })
      .get();
    recordItemChange(tx, {
      householdId,
      itemId: id,
      itemRevision: row.itemRevision,
      mutationId: randomUUID(),
      fields: ['position'],
      createdAt: now,
    });
  }
  return plan.get(itemId)!;
}
