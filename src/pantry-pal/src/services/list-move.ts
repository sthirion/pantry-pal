import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { nameKey } from '@pantry-pal/shared';
import type {
  ListMoveBody,
  ListMoveField,
  ListMoveResponse,
  ListMutationConflict,
  MoveRejectionCode,
  PositionConflict,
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
import { mergeListChanges } from './list-rules.js';
import { winsMove } from './position-rules.js';

export type ListMoveResult =
  | { status: 'accepted'; response: ListMoveResponse }
  | {
      status: 'rejected';
      code: MoveRejectionCode;
      list: ShoppingList;
      listRevision: number;
      version: number;
    };

type ReceiptRow = typeof listMutationReceipt.$inferSelect;

/** Field-ordered JSON of a move, so a replay compares equal and any changed content does not. */
function canonicalListMove(body: ListMoveBody): string {
  return JSON.stringify({
    position: body.position,
    movedAt: Date.parse(body.movedAt),
    ...(body.changes?.name !== undefined && { name: body.changes.name }),
    ...(body.changes?.color !== undefined && { color: body.changes.color }),
  });
}

function reject(
  tx: AppTransaction,
  code: MoveRejectionCode,
  row: ListRow,
): Outcome<ListMoveResult> {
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
  moveRevision: string,
  row: ListRow,
  appliedFields: ListMoveField[],
  conflicts: ListMoveResponse['conflicts'],
  replayed: boolean,
): ListMoveResponse {
  return {
    moveRevision,
    list: toShoppingList(row),
    listRevision: row.listRevision,
    version: householdVersion(tx, row.householdId),
    applied: appliedFields.includes('position'),
    appliedFields,
    conflicts,
    replayed,
  };
}

function isSameMove(
  receipt: ReceiptRow,
  listId: string,
  body: ListMoveBody,
): boolean {
  return (
    receipt.listId === listId &&
    receipt.baseListRevision === body.baseListRevision &&
    receipt.changes === canonicalListMove(body)
  );
}

/**
 * Applies one list reorder inside a write transaction: household authorization first, then idempotency by
 * `moveRevision`, base-revision checks and the stale-destination check, then the position register (the later
 * `movedAt` wins, an equal time goes to the higher `moveRevision`) independently of any accompanying name or
 * colour change. A move that loses is acknowledged with a position conflict and changes nothing. A move is
 * `position_conflict` when the list changed favourite group after the move's base revision, because the
 * destination the move was computed in no longer exists.
 */
export function applyListMove(
  tx: AppTransaction,
  now: number,
  householdId: string,
  listId: string,
  body: ListMoveBody,
): Outcome<ListMoveResult> {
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
        eq(listMutationReceipt.mutationId, body.moveRevision),
      ),
    )
    .get();
  if (receipt) {
    if (!isSameMove(receipt, listId, body)) {
      return reject(tx, 'MUTATION_ID_REUSED', existing);
    }
    return {
      result: {
        status: 'accepted',
        response: accept(
          tx,
          body.moveRevision,
          existing,
          JSON.parse(receipt.appliedFields) as ListMoveField[],
          JSON.parse(receipt.conflicts) as ListMoveResponse['conflicts'],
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
  if (intervening.has('favorite')) {
    return reject(tx, 'position_conflict', existing);
  }

  // The device action time is deliberately not clamped to the server clock; the owner accepts clock skew.
  const movedAt = Date.parse(body.movedAt);
  const wins = winsMove(
    {
      movedAt: existing.positionMovedAt,
      revision: existing.positionMoveRevision,
    },
    { movedAt, revision: body.moveRevision },
  );
  const merge = mergeListChanges(
    {
      name: existing.name,
      favorite: existing.favorite,
      color: existing.color,
    },
    body.changes ?? {},
    intervening,
  );
  const conflicts: (ListMutationConflict | PositionConflict)[] = [
    ...merge.conflicts,
  ];
  if (!wins) {
    conflicts.push({
      field: 'position',
      attemptedValue: body.position,
      serverValue: existing.position,
    });
  }
  const applied: ListMoveField[] = [...merge.changed];
  if (wins) applied.push('position');

  let row = existing;
  let version: number | undefined;
  if (applied.length > 0) {
    const renamed = merge.changed.includes('name');
    const newName = body.changes?.name ?? existing.name;
    const key = nameKey(newName);
    if (renamed && findLiveByKey(tx, householdId, key, listId)) {
      throw new HTTPException(409);
    }
    version = nextVersion(tx);
    const position = wins
      ? placeList(
          tx,
          now,
          householdId,
          listId,
          existing.favorite,
          { kind: 'key', key: body.position },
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
        ...(merge.changed.includes('color') && { color: body.changes?.color }),
        ...(position !== undefined && {
          position,
          positionMovedAt: movedAt,
          positionMoveRevision: body.moveRevision,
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
      mutationId: body.moveRevision,
      fields: applied,
      createdAt: now,
    });
  }

  tx.insert(listMutationReceipt)
    .values({
      householdId,
      mutationId: body.moveRevision,
      listId,
      baseListRevision: body.baseListRevision,
      changes: canonicalListMove(body),
      appliedFields: JSON.stringify(applied),
      conflicts: JSON.stringify(conflicts),
      createdAt: now,
    })
    .run();

  return {
    result: {
      status: 'accepted',
      response: accept(tx, body.moveRevision, row, applied, conflicts, false),
    },
    version,
  };
}
