import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearAllStores, db, getMeta, setMeta } from './db';
import {
  backoffDelayMs,
  cancelClearBatches,
  classifyStatus,
  enqueue,
  hasQueuedCreate,
  hasQueuedListCreate,
  listFieldsOf,
  nextSendable,
  pendingCount,
  pendingListFields,
  pendingTargets,
  peekOldest,
  rebaseNextUnsentEdit,
  rebaseNextUnsentListEdit,
  remapPendingIds,
} from './outbox';
import {
  listFieldKey,
  type ListReviewRecord,
  type UpdateItemMutation,
  type UpdateListMutation,
} from './outbox.types';

beforeEach(clearAllStores);

describe('backoffDelayMs', () => {
  it.each([
    [0, 1000],
    [1, 2000],
    [2, 4000],
    [5, 32_000],
    [6, 60_000],
    [20, 60_000],
  ])('attempt %i waits %i ms', (attempt, expected) => {
    expect(backoffDelayMs(attempt)).toBe(expected);
  });
});

describe('classifyStatus', () => {
  it.each([
    [500, 'retry'],
    [503, 'retry'],
    [408, 'retry'],
    [429, 'retry'],
    [401, 'auth'],
    [400, 'drop'],
    [403, 'drop'],
    [404, 'drop'],
    [409, 'drop'],
    [302, 'retry'],
  ])('status %i is %s', (status, action) => {
    expect(classifyStatus(status)).toBe(action);
  });
});

describe('outbox queue', () => {
  it('returns entries oldest first', async () => {
    await enqueue({
      id: 'a',
      kind: 'deleteList',
      listId: 'l1',
      changedAt: 't',
    });
    await enqueue({
      id: 'b',
      kind: 'deleteList',
      listId: 'l2',
      changedAt: 't',
    });
    expect((await peekOldest())?.mutation.id).toBe('a');
  });

  it('collects the ids of every queued target', async () => {
    const changedAt = '2026-01-01T00:00:00.000Z';
    await enqueue({
      id: '1',
      kind: 'putList',
      listId: 'l',
      body: { name: 'x', changedAt },
    });
    await enqueue({
      id: '2',
      kind: 'deleteItem',
      listId: 'l',
      itemId: 'i',
      changedAt,
    });
    await enqueue({
      id: '3',
      kind: 'deleteItems',
      listId: 'l',
      body: { itemIds: ['j', 'k'], changedAt },
    });
    expect(await pendingTargets()).toEqual(new Set(['l', 'i', 'j', 'k']));
  });

  it('remaps a merged id in every kind of queued change and leaves others alone', async () => {
    const changedAt = '2026-01-01T00:00:00.000Z';
    await enqueue({
      id: '1',
      kind: 'putItem',
      listId: 'L',
      itemId: 'old',
      body: { name: 'x', crossedOff: true, changedAt },
    });
    await enqueue({
      id: '2',
      kind: 'deleteItems',
      listId: 'L',
      body: { itemIds: ['old', 'other'], changedAt },
    });
    await enqueue({
      id: '3',
      kind: 'putList',
      listId: 'old',
      body: { name: 'y', changedAt },
    });
    await enqueue({
      id: '4',
      kind: 'deleteItem',
      listId: 'L',
      itemId: 'other',
      changedAt,
    });

    await remapPendingIds('old', 'new');

    const all = (await db.outbox.toArray()).map((e) => e.mutation);
    expect(all[0]).toMatchObject({ itemId: 'new', listId: 'L' });
    expect(all[1]).toMatchObject({ body: { itemIds: ['new', 'other'] } });
    expect(all[2]).toMatchObject({ listId: 'new' });
    expect(all[3]).toMatchObject({ itemId: 'other' });
  });

  it('keeps the blocked mark and remaps updateItem when an id is merged', async () => {
    await db.outbox.add({
      mutation: edit('1', 'old', { crossedOff: true }),
      blocked: { reason: 'rejected', status: 404 },
    });

    await remapPendingIds('old', 'new');

    expect(await db.outbox.toArray()).toMatchObject([
      {
        mutation: { itemId: 'new' },
        blocked: { reason: 'rejected', status: 404 },
      },
    ]);
  });
});

const edit = (
  id: string,
  itemId: string,
  changes: UpdateItemMutation['changes'],
  baseItemRevision = 14,
): UpdateItemMutation => ({
  id,
  kind: 'updateItem',
  listId: 'l',
  itemId,
  baseItemRevision,
  changes,
});
const block = (seq: number) =>
  db.outbox.update(seq, {
    blocked: { reason: 'BASE_VERSION_EXPIRED', status: 409 },
  });

