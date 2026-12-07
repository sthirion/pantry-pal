import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListItem, ShoppingList } from '@pantry-pal/shared';
import { clearAllStores, db, setMeta } from './db';
import { applyScan, lookupScan, ScanError } from './scanOutcome';

vi.mock('./sync-engine', () => ({
  syncEngine: { flush: vi.fn(async () => undefined) },
}));

// A valid EAN-13 and a valid EAN-8.
const MILK_CODE = '4006381333931';
const OTHER_CODE = '96385074';
const AT = '2026-01-01T00:00:00.000Z';

const list = (id = 'l1', name = 'Weekly'): ShoppingList => ({
  id,
  name,
  version: 1,
  updatedAt: AT,
  deletedAt: null,
});
const item = (
  id: string,
  name: string,
  over: Partial<ListItem> = {},
): ListItem => ({
  id,
  listId: 'l1',
  name,
  crossedOffAt: null,
  favorite: false,
  version: 1,
  itemRevision: 1,
  position: null,
  updatedAt: AT,
  deletedAt: null,
  ...over,
});

const kinds = async () =>
  (await db.outbox.orderBy('seq').toArray()).map((e) => e.mutation.kind);

beforeEach(async () => {
  vi.unstubAllGlobals();
  await clearAllStores();
  await setMeta('householdId', 'h1');
  await db.lists.put(list());
});

describe('lookupScan', () => {
  it('returns the paired name from the local store', async () => {
    await db.barcodes.put({
      barcode: MILK_CODE,
      name: 'Milk',
      version: 3,
      updatedAt: AT,
      deletedAt: null,
    });

    expect(await lookupScan(MILK_CODE)).toEqual({
      barcode: MILK_CODE,
      name: 'Milk',
    });
  });

  it('treats an unpaired code and a removed pairing as unknown', async () => {
    await db.barcodes.put({
      barcode: OTHER_CODE,
      name: 'Gone',
      version: 3,
      updatedAt: AT,
      deletedAt: AT,
    });

    expect((await lookupScan(MILK_CODE)).name).toBeNull();
    expect((await lookupScan(OTHER_CODE)).name).toBeNull();
  });

  it('rejects a code that is not a valid barcode', async () => {
    await expect(lookupScan('12345')).rejects.toMatchObject({
      code: 'invalidBarcode',
    });
  });

  it.each(['../../x', '123/../456', `${MILK_CODE}/../x`, `${MILK_CODE}?a=b`])(
    'rejects the path-like value %s without a request',
    async (value) => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      await expect(lookupScan(value)).rejects.toMatchObject({
        code: 'invalidBarcode',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );
});

describe('applyScan on an open list', () => {
  it('adds an item that is not on the list through the normal create path', async () => {
    const outcome = await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: false,
    });

    expect(outcome).toEqual({
      kind: 'added',
      name: 'Milk',
      listName: 'Weekly',
    });
    const rows = await db.items.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Milk',
      listId: 'l1',
      crossedOffAt: null,
    });
    expect(await kinds()).toEqual(['putItem']);
  });

  it('adds a scanned lower-case name in title case', async () => {
    const outcome = await applyScan({
      barcode: MILK_CODE,
      name: ' semi-skimmed  milk ',
      listId: 'l1',
      pair: true,
    });

    expect(outcome).toMatchObject({
      kind: 'added',
      name: 'Semi-skimmed Milk',
    });
    expect((await db.items.toArray())[0]?.name).toBe('Semi-skimmed Milk');
    expect((await db.barcodes.toArray())[0]?.name).toBe('Semi-skimmed Milk');
  });

  it('crosses off a live item, ignoring case and spacing', async () => {
    await db.items.put(item('i1', 'Milk'));

    const outcome = await applyScan({
      barcode: MILK_CODE,
      name: '  mILK ',
      listId: 'l1',
      pair: false,
    });

    expect(outcome.kind).toBe('crossedOff');
    expect((await db.items.get('i1'))?.crossedOffAt).not.toBeNull();
    expect(await db.items.count()).toBe(1);
    expect(await kinds()).toEqual(['updateItem']);
  });

  it('restores a crossed-off item', async () => {
    await db.items.put(item('i1', 'Milk', { crossedOffAt: AT }));

    const outcome = await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: false,
    });

    expect(outcome.kind).toBe('restored');
    expect((await db.items.get('i1'))?.crossedOffAt).toBeNull();
  });

  it('prefers the active item when a crossed-off one has the same name', async () => {
    await db.items.bulkPut([
      item('old', 'Milk', { crossedOffAt: AT }),
      item('new', 'Milk'),
    ]);

    await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: false,
    });

    expect((await db.items.get('new'))?.crossedOffAt).not.toBeNull();
    expect((await db.items.get('old'))?.crossedOffAt).toBe(AT);
  });

  it('never changes a different item', async () => {
    await db.items.put(item('i2', 'Oat milk'));

    await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: false,
    });

    expect((await db.items.get('i2'))?.crossedOffAt).toBeNull();
    expect(await db.items.count()).toBe(2);
  });

  it('treats a removed item and an accent-only difference as not on the list', async () => {
    await db.items.bulkPut([
      item('gone', 'Milk', { deletedAt: AT }),
      item('cafe', 'Cafe'),
    ]);

    expect(
      (
        await applyScan({
          barcode: MILK_CODE,
          name: 'Milk',
          listId: 'l1',
          pair: false,
        })
      ).kind,
    ).toBe('added');
    expect(
      (
        await applyScan({
          barcode: OTHER_CODE,
          name: 'Café',
          listId: 'l1',
          pair: false,
        })
      ).kind,
    ).toBe('added');
    expect((await db.items.get('cafe'))?.crossedOffAt).toBeNull();
  });

  it('handles a second identical scan again instead of de-duplicating it', async () => {
    await db.items.put(item('i1', 'Milk'));

    const first = await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: false,
    });
    const second = await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: false,
    });

    expect([first.kind, second.kind]).toEqual(['crossedOff', 'restored']);
  });

  it('falls back to saving the name when the open list is gone', async () => {
    await db.lists.put({ ...list(), deletedAt: AT });

    const outcome = await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: false,
    });

    expect(outcome.kind).toBe('saved');
  });
});

