import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type {
  ItemTransferBody,
  ItemTransferDestinationOutcome,
  ItemTransferResponse,
} from '@pantry-pal/shared';
import { nextVersion } from '../db/change-counter.js';
import type { AppTransaction } from '../db/database.js';
import { householdVersion } from '../db/household-cursor.js';
import { itemTransferReceipt, listItem } from '../db/schema.js';
import { CodedHttpException } from '../errors.js';
import {
  findItemInScope,
  findLiveByKey,
  requireLiveList,
  toListItem,
  TOMBSTONE,
} from './item-access.js';
import type { ItemRow, Outcome } from './item-access.js';
import { recordItemChange } from './item-journal.js';
import { placeItem } from './item-position.js';
import { changeBetween } from './notification-events.js';
import type { ItemStateChange } from './notification-events.js';

type ReceiptRow = typeof itemTransferReceipt.$inferSelect;

function isSameTransfer(
  receipt: ReceiptRow,
  sourceListId: string,
  sourceItemId: string,
  body: ItemTransferBody,
): boolean {
  return (
    receipt.action === body.action &&
    receipt.sourceListId === sourceListId &&
    receipt.sourceItemId === sourceItemId &&
    receipt.destinationListId === body.destinationListId
  );
}

function response(
  tx: AppTransaction,
  householdId: string,
  body: ItemTransferBody,
  source: ItemRow,
  destination: ItemRow,
  destinationOutcome: ItemTransferDestinationOutcome,
  replayed: boolean,
): ItemTransferResponse {
  return {
    transferId: body.transferId,
    action: body.action,
    source: toListItem(source),
    destination: toListItem(destination),
    destinationOutcome,
    version: householdVersion(tx, householdId),
    replayed,
  };
}

/** The accepted outcome of an earlier request with the same `transferId`, as the rows now stand. */
function replay(
  tx: AppTransaction,
  householdId: string,
  receipt: ReceiptRow,
  body: ItemTransferBody,
): Outcome<ItemTransferResponse> {
  const source = JSON.parse(receipt.sourceSnapshot) as ItemRow;
  const destination = JSON.parse(receipt.destinationSnapshot) as ItemRow;
  if (
    !source ||
    !destination ||
    source.householdId !== householdId ||
    destination.householdId !== householdId
  ) {
    throw new HTTPException(404);
  }
  return {
    result: response(
      tx,
      householdId,
      body,
      source,
      destination,
      receipt.destinationOutcome,
      true,
    ),
  };
}

function conflict(): CodedHttpException {
  return new CodedHttpException(409, 'transfer_conflict');
}

/** The destination match the request previewed must still be exactly the live match (or still none). */
function requireExpectedMatch(
  match: ItemRow | undefined,
  expected: ItemTransferBody['destinationMatch'],
): void {
  if (!match || !expected) {
    if (match || expected) throw conflict();
    return;
  }
  if (
    match.id !== expected.itemId ||
    match.itemRevision !== expected.itemRevision
  ) {
    throw conflict();
  }
}

/**
 * Applies one copy or move inside a write transaction: a repeated `transferId` replays its stored outcome;
 * otherwise both lists must be live lists of the caller's household and the source and destination match must
 * still be what the request previewed (`404` for a missing one, `409 transfer_conflict` for a changed one, with
 * nothing applied). The destination effect comes first: a name match (the app's `nameKey`) keeps its favourite
 * and data and is only made active (a crossed-off match goes to the top of its favourite group), no match
 * creates an active, non-favourite item carrying only the source name. A move then soft-deletes the source.
 * Every row change shares one new version, and the transaction commits both sides or neither.
 */
