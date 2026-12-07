import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ItemMutationBody, PutItemBody } from '@pantry-pal/shared';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import {
  barcodePairing,
  itemChange,
  itemSuggestion,
  listItem,
  shoppingList,
} from '../db/schema.js';
import { HouseholdEventHub } from '../realtime/household-event-hub.js';
import { ItemService } from './item-service.js';
import type { ItemMutationResult } from './item-mutation.js';

const NOW = Date.parse('2026-12-06T12:00:00.000Z');
const T1 = NOW - 2000;
const T2 = NOW - 1000;
const H1 = 'household-1';
const H2 = 'household-2';
const WEEKLY = 'list-weekly';
const PARTY = 'list-party';
const OTHER = 'list-other';
const START_VERSION = 10;

const mutationId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: AppDatabase;
let service: ItemService;
let published: number[];

function addList(
  id: string,
  householdId: string,
  deletedAt: number | null = null,
) {
  db.insert(shoppingList)
    .values({
      id,
      householdId,
      name: id,
      nameKey: id,
      version: 1,
      createdAt: 1,
      updatedAt: 1,
      deletedAt,
    })
    .run();
}

function addItem(
  id: string,
  listId: string,
  householdId: string,
  name: string,
  overrides: Partial<typeof listItem.$inferInsert> = {},
) {
  db.insert(listItem)
    .values({
      id,
      householdId,
      listId,
      name,
      nameKey: name.toLowerCase(),
      crossedOffAt: null,
      version: START_VERSION,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
      ...overrides,
    })
    .run();
}

function addSaved(
  householdId: string,
  name: string,
  useCount: number,
  lastUsedAt: number,
) {
  db.insert(itemSuggestion)
    .values({
      householdId,
      nameKey: name.toLowerCase(),
      name,
      useCount,
      lastUsedAt,
    })
    .run();
}

function addPairing(
  householdId: string,
  barcode: string,
  name: string,
  deletedAt: number | null = null,
) {
  db.insert(barcodePairing)
    .values({
      householdId,
      barcode,
      name,
      version: 1,
      createdAt: 1,
      updatedAt: 1,
      deletedAt,
    })
    .run();
}

const itemRow = (id: string) =>
  db.select().from(listItem).where(eq(listItem.id, id)).get()!;