describe('applyScan with no list open', () => {
  it('saves the name for Manage items with the scanned source and the session household', async () => {
    const outcome = await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: null,
      pair: false,
    });

    expect(outcome).toEqual({ kind: 'saved', name: 'Milk' });
    const rows = await db.preservedNames.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Milk',
      source: 'scanned',
      state: 'pending',
      householdId: 'h1',
    });
    expect(await db.items.count()).toBe(0);
  });

  it('says a name is already saved when a cached suggestion has it, and creates no row', async () => {
    await db.suggestions.put({
      name: 'Milk',
      nameKey: 'milk',
      useCount: 1,
      lastUsedAt: AT,
    });

    const outcome = await applyScan({
      barcode: MILK_CODE,
      name: 'MILK',
      listId: null,
      pair: false,
    });

    expect(outcome.kind).toBe('alreadySaved');
    expect(await db.preservedNames.count()).toBe(0);
  });

  it('counts a name that exists only on a list as already saved', async () => {
    await db.items.put(item('i1', 'Milk'));

    expect(
      (
        await applyScan({
          barcode: MILK_CODE,
          name: 'Milk',
          listId: null,
          pair: false,
        })
      ).kind,
    ).toBe('alreadySaved');
  });

  it('does not save the same name twice in a row', async () => {
    await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: null,
      pair: false,
    });
    const second = await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: null,
      pair: false,
    });

    expect(second.kind).toBe('alreadySaved');
    expect(await db.preservedNames.count()).toBe(1);
  });

  it('saves a name that differs only by an accent as a new name', async () => {
    await db.suggestions.put({
      name: 'Cafe',
      nameKey: 'cafe',
      useCount: 1,
      lastUsedAt: AT,
    });

    expect(
      (
        await applyScan({
          barcode: MILK_CODE,
          name: 'Café',
          listId: null,
          pair: false,
        })
      ).kind,
    ).toBe('saved');
  });
});

