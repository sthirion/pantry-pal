import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListItem, ShoppingList } from '@pantry-pal/shared';
import { clearAllStores, db, PantryDb, setMeta } from './db';
import {
  clearCrossedOff,
  removeItem,
  removeList,
  saveFavorite,
  saveItem,
  saveList,
  saveListFields,
} from './mutations';

beforeEach(clearAllStores);

const queue = async () => (await db.outbox.toArray()).map((e) => e.mutation);

describe('mutations', () => {
  it('saveList writes the row and the outbox entry together', async () => {
    const id = await saveList('Rural King');
    expect(await db.lists.get(id)).toMatchObject({
      name: 'Rural King',
      deletedAt: null,
    });
    expect(await queue()).toMatchObject([
      { kind: 'putList', listId: id, body: { name: 'Rural King' } },
    ]);
  });

  it('saveList keeps the server version when renaming', async () => {
    await db.lists.put({
      id: 'l',
      name: 'A',
      version: 9,
      updatedAt: 't',
      deletedAt: null,
    });
    await saveList('B', 'l');
    expect((await db.lists.get('l'))?.version).toBe(9);
  });

  it('writes nothing to the store when the outbox write fails', async () => {
    const spy = vi
      .spyOn(db.outbox, 'add')
      .mockRejectedValueOnce(new Error('boom'));
    await expect(saveList('X', 'l')).rejects.toThrow('boom');
    spy.mockRestore();
    expect(await db.lists.get('l')).toBeUndefined();
  });

  it('leaves the item and the queue unchanged when an item write cannot be queued', async () => {
    const id = await saveItem('l', { name: 'milk', crossedOff: false });
    const row = await db.items.get(id);
    const queued = await queue();
    const spy = vi
      .spyOn(db.outbox, 'add')
      .mockRejectedValueOnce(new Error('boom'));

    await expect(removeItem('l', id)).rejects.toThrow('boom');
    spy.mockRestore();

    expect(await db.items.get(id)).toEqual(row);
    expect(await queue()).toEqual(queued);
  });

  it('removeList soft-deletes the list and its items only', async () => {
    await setMeta('householdId', 'h1');
    const list = await saveList('L');
    const item = await saveItem(list, { name: 'milk', crossedOff: false });
    const crossed = await saveItem(list, { name: 'bread', crossedOff: true });
    const removed = await saveItem(list, {
      name: 'removed',
      crossedOff: false,
    });
    await removeItem(list, removed);
    const otherItem = await saveItem('other', {
      name: 'eggs',
      crossedOff: false,
    });
    await removeList(list);
    expect((await db.lists.get(list))?.deletedAt).not.toBeNull();
    expect((await db.items.get(item))?.deletedAt).not.toBeNull();
    expect((await db.items.get(crossed))?.deletedAt).not.toBeNull();
    expect((await db.items.get(otherItem))?.deletedAt).toBeNull();
    expect(await db.preservedNames.toArray()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          householdId: 'h1',
          name: 'milk',
          state: 'pending',
        }),
        expect.objectContaining({
          householdId: 'h1',
          name: 'bread',
          state: 'pending',
        }),
      ]),
    );
    expect(await db.preservedNames.count()).toBe(2);
    expect((await queue()).at(-1)).toMatchObject({
      kind: 'deleteList',
      listId: list,
    });
  });

  it('does not delete a list if capturing its names fails', async () => {
    await setMeta('householdId', 'h1');
    const list = await saveList('L');
    const item = await saveItem(list, { name: 'milk', crossedOff: false });
    const before = await queue();
    const spy = vi
      .spyOn(db.preservedNames, 'bulkAdd')
      .mockRejectedValueOnce(new Error('storage failed'));
    await expect(removeList(list)).rejects.toThrow('storage failed');
    spy.mockRestore();
    expect((await db.lists.get(list))?.deletedAt).toBeNull();
    expect((await db.items.get(item))?.deletedAt).toBeNull();
    expect(await db.preservedNames.count()).toBe(0);
    expect(await queue()).toEqual(before);
  });

  it('deletes a list with no live items without a household session', async () => {
    const list = await saveList('L');
    const item = await saveItem(list, { name: 'milk', crossedOff: false });
    await removeItem(list, item);

    await removeList(list);

    expect((await db.lists.get(list))?.deletedAt).not.toBeNull();
    expect(await db.preservedNames.count()).toBe(0);
    expect((await queue()).at(-1)).toMatchObject({
      kind: 'deleteList',
      listId: list,
    });
  });

  it('keeps the list and queue unchanged when live names lack a household', async () => {
    const list = await saveList('L');
    const item = await saveItem(list, { name: 'milk', crossedOff: false });
    const before = await queue();

    await expect(removeList(list)).rejects.toThrow(
      'without a household session',
    );

    expect((await db.lists.get(list))?.deletedAt).toBeNull();
    expect((await db.items.get(item))?.deletedAt).toBeNull();
    expect(await db.preservedNames.count()).toBe(0);
    expect(await queue()).toEqual(before);
  });

  it('rejects a stale list deletion without capturing or queuing anything', async () => {
    await setMeta('householdId', 'h1');
    await expect(removeList('missing')).rejects.toThrow('no longer available');
    expect(await db.preservedNames.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('saveItem sets and clears crossedOffAt, keeping the first cross-off time', async () => {
    const id = await saveItem('l', { name: 'milk', crossedOff: true });
    const first = (await db.items.get(id))?.crossedOffAt;
    expect(first).toEqual(expect.any(String));
    await saveItem('l', { name: 'milk', crossedOff: true }, id);
    expect((await db.items.get(id))?.crossedOffAt).toBe(first);
    await saveItem('l', { name: 'milk', crossedOff: false }, id);
    expect((await db.items.get(id))?.crossedOffAt).toBeNull();
  });

  it('removeItem soft-deletes and queues a delete', async () => {
    const id = await saveItem('l', { name: 'milk', crossedOff: false });
    await removeItem('l', id);
    expect((await db.items.get(id))?.deletedAt).not.toBeNull();
    expect((await queue()).at(-1)).toMatchObject({
      kind: 'deleteItem',
      itemId: id,
    });
  });

  it('clearCrossedOff deletes only live crossed-off items of that list', async () => {
    const done = await saveItem('l', { name: 'a', crossedOff: true });
    const open = await saveItem('l', { name: 'b', crossedOff: false });
    const elsewhere = await saveItem('m', { name: 'c', crossedOff: true });
    await clearCrossedOff('l');
    expect((await db.items.get(done))?.deletedAt).not.toBeNull();
    expect((await db.items.get(open))?.deletedAt).toBeNull();
    expect((await db.items.get(elsewhere))?.deletedAt).toBeNull();
    expect((await queue()).at(-1)).toMatchObject({
      kind: 'deleteItems',
      listId: 'l',
      body: { itemIds: [done] },
    });
  });

  it('clearCrossedOff queues nothing when no item is crossed off', async () => {
    await saveItem('l', { name: 'a', crossedOff: false });
    const before = (await queue()).length;
    await clearCrossedOff('l');
    expect((await queue()).length).toBe(before);
  });
});

describe('item edits of a server-known item', () => {
  const known = (over: Partial<ListItem> = {}): ListItem => ({
    id: 'i1',
    listId: 'l',
    name: 'milk',
    crossedOffAt: null,
    favorite: false,
    version: 7,
    itemRevision: 14,
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...over,
  });

  it('queues only the changed field with the item id, base revision, and a UUID mutation id', async () => {
    await db.items.put(known());
    await saveItem('l', { name: 'milk', crossedOff: true }, 'i1');
    const [mutation] = await queue();
    expect(mutation).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      kind: 'updateItem',
      listId: 'l',
      itemId: 'i1',
      baseItemRevision: 14,
      changes: { crossedOff: true },
    });
  });

  it('queues only a changed name when renaming', async () => {
    await db.items.put(known({ crossedOffAt: '2026-01-01T00:00:00.000Z' }));
    await saveItem('l', { name: 'oat milk', crossedOff: true }, 'i1');
    expect(await queue()).toMatchObject([{ changes: { name: 'oat milk' } }]);
  });

  it('renames only that list entry and leaves the same name on another list and the saved names alone', async () => {
    await db.items.bulkPut([
      known({ id: 'i1', listId: 'l', name: 'Milk' }),
      known({ id: 'i2', listId: 'other', name: 'Milk' }),
    ]);
    const cached = {
      name: 'Milk',
      nameKey: 'milk',
      useCount: 2,
      lastUsedAt: '2026-01-01T00:00:00.000Z',
    };
    await db.suggestions.put(cached);

    await saveItem('l', { name: 'Oat Milk', crossedOff: false }, 'i1');

    expect((await db.items.get('i1'))?.name).toBe('Oat Milk');
    expect((await db.items.get('i2'))?.name).toBe('Milk');
    expect(await db.suggestions.toArray()).toEqual([cached]);
    expect(await queue()).toMatchObject([
      { itemId: 'i1', changes: { name: 'Oat Milk' } },
    ]);
  });

  it('updates the local row at once and keeps its server revision', async () => {
    await db.items.put(known());
    await saveItem('l', { name: 'oat milk', crossedOff: true }, 'i1');
    expect(await db.items.get('i1')).toMatchObject({
      name: 'oat milk',
      crossedOffAt: expect.any(String),
      version: 7,
      itemRevision: 14,
    });
  });

  it('queues nothing when no field changed', async () => {
    await db.items.put(known());
    await saveItem('l', { name: 'milk', crossedOff: false }, 'i1');
    expect(await queue()).toEqual([]);
  });

  it('keeps successive edits as distinct mutations in creation order', async () => {
    await db.items.put(known());
    await saveItem('l', { name: 'milk', crossedOff: true }, 'i1');
    await saveItem('l', { name: 'oat milk', crossedOff: true }, 'i1');
    const [first, second] = await queue();
    expect(first!.id).not.toBe(second!.id);
    expect([first, second]).toMatchObject([
      { changes: { crossedOff: true } },
      { changes: { name: 'oat milk' } },
    ]);
  });

  it('keeps the queued patch and its id after a reload', async () => {
    await db.items.put(known());
    await saveItem('l', { name: 'milk', crossedOff: true }, 'i1');
    const before = await queue();
    const reopened = new PantryDb();
    const after = (await reopened.outbox.toArray()).map((e) => e.mutation);
    reopened.close();
    expect(after).toEqual(before);
  });

  it('sends a full create while the item itself is still queued as new', async () => {
    const id = await saveItem('l', { name: 'milk', crossedOff: false });
    await saveItem('l', { name: 'milk', crossedOff: true }, id);
    expect((await queue()).map((m) => m.kind)).toEqual(['putItem', 'putItem']);
  });

  it('sends a full upsert to restore a deleted item', async () => {
    await db.items.put(known({ deletedAt: '2026-01-02T00:00:00.000Z' }));
    await saveItem('l', { name: 'milk', crossedOff: false }, 'i1');
    expect(await queue()).toMatchObject([{ kind: 'putItem', itemId: 'i1' }]);
  });

  it('gives a new item the first revision', async () => {
    const id = await saveItem('l', { name: 'milk', crossedOff: false });
    expect((await db.items.get(id))?.itemRevision).toBe(1);
  });
});

