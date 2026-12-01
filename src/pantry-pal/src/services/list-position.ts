import { randomUUID } from 'node:crypto';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { AppTransaction } from '../db/database.js';
import { shoppingList } from '../db/schema.js';
import { recordListChange } from './list-journal.js';
import { planPlacement } from './position-rules.js';
import type { Landing } from './position-rules.js';

/**
 * Chooses the position of a list inside its household's favourite group and writes the keys of any other
 * list a rebalance had to renumber, under the caller's `version`. Returns the key for the list itself, which
 * the caller writes with the rest of its update.
 */
export function placeList(
  tx: AppTransaction,
  now: number,
  householdId: string,
  listId: string,
  favorite: boolean,
  landing: Landing,
  version: number,
): string {
  const others = tx
    .select({ id: shoppingList.id, position: shoppingList.position })
    .from(shoppingList)
    .where(
      and(
        eq(shoppingList.householdId, householdId),
        eq(shoppingList.favorite, favorite),
        isNull(shoppingList.deletedAt),
        ne(shoppingList.id, listId),
      ),
    )
    .all();
  const plan = planPlacement(others, listId, landing);
  for (const [id, position] of plan) {
    if (id === listId) continue;
    const row = tx
      .update(shoppingList)
      .set({
        position,
        version,
        listRevision: sql`${shoppingList.listRevision} + 1`,
      })
      .where(
        and(eq(shoppingList.id, id), eq(shoppingList.householdId, householdId)),
      )
      .returning({ listRevision: shoppingList.listRevision })
      .get();
    recordListChange(tx, {
      householdId,
      listId: id,
      listRevision: row.listRevision,
      mutationId: randomUUID(),
      fields: ['position'],
      createdAt: now,
    });
  }
  return plan.get(listId)!;
}
