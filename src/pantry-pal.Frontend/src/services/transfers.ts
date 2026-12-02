import { v7 as uuidv7 } from 'uuid';
import type {
  ItemTransferAction,
  ItemTransferBody,
  ItemTransferDestinationOutcome,
  ListItem,
} from '@pantry-pal/shared';
import { db } from './db';
import { findItemByName, splitItems } from './itemsView';
import { keyAtEnd, keyAtTop } from './ordering';
import { enqueue } from './outbox';
import type { OutboxEntry } from './outbox.types';

/**
 * Copy and move of one item to another list. A transfer is a single queued operation (`transferItem`) that
 * applies its local effect and queues the request in one transaction. The saved before/after rows allow
 * a rejected transfer to undo only its own untouched effect. While the entry exists, neither item can
 * be transferred again, while unrelated items may target the same list.
 */

/** Why a transfer cannot be queued: an item or the destination is locked, or a row is no longer there. */
export type TransferUnavailableReason = 'itemLocked' | 'unavailable';

export class TransferUnavailableError extends Error {
  constructor(readonly reason: TransferUnavailableReason) {
    super(`The transfer is not available: ${reason}.`);
  }
}

export interface TransferLocks {
  /** Source items and destination matches of every open transfer. */
  items: ReadonlySet<string>;
}

/** The locks held by the transfer entries of the outbox. */
export function transferLocks(entries: readonly OutboxEntry[]): TransferLocks {
  const items = new Set<string>();
  for (const { mutation, blocked } of entries) {
    if (mutation.kind !== 'transferItem') continue;
    if (blocked && !blocked.recoveryRequired) continue;
    items.add(mutation.itemId);
    items.add(mutation.localEffect.destinationAfter.id);
  }
  return { items };
}

/** Items that must not be changed until the member resolves an edited transfer effect. */
export function transferReviewLocks(
  entries: readonly OutboxEntry[],
): ReadonlySet<string> {
  const items = new Set<string>();
  for (const { mutation, blocked } of entries) {
    if (mutation.kind !== 'transferItem' || !blocked?.recoveryRequired) {
      continue;
    }
    items.add(mutation.itemId);
    items.add(mutation.localEffect.destinationAfter.id);
  }
  return items;
}

/** The live item of the destination list a transfer of `source` would meet, matched by name. */
export function findDestinationMatch(
  source: ListItem,
  destinationItems: readonly ListItem[],
): ListItem | undefined {
  return findItemByName(source.name, destinationItems);
}

/** What the destination would see: a new item, a crossed-off match made active, or an active match left alone. */
export function previewOutcome(
  match: ListItem | undefined,
): ItemTransferDestinationOutcome {
  if (!match) return 'created';
  return match.crossedOffAt === null ? 'unchanged' : 'restored';
}

function previewMatch(
  match: ListItem | undefined,
): ItemTransferBody['destinationMatch'] {
  return match
    ? { itemId: match.id, itemRevision: match.itemRevision ?? 1 }
    : null;
}

function projectedDestination(
  source: ListItem,
  destinationItems: readonly ListItem[],
  destinationListId: string,
  destinationItemId: string,
  changedAt: string,
): { match: ListItem | undefined; after: ListItem } {
  const match = findDestinationMatch(source, destinationItems);
  if (match?.crossedOffAt === null) return { match, after: match };
  const activeItems = splitItems(destinationItems).active;
  return {
    match,
    after: match
      ? {
          ...match,
          crossedOffAt: null,
          position: keyAtTop(
            activeItems.filter((item) => item.favorite === match.favorite),
          ),
          updatedAt: changedAt,
        }
      : {
          id: destinationItemId,
          listId: destinationListId,
          name: source.name,
          crossedOffAt: null,
          favorite: false,
          version: 0,
          itemRevision: 1,
          position: keyAtEnd(activeItems.filter((item) => !item.favorite)),
          updatedAt: changedAt,
          deletedAt: null,
        },
  };
}

/**
 * Queues a copy or move of a live item to another live list. The transfer id and the id a new destination
 * item takes are fixed here and stay the same on every retry. Returns the transfer id.
 */