describe('blocked edits', () => {
  it('skips every queued change of a blocked item but still offers other items', async () => {
    const changedAt = '2026-01-01T00:00:00.000Z';
    await enqueue(edit('1', 'a', { crossedOff: true }));
    await enqueue(edit('2', 'a', { name: 'x' }));
    await enqueue({
      id: '3',
      kind: 'deleteItems',
      listId: 'l',
      body: { itemIds: ['a', 'z'], changedAt },
    });
    await enqueue(edit('4', 'b', { crossedOff: true }));
    await block((await peekOldest())!.seq);

    expect((await nextSendable())?.mutation.id).toBe('4');
  });

  it('offers nothing when every queued change is stopped', async () => {
    await enqueue(edit('1', 'a', { crossedOff: true }));
    await enqueue(edit('2', 'a', { name: 'x' }));
    await block((await peekOldest())!.seq);

    expect(await nextSendable()).toBeUndefined();
  });

  it('does not count stopped changes as waiting or protect their rows from a pull', async () => {
    await enqueue(edit('1', 'a', { crossedOff: true }));
    await enqueue(edit('2', 'a', { name: 'x' }));
    await enqueue(edit('3', 'b', { crossedOff: true }));
    await block((await peekOldest())!.seq);

    expect(await pendingCount()).toBe(1);
    expect(await pendingTargets()).toEqual(new Set(['b']));
  });
});

describe('rebaseNextUnsentEdit', () => {
  it('sets the base of only the next unsent edit of that item', async () => {
    await enqueue(edit('1', 'a', { crossedOff: true }, 14));
    await enqueue(edit('2', 'b', { crossedOff: true }, 14));
    await enqueue(edit('3', 'a', { name: 'x' }, 14));
    await enqueue(edit('4', 'a', { name: 'y' }, 14));
    await db.outbox.delete((await peekOldest())!.seq);

    await rebaseNextUnsentEdit('a', 15);

    expect(
      (await db.outbox.toArray()).map(
        ({ mutation }) => (mutation as UpdateItemMutation).baseItemRevision,
      ),
    ).toEqual([14, 15, 14]);
  });

  it('never changes the mutation id or patch', async () => {
    await enqueue(edit('1', 'a', { name: 'x' }, 14));

    await rebaseNextUnsentEdit('a', 15);

    expect((await peekOldest())?.mutation).toEqual(
      edit('1', 'a', { name: 'x' }, 15),
    );
  });
});

describe('hasQueuedCreate', () => {
  it('is true only while a create of that item is queued', async () => {
    await enqueue({
      id: '1',
      kind: 'putItem',
      listId: 'l',
      itemId: 'a',
      body: { name: 'x', crossedOff: false, changedAt: 't' },
    });
    await enqueue(edit('2', 'b', { name: 'y' }));

    expect(await hasQueuedCreate('a')).toBe(true);
    expect(await hasQueuedCreate('b')).toBe(false);
  });
});

const listEdit = (
  id: string,
  listId: string,
  changes: UpdateListMutation['changes'],
  baseListRevision = 3,
): UpdateListMutation => ({
  id,
  kind: 'updateList',
  listId,
  baseListRevision,
  changes,
});
const review = (
  listId: string,
  field: ListReviewRecord['field'],
  kind: ListReviewRecord['kind'] = 'blocked',
) =>
  db.listConflicts.put({
    key: listFieldKey(listId, field),
    listId,
    field,
    kind,
    attemptedValue: 'x',
    recordedAt: '2026-01-01T00:00:00.000Z',
  });
const baseOf = async () =>
  (await db.outbox.toArray()).map(
    ({ mutation }) => (mutation as UpdateListMutation).baseListRevision,
  );

describe('listFieldsOf', () => {
  it('lists the fields a list edit changes', () => {
    expect(listFieldsOf(listEdit('1', 'l', { color: null }))).toEqual([
      'color',
    ]);
    expect(
      listFieldsOf(listEdit('1', 'l', { color: 'red', name: 'x' })),
    ).toEqual(['name', 'color']);
  });

  it('has no fields for any other kind of change', () => {
    expect(listFieldsOf(edit('1', 'a', { name: 'x' }))).toEqual([]);
  });
});

