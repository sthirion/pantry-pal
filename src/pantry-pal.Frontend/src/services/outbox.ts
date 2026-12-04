import type { ListField, ListMoveField } from '@pantry-pal/shared';
import { db, type OutboxEntry } from './db';
import { listFieldKey, type QueuedMutation } from './outbox.types';

type DeleteItemsMutation = Extract<QueuedMutation, { kind: 'deleteItems' }>;

export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_MAX_MS = 60_000;

/** Delay before retry number `attempt` (0-based): 1 s, 2 s, 4 s, ... capped at 60 s. */
export function backoffDelayMs(attempt: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempt), BACKOFF_MAX_MS);
}

export type FailureAction = 'retry' | 'auth' | 'drop';

/** Sync Rules 6: what to do with the outbox entry after a failed request. */
export function classifyStatus(status: number): FailureAction {
  if (status === 401) return 'auth';
  if (status >= 500 || status === 408 || status === 429) return 'retry';
  if (status >= 400 && status < 500) return 'drop';
  return 'retry';
}

/** Appends a mutation. Call inside the same Dexie transaction as the local write. */
export async function enqueue(mutation: QueuedMutation): Promise<void> {
  await db.outbox.add({ mutation } as OutboxEntry);
}

/** The oldest queued change, or `undefined` when the queue is empty. */
export async function peekOldest(): Promise<OutboxEntry | undefined> {
  return db.outbox.orderBy('seq').first();
}

/** Ids of the items a queued change touches. */
function itemIdsOf(mutation: QueuedMutation): readonly string[] {
  switch (mutation.kind) {
    case 'putList':
    case 'deleteList':
    case 'updateList':
    case 'moveList':
    case 'putBarcode':
      return [];
    case 'putItem':
    case 'deleteItem':
    case 'updateItem':
    case 'moveItem':
      return [mutation.itemId];
    case 'deleteItems':
      return mutation.body.itemIds;
    case 'transferItem':
      return [mutation.itemId, mutation.localEffect.destinationAfter.id];
  }
}

const LIST_FIELDS: readonly ListField[] = ['name', 'favorite', 'color'];

/** The fields a queued list edit changes. */
export function listFieldsOf(mutation: QueuedMutation): readonly ListField[] {
  if (mutation.kind !== 'updateList') return [];
  return LIST_FIELDS.filter((field) => mutation.changes[field] !== undefined);
}

interface Stops {
  items: ReadonlySet<string>;
  /** `listFieldKey`s of the list fields whose queue is stopped on an edit awaiting review. */
  listFields: ReadonlySet<string>;
}

/** What the queue is stopped on: blocked item edits, and list fields with a blocked review entry. */
async function stopsOf(entries: readonly OutboxEntry[]): Promise<Stops> {
  const items = new Set<string>();
  for (const { mutation, blocked } of entries) {
    if (blocked) itemIdsOf(mutation).forEach((id) => items.add(id));
  }
  const blockedRecords = await db.listConflicts
    .filter((record) => record.kind === 'blocked')
    .toArray();
  return {
    items,
    listFields: new Set(blockedRecords.map((record) => record.key)),
  };
}

function isStopped(entry: OutboxEntry, stops: Stops): boolean {
  const { mutation } = entry;
  if (mutation.kind === 'updateList') {
    return listFieldsOf(mutation).some((field) =>
      stops.listFields.has(listFieldKey(mutation.listId, field)),
    );
  }
  return itemIdsOf(mutation).some((id) => stops.items.has(id));
}

/** The oldest queued change that is not stopped behind a blocked edit of the same item or list field. */
export async function nextSendable(): Promise<OutboxEntry | undefined> {
  const entries = await db.outbox.orderBy('seq').toArray();
  const stops = await stopsOf(entries);
  return entries.find((entry) => !isStopped(entry, stops));
}

export async function removeEntry(seq: number): Promise<void> {
  await db.outbox.delete(seq);
}

/** Number of queued changes still waiting to be sent; stopped edits need review instead. */
export async function pendingCount(): Promise<number> {
  const entries = await db.outbox.toArray();
  const stops = await stopsOf(entries);
  return entries.filter((entry) => !isStopped(entry, stops)).length;
}