const saved = () =>
  db
    .select()
    .from(itemSuggestion)
    .where(eq(itemSuggestion.householdId, H1))
    .all()
    .map((row) => ({
      name: row.name,
      useCount: row.useCount,
      lastUsedAt: row.lastUsedAt,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
const pairingName = (barcode: string, householdId = H1) =>
  db
    .select()
    .from(barcodePairing)
    .where(
      and(
        eq(barcodePairing.householdId, householdId),
        eq(barcodePairing.barcode, barcode),
      ),
    )
    .get()!;
const journal = (id: string) =>
  db.select().from(itemChange).where(eq(itemChange.itemId, id)).all();

function rename(
  n: number,
  name: string,
  itemId = 'weekly-milk',
  listId = WEEKLY,
  baseItemRevision = 1,
): ItemMutationResult {
  const body: ItemMutationBody = {
    mutationId: mutationId(n),
    baseItemRevision,
    changes: { name },
  };
  return service.mutate(H1, listId, itemId, body);
}

const putBody = (name: string): PutItemBody => ({
  name,
  crossedOff: false,
  changedAt: new Date(NOW).toISOString(),
});

beforeEach(() => {
  db = createDatabase(openSqlite(':memory:'));
  runMigrations(db);
  db.$client.prepare('UPDATE change_counter SET value = ?').run(START_VERSION);
  const hub = new HouseholdEventHub();
  published = [];
  hub.subscribe(H1, (version) => published.push(version));
  service = new ItemService(db, hub, () => NOW);
  addList(WEEKLY, H1);
  addList(PARTY, H1);
  addList(OTHER, H2);
  addItem('weekly-milk', WEEKLY, H1, 'Milk');
});

describe('in-list rename propagation (mutation)', () => {
  it('renames the saved name, every live entry and the pairings under one new version', () => {
    addItem('party-milk', PARTY, H1, 'Milk', { crossedOffAt: 5 });
    addSaved(H1, 'Milk', 3, T1);
    addPairing(H1, '4006381333931', 'Milk');

    rename(1, 'Oat Milk');

    expect(itemRow('party-milk')).toMatchObject({
      name: 'Oat Milk',
      nameKey: 'oat milk',
      crossedOffAt: 5,
      version: START_VERSION + 1,
      itemRevision: 2,
    });
    expect(itemRow('weekly-milk').version).toBe(START_VERSION + 1);
    expect(pairingName('4006381333931')).toMatchObject({
      name: 'Oat Milk',
      version: START_VERSION + 1,
    });
    expect(saved()).toEqual([
      { name: 'Oat Milk', useCount: 3, lastUsedAt: T1 },
    ]);
    expect(published).toEqual([START_VERSION + 1]);
  });

  it('journals the name change on a propagated entry', () => {
    addItem('party-milk', PARTY, H1, 'Milk');

    rename(1, 'Oat Milk');

    expect(journal('party-milk')).toMatchObject([
      { itemRevision: 2, fields: '["name"]' },
    ]);
  });

  it('reports a queued edit to a propagated entry as a name conflict', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    rename(1, 'Oat Milk');

    const result = service.mutate(H1, PARTY, 'party-milk', {
      mutationId: mutationId(2),
      baseItemRevision: 1,
      changes: { name: 'Skim Milk' },
    });

    expect(result).toMatchObject({
      status: 'accepted',
      response: { appliedFields: [], item: { name: 'Oat Milk' } },
    });
  });

  it('folds the old saved name into an existing one when nothing clashes', () => {
    addSaved(H1, 'Milk', 3, T1);
    addSaved(H1, 'Oat Milk', 2, T2);

    rename(1, 'Oat Milk');

    expect(saved()).toEqual([
      { name: 'Oat Milk', useCount: 5, lastUsedAt: T2 },
    ]);
  });

  it('keeps the old entry, saved name and pairings when another list holds both names', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    addItem('party-oat', PARTY, H1, 'Oat Milk');
    addItem('other-milk', OTHER, H2, 'Milk');
    addSaved(H1, 'Milk', 3, T1);
    addSaved(H1, 'Oat Milk', 2, T2);
    addPairing(H1, '4006381333931', 'Milk');

    rename(1, 'Oat Milk');

    expect(itemRow('weekly-milk').name).toBe('Oat Milk');
    expect(itemRow('party-milk')).toMatchObject({
      name: 'Milk',
      itemRevision: 1,
    });
    expect(pairingName('4006381333931').name).toBe('Milk');
    expect(saved()).toEqual([
      { name: 'Milk', useCount: 3, lastUsedAt: T1 },
      { name: 'Oat Milk', useCount: 3, lastUsedAt: NOW },
    ]);
  });

  it('renames the non-clashing entries and creates the new saved name when a list clashes', () => {
    addList('list-third', H1);
    addItem('party-milk', PARTY, H1, 'Milk');
    addItem('party-oat', PARTY, H1, 'Oat Milk');
    addItem('third-milk', 'list-third', H1, 'Milk');

    rename(1, 'Oat Milk');

    expect(itemRow('third-milk').name).toBe('Oat Milk');
    expect(itemRow('party-milk').name).toBe('Milk');
    expect(saved()).toEqual([
      { name: 'Oat Milk', useCount: 1, lastUsedAt: NOW },
    ]);
  });

  it('creates the new saved name when there was no saved name for the old one', () => {
    addItem('party-milk', PARTY, H1, 'Milk');

    rename(1, 'Oat Milk');

    expect(itemRow('party-milk').name).toBe('Oat Milk');
    expect(saved()).toEqual([
      { name: 'Oat Milk', useCount: 1, lastUsedAt: NOW },
    ]);
  });

  it('title-cases a case-only rename everywhere and keeps the use count', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    addSaved(H1, 'Milk', 4, T1);
    addPairing(H1, '4006381333931', 'Milk');

    rename(1, 'MILK');

    expect(itemRow('party-milk')).toMatchObject({
      name: 'MILK',
      nameKey: 'milk',
      itemRevision: 2,
    });
    expect(pairingName('4006381333931').name).toBe('MILK');
    expect(saved()).toEqual([{ name: 'MILK', useCount: 4, lastUsedAt: T1 }]);
  });

  it('leaves an entry that already has the new text untouched', () => {
    addItem('party-milk', PARTY, H1, 'MILK');

    rename(1, 'MILK');

    expect(itemRow('party-milk').itemRevision).toBe(1);
  });

  it('does not propagate when the name is not changed by the mutation', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    addSaved(H1, 'Milk', 3, T1);

    service.mutate(H1, WEEKLY, 'weekly-milk', {
      mutationId: mutationId(1),
      baseItemRevision: 1,
      changes: { crossedOff: true },
    });

    expect(itemRow('party-milk').name).toBe('Milk');
    expect(saved()).toEqual([{ name: 'Milk', useCount: 3, lastUsedAt: T1 }]);
  });

  it('renames nothing else when a concurrent rename wins', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    addSaved(H1, 'Milk', 3, T1);
    rename(1, 'Soy Milk');

    rename(2, 'Oat Milk');

    expect(itemRow('weekly-milk').name).toBe('Soy Milk');
    expect(saved().map((row) => row.name)).toEqual(['Soy Milk']);
  });

  it('does not rename anything for a retried mutation id', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    rename(1, 'Oat Milk');
    const version = itemRow('party-milk').version;

    const replay = rename(1, 'Oat Milk');

    expect(replay).toMatchObject({
      status: 'accepted',
      response: { replayed: true },
    });
    expect(itemRow('party-milk')).toMatchObject({ version, itemRevision: 2 });
  });

  it('never touches another household, a deleted list, a deleted entry or a deleted pairing', () => {
    addList('list-gone', H1, 5);
    addItem('other-milk', OTHER, H2, 'Milk');
    addItem('gone-milk', 'list-gone', H1, 'Milk');
    addItem('dead-milk', PARTY, H1, 'Milk', { deletedAt: 5 });
    addSaved(H2, 'Milk', 7, T1);
    addPairing(H2, '4006381333931', 'Milk');
    addPairing(H1, '4006381333948', 'Milk', 5);

    rename(1, 'Oat Milk');

    expect(itemRow('other-milk').name).toBe('Milk');
    expect(itemRow('gone-milk').name).toBe('Milk');
    expect(itemRow('dead-milk').name).toBe('Milk');
    expect(pairingName('4006381333931', H2).name).toBe('Milk');
    expect(pairingName('4006381333948').name).toBe('Milk');
    expect(
      db
        .select()
        .from(itemSuggestion)
        .where(eq(itemSuggestion.householdId, H2))
        .all(),
    ).toMatchObject([{ name: 'Milk', useCount: 7 }]);
  });
});

