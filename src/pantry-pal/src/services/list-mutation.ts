import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { nameKey } from '@pantry-pal/shared';
import type {
  ListField,
  ListMutationBody,
  ListMutationConflict,
  ListMutationRejectionCode,
  ListMutationResponse,
  ShoppingList,
} from '@pantry-pal/shared';
import { nextVersion } from '../db/change-counter.js';
import type { AppTransaction } from '../db/database.js';
import { householdVersion } from '../db/household-cursor.js';
import { listMutationReceipt, shoppingList } from '../db/schema.js';
import { findList, findLiveByKey, toShoppingList } from './list-access.js';
import type { ListRow, Outcome } from './list-access.js';
import { listFieldsChangedAfter, recordListChange } from './list-journal.js';
import { placeList } from './list-position.js';
import { canonicalListChanges, mergeListChanges } from './list-rules.js';

export type ListMutationResult =
  | { status: 'accepted'; response: ListMutationResponse }
  | {
      status: 'rejected';
      code: ListMutationRejectionCode;
      list: ShoppingList;
      listRevision: number;
      version: number;
    };

type ReceiptRow = typeof listMutationReceipt.$inferSelect;

function reject(
  tx: AppTransaction,
  code: ListMutationRejectionCode,
  row: ListRow,
): Outcome<ListMutationResult> {
  return {
    result: {
      status: 'rejected',
      code,
      list: toShoppingList(row),
      listRevision: row.listRevision,
      version: householdVersion(tx, row.householdId),
    },
  };
}

function accept(
  tx: AppTransaction,
  mutationId: string,
  row: ListRow,
  appliedFields: ListField[],
  conflicts: ListMutationConflict[],
  replayed: boolean,
): ListMutationResponse {
  return {
    mutationId,
    list: toShoppingList(row),
    listRevision: row.listRevision,
    version: householdVersion(tx, row.householdId),
    appliedFields,
    conflicts,
    replayed,
  };
}

function isSameMutation(
  receipt: ReceiptRow,
  listId: string,
  body: ListMutationBody,
): boolean {
  return (
    receipt.listId === listId &&
    receipt.baseListRevision === body.baseListRevision &&
    receipt.changes === canonicalListChanges(body.changes)
  );
}

/**
 * Applies one list mutation inside a write transaction: household authorization first, then idempotency,
 * base-revision checks and a field-level merge in which the server value wins overlapping fields.
 * A deleted or unknown list is `404`: the mutation never revives or creates a list.
 */
export function applyListMutation(
  tx: AppTransaction,
  now: number,
  householdId: string,
  listId: string,
  body: ListMutationBody,
): Outcome<ListMutationResult> {
  const existing = findList(tx, listId);
  if (!existing) throw new HTTPException(404);
  if (existing.householdId !== householdId) throw new HTTPException(403);
  if (existing.deletedAt !== null) throw new HTTPException(404);

  const receipt = tx
    .select()
    .from(listMutationReceipt)
    .where(
      and(
        eq(listMutationReceipt.householdId, householdId),
        eq(listMutationReceipt.mutationId, body.mutationId),
      ),
    )
    .get();
  if (receipt) {
    if (!isSameMutation(receipt, listId, body)) {
      return reject(tx, 'MUTATION_ID_REUSED', existing);
    }
    return {
      result: {
        status: 'accepted',
        response: accept(
          tx,
          body.mutationId,
          existing,
          JSON.parse(receipt.appliedFields) as ListField[],
          JSON.parse(receipt.conflicts) as ListMutationConflict[],
          true,
        ),
      },
    };
  }

  if (body.baseListRevision > existing.listRevision) {
    return reject(tx, 'BASE_VERSION_AHEAD', existing);
  }
  if (body.baseListRevision < existing.prunedThroughListRevision) {
    return reject(tx, 'BASE_VERSION_EXPIRED', existing);
  }

  const intervening = listFieldsChangedAfter(
    tx,
    householdId,
    listId,
    body.baseListRevision,
  );
  const { changed, conflicts } = mergeListChanges(
    {
      name: existing.name,
      favorite: existing.favorite,
      color: existing.color,
    },
    body.changes,
    intervening,
  );

  let row = existing;
  let version: number | undefined;
  if (changed.length > 0) {
    const renamed = changed.includes('name');
    const newName = body.changes.name ?? existing.name;
    const key = nameKey(newName);
    if (renamed && findLiveByKey(tx, householdId, key, listId)) {
      throw new HTTPException(409);
    }
    version = nextVersion(tx);
    // A list that changes favourite group is new to that group, so it lands at its end.
    const position = changed.includes('favorite')
      ? placeList(
          tx,
          now,
          householdId,
          listId,
          body.changes.favorite === true,
          { kind: 'end' },
          version,
        )
      : undefined;
    row = tx
      .update(shoppingList)
      .set({
        ...(renamed && {
          name: newName,
          nameKey: key,
          updatedAt: Math.max(now, existing.updatedAt),
        }),
        ...(changed.includes('favorite') && {
          favorite: body.changes.favorite,
        }),
        ...(changed.includes('color') && { color: body.changes.color }),
        ...(position !== undefined && {
          position,
          positionMovedAt: null,
          positionMoveRevision: null,
        }),
        version,
        listRevision: existing.listRevision + 1,
      })
      .where(
        and(
          eq(shoppingList.id, listId),
          eq(shoppingList.householdId, householdId),
        ),
      )
      .returning()
      .get();
    recordListChange(tx, {
      householdId,
      listId,
      listRevision: row.listRevision,
      mutationId: body.mutationId,
      fields: changed,
      createdAt: now,
    });
  }

  tx.insert(listMutationReceipt)
    .values({
      householdId,
      mutationId: body.mutationId,
      listId,
      baseListRevision: body.baseListRevision,
      changes: canonicalListChanges(body.changes),
      appliedFields: JSON.stringify(changed),
      conflicts: JSON.stringify(conflicts),
      createdAt: now,
    })
    .run();

  return {
    result: {
      status: 'accepted',
      response: accept(tx, body.mutationId, row, changed, conflicts, false),
    },
    version,
  };
}