describe('list edits of a server-known list', () => {
  const known = (over: Partial<ShoppingList> = {}): ShoppingList => ({
    id: 'l1',
    name: 'Market',
    favorite: false,
    color: null,
    version: 7,
    listRevision: 4,
    position: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...over,
  });

  it('shows a favourite at once, keeping the server revisions, and queues only that field', async () => {
    await db.lists.put(known());

    await saveListFields('l1', { favorite: true });

    expect(await db.lists.get('l1')).toMatchObject({
      ...known({ favorite: true }),
      position: expect.any(String),
    });
    expect((await db.lists.get('l1'))?.position).toBeTypeOf('string');
    expect(await queue()).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        kind: 'updateList',
        listId: 'l1',
        baseListRevision: 4,
        changes: { favorite: true },
      },
    ]);
  });

  it('shows a colour at once and queues a cleared colour as null', async () => {
    await db.lists.put(known({ color: 'red' }));

    await saveListFields('l1', { color: null });

    expect((await db.lists.get('l1'))?.color).toBeNull();
    expect(await queue()).toMatchObject([
      { kind: 'updateList', changes: { color: null } },
    ]);
  });

  it('queues each changed field as its own mutation on the same base revision', async () => {
    await db.lists.put(known());

    await saveListFields('l1', { favorite: true, color: 'teal' });

    const [first, second] = await queue();
    expect(first!.id).not.toBe(second!.id);
    expect([first, second]).toMatchObject([
      { baseListRevision: 4, changes: { favorite: true } },
      { baseListRevision: 4, changes: { color: 'teal' } },
    ]);
    expect(await db.lists.get('l1')).toMatchObject({
      favorite: true,
      color: 'teal',
      listRevision: 4,
    });
  });

  it('queues only the field that differs from the stored value', async () => {
    await db.lists.put(known({ favorite: true }));

    await saveListFields('l1', { favorite: true, color: 'blue' });

    expect(await queue()).toMatchObject([{ changes: { color: 'blue' } }]);
  });

  it.each([
    ['an empty patch', {}],
    ['values the list already holds', { favorite: false, color: null }],
  ])('queues nothing for %s', async (_name, fields) => {
    await db.lists.put(known());

    await saveListFields('l1', fields);

    expect(await queue()).toEqual([]);
    expect(await db.lists.get('l1')).toEqual(known());
  });

  it('does not touch the name or its change time when only favourite or colour changes', async () => {
    await db.lists.put(known());

    await saveListFields('l1', { favorite: true, color: 'red' });

    expect(await db.lists.get('l1')).toMatchObject({
      name: 'Market',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('reads a stored row that lacks the new fields with the defaults', async () => {
    const old: Partial<ShoppingList> = known();
    delete old.favorite;
    delete old.color;
    delete old.listRevision;
    await db.lists.put(old as ShoppingList);

    await saveListFields('l1', { favorite: true });

    expect(await queue()).toMatchObject([
      { baseListRevision: 1, changes: { favorite: true } },
    ]);
  });

  it('folds the fields into a full upsert while the list itself is still queued as new', async () => {
    const id = await saveList('Fresh');

    await saveListFields(id, { favorite: true, color: 'teal' });

    const mutations = await queue();
    expect(mutations.map((m) => m.kind)).toEqual(['putList', 'putList']);
    expect(mutations[1]).toMatchObject({
      listId: id,
      body: { name: 'Fresh', favorite: true, color: 'teal' },
    });
    expect(await db.lists.get(id)).toMatchObject({
      favorite: true,
      color: 'teal',
      version: 0,
    });
  });

  it('folds only the changed field into the queued create', async () => {
    const id = await saveList('Fresh');
    await saveListFields(id, { favorite: true });

    await saveListFields(id, { favorite: true, color: 'blue' });

    const { body } = (await queue())[2] as { body: Record<string, unknown> };
    expect(body).toMatchObject({ name: 'Fresh', color: 'blue' });
    expect(body).not.toHaveProperty('favorite');
  });

  it.each([
    ['is not stored', undefined],
    ['was deleted', known({ deletedAt: '2026-01-02T00:00:00.000Z' })],
  ])(
    'rejects the edit and queues nothing when the list %s',
    async (_n, row) => {
      if (row) await db.lists.put(row);

      await expect(saveListFields('l1', { favorite: true })).rejects.toThrow(
        'no longer available',
      );

      expect(await queue()).toEqual([]);
      expect(await db.lists.get('l1')).toEqual(row);
    },
  );

  it('writes nothing to the store when the outbox write fails', async () => {
    await db.lists.put(known());
    const spy = vi
      .spyOn(db.outbox, 'add')
      .mockRejectedValueOnce(new Error('boom'));

    await expect(saveListFields('l1', { favorite: true })).rejects.toThrow(
      'boom',
    );
    spy.mockRestore();

    expect(await db.lists.get('l1')).toEqual(known());
    expect(await queue()).toEqual([]);
  });

  it('renames a known list with a name-only mutation based on its revision', async () => {
    await db.lists.put(known({ favorite: true, color: 'red' }));

    await saveList('Bulk buy', 'l1');

    expect(await queue()).toMatchObject([
      {
        kind: 'updateList',
        listId: 'l1',
        baseListRevision: 4,
        changes: { name: 'Bulk buy' },
      },
    ]);
    expect(await db.lists.get('l1')).toMatchObject({
      name: 'Bulk buy',
      favorite: true,
      color: 'red',
      version: 7,
      listRevision: 4,
    });
  });

  it('queues nothing when a known list is saved under its own name', async () => {
    await db.lists.put(known());

    await saveList('Market', 'l1');

    expect(await queue()).toEqual([]);
  });

  it('keeps a rename and a later favourite independent on the same base revision', async () => {
    await db.lists.put(known());

    await saveList('Bulk buy', 'l1');
    await saveListFields('l1', { favorite: true });

    expect(await queue()).toMatchObject([
      { baseListRevision: 4, changes: { name: 'Bulk buy' } },
      { baseListRevision: 4, changes: { favorite: true } },
    ]);
  });

  it('restores a deleted list with a full upsert that keeps its favourite and colour', async () => {
    await db.lists.put(
      known({
        favorite: true,
        color: 'red',
        deletedAt: '2026-01-02T00:00:00.000Z',
      }),
    );

    await saveList('Market', 'l1');

    expect(await queue()).toMatchObject([{ kind: 'putList', listId: 'l1' }]);
    expect(await db.lists.get('l1')).toMatchObject({
      deletedAt: null,
      favorite: true,
      color: 'red',
      listRevision: 4,
    });
  });

  it('gives a new list no favourite, no colour, and the first revision', async () => {
    const id = await saveList('Fresh');

    expect(await db.lists.get(id)).toMatchObject({
      favorite: false,
      color: null,
      version: 0,
      listRevision: 1,
    });
  });
});

describe('favourite changes', () => {
  const known = (over: Partial<ListItem> = {}): ListItem => ({
    id: 'i1',
    listId: 'l',
    name: 'milk',
    crossedOffAt: null,
    favorite: false,
    version: 7,
    itemRevision: 14,
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...over,
  });

  it('shows the favourite at once and queues only the favourite with the time of the tap', async () => {
    await db.items.put(known());
    const before = Date.now();
    await saveFavorite('i1', true);
    const after = Date.now();

    expect(await db.items.get('i1')).toMatchObject({
      favorite: true,
      name: 'milk',
      crossedOffAt: null,
      version: 7,
      itemRevision: 14,
    });
    expect(await queue()).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        kind: 'updateItem',
        listId: 'l',
        itemId: 'i1',
        baseItemRevision: 14,
        changes: { favorite: true },
        favoriteChangedAt: expect.any(String),
      },
    ]);
    const [mutation] = await queue();
    const tapped = Date.parse(
      (mutation as { favoriteChangedAt: string }).favoriteChangedAt,
    );
    expect(tapped).toBeGreaterThanOrEqual(before);
    expect(tapped).toBeLessThanOrEqual(after);
  });

  it('queues an explicit unfavourite as favorite false with its own time', async () => {
    await db.items.put(known({ favorite: true }));
    await saveFavorite('i1', false);
    expect(await db.items.get('i1')).toMatchObject({ favorite: false });
    expect(await queue()).toMatchObject([
      {
        kind: 'updateItem',
        changes: { favorite: false },
        favoriteChangedAt: expect.any(String),
      },
    ]);
  });

  it('keeps one entry per explicit action instead of dropping an unfavourite', async () => {
    await db.items.put(known());
    await saveFavorite('i1', true);
    await saveFavorite('i1', false);
    const entries = await queue();
    expect(entries).toMatchObject([
      { changes: { favorite: true } },
      { changes: { favorite: false } },
    ]);
    expect(entries[0]!.id).not.toBe(entries[1]!.id);
    expect((await db.items.get('i1'))?.favorite).toBe(false);
  });

  it('keeps the persisted action time through a reload', async () => {
    await db.items.put(known());
    await saveFavorite('i1', true);
    const before = await queue();
    const reopened = new PantryDb();
    const after = (await reopened.outbox.toArray()).map((e) => e.mutation);
    reopened.close();
    expect(after).toEqual(before);
    expect(after).toMatchObject([{ favoriteChangedAt: expect.any(String) }]);
  });

  it('queues nothing for a missing or deleted item', async () => {
    await db.items.put(known({ deletedAt: '2026-01-02T00:00:00.000Z' }));
    await saveFavorite('i1', true);
    await saveFavorite('missing', true);
    expect(await queue()).toEqual([]);
    expect((await db.items.get('i1'))?.favorite).toBe(false);
  });

  it('merges with a queued rename in either order without touching the other field', async () => {
    await db.items.put(known());
    await saveItem('l', { name: 'oat milk', crossedOff: false }, 'i1');
    await saveFavorite('i1', true);
    await saveItem('l', { name: 'oat milk', crossedOff: true }, 'i1');
    expect(await queue()).toMatchObject([
      { changes: { name: 'oat milk' } },
      { changes: { favorite: true }, favoriteChangedAt: expect.any(String) },
      { changes: { crossedOff: true } },
    ]);
    expect(await db.items.get('i1')).toMatchObject({
      name: 'oat milk',
      favorite: true,
      crossedOffAt: expect.any(String),
    });
  });

  it('never sends a favourite intent for a rename or cross-off of a favourite', async () => {
    await db.items.put(known({ favorite: true }));
    await saveItem('l', { name: 'oat milk', crossedOff: false }, 'i1');
    await saveItem('l', { name: 'oat milk', crossedOff: true }, 'i1');
    await saveItem('l', { name: 'oat milk', crossedOff: false }, 'i1');
    const entries = await queue();
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(entry).not.toHaveProperty('favoriteChangedAt');
      expect((entry as { changes: object }).changes).not.toHaveProperty(
        'favorite',
      );
    }
    expect((await db.items.get('i1'))?.favorite).toBe(true);
  });

  it('keeps the favourite of an item that is crossed off and restored', async () => {
    await db.items.put(known({ favorite: true }));
    await saveItem('l', { name: 'milk', crossedOff: true }, 'i1');
    expect(await db.items.get('i1')).toMatchObject({ favorite: true });
    await saveItem('l', { name: 'milk', crossedOff: false }, 'i1');
    expect(await db.items.get('i1')).toMatchObject({
      favorite: true,
      crossedOffAt: null,
    });
  });

  it('creates items without a favourite and sends no intent with the create', async () => {
    const id = await saveItem('l', { name: 'milk', crossedOff: false });
    expect((await db.items.get(id))?.favorite).toBe(false);
    const [create] = await queue();
    expect(create).toMatchObject({ kind: 'putItem' });
    expect((create as { body: object }).body).not.toHaveProperty('favorite');
  });

  it('keeps the favourite of an item whose create is still queued when it is renamed', async () => {
    const id = await saveItem('l', { name: 'milk', crossedOff: false });
    await saveFavorite(id, true);
    await saveItem('l', { name: 'oat milk', crossedOff: false }, id);
    expect(await db.items.get(id)).toMatchObject({
      name: 'oat milk',
      favorite: true,
    });
    expect((await queue()).map((m) => m.kind)).toEqual([
      'putItem',
      'updateItem',
      'putItem',
    ]);
  });

  it('adds a deleted favourite again as a non-favourite', async () => {
    await db.items.put(
      known({ favorite: true, deletedAt: '2026-01-02T00:00:00.000Z' }),
    );
    await saveItem('l', { name: 'milk', crossedOff: false }, 'i1');
    expect(await db.items.get('i1')).toMatchObject({
      favorite: false,
      deletedAt: null,
    });
  });
});

