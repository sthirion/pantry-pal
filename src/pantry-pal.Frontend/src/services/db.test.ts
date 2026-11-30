import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { PantryDb } from './db';

const NAME = 'upgrade-test';

afterEach(async () => {
  await Dexie.delete(NAME);
});

/** Creates the database as version 3 of the app left it: items without `favorite`. */
async function seedVersion3() {
  const old = new Dexie(NAME);
  old.version(1).stores({
    lists: 'id',
    items: 'id, listId',
    suggestions: 'nameKey',
    outbox: '++seq',
    meta: 'key',
  });
  old.version(2).stores({ itemConflicts: 'mutationId, listId' });
  old.version(3).stores({
    preservedNames: 'id, householdId, state, [householdId+state]',
  });
  const stored = (id: string, over: object = {}) => ({
    id,
    listId: 'l1',
    name: id,
    crossedOffAt: null,
    version: 1,
    itemRevision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...over,
  });
  await old
    .table('items')
    .bulkPut([
      stored('milk'),
      stored('bread', { crossedOffAt: '2026-01-02T00:00:00.000Z' }),
      stored('gone', { deletedAt: '2026-01-03T00:00:00.000Z' }),
    ]);
  await old.table('meta').bulkPut([
    { key: 'cursor', value: 42 },
    { key: 'userId', value: 'u1' },
    { key: 'householdId', value: 'h1' },
  ]);
  old.close();
}

describe('database upgrade to favourites', () => {
  it('shows every cached item, live or deleted, as not favourite', async () => {
    await seedVersion3();
    const upgraded = new PantryDb(NAME);
    const items = await upgraded.items.toArray();
    expect(items.map((i) => i.id).sort()).toEqual(['bread', 'gone', 'milk']);
    expect(items.every((i) => i.favorite === false)).toBe(true);
    upgraded.close();
  });

  it('keeps the other item fields as they were', async () => {
    await seedVersion3();
    const upgraded = new PantryDb(NAME);
    expect(await upgraded.items.get('bread')).toEqual({
      id: 'bread',
      listId: 'l1',
      name: 'bread',
      crossedOffAt: '2026-01-02T00:00:00.000Z',
      favorite: false,
      version: 1,
      itemRevision: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    });
    upgraded.close();
  });

  it('resets the sync cursor so the next pull refills every row, and keeps the session', async () => {
    await seedVersion3();
    const upgraded = new PantryDb(NAME);
    expect(await upgraded.meta.get('cursor')).toBeUndefined();
    expect((await upgraded.meta.get('userId'))?.value).toBe('u1');
    expect((await upgraded.meta.get('householdId'))?.value).toBe('h1');
    upgraded.close();
  });

  it('does not touch rows or the cursor of a database that is already current', async () => {
    const current = new PantryDb(NAME);
    await current.items.put({
      id: 'fav',
      listId: 'l1',
      name: 'fav',
      crossedOffAt: null,
      favorite: true,
      version: 1,
      itemRevision: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    });
    await current.meta.put({ key: 'cursor', value: 7 });
    current.close();

    const reopened = new PantryDb(NAME);
    expect((await reopened.items.get('fav'))?.favorite).toBe(true);
    expect((await reopened.meta.get('cursor'))?.value).toBe(7);
    reopened.close();
  });
});
