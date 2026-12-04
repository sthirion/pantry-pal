import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import { householdVersion } from '../db/household-cursor.js';
import { barcodePairing, changeCounter, shoppingList } from '../db/schema.js';
import { HouseholdEventHub } from '../realtime/household-event-hub.js';
import { BarcodeService } from './barcode-service.js';

const BARCODE = '0036000291452';
const OTHER = '96385074';

let db: AppDatabase;
let hub: HouseholdEventHub;
let clock: number;
let service: BarcodeService;
let published: Array<[string, number]>;

const counter = () => db.select().from(changeCounter).get()!.value;
const rows = () => db.select().from(barcodePairing).all();
const cursor = (householdId: string) =>
  db.transaction((tx) => householdVersion(tx, householdId));

beforeEach(() => {
  db = createDatabase(openSqlite(':memory:'));
  runMigrations(db);
  hub = new HouseholdEventHub();
  published = [];
  vi.spyOn(hub, 'publish').mockImplementation((household, version) => {
    published.push([household, version]);
  });
  clock = 1_000;
  service = new BarcodeService(db, hub, () => clock);
});

describe('BarcodeService.put', () => {
  it('creates a pairing with a new version and publishes it', () => {
    const result = service.put('h1', BARCODE, 'Tomato sauce');

    expect(result).toEqual({
      created: true,
      pairing: {
        barcode: BARCODE,
        name: 'Tomato sauce',
        version: 1,
        updatedAt: new Date(1_000).toISOString(),
        deletedAt: null,
      },
      version: 1,
    });
    expect(published).toEqual([['h1', 1]]);
  });

  it('replaces the name of an existing pairing in the single row', () => {
    service.put('h1', BARCODE, 'Tomato sauce');
    clock = 2_000;

    const result = service.put('h1', BARCODE, 'Passata');

    expect(result.created).toBe(false);
    expect(result.pairing.name).toBe('Passata');
    expect(result.pairing.version).toBe(2);
    expect(result.version).toBe(2);
    expect(result.pairing.updatedAt).toBe(new Date(2_000).toISOString());
    expect(rows()).toHaveLength(1);
    expect(published).toEqual([
      ['h1', 1],
      ['h1', 2],
    ]);
  });

  it('treats a change only in case as a change', () => {
    service.put('h1', BARCODE, 'Passata');

    const result = service.put('h1', BARCODE, 'passata');

    expect(result.pairing).toMatchObject({ name: 'passata', version: 2 });
  });

  it('saving the same name leaves the version, the counter and the events unchanged', () => {
    service.put('h1', BARCODE, 'Passata');
    service.put('h1', OTHER, 'Milk');
    published = [];
    clock = 5_000;

    const result = service.put('h1', BARCODE, 'Passata');

    expect(result.created).toBe(false);
    expect(result.pairing.version).toBe(1);
    expect(result.pairing.updatedAt).toBe(new Date(1_000).toISOString());
    expect(result.version).toBe(2);
    expect(counter()).toBe(2);
    expect(published).toEqual([]);
  });

  it('restores a tombstone as a created pairing with a new version', () => {
    service.put('h1', BARCODE, 'Passata');
    service.delete('h1', BARCODE);

    const result = service.put('h1', BARCODE, 'Passata');

    expect(result.created).toBe(true);
    expect(result.pairing).toMatchObject({
      name: 'Passata',
      version: 3,
      deletedAt: null,
    });
    expect(rows()).toHaveLength(1);
  });

  it('keeps a separate pairing per household for the same barcode', () => {
    service.put('h1', BARCODE, 'Tomato sauce');

    const other = service.put('h2', BARCODE, 'Ketchup');

    expect(other.created).toBe(true);
    expect(service.get('h1', BARCODE)?.name).toBe('Tomato sauce');
    expect(service.get('h2', BARCODE)?.name).toBe('Ketchup');
    expect(rows()).toHaveLength(2);
  });

  it('publishes to the household that wrote', () => {
    service.put('h2', BARCODE, 'Ketchup');

    expect(published).toEqual([['h2', 1]]);
  });
});

describe('BarcodeService.get', () => {
  it('returns the live pairing', () => {
    service.put('h1', BARCODE, 'Tomato sauce');

    expect(service.get('h1', BARCODE)?.name).toBe('Tomato sauce');
  });

  it('returns undefined for an unpaired barcode', () => {
    expect(service.get('h1', BARCODE)).toBeUndefined();
  });

  it('returns undefined for a barcode paired only in another household', () => {
    service.put('h1', BARCODE, 'Tomato sauce');

    expect(service.get('h2', BARCODE)).toBeUndefined();
  });

  it('returns undefined for a tombstone', () => {
    service.put('h1', BARCODE, 'Tomato sauce');
    service.delete('h1', BARCODE);

    expect(service.get('h1', BARCODE)).toBeUndefined();
  });
});

describe('BarcodeService.delete', () => {
  it('soft-deletes with a new version and publishes it', () => {
    service.put('h1', BARCODE, 'Tomato sauce');
    published = [];
    clock = 3_000;

    expect(service.delete('h1', BARCODE)).toBe(true);

    expect(rows()).toEqual([
      expect.objectContaining({
        barcode: BARCODE,
        version: 2,
        deletedAt: 3_000,
        updatedAt: 3_000,
      }),
    ]);
    expect(published).toEqual([['h1', 2]]);
  });

  it('returns false and uses no version for an unpaired barcode', () => {
    expect(service.delete('h1', BARCODE)).toBe(false);

    expect(counter()).toBe(0);
    expect(published).toEqual([]);
  });

  it('returns false for an already removed pairing without a new version', () => {
    service.put('h1', BARCODE, 'Tomato sauce');
    service.delete('h1', BARCODE);
    published = [];

    expect(service.delete('h1', BARCODE)).toBe(false);

    expect(counter()).toBe(2);
    expect(published).toEqual([]);
  });

  it("never removes another household's pairing", () => {
    service.put('h1', BARCODE, 'Tomato sauce');

    expect(service.delete('h2', BARCODE)).toBe(false);

    expect(service.get('h1', BARCODE)?.name).toBe('Tomato sauce');
  });
});

describe('householdVersion with barcode pairings', () => {
  it('includes the pairing version and tombstones', () => {
    service.put('h1', BARCODE, 'Tomato sauce');
    service.put('h1', OTHER, 'Milk');
    service.delete('h1', OTHER);

    expect(cursor('h1')).toBe(3);
  });

  it('ignores another household and takes the maximum with lists', () => {
    service.put('h2', BARCODE, 'Ketchup');
    db.insert(shoppingList)
      .values({
        id: 'l1',
        householdId: 'h1',
        name: 'L',
        nameKey: 'l',
        version: 7,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();

    expect(cursor('h1')).toBe(7);
    expect(cursor('h2')).toBe(1);
  });
});
