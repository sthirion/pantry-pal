import { v7 as uuidv7 } from 'uuid';
import type {
  ItemChanges,
  ListChanges,
  ListColor,
  ListItem,
  ShoppingList,
} from '@pantry-pal/shared';
import { db } from './db';
import { withListDefaults } from './listsView';
import { enqueue, hasQueuedCreate, hasQueuedListCreate } from './outbox';

/**
 * Local-first writes: each function updates the local store and appends to the
 * outbox in ONE Dexie transaction, so the UI (reading from Dexie) updates at once
 * and a crash can never leave a change applied but not queued, or the reverse.
 * Callers should afterwards ask the sync engine to flush.
 */

const writeTables = () => [db.lists, db.items, db.outbox];

const now = () => new Date().toISOString();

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
  await db.lists.put({
    ...existing,
    ...(changes.name !== undefined && {
      name: changes.name,
      updatedAt: changedAt,
    }),
    ...(changes.favorite !== undefined && { favorite: changes.favorite }),
    ...(changes.color !== undefined && { color: changes.color }),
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
    const row: ShoppingList = {
      id,
      name,
      favorite: existing?.favorite ?? false,
      color: existing?.color ?? null,
      version: existing?.version ?? 0,
      listRevision: existing?.listRevision ?? 1,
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
      await db.lists.put({ ...existing, ...changes });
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
    [...writeTables(), db.meta, db.preservedNames, db.listConflicts],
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
    updatedAt: changedAt,
  });
  await enqueue({
    id: uuidv7(),
    kind: 'updateItem',
    listId: existing.listId,
    itemId: existing.id,
    baseItemRevision: existing.itemRevision ?? 1,
    changes,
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

/** Deletes the crossed-off items shown for the list; does nothing when there are none. */
export async function clearCrossedOff(listId: string): Promise<void> {
  const changedAt = now();
  await db.transaction('rw', writeTables(), async () => {
    const crossed = (await db.items.where('listId').equals(listId).toArray())
      .filter((item) => item.crossedOffAt !== null && item.deletedAt === null)
      .slice(0, 500);
    if (crossed.length === 0) return;
    const itemIds = crossed.map((item) => item.id);
    await db.items.where('id').anyOf(itemIds).modify({
      deletedAt: changedAt,
      updatedAt: changedAt,
    });
    await enqueue({
      id: uuidv7(),
      kind: 'deleteItems',
      listId,
      body: { itemIds, changedAt },
    });
  });
}
