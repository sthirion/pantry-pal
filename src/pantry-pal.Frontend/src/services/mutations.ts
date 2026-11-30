import { v7 as uuidv7 } from 'uuid';
import type { ItemChanges, ListItem, ShoppingList } from '@pantry-pal/shared';
import { db } from './db';
import { enqueue, hasQueuedCreate } from './outbox';

/**
 * Local-first writes: each function updates the local store and appends to the
 * outbox in ONE Dexie transaction, so the UI (reading from Dexie) updates at once
 * and a crash can never leave a change applied but not queued, or the reverse.
 * Callers should afterwards ask the sync engine to flush.
 */

const writeTables = () => [db.lists, db.items, db.outbox];

const now = () => new Date().toISOString();

/** Creates (no `id`) or renames a list; returns its id. */
export async function saveList(
  name: string,
  id: string = uuidv7(),
): Promise<string> {
  const changedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    const existing = await db.lists.get(id);
    const row: ShoppingList = {
      id,
      name,
      version: existing?.version ?? 0,
      updatedAt: changedAt,
      deletedAt: null,
    };
    await db.lists.put(row);
    await enqueue({
      id: uuidv7(),
      kind: 'putList',
      listId: id,
      body: { name, changedAt },
    });
  });
  return id;
}

/** Captures live item names and soft-deletes the list in the same transaction. */
export async function removeList(listId: string): Promise<void> {
  const changedAt = now();
  await db.transaction(
    'rw',
    [...writeTables(), db.meta, db.preservedNames],
    async () => {
      const list = await db.lists.get(listId);
      if (!list || list.deletedAt !== null) {
        throw new Error('The list is no longer available.');
      }
      const items = (
        await db.items.where('listId').equals(listId).toArray()
      ).filter((item) => item.deletedAt === null);
      if (items.length > 0) {
        const householdId = (await db.meta.get('householdId'))?.value;
        if (typeof householdId !== 'string' || householdId.length === 0) {
          throw new Error('Cannot preserve names without a household session.');
        }
        await db.preservedNames.bulkAdd(
          items.map((item) => ({
            id: uuidv7(),
            householdId,
            name: item.name,
            source: 'deleted-list' as const,
            state: 'pending' as const,
            createdAt: changedAt,
          })),
        );
      }
      await db.lists.update(listId, {
        deletedAt: changedAt,
        updatedAt: changedAt,
      });
      await db.items
        .where('listId')
        .equals(listId)
        .modify({ deletedAt: changedAt, updatedAt: changedAt });
      await enqueue({ id: uuidv7(), kind: 'deleteList', listId, changedAt });
    },
  );
}

/**
 * Applies changed fields to a server-known item locally and queues them as one mutation based on the
 * row's `itemRevision`. Queues nothing for an empty patch. Call inside a transaction on items and outbox.
 * A `favorite` change is an explicit intent: the time of this call is queued with it as `favoriteChangedAt`.
 * Only a caller that sets `changes.favorite` sends a favourite intent; other edits never carry one.
 */
export async function queueItemUpdate(
  existing: ListItem,
  changes: ItemChanges,
): Promise<void> {
  if (Object.keys(changes).length === 0) return;
  const changedAt = now();
  await db.items.put({
    ...existing,
    ...(changes.name !== undefined && { name: changes.name }),
    ...(changes.crossedOff !== undefined && {
      crossedOffAt: changes.crossedOff
        ? (existing.crossedOffAt ?? changedAt)
        : null,
    }),
    ...(changes.favorite !== undefined && { favorite: changes.favorite }),
    updatedAt: changedAt,
  });
  await enqueue({
    id: uuidv7(),
    kind: 'updateItem',
    listId: existing.listId,
    itemId: existing.id,
    baseItemRevision: existing.itemRevision ?? 1,
    changes,
    ...(changes.favorite !== undefined && { favoriteChangedAt: changedAt }),
  });
}

