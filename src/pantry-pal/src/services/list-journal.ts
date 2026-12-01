import { and, eq, gt } from 'drizzle-orm';
import type { ListMoveField } from '@pantry-pal/shared';
import type { AppTransaction } from '../db/database.js';
import { listChange } from '../db/schema.js';

export interface ListChangeEntry {
  householdId: string;
  listId: string;
  listRevision: number;
  mutationId: string;
  fields: ListMoveField[];
  createdAt: number;
}

/** Appends the journal entry of one accepted list change; call in the transaction that updates the row. */
export function recordListChange(
  tx: AppTransaction,
  entry: ListChangeEntry,
): void {
  tx.insert(listChange)
    .values({ ...entry, fields: JSON.stringify(entry.fields) })
    .run();
}

/** Fields the list's journal records as changed after `baseListRevision`, within the household. */
export function listFieldsChangedAfter(
  tx: AppTransaction,
  householdId: string,
  listId: string,
  baseListRevision: number,
): Set<ListMoveField> {
  const entries = tx
    .select({ fields: listChange.fields })
    .from(listChange)
    .where(
      and(
        eq(listChange.householdId, householdId),
        eq(listChange.listId, listId),
        gt(listChange.listRevision, baseListRevision),
      ),
    )
    .all();
  return new Set(
    entries.flatMap((entry) => JSON.parse(entry.fields) as ListMoveField[]),
  );
}
