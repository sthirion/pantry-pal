import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { nameKey, titleCaseName } from '@pantry-pal/shared';
import type {
  ItemMoveBody,
  ItemMoveField,
  ItemMoveResponse,
  ItemMutationConflict,
  ListItem,
  MoveRejectionCode,
  PositionConflict,
} from '@pantry-pal/shared';
import { nextVersion } from '../db/change-counter.js';
import type { AppTransaction } from '../db/database.js';
import { householdVersion } from '../db/household-cursor.js';
import { itemMutationReceipt, listItem } from '../db/schema.js';
import {
  findItemInScope,
  findLiveByKey,
  requireLiveList,
  toListItem,
} from './item-access.js';
import type { ItemRow, Outcome } from './item-access.js';
import { fieldsChangedAfter, recordItemChange } from './item-journal.js';
import { placeItem } from './item-position.js';
import { mergeChanges, normalizeReceiptChanges } from './item-rules.js';
import { propagateItemRename } from './name-rename.js';
import { winsMove } from './position-rules.js';

export type ItemMoveResult =
  | { status: 'accepted'; response: ItemMoveResponse }
  | {
      status: 'rejected';
      code: MoveRejectionCode;
      item: ListItem;
      itemRevision: number;
      version: number;
    };

type ReceiptRow = typeof itemMutationReceipt.$inferSelect;

/** Field-ordered JSON of a move, so a replay compares equal and any changed content does not. */
function canonicalItemMove(body: ItemMoveBody): string {
  return JSON.stringify({
    position: body.position,
    movedAt: Date.parse(body.movedAt),
    ...(body.changes?.name !== undefined && {
      name: titleCaseName(body.changes.name),
    }),
  });
}

function reject(
  tx: AppTransaction,
  code: MoveRejectionCode,
  row: ItemRow,
): Outcome<ItemMoveResult> {
  return {
    result: {
      status: 'rejected',
      code,
      item: toListItem(row),
      itemRevision: row.itemRevision,
      version: householdVersion(tx, row.householdId),
    },
  };
}

function accept(
  tx: AppTransaction,
  moveRevision: string,
  row: ItemRow,
  appliedFields: ItemMoveField[],
  conflicts: ItemMoveResponse['conflicts'],
  replayed: boolean,
): ItemMoveResponse {
  return {
    moveRevision,
    item: toListItem(row),
    itemRevision: row.itemRevision,
    version: householdVersion(tx, row.householdId),
    applied: appliedFields.includes('position'),
    appliedFields,
    conflicts,
    replayed,
  };
}

function isSameMove(
  receipt: ReceiptRow,
  itemId: string,
  body: ItemMoveBody,
): boolean {
  return (
    receipt.itemId === itemId &&
    receipt.baseItemRevision === body.baseItemRevision &&
    normalizeReceiptChanges(receipt.changes) === canonicalItemMove(body)
  );
}

/**
 * Applies one item reorder inside a write transaction: household authorization first, then idempotency by
 * `moveRevision`, base-revision checks and the stale-destination check, then the position register (the later
 * `movedAt` wins, an equal time goes to the higher `moveRevision`) independently of any accompanying rename.
 * A move that loses is acknowledged with a position conflict and changes nothing. A move is `position_conflict`
 * when the item is crossed off or changed favourite group or crossed-off state after the move's base revision:
 * crossed-off items are not reorderable and the destination group the move was computed in no longer exists.
 * A move never changes `updatedAt`, so it cannot make an older delete or write look stale.
 */
export function applyItemMove(
  tx: AppTransaction,
  now: number,
  householdId: string,
  listId: string,
  itemId: string,
  body: ItemMoveBody,
): Outcome<ItemMoveResult> {
  requireLiveList(tx, householdId, listId);
  const existing = findItemInScope(tx, householdId, listId, itemId);
  if (!existing) throw new HTTPException(404);

  const receipt = tx
    .select()
    .from(itemMutationReceipt)
    .where(
      and(
        eq(itemMutationReceipt.householdId, householdId),
        eq(itemMutationReceipt.mutationId, body.moveRevision),
      ),
    )
    .get();
  if (receipt) {
    if (!isSameMove(receipt, itemId, body)) {
      return reject(tx, 'MUTATION_ID_REUSED', existing);
    }
    return {
      result: {
        status: 'accepted',
        response: accept(
          tx,
          body.moveRevision,
          existing,
          JSON.parse(receipt.appliedFields) as ItemMoveField[],
          JSON.parse(receipt.conflicts) as ItemMoveResponse['conflicts'],
          true,
        ),
      },
    };
  }

  if (existing.deletedAt !== null) throw new HTTPException(404);
  if (body.baseItemRevision > existing.itemRevision) {
    return reject(tx, 'BASE_VERSION_AHEAD', existing);
  }
  if (body.baseItemRevision < existing.prunedThroughItemRevision) {
    return reject(tx, 'BASE_VERSION_EXPIRED', existing);
  }

  const intervening = fieldsChangedAfter(
    tx,
    householdId,
    itemId,
    body.baseItemRevision,
  );
  if (
    existing.crossedOffAt !== null ||
    intervening.has('favorite') ||
    intervening.has('crossedOff')
  ) {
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
  const merge = mergeChanges(
    {
      name: existing.name,
      crossedOff: false,
      favorite: existing.favorite,
      favoriteIntentAt: existing.favoriteIntentAt,
    },
    body.changes ?? {},
    intervening,
  );
  const conflicts: (ItemMutationConflict | PositionConflict)[] = [
    ...merge.conflicts,
  ];
  if (!wins) {
    conflicts.push({
      field: 'position',
      attemptedValue: body.position,
      serverValue: existing.position,
    });
  }
  const applied: ItemMoveField[] = [...merge.changed];
  if (wins) applied.push('position');

  let row = existing;
  let version: number | undefined;
  if (applied.length > 0) {
    const renamed = merge.changed.includes('name');
    // The rename was decided on the typed text; the stored name is its title-case form.
    const newName = renamed
      ? titleCaseName(body.changes?.name ?? existing.name)
      : existing.name;
    const key = nameKey(newName);
    if (renamed && findLiveByKey(tx, existing.listId, key, existing.id)) {
      throw new HTTPException(409);
    }
    version = nextVersion(tx);
    const position = wins
      ? placeItem(
          tx,
          now,
          householdId,
          listId,
          itemId,
          existing.favorite,
          { kind: 'key', key: body.position },
          version,
        )
      : undefined;
    row = tx
      .update(listItem)
      .set({
        ...(renamed && {
          name: newName,
          nameKey: key,
          updatedAt: Math.max(now, existing.updatedAt),
        }),
        ...(position !== undefined && {
          position,
          positionMovedAt: movedAt,
          positionMoveRevision: body.moveRevision,
        }),
        version,
        itemRevision: existing.itemRevision + 1,
      })
      .where(
        and(
          eq(listItem.id, itemId),
          eq(listItem.householdId, householdId),
          eq(listItem.listId, listId),
        ),
      )
      .returning()
      .get();
    recordItemChange(tx, {
      householdId,
      itemId,
      itemRevision: row.itemRevision,
      mutationId: body.moveRevision,
      fields: applied,
      createdAt: now,
    });
    if (renamed) {
      propagateItemRename(
        tx,
        now,
        householdId,
        itemId,
        existing.nameKey,
        newName,
        version,
      );
    }
  }

  tx.insert(itemMutationReceipt)
    .values({
      householdId,
      mutationId: body.moveRevision,
      itemId,
      baseItemRevision: body.baseItemRevision,
      changes: canonicalItemMove(body),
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
