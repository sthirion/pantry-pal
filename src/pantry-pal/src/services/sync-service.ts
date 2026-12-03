import { and, eq, gt, isNull } from 'drizzle-orm';
import type { SyncResponse } from '@pantry-pal/shared';
import type { AppDatabase } from '../db/database.js';
import { householdVersion } from '../db/household-cursor.js';
import {
  barcodePairing,
  listItem,
  shoppingList,
  syncState,
} from '../db/schema.js';
import { toBarcodePairing } from './barcode-service.js';
import { toListItem } from './item-access.js';
import { toShoppingList } from './list-access.js';

export class SyncService {
  constructor(private readonly db: AppDatabase) {}

  /**
   * Rows of the household changed after `since` (tombstones included). When `since` is older than the
   * purge horizon, tombstones may be gone, so a full snapshot of live rows is returned instead.
   */
  getChanges(householdId: string, since: number): SyncResponse {
    return this.db.transaction((tx) => {
      const horizon =
        tx
          .select({ value: syncState.purgedThroughVersion })
          .from(syncState)
          .where(eq(syncState.householdId, householdId))
          .get()?.value ?? 0;
      const full = since < horizon;

      const listFilter = and(
        eq(shoppingList.householdId, householdId),
        full ? isNull(shoppingList.deletedAt) : gt(shoppingList.version, since),
      );
      const itemFilter = and(
        eq(listItem.householdId, householdId),
        full ? isNull(listItem.deletedAt) : gt(listItem.version, since),
      );

      const lists = tx
        .select()
        .from(shoppingList)
        .where(listFilter)
        .orderBy(shoppingList.version)
        .all();
      const items = tx
        .select()
        .from(listItem)
        .where(itemFilter)
        .orderBy(listItem.version)
        .all();

      const barcodes = tx
        .select()
        .from(barcodePairing)
        .where(
          and(
            eq(barcodePairing.householdId, householdId),
            full
              ? isNull(barcodePairing.deletedAt)
              : gt(barcodePairing.version, since),
          ),
        )
        .orderBy(barcodePairing.version)
        .all();

      return {
        version: householdVersion(tx, householdId),
        full,
        lists: lists.map(toShoppingList),
        items: items.map(toListItem),
        barcodes: barcodes.map(toBarcodePairing),
      };
    });
  }
}