/** Ids of the lists and items that still have sendable queued changes; list edits are tracked per field. */
export async function pendingTargets(): Promise<Set<string>> {
  const entries = await db.outbox.toArray();
  const stops = await stopsOf(entries);
  const ids = new Set<string>();
  for (const entry of entries) {
    if (isStopped(entry, stops)) continue;
    const { mutation } = entry;
    if (mutation.kind === 'putList' || mutation.kind === 'deleteList') {
      ids.add(mutation.listId);
    } else {
      itemIdsOf(mutation).forEach((id) => ids.add(id));
    }
  }
  return ids;
}

/** Per list, the fields (and `position` for a queued move) that still have a sendable queued edit; a pulled row must not overwrite them. */
export async function pendingListFields(): Promise<
  Map<string, Set<ListMoveField>>
> {
  const entries = await db.outbox.toArray();
  const stops = await stopsOf(entries);
  const pending = new Map<string, Set<ListMoveField>>();
  for (const entry of entries) {
    const { mutation } = entry;
    if (
      (mutation.kind !== 'updateList' && mutation.kind !== 'moveList') ||
      isStopped(entry, stops)
    ) {
      continue;
    }
    const fields = pending.get(mutation.listId) ?? new Set<ListMoveField>();
    if (mutation.kind === 'moveList') fields.add('position');
    else listFieldsOf(mutation).forEach((field) => fields.add(field));
    pending.set(mutation.listId, fields);
  }
  return pending;
}

/** True while a create of the item is still queued, so the server does not know it yet. */
export async function hasQueuedCreate(itemId: string): Promise<boolean> {
  return (
    (await db.outbox
      .filter(
        ({ mutation }) =>
          mutation.kind === 'putItem' && mutation.itemId === itemId,
      )
      .count()) > 0
  );
}

/**
 * Sets the base of the item's next unsent edit or move, or of the next transfer that names it as source or
 * destination match, to the revision its predecessor ended on.
 * Call inside a transaction on the outbox.
 */
export async function rebaseNextUnsentEdit(
  itemId: string,
  baseItemRevision: number,
): Promise<void> {
  const next = (await db.outbox.orderBy('seq').toArray()).find(
    ({ mutation, blocked }) =>
      !blocked &&
      (((mutation.kind === 'updateItem' || mutation.kind === 'moveItem') &&
        mutation.itemId === itemId) ||
        (mutation.kind === 'transferItem' &&
          (mutation.itemId === itemId ||
            mutation.body.destinationMatch?.itemId === itemId))),
  );
  if (!next) return;
  const { mutation } = next;
  if (mutation.kind === 'updateItem' || mutation.kind === 'moveItem') {
    await db.outbox.update(next.seq, {
      mutation: { ...mutation, baseItemRevision },
    });
  } else if (mutation.kind === 'transferItem') {
    const { body } = mutation;
    await db.outbox.update(next.seq, {
      mutation: {
        ...mutation,
        body:
          mutation.itemId === itemId
            ? { ...body, sourceItemRevision: baseItemRevision }
            : {
                ...body,
                destinationMatch: body.destinationMatch && {
                  ...body.destinationMatch,
                  itemRevision: baseItemRevision,
                },
              },
      },
    });
  }
}

/** True while a create of the list is still queued, so the server does not know it yet. */
export async function hasQueuedListCreate(listId: string): Promise<boolean> {
  return (
    (await db.outbox
      .filter(
        ({ mutation }) =>
          mutation.kind === 'putList' && mutation.listId === listId,
      )
      .count()) > 0
  );
}

/**
 * Sets the base of the list field's next unsent edit to the revision its predecessor ended on.
 * Other fields keep their base: a change to them after it is exactly what the server must compare against.
 * Call inside a transaction on the outbox.
 */
export async function rebaseNextUnsentListEdit(
  listId: string,
  field: ListField,
  baseListRevision: number,
): Promise<void> {
  const next = (await db.outbox.orderBy('seq').toArray()).find(
    ({ mutation }) =>
      mutation.kind === 'updateList' &&
      mutation.listId === listId &&
      mutation.changes[field] !== undefined,
  );
  if (next && next.mutation.kind === 'updateList') {
    await db.outbox.update(next.seq, {
      mutation: { ...next.mutation, baseListRevision },
    });
  }
}

