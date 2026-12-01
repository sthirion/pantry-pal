import type {
  ItemMoveResponse,
  ListItem,
  ListMoveResponse,
  PositionConflict,
  ShoppingList,
} from '@pantry-pal/shared';
import { db } from './db';
import { isListItem } from './itemRecovery';
import { isShoppingList, putServerList } from './listRecovery';
import {
  pendingTargets,
  rebaseNextUnsentEdit,
  rebaseNextUnsentListMove,
} from './outbox';
import {
  moveReviewKey,
  type MoveItemMutation,
  type MoveListMutation,
  type MoveMutation,
  type MoveReviewReason,
  type OutboxEntry,
} from './outbox.types';

const REJECTION_CODES = [
  'BASE_VERSION_EXPIRED',
  'BASE_VERSION_AHEAD',
  'MUTATION_ID_REUSED',
  'position_conflict',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSafeInt(value: unknown, min: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min
  );
}

function isPositionConflict(value: unknown): value is PositionConflict {
  return (
    isRecord(value) &&
    value.field === 'position' &&
    typeof value.attemptedValue === 'string' &&
    (value.serverValue === null || typeof value.serverValue === 'string')
  );
}

/**
 * A move sends no other field, so an accepted outcome is either the position applied (and nothing in
 * conflict) or a single position conflict (and nothing applied).
 */
function isMoveOutcome(
  value: Record<string, unknown>,
  attemptedPosition: string,
): boolean {
  const { applied, appliedFields, conflicts } = value;
  if (
    typeof applied !== 'boolean' ||
    !Array.isArray(appliedFields) ||
    !Array.isArray(conflicts)
  ) {
    return false;
  }
  if (applied) {
    return (
      appliedFields.length === 1 &&
      appliedFields[0] === 'position' &&
      conflicts.length === 0
    );
  }
  return (
    appliedFields.length === 0 &&
    conflicts.length === 1 &&
    isPositionConflict(conflicts[0]) &&
    conflicts[0].attemptedValue === attemptedPosition
  );
}

/** True only for a complete accepted list-move body that answers `mutation`. */
export function isListMoveResponse(
  value: unknown,
  mutation: MoveListMutation,
): value is ListMoveResponse {
  if (!isRecord(value) || !isShoppingList(value.list)) return false;
  const { list } = value;
  return (
    value.moveRevision === mutation.id &&
    list.id === mutation.listId &&
    value.listRevision === list.listRevision &&
    list.listRevision >= mutation.baseListRevision &&
    isSafeInt(value.version, 0) &&
    value.version >= list.version &&
    typeof value.replayed === 'boolean' &&
    // A replay may find the list deleted since; a fresh outcome describes a live row.
    (value.replayed || list.deletedAt === null) &&
    isMoveOutcome(value, mutation.position)
  );
}

/** True only for a complete accepted item-move body that answers `mutation`. */
export function isItemMoveResponse(
  value: unknown,
  mutation: MoveItemMutation,
): value is ItemMoveResponse {
  if (!isRecord(value) || !isListItem(value.item)) return false;
  const { item } = value;
  return (
    value.moveRevision === mutation.id &&
    item.id === mutation.itemId &&
    item.listId === mutation.listId &&
    isSafeInt(item.itemRevision, 1) &&
    value.itemRevision === item.itemRevision &&
    item.itemRevision >= mutation.baseItemRevision &&
    isSafeInt(value.version, 0) &&
    value.version >= item.version &&
    typeof value.replayed === 'boolean' &&
    (value.replayed || item.deletedAt === null) &&
    isMoveOutcome(value, mutation.position)
  );
}

export interface MoveRejection {
  reason: MoveReviewReason;
  status: number;
  /** The server's current row, sent with a `409` rejection. */
  list?: ShoppingList;
  item?: ListItem;
}

/** Reads a non-accepted move response into a review reason and, when sent, the server's current row. */
export function parseMoveRejection(
  status: number,
  body: unknown,
): MoveRejection {
  const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
  const reason = REJECTION_CODES.find((known) => known === code) ?? 'rejected';
  const list =
    isRecord(body) && isShoppingList(body.list) ? body.list : undefined;
  const item =
    isRecord(body) && isListItem(body.item)
      ? { ...body.item, favorite: body.item.favorite ?? false }
      : undefined;
  return { reason, status, ...(list && { list }), ...(item && { item }) };
}

/** The response of an accepted move as the engine reads it, whichever kind of entry was moved. */
export type MoveResponse = ListMoveResponse | ItemMoveResponse;

/**
 * An accepted move leaves the queue. Its revision rebases the entry's next unsent move (and, for an item,
 * edit), and the server's row replaces the local one unless newer changes are queued. A move that won clears
 * an older review of the same entry. Returns whether the move won: a loser keeps the other device's order.
 */
export async function settleMove(
  entry: OutboxEntry,
  mutation: MoveMutation,
  response: MoveResponse,
): Promise<boolean> {
  await db.transaction(
    'rw',
    [db.lists, db.items, db.outbox, db.moveReviews, db.listConflicts],
    async () => {
      await db.outbox.delete(entry.seq);
      if (mutation.kind === 'moveList') {
        const { list, listRevision } = response as ListMoveResponse;
        await rebaseNextUnsentListMove(mutation.listId, listRevision);
        if (response.applied) {
          await db.moveReviews.delete(moveReviewKey('list', mutation.listId));
        }
        await putServerList(list);
        return;
      }
      const { item, itemRevision } = response as ItemMoveResponse;
      await rebaseNextUnsentEdit(mutation.itemId, itemRevision);
      if (response.applied) {
        await db.moveReviews.delete(moveReviewKey('item', mutation.itemId));
      }
      if (!(await pendingTargets()).has(item.id)) await db.items.put(item);
    },
  );
  return response.applied;
}

/**
 * Takes a move the server did not accept out of the queue into review, and shows the server's row again
 * when it sent one. The move is never retried or nudged to a nearby position: the member decides.
 */
export async function rejectMove(
  entry: OutboxEntry,
  mutation: MoveMutation,
  rejection: MoveRejection,
): Promise<void> {
  await db.transaction(
    'rw',
    [db.lists, db.items, db.outbox, db.moveReviews, db.listConflicts],
    async () => {
      await db.outbox.delete(entry.seq);
      const isList = mutation.kind === 'moveList';
      const targetId = isList ? mutation.listId : mutation.itemId;
      await db.moveReviews.put({
        key: moveReviewKey(isList ? 'list' : 'item', targetId),
        kind: isList ? 'list' : 'item',
        targetId,
        listId: isList ? null : mutation.listId,
        attemptedPosition: mutation.position,
        reason: rejection.reason,
        status: rejection.status,
        recordedAt: new Date().toISOString(),
      });
      if (isList && rejection.list) await putServerList(rejection.list);
      const item = rejection.item;
      if (!isList && item && !(await pendingTargets()).has(item.id)) {
        await db.items.put(item);
      }
    },
  );
}

/** Forgets a move review: the server's order stays and the member can move the entry again. */
export async function dismissMoveReview(key: string): Promise<void> {
  await db.moveReviews.delete(key);
}
