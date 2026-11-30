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

/** A database as the app left it at schema version 3, before lists had a favourite, colour, or revision. */
async function seedVersion3(
  lists: object[],
  meta: { key: string; value: string | number }[] = [],
) {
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
  await old.table('meta').bulkPut(meta);
  old.close();
}

const legacyRow = (id: string, name: string) => ({
  id,
  name,
  version: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
});

describe('PantryDb version 5', () => {
  it('reads cached rows from before the change as not favourite, no colour, revision 1', async () => {
    await seedVersion3([legacyRow('l1', 'Market')]);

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
    await seedVersion3([
      legacyRow('l1', 'Market'),
      { ...legacyRow('l2', 'Old'), deletedAt: '2026-01-02T00:00:00.000Z' },
    ]);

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
    await seedVersion3(
      [legacyRow('l1', 'Market')],
      [
        { key: 'cursor', value: 42 },
        { key: 'householdId', value: 'h1' },
      ],
    );

    const db = new PantryDb(NAME);
    const meta = await db.meta.toArray();
    db.close();

    expect(meta).toEqual([{ key: 'householdId', value: 'h1' }]);
  });

  it('adds an empty store for list review entries', async () => {
    await seedVersion3([legacyRow('l1', 'Market')]);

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
    await seedVersion3([
      {
        ...legacyRow('l1', 'Market'),
        favorite: true,
        color: 'teal',
        listRevision: 5,
      },
    ]);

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