describe('blocked list fields', () => {
  it('skips edits of a blocked field but still offers another field of the same list', async () => {
    await enqueue(listEdit('1', 'l', { color: 'red' }));
    await enqueue(listEdit('2', 'l', { color: 'blue' }));
    await enqueue(listEdit('3', 'l', { favorite: true }));
    await review('l', 'color');

    expect((await nextSendable())?.mutation.id).toBe('3');
  });

  it('does not let a blocked field of one list stop another list', async () => {
    await enqueue(listEdit('1', 'l', { name: 'x' }));
    await enqueue(listEdit('2', 'm', { name: 'y' }));
    await review('l', 'name');

    expect((await nextSendable())?.mutation.id).toBe('2');
  });

  it('does not let a blocked list field stop an item edit', async () => {
    await enqueue(listEdit('1', 'l', { name: 'x' }));
    await enqueue(edit('2', 'a', { name: 'z' }));
    await review('l', 'name');

    expect((await nextSendable())?.mutation.id).toBe('2');
  });

  it('keeps sending a field whose review entry is only a conflict', async () => {
    await enqueue(listEdit('1', 'l', { color: 'red' }));
    await review('l', 'color', 'conflict');

    expect((await nextSendable())?.mutation.id).toBe('1');
    expect(await pendingCount()).toBe(1);
  });

  it('offers the edit again once the review entry is gone', async () => {
    await enqueue(listEdit('1', 'l', { color: 'red' }));
    await review('l', 'color');
    expect(await nextSendable()).toBeUndefined();

    await db.listConflicts.clear();

    expect((await nextSendable())?.mutation.id).toBe('1');
  });

  it('does not count stopped list edits as waiting', async () => {
    await enqueue(listEdit('1', 'l', { color: 'red' }));
    await enqueue(listEdit('2', 'l', { favorite: true }));
    await review('l', 'color');

    expect(await pendingCount()).toBe(1);
  });
});

describe('pendingListFields', () => {
  it('groups the fields of sendable list edits per list', async () => {
    await enqueue(listEdit('1', 'l', { color: 'red' }));
    await enqueue(listEdit('2', 'l', { name: 'x' }));
    await enqueue(listEdit('3', 'm', { favorite: true }));
    await enqueue(edit('4', 'a', { name: 'y' }));

    expect(await pendingListFields()).toEqual(
      new Map([
        ['l', new Set(['color', 'name'])],
        ['m', new Set(['favorite'])],
      ]),
    );
  });

  it('leaves out a field that waits for review but keeps the other fields', async () => {
    await enqueue(listEdit('1', 'l', { color: 'red' }));
    await enqueue(listEdit('2', 'l', { favorite: true }));
    await review('l', 'color');

    expect(await pendingListFields()).toEqual(
      new Map([['l', new Set(['favorite'])]]),
    );
  });

  it('does not list an update as a pending target of the whole list', async () => {
    await enqueue(listEdit('1', 'l', { color: 'red' }));
    await enqueue({
      id: '2',
      kind: 'putList',
      listId: 'm',
      body: { name: 'x', changedAt: 't' },
    });

    expect(await pendingTargets()).toEqual(new Set(['m']));
  });
});

describe('rebaseNextUnsentListEdit', () => {
  it('sets the base of only the next edit of that list field', async () => {
    await enqueue(listEdit('1', 'l', { color: 'red' }, 3));
    await enqueue(listEdit('2', 'l', { name: 'x' }, 3));
    await enqueue(listEdit('3', 'm', { color: 'red' }, 3));
    await enqueue(listEdit('4', 'l', { color: 'blue' }, 3));
    await enqueue(listEdit('5', 'l', { color: 'green' }, 3));
    await db.outbox.delete((await peekOldest())!.seq);

    await rebaseNextUnsentListEdit('l', 'color', 8);

    expect(await baseOf()).toEqual([3, 3, 8, 3]);
  });

  it('never changes the mutation id or patch', async () => {
    await enqueue(listEdit('1', 'l', { name: 'x' }, 3));

    await rebaseNextUnsentListEdit('l', 'name', 8);

    expect((await peekOldest())?.mutation).toEqual(
      listEdit('1', 'l', { name: 'x' }, 8),
    );
  });

  it('does nothing when no edit of the field is queued', async () => {
    await enqueue(listEdit('1', 'l', { name: 'x' }, 3));

    await rebaseNextUnsentListEdit('l', 'favorite', 8);

    expect(await baseOf()).toEqual([3]);
  });
});