describe('clearCrossedOff in batches', () => {
  const seedCrossed = async (count: number, favourites = 0) => {
    await db.items.bulkPut(
      Array.from({ length: count }, (_, n) => ({
        id: `c${String(n).padStart(5, '0')}`,
        listId: 'l',
        name: `c${n}`,
        crossedOffAt: '2026-01-01T00:00:00.000Z',
        favorite: n < favourites,
        version: 1,
        itemRevision: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        deletedAt: null,
      })),
    );
  };
  const batches = async () =>
    (await queue()).map((m) =>
      m.kind === 'deleteItems' ? m.body.itemIds : [],
    );

  it('sends no request for no crossed-off item', async () => {
    await clearCrossedOff('l');
    expect(await queue()).toEqual([]);
  });

  it.each([
    [1, [1]],
    [500, [500]],
    [501, [500, 1]],
    [1200, [500, 500, 200]],
  ])(
    'removes all %i crossed-off items in batches of at most 500',
    async (count, sizes) => {
      await seedCrossed(count, 3);
      await clearCrossedOff('l');
      const sent = await batches();
      expect(sent.map((ids) => ids.length)).toEqual(sizes);
      const all = sent.flat();
      expect(new Set(all).size).toBe(count);
      expect(all.sort()).toEqual(
        (await db.items.toArray()).map((item) => item.id).sort(),
      );
      expect(
        (await db.items.toArray()).every((item) => item.deletedAt !== null),
      ).toBe(true);
    },
  );

  it('shares one change time across the batches and includes favourites', async () => {
    await seedCrossed(600, 600);
    await clearCrossedOff('l');
    const times = (await queue()).map((m) =>
      m.kind === 'deleteItems' ? m.body.changedAt : null,
    );
    expect(times).toHaveLength(2);
    expect(times[0]).toBe(times[1]);
    expect((await batches()).flat()).toHaveLength(600);
  });

  it('leaves items that are not crossed off alone', async () => {
    await seedCrossed(2);
    await saveItem('l', { name: 'open', crossedOff: false }, 'open');
    await db.outbox.clear();
    await clearCrossedOff('l');
    expect((await db.items.get('open'))?.deletedAt).toBeNull();
    expect((await batches()).flat().sort()).toEqual(['c00000', 'c00001']);
  });
});