export function applyItemTransfer(
  tx: AppTransaction,
  now: number,
  householdId: string,
  sourceListId: string,
  sourceItemId: string,
  body: ItemTransferBody,
): Outcome<ItemTransferResponse> {
  const receipt = tx
    .select()
    .from(itemTransferReceipt)
    .where(
      and(
        eq(itemTransferReceipt.householdId, householdId),
        eq(itemTransferReceipt.transferId, body.transferId),
      ),
    )
    .get();
  if (receipt) {
    if (!isSameTransfer(receipt, sourceListId, sourceItemId, body)) {
      throw new CodedHttpException(409, 'transfer_id_reused');
    }
    return replay(tx, householdId, receipt, body);
  }

  requireLiveList(tx, householdId, sourceListId);
  requireLiveList(tx, householdId, body.destinationListId);
  const source = findItemInScope(tx, householdId, sourceListId, sourceItemId);
  if (!source || source.deletedAt !== null) throw new HTTPException(404);
  if (source.itemRevision !== body.sourceItemRevision) throw conflict();

  let version: number | undefined;
  const changes: ItemStateChange[] = [];
  const match = findLiveByKey(tx, body.destinationListId, source.nameKey);
  requireExpectedMatch(match, body.destinationMatch);
  let destination: ItemRow;
  let destinationOutcome: ItemTransferDestinationOutcome;

  if (!match) {
    version = nextVersion(tx);
    const created = tx
      .insert(listItem)
      .values({
        id: body.destinationItemId,
        householdId,
        listId: body.destinationListId,
        name: source.name,
        nameKey: source.nameKey,
        crossedOffAt: null,
        favorite: false,
        favoriteIntentAt: null,
        version,
        position: placeItem(
          tx,
          now,
          householdId,
          body.destinationListId,
          body.destinationItemId,
          false,
          { kind: 'end' },
          version,
        ),
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      })
      .onConflictDoNothing({ target: listItem.id })
      .returning()
      .get();
    // An id already taken answers 404, like a missing item, so it reveals nothing about other households.
    if (!created) throw new HTTPException(404);
    destination = created;
    destinationOutcome = 'created';
    changes.push(...changeBetween(undefined, created));
  } else if (match.crossedOffAt !== null) {
    version = nextVersion(tx);
    destination = tx
      .update(listItem)
      .set({
        crossedOffAt: null,
        position: placeItem(
          tx,
          now,
          householdId,
          body.destinationListId,
          match.id,
          match.favorite,
          { kind: 'top' },
          version,
        ),
        positionMovedAt: null,
        positionMoveRevision: null,
        updatedAt: Math.max(now, match.updatedAt),
        version,
        itemRevision: match.itemRevision + 1,
      })
      .where(eq(listItem.id, match.id))
      .returning()
      .get();
    recordItemChange(tx, {
      householdId,
      itemId: match.id,
      itemRevision: destination.itemRevision,
      mutationId: body.transferId,
      fields: ['crossedOff'],
      createdAt: now,
    });
    destinationOutcome = 'restored';
    changes.push(...changeBetween(match, destination));
  } else {
    destination = match;
    destinationOutcome = 'unchanged';
  }

  let sourceAfter = source;
  if (body.action === 'move') {
    version ??= nextVersion(tx);
    sourceAfter = tx
      .update(listItem)
      .set({ ...TOMBSTONE, deletedAt: now, updatedAt: now, version })
      .where(eq(listItem.id, source.id))
      .returning()
      .get();
    changes.push(...changeBetween(source, sourceAfter));
  }

  tx.insert(itemTransferReceipt)
    .values({
      householdId,
      transferId: body.transferId,
      action: body.action,
      sourceListId,
      sourceItemId,
      destinationListId: body.destinationListId,
      destinationItemId: destination.id,
      destinationOutcome,
      sourceSnapshot: JSON.stringify(sourceAfter),
      destinationSnapshot: JSON.stringify(destination),
      createdAt: now,
    })
    .run();

  return {
    result: response(
      tx,
      householdId,
      body,
      sourceAfter,
      destination,
      destinationOutcome,
      false,
    ),
    version,
    changes,
  };
}