describe('in-list rename propagation (move)', () => {
  it('renames the managed item household-wide when a move renames the item', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    addSaved(H1, 'Milk', 3, T1);
    addPairing(H1, '4006381333931', 'Milk');

    const result = service.move(H1, WEEKLY, 'weekly-milk', {
      moveRevision: mutationId(1),
      baseItemRevision: 1,
      position: 'V',
      movedAt: new Date(NOW).toISOString(),
      changes: { name: 'Oat Milk' },
    });

    expect(result.status).toBe('accepted');
    expect(itemRow('party-milk')).toMatchObject({
      name: 'Oat Milk',
      itemRevision: 2,
    });
    expect(pairingName('4006381333931').name).toBe('Oat Milk');
    expect(saved()).toEqual([
      { name: 'Oat Milk', useCount: 3, lastUsedAt: T1 },
    ]);
  });
});

describe('in-list rename propagation (legacy put)', () => {
  it('renames the managed item household-wide', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    addSaved(H1, 'Milk', 3, T1);
    addPairing(H1, '4006381333931', 'Milk');

    service.put(H1, WEEKLY, 'weekly-milk', putBody('Oat Milk'));

    expect(itemRow('party-milk')).toMatchObject({
      name: 'Oat Milk',
      itemRevision: 2,
    });
    expect(pairingName('4006381333931').name).toBe('Oat Milk');
    expect(saved()).toEqual([
      { name: 'Oat Milk', useCount: 3, lastUsedAt: T1 },
    ]);
    expect(itemRow('party-milk').version).toBe(itemRow('weekly-milk').version);
  });

  it('keeps the clashing list entry and the old saved name', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    addItem('party-oat', PARTY, H1, 'Oat Milk');
    addSaved(H1, 'Milk', 3, T1);

    service.put(H1, WEEKLY, 'weekly-milk', putBody('Oat Milk'));

    expect(itemRow('party-milk').name).toBe('Milk');
    expect(saved()).toEqual([
      { name: 'Milk', useCount: 3, lastUsedAt: T1 },
      { name: 'Oat Milk', useCount: 1, lastUsedAt: NOW },
    ]);
  });

  it('only records a use when restoring a deleted entry under a new name', () => {
    addItem('party-milk', PARTY, H1, 'Milk');
    addList('list-third', H1);
    addItem('gone', 'list-third', H1, 'Eggs', { deletedAt: 5 });
    addSaved(H1, 'Milk', 3, T1);

    service.put(H1, 'list-third', 'gone', putBody('Milk'));

    expect(itemRow('party-milk').itemRevision).toBe(1);
    expect(saved()).toEqual([{ name: 'Milk', useCount: 4, lastUsedAt: NOW }]);
  });
});

