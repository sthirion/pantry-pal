import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { clearAllStores, clearUserStores, db, PantryDb } from './db';

const NAME = 'pantry-pal-upgrade-test';

afterEach(async () => {
  await Dexie.delete(NAME);
});

describe('clearing list review entries', () => {
  const review = {
    key: 'l1:color',
    listId: 'l1',
    field: 'color',
    kind: 'conflict',
    attemptedValue: 'red',
    serverValue: 'blue',
    recordedAt: '2026-01-01T00:00:00.000Z',
  } as const;

  it('removes them when the signed-in user changes', async () => {
    await db.listConflicts.put(review);

    await clearUserStores();

    expect(await db.listConflicts.count()).toBe(0);
  });

  it('removes them when every store is emptied', async () => {
    await db.listConflicts.put(review);

    await clearAllStores();

    expect(await db.listConflicts.count()).toBe(0);
  });
});

/** A database as the app left it at schema version 3: lists without a favourite, colour, or revision, and items without `favorite`. */
async function seedVersion3({
  lists = [],
  items = [],
  meta = [],
}: {
  lists?: object[];
  items?: object[];
  meta?: { key: string; value: string | number }[];
} = {}) {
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
  await old.open();
  await old.table('lists').bulkPut(lists);
  await old.table('items').bulkPut(items);
  await old.table('meta').bulkPut(meta);
  old.close();
}

const legacyRow = (id: string, name: string) => ({
  id,
  name,
  position: null,
  version: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
});

const legacyItem = (id: string, over: object = {}) => ({
  id,
  listId: 'l1',
  name: id,
  crossedOffAt: null,
  version: 1,
  itemRevision: 1,
  position: null,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  ...over,
});

const legacyItems = () => [
  legacyItem('milk'),
  legacyItem('bread', { crossedOffAt: '2026-01-02T00:00:00.000Z' }),
  legacyItem('gone', { deletedAt: '2026-01-03T00:00:00.000Z' }),
];

const legacyMeta = () => [
  { key: 'cursor', value: 42 },
  { key: 'userId', value: 'u1' },
  { key: 'householdId', value: 'h1' },
];

describe('PantryDb schema versions', () => {
  it('ends at version 11 with a barcode pairing store and a pairing rejection store', async () => {
    const current = new PantryDb(NAME);
    await current.open();
    const verno = current.verno;
    current.close();

    expect(verno).toBe(11);
  });
});

describe('PantryDb version 10', () => {
  it('deletes the stored sync cursor so the next pull is a full snapshot, and keeps the session', async () => {
    await seedVersion3({ meta: legacyMeta() });
    const upgraded = new PantryDb(NAME);
    const cursor = await upgraded.meta.get('cursor');
    const household = await upgraded.meta.get('householdId');
    const barcodes = await upgraded.barcodes.count();
    upgraded.close();

    expect(cursor).toBeUndefined();
    expect(household?.value).toBe('h1');
    expect(barcodes).toBe(0);
  });
});

describe('clearing barcode pairings', () => {
  const pairing = {
    barcode: '96385074',
    name: 'Passata',
    version: 3,
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
  };

  it('removes them when the signed-in user changes', async () => {
    await db.barcodes.put(pairing);

    await clearUserStores();

    expect(await db.barcodes.count()).toBe(0);
  });

  it('removes them when every store is emptied', async () => {
    await db.barcodes.put(pairing);

    await clearAllStores();

    expect(await db.barcodes.count()).toBe(0);
  });
});