export async function queueTransfer(
  itemId: string,
  action: ItemTransferAction,
  destinationListId: string,
): Promise<string> {
  const transferId = uuidv7();
  const changedAt = new Date().toISOString();
  await db.transaction('rw', [db.lists, db.items, db.outbox], async () => {
    const source = await db.items.get(itemId);
    const [sourceList, destination] = await Promise.all([
      source && db.lists.get(source.listId),
      db.lists.get(destinationListId),
    ]);
    if (
      !source ||
      source.deletedAt !== null ||
      !sourceList ||
      sourceList.deletedAt !== null ||
      !destination ||
      destination.deletedAt !== null ||
      source.listId === destinationListId
    ) {
      throw new TransferUnavailableError('unavailable');
    }
    const locks = transferLocks(await db.outbox.toArray());
    if (locks.items.has(source.id))
      throw new TransferUnavailableError('itemLocked');
    const destinationItems = await db.items
      .where('listId')
      .equals(destinationListId)
      .toArray();
    const match = findDestinationMatch(source, destinationItems);
    if (match && locks.items.has(match.id)) {
      throw new TransferUnavailableError('itemLocked');
    }
    const destinationItemId = uuidv7();
    const { after: destinationAfter } = projectedDestination(
      source,
      destinationItems,
      destinationListId,
      destinationItemId,
      changedAt,
    );
    await db.items.put(destinationAfter);
    if (action === 'move') {
      await db.items.put({
        ...source,
        deletedAt: changedAt,
        updatedAt: changedAt,
      });
    }
    await enqueue({
      id: transferId,
      kind: 'transferItem',
      listId: source.listId,
      itemId: source.id,
      localEffect: {
        sourceBefore: source,
        destinationBefore: match ?? null,
        destinationAfter,
      },
      body: {
        transferId,
        action,
        destinationListId,
        destinationItemId,
        sourceItemRevision: source.itemRevision ?? 1,
        destinationMatch: previewMatch(match),
      },
    });
  });
  return transferId;
}

/**
 * Sends a transfer waiting for review again with a fresh preview of the source and the destination match
 * (the same transfer id, so a transfer the server already applied is replayed, not repeated; an id the server
 * says belongs to another operation is replaced). Keeps its place in the queue. Returns false, changing
 * nothing, when the source or the destination list is no longer there.
 */
export async function retryTransfer(seq: number): Promise<boolean> {
  return db.transaction('rw', [db.lists, db.items, db.outbox], async () => {
    const entry = await db.outbox.get(seq);
    if (
      !entry?.blocked ||
      entry.blocked.recoveryRequired ||
      entry.mutation.kind !== 'transferItem'
    )
      return false;
    const { mutation } = entry;
    const { body } = mutation;
    const source = await db.items.get(mutation.itemId);
    const destination = await db.lists.get(body.destinationListId);
    if (
      !source ||
      source.deletedAt !== null ||
      source.listId !== mutation.listId ||
      !destination ||
      destination.deletedAt !== null
    ) {
      return false;
    }
    const destinationItems = await db.items
      .where('listId')
      .equals(body.destinationListId)
      .toArray();
    const changedAt = new Date().toISOString();
    const { match, after: destinationAfter } = projectedDestination(
      source,
      destinationItems,
      body.destinationListId,
      body.destinationItemId,
      changedAt,
    );
    const others = transferLocks(
      (await db.outbox.toArray()).filter((other) => other.seq !== seq),
    );
    if (match && others.items.has(match.id)) return false;
    const id =
      entry.blocked.reason === 'transfer_id_reused' ? uuidv7() : mutation.id;
    await db.items.put(destinationAfter);
    if (body.action === 'move') {
      await db.items.put({
        ...source,
        deletedAt: changedAt,
        updatedAt: changedAt,
      });
    }
    await db.outbox.put({
      seq,
      mutation: {
        ...mutation,
        id,
        localEffect: {
          sourceBefore: source,
          destinationBefore: match ?? null,
          destinationAfter,
        },
        body: {
          ...body,
          transferId: id,
          sourceItemRevision: source.itemRevision ?? 1,
          destinationMatch: previewMatch(match),
        },
      },
    });
    return true;
  });
}

/** Cancels a transfer waiting for review: nothing was applied, so nothing needs undoing, and its locks end. */
export async function discardTransfer(seq: number): Promise<void> {
  await db.transaction('rw', db.outbox, async () => {
    const entry = await db.outbox.get(seq);
    if (
      entry?.blocked &&
      !entry.blocked.recoveryRequired &&
      entry.mutation.kind === 'transferItem'
    ) {
      await db.outbox.delete(seq);
    }
  });
}