/**
 * Sets an item's favourite flag as an explicit member action: the row changes at once and one edit
 * carrying only `favorite` and the action time is queued. Name and crossed-off state are untouched.
 * Does nothing for an item that is missing or deleted locally.
 */
export async function saveFavorite(
  itemId: string,
  favorite: boolean,
): Promise<void> {
  await db.transaction('rw', writeTables(), async () => {
    const existing = await db.items.get(itemId);
    if (!existing || existing.deletedAt !== null) return;
    await queueItemUpdate(existing, { favorite });
  });
}

function changedFields(
  existing: ListItem,
  fields: { name: string; crossedOff: boolean },
): ItemChanges {
  return {
    ...(fields.name !== existing.name && { name: fields.name }),
    ...(fields.crossedOff !== (existing.crossedOffAt !== null) && {
      crossedOff: fields.crossedOff,
    }),
  };
}

/**
 * Creates (no `itemId`), renames, crosses off, or restores an item; returns its id.
 * An item the server already knows is queued as a changed-field patch; a new one as a full create.
 */
export async function saveItem(
  listId: string,
  fields: { name: string; crossedOff: boolean },
  itemId: string = uuidv7(),
): Promise<string> {
  const changedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    const existing = await db.items.get(itemId);
    if (
      existing &&
      existing.deletedAt === null &&
      !(await hasQueuedCreate(itemId))
    ) {
      await queueItemUpdate(existing, changedFields(existing, fields));
      return;
    }
    const row: ListItem = {
      id: itemId,
      listId,
      name: fields.name,
      crossedOffAt: fields.crossedOff
        ? (existing?.crossedOffAt ?? changedAt)
        : null,
      // A still-unsent create keeps its favourite; a deleted item that is added again starts as not favourite.
      favorite: existing?.deletedAt === null ? existing.favorite : false,
      version: existing?.version ?? 0,
      itemRevision: existing?.itemRevision ?? 1,
      updatedAt: changedAt,
      deletedAt: null,
    };
    await db.items.put(row);
    await enqueue({
      id: uuidv7(),
      kind: 'putItem',
      listId,
      itemId,
      body: { name: fields.name, crossedOff: fields.crossedOff, changedAt },
    });
  });
  return itemId;
}

export async function removeItem(
  listId: string,
  itemId: string,
): Promise<void> {
  const changedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    await db.items.update(itemId, {
      deletedAt: changedAt,
      updatedAt: changedAt,
    });
    await enqueue({
      id: uuidv7(),
      kind: 'deleteItem',
      listId,
      itemId,
      changedAt,
    });
  });
}

/** The server accepts at most this many ids in one delete-batch request. */
export const CLEAR_BATCH_SIZE = 500;

/**
 * Deletes every crossed-off item of the list, favourites included, and queues the deletion as batches of at
 * most `CLEAR_BATCH_SIZE` ids (one delete-batch request each, sent in order). All batches of one clear share
 * the same `changedAt`, which is how the sync engine finds the unsent ones when a batch is rejected.
 * Does nothing, and queues no request, when there are none.
 */
export async function clearCrossedOff(listId: string): Promise<void> {
  const changedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    const itemIds = (await db.items.where('listId').equals(listId).toArray())
      .filter((item) => item.crossedOffAt !== null && item.deletedAt === null)
      .map((item) => item.id);
    if (itemIds.length === 0) return;
    await db.items.where('id').anyOf(itemIds).modify({
      deletedAt: changedAt,
      updatedAt: changedAt,
    });
    for (let start = 0; start < itemIds.length; start += CLEAR_BATCH_SIZE) {
      await enqueue({
        id: uuidv7(),
        kind: 'deleteItems',
        listId,
        body: {
          itemIds: itemIds.slice(start, start + CLEAR_BATCH_SIZE),
          changedAt,
        },
      });
    }
  });
}