/**
 * Sets the base of the list's next unsent move to the revision its predecessor ended on, so a favourite
 * change this device made before the move is not mistaken for one made after it.
 * Call inside a transaction on the outbox.
 */
export async function rebaseNextUnsentListMove(
  listId: string,
  baseListRevision: number,
): Promise<void> {
  const next = (await db.outbox.orderBy('seq').toArray()).find(
    ({ mutation }) =>
      mutation.kind === 'moveList' && mutation.listId === listId,
  );
  if (next && next.mutation.kind === 'moveList') {
    await db.outbox.update(next.seq, {
      mutation: { ...next.mutation, baseListRevision },
    });
  }
}

/**
 * Called when a clear batch was rejected: removes the batches of the same clear (same list and `changedAt`)
 * that are still queued, and shows the items of the rejected batch and of the removed ones again, so none
 * is left hidden. Batches the server already confirmed stay deleted.
 */
export async function cancelClearBatches(
  rejected: DeleteItemsMutation,
): Promise<void> {
  await db.transaction('rw', [db.outbox, db.items], async () => {
    const siblings = (await db.outbox.toArray()).filter(
      (entry): entry is OutboxEntry & { mutation: DeleteItemsMutation } =>
        entry.mutation.kind === 'deleteItems' &&
        entry.mutation.listId === rejected.listId &&
        entry.mutation.body.changedAt === rejected.body.changedAt,
    );
    await db.outbox.bulkDelete(siblings.map(({ seq }) => seq));
    const itemIds = [
      ...rejected.body.itemIds,
      ...siblings.flatMap(({ mutation }) => mutation.body.itemIds),
    ];
    await db.items
      .where('id')
      .anyOf(itemIds)
      .filter((item) => item.deletedAt === rejected.body.changedAt)
      .modify({ deletedAt: null });
  });
}

function remapMutation(
  mutation: QueuedMutation,
  oldId: string,
  newId: string,
): QueuedMutation {
  const swap = (id: string) => (id === oldId ? newId : id);
  switch (mutation.kind) {
    case 'putList':
    case 'deleteList':
    case 'updateList':
    case 'moveList':
      return { ...mutation, listId: swap(mutation.listId) };
    case 'putBarcode':
      return mutation;
    case 'putItem':
    case 'deleteItem':
    case 'updateItem':
    case 'moveItem':
      return {
        ...mutation,
        listId: swap(mutation.listId),
        itemId: swap(mutation.itemId),
      };
    case 'deleteItems':
      return {
        ...mutation,
        listId: swap(mutation.listId),
        body: { ...mutation.body, itemIds: mutation.body.itemIds.map(swap) },
      };
    case 'transferItem': {
      const { destinationMatch } = mutation.body;
      return {
        ...mutation,
        listId: swap(mutation.listId),
        itemId: swap(mutation.itemId),
        body: {
          ...mutation.body,
          destinationListId: swap(mutation.body.destinationListId),
          destinationMatch: destinationMatch && {
            ...destinationMatch,
            itemId: swap(destinationMatch.itemId),
          },
        },
      };
    }
  }
}

/** Replaces a merged-away id in every queued change. */
export async function remapPendingIds(
  oldId: string,
  newId: string,
): Promise<void> {
  await db.transaction('rw', db.outbox, async () => {
    const entries = await db.outbox.toArray();
    for (const entry of entries) {
      const next = remapMutation(entry.mutation, oldId, newId);
      if (JSON.stringify(next) !== JSON.stringify(entry.mutation)) {
        await db.outbox.put({ ...entry, mutation: next });
      }
    }
  });
}

/** Barcodes with a queued pairing, whose local row a pulled pairing must not overwrite or remove. */
export async function pendingBarcodes(): Promise<Set<string>> {
  const barcodes = new Set<string>();
  for (const { mutation } of await db.outbox.toArray()) {
    if (mutation.kind === 'putBarcode') barcodes.add(mutation.barcode);
  }
  return barcodes;
}
