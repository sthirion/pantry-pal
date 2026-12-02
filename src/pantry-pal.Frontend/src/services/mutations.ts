import { v7 as uuidv7 } from 'uuid';
import type {
  ItemChanges,
  ListChanges,
  ListColor,
  ListItem,
  ShoppingList,
} from '@pantry-pal/shared';
import { db } from './db';
import { compareWithinGroup, withListDefaults } from './listsView';
import { splitItems } from './itemsView';
import { keyAtEnd, keyAtTop, type Ordered } from './ordering';
import { enqueue, hasQueuedCreate, hasQueuedListCreate } from './outbox';
import { moveReviewKey } from './outbox.types';
import { transferReviewLocks } from './transfers';

/**
 * Local-first writes: each function updates the local store and appends to the
 * outbox in ONE Dexie transaction, so the UI (reading from Dexie) updates at once
 * and a crash can never leave a change applied but not queued, or the reverse.
 * Callers should afterwards ask the sync engine to flush.
 */

const writeTables = () => [db.lists, db.items, db.outbox];

const now = () => new Date().toISOString();

/** The live lists of one favourite group in display order, leaving out `excludeId`. */
async function listGroup(
  favorite: boolean,
  excludeId: string,
): Promise<Ordered[]> {
  return (await db.lists.toArray())
    .filter((list) => list.deletedAt === null && list.id !== excludeId)
    .map((list) => withListDefaults(list))
    .filter((list) => list.favorite === favorite)
    .sort(compareWithinGroup);
}

/** The active items of one favourite group of a list in display order, leaving out `excludeId`. */
async function itemGroup(
  listId: string,
  favorite: boolean,
  excludeId: string,
): Promise<Ordered[]> {
  const items = await db.items.where('listId').equals(listId).toArray();
  return splitItems(items).active.filter(
    (item) => item.id !== excludeId && item.favorite === favorite,
  );
}

/**
 * Applies changed fields to a server-known list locally and queues one mutation per field, each based on the
 * row's `listRevision`, so a rejected field never holds back another. Call inside a transaction on lists and outbox.
 */
export async function queueListUpdate(
  existing: ShoppingList,
  changes: ListChanges,
): Promise<void> {
  const changedAt = now();
  const mutations: ListChanges[] = [
    ...(changes.name !== undefined ? [{ name: changes.name }] : []),
    ...(changes.favorite !== undefined ? [{ favorite: changes.favorite }] : []),
    ...(changes.color !== undefined ? [{ color: changes.color }] : []),
  ];
  if (mutations.length === 0) return;
  const favoriteChanged =
    changes.favorite !== undefined && changes.favorite !== existing.favorite;
  await db.lists.put({
    ...existing,
    ...(changes.name !== undefined && {
      name: changes.name,
      updatedAt: changedAt,
    }),
    ...(changes.favorite !== undefined && { favorite: changes.favorite }),
    ...(changes.color !== undefined && { color: changes.color }),
    // A list that changes group lands at the end of its new group, as the server places it.
    ...(favoriteChanged && {
      position: keyAtEnd(
        await listGroup(changes.favorite === true, existing.id),
      ),
    }),
  });
  for (const single of mutations) {
    await enqueue({
      id: uuidv7(),
      kind: 'updateList',
      listId: existing.id,
      baseListRevision: existing.listRevision,
      changes: single,
    });
  }
}

/**
 * Creates (no `id`) or renames a list; returns its id. A list the server already knows is renamed with a
 * changed-field mutation; a new one, or a deleted one, with the full upsert.
 */
export async function saveList(
  name: string,
  id: string = uuidv7(),
): Promise<string> {
  const changedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    const stored = await db.lists.get(id);
    const existing = stored && withListDefaults(stored);
    if (
      existing &&
      existing.deletedAt === null &&
      !(await hasQueuedListCreate(id))
    ) {
      if (name !== existing.name) await queueListUpdate(existing, { name });
      return;
    }
    const favorite = existing?.favorite ?? false;
    const row: ShoppingList = {
      id,
      name,
      favorite,
      color: existing?.color ?? null,
      version: existing?.version ?? 0,
      listRevision: existing?.listRevision ?? 1,
      // A new or re-added list goes to the end of its group; an unsent create keeps its place.
      position:
        existing?.deletedAt === null
          ? (existing.position ?? null)
          : keyAtEnd(await listGroup(favorite, id)),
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

/**
 * Sets the favourite flag and/or colour of a live list. A list the server does not know yet folds them into
 * a queued create; otherwise each changed field is queued on its own. Values already held queue nothing.
 */
export async function saveListFields(
  listId: string,
  fields: { favorite?: boolean; color?: ListColor | null },
): Promise<void> {
  const changedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    const stored = await db.lists.get(listId);
    const existing = stored && withListDefaults(stored);
    if (!existing || existing.deletedAt !== null) {
      throw new Error('The list is no longer available.');
    }
    const changes: ListChanges = {
      ...(fields.favorite !== undefined &&
        fields.favorite !== existing.favorite && { favorite: fields.favorite }),
      ...(fields.color !== undefined &&
        fields.color !== existing.color && { color: fields.color }),
    };
    if (Object.keys(changes).length === 0) return;
    if (await hasQueuedListCreate(listId)) {
      await db.lists.put({
        ...existing,
        ...changes,
        ...(changes.favorite !== undefined && {
          position: keyAtEnd(await listGroup(changes.favorite, listId)),
        }),
      });
      await enqueue({
        id: uuidv7(),
        kind: 'putList',
        listId,
        body: { name: existing.name, changedAt, ...changes },
      });
      return;
    }
    await queueListUpdate(existing, changes);
  });
}