describe('hasQueuedListCreate', () => {
  it('is true only while a create of that list is queued', async () => {
    await enqueue({
      id: '1',
      kind: 'putList',
      listId: 'a',
      body: { name: 'x', changedAt: 't' },
    });
    await enqueue(listEdit('2', 'b', { name: 'y' }));

    expect(await hasQueuedListCreate('a')).toBe(true);
    expect(await hasQueuedListCreate('b')).toBe(false);
  });
});

describe('remapPendingIds for list edits', () => {
  it('replaces a merged list id in a queued list edit and keeps its base and patch', async () => {
    await enqueue(listEdit('1', 'old', { color: 'red' }, 5));

    await remapPendingIds('old', 'new');

    expect((await peekOldest())?.mutation).toEqual(
      listEdit('1', 'new', { color: 'red' }, 5),
    );
  });
});

describe('meta', () => {
  it('round-trips a value and returns undefined when absent', async () => {
    expect(await getMeta('cursor')).toBeUndefined();
    await setMeta('cursor', 7);
    expect(await getMeta('cursor')).toBe(7);
  });
});

describe('favourite intents in the queue', () => {
  const favourite: UpdateItemMutation = {
    id: 'm1',
    kind: 'updateItem',
    listId: 'l',
    itemId: 'local-id',
    baseItemRevision: 3,
    changes: { favorite: false },
    favoriteChangedAt: '2026-11-13T10:01:30.123Z',
  };

  it('keeps the explicit intent and its action time when the item id is remapped', async () => {
    await enqueue(favourite);
    await remapPendingIds('local-id', 'server-id');
    expect((await db.outbox.toArray()).map((e) => e.mutation)).toEqual([
      { ...favourite, itemId: 'server-id' },
    ]);
  });

  it('keeps the action time when the list id is remapped', async () => {
    await enqueue(favourite);
    await remapPendingIds('l', 'l2');
    expect((await db.outbox.toArray())[0]!.mutation).toEqual({
      ...favourite,
      listId: 'l2',
    });
  });

  it('keeps a blocked favourite change, with its intent, out of the sendable queue', async () => {
    await enqueue(favourite);
    const [entry] = await db.outbox.toArray();
    await db.outbox.update(entry!.seq, {
      blocked: { reason: 'BASE_VERSION_EXPIRED', status: 409 },
    });
    expect(await nextSendable()).toBeUndefined();
    expect(await pendingCount()).toBe(0);
    expect((await db.outbox.toArray())[0]!.mutation).toEqual(favourite);
  });
});

describe('cancelClearBatches', () => {
  const changedAt = '2026-01-01T00:00:00.000Z';
  const batch = (id: string, itemIds: string[], at = changedAt, list = 'l') =>
    enqueue({
      id,
      kind: 'deleteItems',
      listId: list,
      body: { itemIds, changedAt: at },
    });
  const row = (id: string, deletedAt: string | null) => ({
    id,
    listId: 'l',
    name: id,
    crossedOffAt: changedAt,
    favorite: true,
    version: 1,
    itemRevision: 1,
    updatedAt: changedAt,
    deletedAt,
  });

  it('removes the unsent batches of the same clear and shows their items again', async () => {
    await db.items.bulkPut([
      row('a', changedAt),
      row('b', changedAt),
      row('c', changedAt),
      row('other', '2026-02-02T00:00:00.000Z'),
    ]);
    await batch('second', ['b']);
    await batch('third', ['c']);
    await batch('later-clear', ['other'], '2026-02-02T00:00:00.000Z');
    await batch('other-list', ['a'], changedAt, 'l2');

    await cancelClearBatches({
      id: 'first',
      kind: 'deleteItems',
      listId: 'l',
      body: { itemIds: ['a'], changedAt },
    });

    expect((await db.outbox.toArray()).map((e) => e.mutation.id)).toEqual([
      'later-clear',
      'other-list',
    ]);
    expect((await db.items.get('a'))?.deletedAt).toBeNull();
    expect((await db.items.get('b'))?.deletedAt).toBeNull();
    expect((await db.items.get('c'))?.deletedAt).toBeNull();
    // A row deleted by another action stays deleted; a favourite keeps its flag.
    expect((await db.items.get('other'))?.deletedAt).not.toBeNull();
    expect((await db.items.get('a'))?.favorite).toBe(true);
  });
});
