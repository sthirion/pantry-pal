import { and, eq, isNull, ne } from 'drizzle-orm';
import type { ShoppingList } from '@pantry-pal/shared';
import type { AppTransaction } from '../db/database.js';
import { shoppingList } from '../db/schema.js';
import type { ItemStateChange } from './notification-events.js';

export type ListRow = typeof shoppingList.$inferSelect;

/** What a write transaction returns; `version` is set only when a new shared version was assigned. */
export interface Outcome<T> {
  result: T;
  version?: number;
  /** Item states the write changed, handed to the notification sink after commit. */
  changes?: ItemStateChange[];
}

export function toShoppingList(row: ListRow): ShoppingList {
  return {
    id: row.id,
    name: row.name,
    favorite: row.favorite,
    color: row.color,
    version: row.version,
    listRevision: row.listRevision,
    // A tombstone is in no group, so it reports no position.
    position: row.deletedAt === null ? row.position : null,
    updatedAt: new Date(row.updatedAt).toISOString(),
    deletedAt:
      row.deletedAt === null ? null : new Date(row.deletedAt).toISOString(),
  };
}

export function findList(tx: AppTransaction, id: string): ListRow | undefined {
  return tx.select().from(shoppingList).where(eq(shoppingList.id, id)).get();
}

export function findLiveByKey(
  tx: AppTransaction,
  householdId: string,
  key: string,
  excludeId?: string,
): ListRow | undefined {
  return tx
    .select()
    .from(shoppingList)
    .where(
      and(
        eq(shoppingList.householdId, householdId),
        eq(shoppingList.nameKey, key),
        isNull(shoppingList.deletedAt),
        excludeId === undefined ? undefined : ne(shoppingList.id, excludeId),
      ),
    )
    .get();
}