/** Captures live item names and soft-deletes the list in the same transaction. */
export async function removeList(listId: string): Promise<void> {
  const changedAt = now();
  await db.transaction(
    'rw',
    [
      ...writeTables(),
      db.meta,
      db.preservedNames,
      db.listConflicts,
      db.moveReviews,
    ],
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
      await db.moveReviews.where('listId').equals(listId).delete();
      await db.moveReviews.delete(moveReviewKey('list', listId));
      // A transfer into or out of a list that is being deleted has nothing left to apply to; nothing local changed for it.
      await db.outbox.bulkDelete(
        (await db.outbox.toArray())
          .filter(
            ({ mutation }) =>
              mutation.kind === 'transferItem' &&
              (mutation.listId === listId ||
                mutation.body.destinationListId === listId),
          )
          .map(({ seq }) => seq),
      );
      await db.lists.update(listId, {
        deletedAt: changedAt,
        updatedAt: changedAt,
      });
      await db.listConflicts.where('listId').equals(listId).delete();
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
  // A restored item goes to the top of its group; an active one regrouped by a favourite change, to the end.
  const restored =
    changes.crossedOff === false && existing.crossedOffAt !== null;
  const regrouped =
    changes.favorite !== undefined && changes.favorite !== existing.favorite;
  const crossedOff = changes.crossedOff ?? existing.crossedOffAt !== null;
  const group =
    !crossedOff && (restored || regrouped)
      ? await itemGroup(
          existing.listId,
          changes.favorite ?? existing.favorite,
          existing.id,
        )
      : null;
  await db.items.put({
    ...existing,
    ...(changes.name !== undefined && { name: changes.name }),
    ...(changes.crossedOff !== undefined && {
      crossedOffAt: changes.crossedOff
        ? (existing.crossedOffAt ?? changedAt)
        : null,
    }),
    ...(changes.favorite !== undefined && { favorite: changes.favorite }),
    ...(group && {
      position: restored ? keyAtTop(group) : keyAtEnd(group),
    }),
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
    const favorite = existing?.deletedAt === null ? existing.favorite : false;
    const row: ListItem = {
      id: itemId,
      listId,
      name: fields.name,
      crossedOffAt: fields.crossedOff
        ? (existing?.crossedOffAt ?? changedAt)
        : null,
      // A still-unsent create keeps its favourite; a deleted item that is added again starts as not favourite.
      favorite,
      version: existing?.version ?? 0,
      itemRevision: existing?.itemRevision ?? 1,
      // A new or re-added item goes to the end of its group; an unsent create keeps its place.
      position:
        existing?.deletedAt === null
          ? (existing.position ?? null)
          : keyAtEnd(await itemGroup(listId, favorite, itemId)),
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
  await db.transaction('rw', [...writeTables(), db.moveReviews], async () => {
    await db.items.update(itemId, {
      deletedAt: changedAt,
      updatedAt: changedAt,
    });
    await db.moveReviews.delete(moveReviewKey('item', itemId));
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
    const locked = transferReviewLocks(await db.outbox.toArray());
    const itemIds = (await db.items.where('listId').equals(listId).toArray())
      .filter(
        (item) =>
          item.crossedOffAt !== null &&
          item.deletedAt === null &&
          !locked.has(item.id),
      )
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

/**
 * Moves a live list to `position` within its favourite group: the row changes at once and one move based on
 * the row's `listRevision` is queued, stamped with the time of this call. Each move is queued on its own, in
 * order, so a move already being sent is never rewritten.
 */
export async function saveListPosition(
  listId: string,
  position: string,
): Promise<void> {
  const movedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    const stored = await db.lists.get(listId);
    const existing = stored && withListDefaults(stored);
    if (!existing || existing.deletedAt !== null) {
      throw new Error('The list is no longer available.');
    }
    await db.lists.put({ ...existing, position });
    await enqueue({
      id: uuidv7(),
      kind: 'moveList',
      listId,
      baseListRevision: existing.listRevision,
      position,
      movedAt,
    });
  });
}

/** Moves a live, active item to `position` within its favourite group; see `saveListPosition`. */
export async function saveItemPosition(
  itemId: string,
  position: string,
): Promise<void> {
  const movedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    const existing = await db.items.get(itemId);
    if (
      !existing ||
      existing.deletedAt !== null ||
      existing.crossedOffAt !== null
    ) {
      throw new Error('The item can no longer be moved.');
    }
    await db.items.put({ ...existing, position });
    await enqueue({
      id: uuidv7(),
      kind: 'moveItem',
      listId: existing.listId,
      itemId,
      baseItemRevision: existing.itemRevision ?? 1,
      position,
      movedAt,
    });
  });
}