describe('PantryDb version 5', () => {
  it('reads cached rows from before the change as not favourite, no colour, revision 1', async () => {
    await seedVersion3({ lists: [legacyRow('l1', 'Market')] });

    const db = new PantryDb(NAME);
    const row = await db.lists.get('l1');
    db.close();

    expect(row).toEqual({
      ...legacyRow('l1', 'Market'),
      favorite: false,
      color: null,
      listRevision: 1,
    });
  });

  it('keeps the name, version, and deletion of cached rows', async () => {
    await seedVersion3({
      lists: [
        legacyRow('l1', 'Market'),
        { ...legacyRow('l2', 'Old'), deletedAt: '2026-01-02T00:00:00.000Z' },
      ],
    });

    const db = new PantryDb(NAME);
    const rows = await db.lists.orderBy('id').toArray();
    db.close();

    expect(rows).toMatchObject([
      { id: 'l1', name: 'Market', version: 3, deletedAt: null },
      {
        id: 'l2',
        name: 'Old',
        version: 3,
        deletedAt: '2026-01-02T00:00:00.000Z',
      },
    ]);
  });

  it('clears the sync cursor so the next pull refreshes the new fields', async () => {
    await seedVersion3({
      lists: [legacyRow('l1', 'Market')],
      meta: [
        { key: 'cursor', value: 42 },
        { key: 'householdId', value: 'h1' },
      ],
    });

    const db = new PantryDb(NAME);
    const meta = await db.meta.toArray();
    db.close();

    expect(meta).toEqual([{ key: 'householdId', value: 'h1' }]);
  });

  it('adds an empty store for list review entries', async () => {
    await seedVersion3({ lists: [legacyRow('l1', 'Market')] });

    const db = new PantryDb(NAME);
    const count = await db.listConflicts.count();
    db.close();

    expect(count).toBe(0);
  });

  it('opens a new database with no cached rows', async () => {
    const db = new PantryDb(NAME);
    const counts = [await db.lists.count(), await db.listConflicts.count()];
    db.close();

    expect(counts).toEqual([0, 0]);
  });

  it('leaves a row that already has the new fields as it is', async () => {
    await seedVersion3({
      lists: [
        {
          ...legacyRow('l1', 'Market'),
          favorite: true,
          color: 'teal',
          listRevision: 5,
        },
      ],
    });

    const db = new PantryDb(NAME);
    const row = await db.lists.get('l1');
    db.close();

    expect(row).toMatchObject({
      favorite: true,
      color: 'teal',
      listRevision: 5,
    });
  });
});

describe('PantryDb version 4', () => {
  it('shows every cached item, live or deleted, as not favourite', async () => {
    await seedVersion3({ items: legacyItems() });
    const upgraded = new PantryDb(NAME);
    const items = await upgraded.items.toArray();
    expect(items.map((i) => i.id).sort()).toEqual(['bread', 'gone', 'milk']);
    expect(items.every((i) => i.favorite === false)).toBe(true);
    upgraded.close();
  });

  it('keeps the other item fields as they were', async () => {
    await seedVersion3({ items: legacyItems() });
    const upgraded = new PantryDb(NAME);
    expect(await upgraded.items.get('bread')).toEqual({
      id: 'bread',
      listId: 'l1',
      name: 'bread',
      crossedOffAt: '2026-01-02T00:00:00.000Z',
      favorite: false,
      position: null,
      version: 1,
      itemRevision: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    });
    upgraded.close();
  });

  it('resets the sync cursor so the next pull refills every row, and keeps the session', async () => {
    await seedVersion3({ items: legacyItems(), meta: legacyMeta() });
    const upgraded = new PantryDb(NAME);
    expect(await upgraded.meta.get('cursor')).toBeUndefined();
    expect((await upgraded.meta.get('userId'))?.value).toBe('u1');
    expect((await upgraded.meta.get('householdId'))?.value).toBe('h1');
    upgraded.close();
  });

  it('upgrades items and lists together from version 3', async () => {
    await seedVersion3({
      lists: [legacyRow('l1', 'Market')],
      items: legacyItems(),
    });
    const upgraded = new PantryDb(NAME);
    const list = await upgraded.lists.get('l1');
    const item = await upgraded.items.get('milk');
    upgraded.close();

    expect(list).toMatchObject({
      favorite: false,
      color: null,
      listRevision: 1,
    });
    expect(item?.favorite).toBe(false);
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

describe('pairing rejections', () => {
  const rejection = {
    barcode: '4006381333931',
    name: 'Milk',
    status: 400,
    recordedAt: '2026-01-01T00:00:00.000Z',
  };

  it('keeps one row per barcode', async () => {
    await db.pairingRejections.put(rejection);
    await db.pairingRejections.put({ ...rejection, status: 403 });

    expect(await db.pairingRejections.toArray()).toEqual([
      { ...rejection, status: 403 },
    ]);
    await clearAllStores();
  });

  it.each([
    ['clearUserStores', clearUserStores],
    ['clearAllStores', clearAllStores],
  ])('is emptied by %s', async (_name, clear) => {
    await db.pairingRejections.put(rejection);

    await clear();

    expect(await db.pairingRejections.count()).toBe(0);
  });
});