describe('applyScan with a new pairing', () => {
  it('writes the pairing locally and queues it before the item entry', async () => {
    await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: true,
    });

    expect(await db.barcodes.get(MILK_CODE)).toMatchObject({
      name: 'Milk',
      version: 0,
      deletedAt: null,
    });
    expect(await kinds()).toEqual(['putBarcode', 'putItem']);
    const [first] = await db.outbox.orderBy('seq').toArray();
    expect(first?.mutation).toMatchObject({
      kind: 'putBarcode',
      barcode: MILK_CODE,
      name: 'Milk',
      householdId: 'h1',
      previous: null,
    });
    expect(await db.preservedNames.count()).toBe(0);
  });

  it('with no list open queues the pairing and a saved name but no item', async () => {
    await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: null,
      pair: true,
    });

    expect(await kinds()).toEqual(['putBarcode']);
    expect(await db.preservedNames.count()).toBe(1);
    expect(await db.items.count()).toBe(0);
  });

  it('queues an update, not a create, when the item already exists', async () => {
    await db.items.put(item('i1', 'Milk'));

    await applyScan({
      barcode: MILK_CODE,
      name: 'Milk',
      listId: 'l1',
      pair: true,
    });

    expect(await kinds()).toEqual(['putBarcode', 'updateItem']);
  });

  it('keeps the pairing it replaces in the queued entry', async () => {
    await db.barcodes.put({
      barcode: MILK_CODE,
      name: 'Old',
      version: 7,
      updatedAt: AT,
      deletedAt: null,
    });

    await applyScan({
      barcode: MILK_CODE,
      name: 'New',
      listId: null,
      pair: true,
    });

    const [entry] = await db.outbox.toArray();
    expect(entry?.mutation).toMatchObject({
      previous: { name: 'Old', version: 7, updatedAt: AT },
    });
    expect((await db.barcodes.get(MILK_CODE))?.name).toBe('New');
  });

  it('trims the name before it is paired', async () => {
    await applyScan({
      barcode: MILK_CODE,
      name: '  Whole   milk ',
      listId: null,
      pair: true,
    });

    expect((await db.barcodes.get(MILK_CODE))?.name).toBe('Whole Milk');
  });
});

describe('applyScan failures write nothing', () => {
  it('rejects without a household and writes and queues nothing', async () => {
    await db.meta.clear();

    await expect(
      applyScan({ barcode: MILK_CODE, name: 'Milk', listId: 'l1', pair: true }),
    ).rejects.toMatchObject({ code: 'noHousehold' });

    expect(await db.barcodes.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.count()).toBe(0);
    expect(await db.preservedNames.count()).toBe(0);
  });

  it('rejects an invalid barcode', async () => {
    await expect(
      applyScan({ barcode: '123', name: 'Milk', listId: null, pair: true }),
    ).rejects.toBeInstanceOf(ScanError);
    expect(await db.outbox.count()).toBe(0);
  });

  it.each(['../../x', '123/../456', `${MILK_CODE}/../x`])(
    'rejects the path-like barcode %s, queues nothing and sends no request',
    async (barcode) => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      await expect(
        applyScan({ barcode, name: 'Milk', listId: 'l1', pair: true }),
      ).rejects.toMatchObject({ code: 'invalidBarcode' });

      expect(await db.outbox.count()).toBe(0);
      expect(await db.barcodes.count()).toBe(0);
      expect(await db.items.count()).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['blank', '   '],
    ['empty', ''],
    ['over 200 characters', 'x'.repeat(201)],
  ])('rejects a %s name and saves nothing', async (_label, name) => {
    await expect(
      applyScan({ barcode: MILK_CODE, name, listId: 'l1', pair: true }),
    ).rejects.toMatchObject({ code: 'invalidName' });
    expect(await db.barcodes.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('accepts a name of exactly 200 characters', async () => {
    await applyScan({
      barcode: MILK_CODE,
      name: 'x'.repeat(200),
      listId: null,
      pair: false,
    });

    expect(await db.preservedNames.count()).toBe(1);
  });

  it('rolls the pairing back when the follow-up write fails', async () => {
    vi.spyOn(db.items, 'put').mockRejectedValueOnce(new Error('disk full'));

    await expect(
      applyScan({ barcode: MILK_CODE, name: 'Milk', listId: 'l1', pair: true }),
    ).rejects.toMatchObject({ code: 'saveFailed' });

    expect(await db.barcodes.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.count()).toBe(0);
  });

  it('leaves the list unchanged and queues nothing when a cross-off fails', async () => {
    await db.items.put(item('i1', 'Milk'));
    vi.spyOn(db.items, 'put').mockRejectedValueOnce(new Error('disk full'));

    await expect(
      applyScan({
        barcode: MILK_CODE,
        name: 'Milk',
        listId: 'l1',
        pair: false,
      }),
    ).rejects.toMatchObject({ code: 'saveFailed' });

    expect((await db.items.get('i1'))?.crossedOffAt).toBeNull();
    expect(await db.outbox.count()).toBe(0);
  });

  it('writes no saved name when the local write throws', async () => {
    vi.spyOn(db.preservedNames, 'add').mockRejectedValueOnce(
      new Error('disk full'),
    );

    await expect(
      applyScan({
        barcode: MILK_CODE,
        name: 'Milk',
        listId: null,
        pair: false,
      }),
    ).rejects.toMatchObject({ code: 'saveFailed' });
    expect(await db.preservedNames.count()).toBe(0);
  });
});
