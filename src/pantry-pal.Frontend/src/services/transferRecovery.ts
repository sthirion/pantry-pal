import { v7 as uuidv7 } from 'uuid';
import type {
  ItemChanges,
  ItemTransferResponse,
  ListItem,
} from '@pantry-pal/shared';
import { db, markResync } from './db';
import { isListItem } from './itemRecovery';
import { pendingTargets } from './outbox';
import { reportTransferSuccess } from './syncNotices';
import {
  moveReviewKey,
  type BlockedState,
  type OutboxEntry,
  type QueuedMutation,
  type TransferItemMutation,
  type TransferRejectionCode,
  type UpdateItemMutation,
} from './outbox.types';

const REJECTION_CODES: readonly TransferRejectionCode[] = [
  'transfer_conflict',
  'transfer_id_reused',
];
const OUTCOMES = ['created', 'restored', 'unchanged'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

type ServerItem = Omit<ListItem, 'favorite'> & { favorite?: boolean };

/**
 * True only for a complete accepted-transfer body that answers `mutation`. A fresh outcome must also match
 * what was sent (the destination row is the new id or the previewed match, live, and a move removed the
 * source); a replay may find the rows changed since the receipt was stored.
 */
export function isItemTransferResponse(
  value: unknown,
  mutation: TransferItemMutation,
): value is ItemTransferResponse {
  if (!isRecord(value)) return false;
  const { source, destination } = value;
  if (!isListItem(source) || !isListItem(destination)) return false;
  const { body } = mutation;
  if (
    value.transferId !== mutation.id ||
    value.action !== body.action ||
    typeof value.destinationOutcome !== 'string' ||
    !OUTCOMES.includes(value.destinationOutcome) ||
    typeof value.replayed !== 'boolean' ||
    typeof value.version !== 'number' ||
    !Number.isSafeInteger(value.version) ||
    source.id !== mutation.itemId ||
    source.listId !== mutation.listId ||
    destination.listId !== body.destinationListId
  ) {
    return false;
  }
  if (value.replayed) return true;
  const expectedId =
    value.destinationOutcome === 'created'
      ? body.destinationItemId
      : body.destinationMatch?.itemId;
  return (
    destination.id === expectedId &&
    destination.deletedAt === null &&
    destination.crossedOffAt === null &&
    (source.deletedAt !== null) === (body.action === 'move')
  );
}

/** Reads a non-accepted transfer response into the state that keeps the operation for review. */
export function parseTransferRejection(
  status: number,
  body: unknown,
): BlockedState {
  const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
  const reason = REJECTION_CODES.find((known) => known === code) ?? 'rejected';
  return { reason, status };
}

/** Keeps a rejected transfer queued, marked blocked: nothing was applied, and its locks stay until the member decides. */
export async function blockTransfer(
  entry: OutboxEntry,
  blocked: BlockedState,
): Promise<void> {
  if (entry.mutation.kind !== 'transferItem') return;
  const { mutation } = entry;
  await db.transaction('rw', [db.items, db.outbox], async () => {
    const currentDestination = await db.items.get(
      mutation.localEffect.destinationAfter.id,
    );
    const untouched =
      currentDestination &&
      JSON.stringify(currentDestination) ===
        JSON.stringify(mutation.localEffect.destinationAfter);
    if (mutation.body.action === 'move') {
      await db.items.put(mutation.localEffect.sourceBefore);
    }
    if (untouched) {
      if (mutation.localEffect.destinationBefore) {
        await db.items.put(mutation.localEffect.destinationBefore);
      } else {
        await db.items.delete(mutation.localEffect.destinationAfter.id);
      }
    } else if (currentDestination) {
      blocked = { ...blocked, recoveryRequired: true };
    }
    await db.outbox.update(entry.seq, { blocked });
  });
}

/** Resolves an edited destination after a terminal rejection, preserving it or explicitly reverting the effect. */
export async function resolveTransferReview(
  seq: number,
  choice: 'keep' | 'revert',
): Promise<void> {
  await db.transaction('rw', [db.items, db.outbox], async () => {
    const entry = await db.outbox.get(seq);
    if (
      !entry?.blocked?.recoveryRequired ||
      entry.mutation.kind !== 'transferItem'
    ) {
      return;
    }
    const { destinationBefore, destinationAfter, sourceBefore } =
      entry.mutation.localEffect;
    const destinationId = destinationAfter.id;
    const touchesDestination = (mutation: QueuedMutation) => {
      switch (mutation.kind) {
        case 'putItem':
        case 'deleteItem':
        case 'updateItem':
        case 'moveItem':
          return mutation.itemId === destinationId;
        case 'deleteItems':
          return mutation.body.itemIds.includes(destinationId);
        case 'transferItem':
          return (
            mutation.itemId === destinationId ||
            mutation.localEffect.destinationAfter.id === destinationId
          );
        default:
          return false;
      }
    };

    if (choice === 'keep') {
      const current = await db.items.get(destinationId);
      if (!current) return;
      const later = (await db.outbox.where('seq').above(seq).toArray()).filter(
        ({ mutation }) => touchesDestination(mutation),
      );
      await db.outbox.bulkDelete(later.map(({ seq: laterSeq }) => laterSeq));
      if (!destinationBefore) {
        await db.outbox.put({
          seq,
          mutation: {
            id: uuidv7(),
            kind: 'putItem',
            listId: current.listId,
            itemId: current.id,
            body: {
              name: current.name,
              crossedOff: current.crossedOffAt !== null,
              favorite: current.favorite,
              changedAt: new Date().toISOString(),
            },
          },
        });
      } else {
        const changes: ItemChanges = {
          ...(current.name !== destinationBefore.name && {
            name: current.name,
          }),
          ...(current.crossedOffAt !== destinationBefore.crossedOffAt && {
            crossedOff: current.crossedOffAt !== null,
          }),
          ...(current.favorite !== destinationBefore.favorite && {
            favorite: current.favorite,
          }),
        };
        const positionChanged = current.position !== destinationAfter.position;
        if (Object.keys(changes).length === 0 && !positionChanged) {
          await db.outbox.delete(seq);
          return;
        }
        if (Object.keys(changes).length > 0) {
          const mutation: UpdateItemMutation = {
            id: uuidv7(),
            kind: 'updateItem',
            listId: current.listId,
            itemId: current.id,
            baseItemRevision: destinationBefore.itemRevision,
            changes,
            ...(changes.favorite !== undefined && {
              favoriteChangedAt: new Date().toISOString(),
            }),
          };
          await db.outbox.put({ seq, mutation });
        } else {
          await db.outbox.delete(seq);
        }
        if (positionChanged && current.position) {
          await db.outbox.add({
            mutation: {
              id: uuidv7(),
              kind: 'moveItem',
              listId: current.listId,
              itemId: current.id,
              baseItemRevision: destinationBefore.itemRevision,
              position: current.position,
              movedAt: new Date().toISOString(),
            },
          } as OutboxEntry);
        }
      }
      return;
    }

    if (destinationBefore) {
      const current = await db.items.get(destinationId);
      if (current) {
        await db.items.put({
          ...destinationBefore,
          ...(current.name !== destinationAfter.name && { name: current.name }),
          ...(current.crossedOffAt !== destinationAfter.crossedOffAt && {
            crossedOffAt: current.crossedOffAt,
          }),
          ...(current.favorite !== destinationAfter.favorite && {
            favorite: current.favorite,
          }),
          ...(current.position !== destinationAfter.position && {
            position: current.position,
          }),
          ...(current.updatedAt !== destinationAfter.updatedAt && {
            updatedAt: current.updatedAt,
          }),
          ...(current.deletedAt !== destinationAfter.deletedAt && {
            deletedAt: current.deletedAt,
          }),
        });
      }
    } else {
      await db.items.delete(destinationId);
      const later = (await db.outbox.where('seq').above(seq).toArray()).filter(
        ({ mutation }) => touchesDestination(mutation),
      );
      await db.outbox.bulkDelete(later.map(({ seq: laterSeq }) => laterSeq));
    }
    if (entry.mutation.body.action === 'move') {
      await db.items.put(sourceBefore);
    }
    await db.outbox.delete(seq);
  });
}

/**
 * An accepted transfer leaves the queue and the server's rows replace the local ones, unless newer changes
 * to a row are queued. A move also clears an older order review of the removed source.
 */
export async function settleTransfer(
  entry: OutboxEntry,
  mutation: TransferItemMutation,
  response: ItemTransferResponse,
): Promise<boolean> {
  await db.transaction(
    'rw',
    [db.items, db.outbox, db.moveReviews, db.listConflicts, db.meta],
    async () => {
      await db.outbox.delete(entry.seq);
      // A replayed response may describe rows that have moved on, so only a fresh snapshot can be trusted.
      if (response.replayed) await markResync();
      const pending = await pendingTargets();
      if (!response.replayed) {
        for (const row of [response.source, response.destination]) {
          if (!pending.has(row.id)) {
            await db.items.put({
              ...(row as ServerItem),
              favorite: (row as ServerItem).favorite ?? false,
            });
          }
        }
      }
      if (mutation.body.action === 'move') {
        await db.moveReviews.delete(moveReviewKey('item', mutation.itemId));
      }
    },
  );
  reportTransferSuccess(
    mutation.body.action,
    mutation.localEffect.sourceBefore.name,
  );
  return response.replayed;
}