describe('re-sending a stored legacy name', () => {
  beforeEach(() => {
    addItem('legacy', WEEKLY, H1, 'ice cream');
    addItem('legacy-copy', PARTY, H1, 'ice cream');
    addSaved(H1, 'ice cream', 2, T1);
  });

  it('PUT_ResendsStoredLowerCaseName_RenamesNothingAndPublishesNothing', () => {
    service.put(H1, WEEKLY, 'legacy', putBody('ice cream'));

    expect(itemRow('legacy')).toMatchObject({
      name: 'ice cream',
      itemRevision: 1,
      version: START_VERSION,
    });
    expect(published).toEqual([]);
  });

  it('PUT_CrossOffWithStoredLowerCaseName_KeepsNameAndOtherEntries', () => {
    service.put(H1, WEEKLY, 'legacy', {
      ...putBody('ice cream'),
      crossedOff: true,
    });

    expect(itemRow('legacy').name).toBe('ice cream');
    expect(itemRow('legacy-copy').name).toBe('ice cream');
    expect(saved()).toEqual([
      { name: 'ice cream', useCount: 2, lastUsedAt: T1 },
    ]);
  });

  it('PUT_TypedCaseOnlyChange_RenamesAndTitleCasesEveryEntry', () => {
    service.put(H1, WEEKLY, 'legacy', putBody('Ice cream'));

    expect(itemRow('legacy').name).toBe('Ice Cream');
    expect(itemRow('legacy-copy').name).toBe('Ice Cream');
    expect(saved()).toEqual([
      { name: 'Ice Cream', useCount: 2, lastUsedAt: T1 },
    ]);
  });

  it('Mutation_UnchangedTypedName_IsNotARename', () => {
    const result = rename(1, 'ice cream', 'legacy');

    expect(result).toMatchObject({
      status: 'accepted',
      response: { appliedFields: [], item: { name: 'ice cream' } },
    });
    expect(itemRow('legacy-copy').itemRevision).toBe(1);
  });

  it('Mutation_TypedCaseOnlyChange_RenamesAndTitleCases', () => {
    rename(1, 'Ice cream', 'legacy');

    expect(itemRow('legacy').name).toBe('Ice Cream');
    expect(itemRow('legacy-copy').name).toBe('Ice Cream');
  });
});
