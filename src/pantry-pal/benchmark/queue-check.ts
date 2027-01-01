import { nameKey } from '@pantry-pal/shared';
import { openSqlite } from '../src/db/database.js';
import { DATASET, LARGEST_ITEMS } from './dataset.js';
import type { SeededHousehold } from './seed.js';

/**
 * W10 post-condition. An empty outbox alone is not success, because a rejected create leaves the
 * queue too. Call only while no server has the database open.
 */
export function verifyQueueApplied(
  dbPath: string,
  household: SeededHousehold,
): void {
  const { largestListId, offlineChanges } = household;
  const sqlite = openSqlite(dbPath);
  try {
    const rows = sqlite
      .prepare(
        `select id, name_key as nameKey, crossed_off_at as crossedOffAt
         from list_item where list_id = ? and deleted_at is null`,
      )
      .all(largestListId) as {
      id: string;
      nameKey: string;
      crossedOffAt: number | null;
    }[];
    const active = new Set(
      rows.filter((row) => row.crossedOffAt === null).map((row) => row.nameKey),
    );
    const crossed = new Set(
      rows.filter((row) => row.crossedOffAt !== null).map((row) => row.id),
    );
    const missingAdds = offlineChanges.adds.filter(
      (name) => !active.has(nameKey(name)),
    ).length;
    const missingCrossOffs = offlineChanges.crossOffs.filter(
      (item) => !crossed.has(item.id),
    ).length;
    const expectedRows = LARGEST_ITEMS + offlineChanges.adds.length;
    const expectedCrossed =
      DATASET.largestCrossedOff + offlineChanges.crossOffs.length;
    if (
      missingAdds > 0 ||
      missingCrossOffs > 0 ||
      rows.length !== expectedRows ||
      crossed.size !== expectedCrossed
    ) {
      throw new Error(
        `The server does not hold the queued changes: ${missingAdds} adds and ${missingCrossOffs} cross-offs missing, ${rows.length} items of which ${crossed.size} crossed off.`,
      );
    }
  } finally {
    sqlite.close();
  }
}
