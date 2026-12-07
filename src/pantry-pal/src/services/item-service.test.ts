import { eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemMutationBody, PutItemBody } from '@pantry-pal/shared';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import {
  itemChange,
  itemMutationReceipt,
  itemSuggestion,
  listItem,
  shoppingList,
} from '../db/schema.js';
import { HouseholdEventHub } from '../realtime/household-event-hub.js';
import { ItemService } from './item-service.js';
import type { ItemMutationResult } from './item-mutation.js';
import { MaintenanceService } from './maintenance-service.js';
import { SyncService } from './sync-service.js';

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const H1 = 'household-1';
const H2 = 'household-2';
const LIST_1 = 'list-1';
const LIST_2 = 'list-2';
const LIST_OTHER = 'list-other';
const ITEM = 'item-1';
const ITEM_OTHER_HOUSEHOLD = 'item-h2';
const START_VERSION = 10;

const mutationId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const iso = (ms: number) => new Date(ms).toISOString();

let db: AppDatabase;
let hub: HouseholdEventHub;
let published: number[];
let clock: number;
let service: ItemService;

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

const itemRow = (id: string) =>
  db.select().from(listItem).where(eq(listItem.id, id)).get()!;
const journal = (id: string) =>
  db
    .select()
    .from(itemChange)
    .where(eq(itemChange.itemId, id))
    .orderBy(itemChange.itemRevision)
    .all();
const receipts = () => db.select().from(itemMutationReceipt).all();

function counter(): number {
  return (
    db.$client.prepare('SELECT value FROM change_counter').get() as {
      value: number;
    }
  ).value;
}

function mutate(
  n: number,
  baseItemRevision: number,
  changes: ItemMutationBody['changes'],
  target: { householdId?: string; listId?: string; itemId?: string } = {},
): ItemMutationResult {
  return service.mutate(
    target.householdId ?? H1,
    target.listId ?? LIST_1,
    target.itemId ?? ITEM,
    { mutationId: mutationId(n), baseItemRevision, changes },
  );
}

function accepted(result: ItemMutationResult) {
  if (result.status !== 'accepted') {
    throw new Error(`expected an accepted mutation, got ${result.code}`);
  }
  return result.response;
}

function rejected(result: ItemMutationResult) {
  if (result.status !== 'rejected') {
    throw new Error('expected a rejected mutation');
  }
  return result;
}

function thrownStatus(fn: () => unknown): number | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof HTTPException ? err.status : undefined;
  }
  return undefined;
}

interface ExecutedQuery {
  sql: string;
  params: unknown[];
}

/** Records every statement the database executes, with its bound parameters. */
function recordQueries(): ExecutedQuery[] {
  const queries: ExecutedQuery[] = [];
  const client = db.$client;
  const prepare = client.prepare.bind(client) as (sql: string) => object;
  vi.spyOn(client, 'prepare').mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    const proxy: object = new Proxy(statement, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        return (...params: unknown[]) => {
          if (['get', 'all', 'run', 'values'].includes(String(prop))) {
            queries.push({ sql, params });
          }
          const result: unknown = value.apply(target, params);
          return result === target ? proxy : result;
        };
      },
    });
    return proxy;
  }) as unknown as typeof client.prepare);
  return queries;
}

const touching = (queries: ExecutedQuery[], table: string) =>
  queries.filter((q) => q.sql.includes(`"${table}"`));

const putBody = (name: string, crossedOff = false): PutItemBody => ({
  name,
  crossedOff,
  changedAt: iso(NOW),
});

beforeEach(() => {
  db = createDatabase(openSqlite(':memory:'));
  runMigrations(db);
  db.$client.prepare('UPDATE change_counter SET value = ?').run(START_VERSION);
  clock = NOW;
  hub = new HouseholdEventHub();
  published = [];
  hub.subscribe(H1, (version) => published.push(version));
  service = new ItemService(db, hub, () => clock);
  addList(LIST_1, H1);
  addList(LIST_2, H1);
  addList(LIST_OTHER, H2);
  addItem(ITEM, LIST_1, H1, 'Apples');
  addItem(ITEM_OTHER_HOUSEHOLD, LIST_OTHER, H2, 'Pears');
});

describe('ItemService.mutate acceptance', () => {
  it('applies a changed field, advances the item revision and household version once, and publishes', () => {
    const response = accepted(mutate(1, 1, { crossedOff: true }));

    expect(response).toMatchObject({
      mutationId: mutationId(1),
      itemRevision: 2,
      version: START_VERSION + 1,
      appliedFields: ['crossedOff'],
      conflicts: [],
      replayed: false,
    });
    expect(response.item).toMatchObject({
      id: ITEM,
      name: 'Apples',
      crossedOffAt: iso(NOW),
      itemRevision: 2,
      version: START_VERSION + 1,
    });
    expect(counter()).toBe(START_VERSION + 1);
    expect(published).toEqual([START_VERSION + 1]);
  });

  it('writes one journal entry and one receipt with the accepted outcome', () => {
    accepted(mutate(1, 1, { crossedOff: true }));

    expect(journal(ITEM)).toEqual([
      {
        itemId: ITEM,
        householdId: H1,
        itemRevision: 2,
        mutationId: mutationId(1),
        fields: '["crossedOff"]',
        createdAt: NOW,
      },
    ]);
    expect(receipts()).toEqual([
      {
        householdId: H1,
        mutationId: mutationId(1),
        itemId: ITEM,
        baseItemRevision: 1,
        changes: '{"crossedOff":true}',
        appliedFields: '["crossedOff"]',
        conflicts: '[]',
        createdAt: NOW,
      },
    ]);
  });

  it('exposes the accepted change to a sync from the cursor before it, never by item revision', () => {
    const sync = new SyncService(db);
    accepted(mutate(1, 1, { crossedOff: true }));

    const changes = sync.getChanges(H1, START_VERSION);

    expect(changes.items).toHaveLength(1);
    expect(changes.items[0]).toMatchObject({ id: ITEM, itemRevision: 2 });
    expect(changes.version).toBe(START_VERSION + 1);
    expect(sync.getChanges(H1, START_VERSION + 1).items).toEqual([]);
  });

  it('clears the cross-off time when crossedOff becomes false', () => {
    addItem('crossed', LIST_1, H1, 'Eggs', { crossedOffAt: 5 });

    accepted(mutate(1, 1, { crossedOff: false }, { itemId: 'crossed' }));

    expect(itemRow('crossed').crossedOffAt).toBeNull();
  });

  it('renames, updates the name key, and counts a suggestion use', () => {
    const response = accepted(mutate(1, 1, { name: 'Granny Smith' }));

    expect(response.appliedFields).toEqual(['name']);
    expect(itemRow(ITEM)).toMatchObject({
      name: 'Granny Smith',
      nameKey: 'granny smith',
    });
    expect(
      db
        .select()
        .from(itemSuggestion)
        .where(eq(itemSuggestion.nameKey, 'granny smith'))
        .get(),
    ).toMatchObject({ householdId: H1, useCount: 1, lastUsedAt: NOW });
  });

  it('accepts a case-only rename of the same item', () => {
    const response = accepted(mutate(1, 1, { name: 'APPLES' }));

    expect(response.appliedFields).toEqual(['name']);
    expect(itemRow(ITEM).name).toBe('APPLES');
  });

  it('applies both fields of a patch and journals them together', () => {
    const response = accepted(
      mutate(1, 1, { name: 'Pears', crossedOff: true }),
    );

    expect(response.appliedFields).toEqual(['name', 'crossedOff']);
    expect(response.itemRevision).toBe(2);
    expect(journal(ITEM)[0]?.fields).toBe('["name","crossedOff"]');
  });
});

describe('ItemService.mutate field merge', () => {
  it('keeps an intervening rename and applies a disjoint crossedOff from the old base', () => {
    accepted(mutate(1, 1, { name: 'Granny Smith apples' }));
    expect(itemRow(ITEM).name).toBe('Granny Smith Apples');

    const response = accepted(mutate(2, 1, { crossedOff: true }));

    expect(response.appliedFields).toEqual(['crossedOff']);
    expect(response.conflicts).toEqual([]);
    expect(response.itemRevision).toBe(3);
    expect(response.item.name).toBe('Granny Smith Apples');
    expect(response.item.crossedOffAt).not.toBeNull();
  });

  it('keeps the server name, applies the other field, and reports the conflict values', () => {
    accepted(mutate(1, 1, { name: 'Online name' }));

    const response = accepted(
      mutate(2, 1, { name: 'Offline name', crossedOff: true }),
    );

    expect(response.appliedFields).toEqual(['crossedOff']);
    expect(response.conflicts).toEqual([
      {
        field: 'name',
        attemptedValue: 'Offline Name',
        serverValue: 'Online Name',
      },
    ]);
    expect(response.item.name).toBe('Online Name');
    expect(response.itemRevision).toBe(3);
  });

  it('reports a crossedOff conflict with boolean attempted and server values', () => {
    accepted(mutate(1, 1, { crossedOff: true }));

    const response = accepted(mutate(2, 1, { crossedOff: false }));

    expect(response.conflicts).toEqual([
      { field: 'crossedOff', attemptedValue: false, serverValue: true },
    ]);
    expect(response.item.crossedOffAt).not.toBeNull();
  });

  it('records the outcome without any change when every field conflicts', () => {
    accepted(mutate(1, 1, { name: 'Online name' }));
    const versionBefore = counter();
    published.length = 0;

    const response = accepted(mutate(2, 1, { name: 'Offline name' }));

    expect(response.appliedFields).toEqual([]);
    expect(response.conflicts).toHaveLength(1);
    expect(response.itemRevision).toBe(2);
    expect(counter()).toBe(versionBefore);
    expect(published).toEqual([]);
    expect(journal(ITEM)).toHaveLength(1);
    expect(receipts()).toHaveLength(2);
  });

  it('applies a patch from a base equal to the current revision without conflicts', () => {
    accepted(mutate(1, 1, { name: 'Online name' }));

    const response = accepted(mutate(2, 2, { name: 'Newer name' }));

    expect(response.conflicts).toEqual([]);
    expect(response.item.name).toBe('Newer Name');
  });

  it('treats an intervening legacy whole-item PUT as a field change', () => {
    service.put(H1, LIST_1, ITEM, putBody('Renamed by legacy'));

    const response = accepted(mutate(1, 1, { name: 'Stale rename' }));

    expect(response.conflicts).toEqual([
      {
        field: 'name',
        attemptedValue: 'Stale Rename',
        serverValue: 'Renamed By Legacy',
      },
    ]);
  });

  it('rejects a rename onto another live item of the list and changes nothing', () => {
    addItem('bread', LIST_1, H1, 'Bread');
    const versionBefore = counter();

    expect(thrownStatus(() => mutate(1, 1, { name: 'bread' }))).toBe(409);

    expect(itemRow(ITEM)).toMatchObject({ name: 'Apples', itemRevision: 1 });
    expect(counter()).toBe(versionBefore);
    expect(receipts()).toEqual([]);
    expect(journal(ITEM)).toEqual([]);
  });
});

describe('ItemService.mutate no-op', () => {
  it('accepts matching values without advancing revision, version, journal or events', () => {
    const response = accepted(
      mutate(1, 1, { name: 'Apples', crossedOff: false }),
    );

    expect(response).toMatchObject({
      itemRevision: 1,
      version: START_VERSION,
      appliedFields: [],
      conflicts: [],
      replayed: false,
    });
    expect(counter()).toBe(START_VERSION);
    expect(journal(ITEM)).toEqual([]);
    expect(published).toEqual([]);
    expect(receipts()).toHaveLength(1);
  });

  it('returns the stored outcome with replayed true on retry and still does not advance', () => {
    mutate(1, 1, { crossedOff: false });

    const replay = accepted(mutate(1, 1, { crossedOff: false }));

    expect(replay).toMatchObject({
      replayed: true,
      itemRevision: 1,
      version: START_VERSION,
      appliedFields: [],
    });
    expect(counter()).toBe(START_VERSION);
    expect(journal(ITEM)).toEqual([]);
    expect(receipts()).toHaveLength(1);
  });
});

describe('ItemService.mutate idempotency', () => {
  it('applies a retried mutation once and replays the recorded outcome with current state', () => {
    accepted(mutate(1, 1, { crossedOff: true }));
    accepted(mutate(2, 2, { name: 'Later name' }));

    const replay = accepted(mutate(1, 1, { crossedOff: true }));

    expect(replay).toMatchObject({
      replayed: true,
      appliedFields: ['crossedOff'],
      conflicts: [],
      itemRevision: 3,
    });
    expect(replay.item.name).toBe('Later Name');
    expect(journal(ITEM)).toHaveLength(2);
    expect(counter()).toBe(START_VERSION + 2);
  });

  it('replays a retry against a receipt written before names were title-cased', () => {
    db.insert(itemMutationReceipt)
      .values({
        householdId: H1,
        mutationId: mutationId(5),
        itemId: ITEM,
        baseItemRevision: 1,
        changes: '{"name":"oat milk"}',
        appliedFields: '["name"]',
        conflicts: '[]',
        createdAt: NOW,
      })
      .run();

    const replay = accepted(mutate(5, 1, { name: 'oat milk' }));

    expect(replay).toMatchObject({ replayed: true, appliedFields: ['name'] });
    expect(journal(ITEM)).toEqual([]);
  });

  it('replays a recorded conflict with its original attempted and server values', () => {
    accepted(mutate(1, 1, { name: 'Online name' }));
    accepted(mutate(2, 1, { name: 'Offline name' }));
    accepted(mutate(3, 2, { name: 'Even newer' }));

    const replay = accepted(mutate(2, 1, { name: 'Offline name' }));

    expect(replay.replayed).toBe(true);
    expect(replay.conflicts).toEqual([
      {
        field: 'name',
        attemptedValue: 'Offline Name',
        serverValue: 'Online Name',
      },
    ]);
  });

  it('still replays after the journal is pruned and the base is expired', () => {
    accepted(mutate(1, 1, { crossedOff: true }));
    clock = NOW + 26 * HOUR;
    new MaintenanceService(db, () => clock).pruneItemJournal();

    const replay = accepted(mutate(1, 1, { crossedOff: true }));

    expect(replay.replayed).toBe(true);
    expect(journal(ITEM)).toEqual([]);
  });

  it('does not publish an event for a replay', () => {
    accepted(mutate(1, 1, { crossedOff: true }));
    published.length = 0;

    mutate(1, 1, { crossedOff: true });

    expect(published).toEqual([]);
  });

  it('replays a mutation whose item was soft-deleted afterwards', () => {
    accepted(mutate(1, 1, { crossedOff: true }));
    service.delete(H1, LIST_1, ITEM, iso(NOW));

    const replay = accepted(mutate(1, 1, { crossedOff: true }));

    expect(replay.replayed).toBe(true);
    expect(replay.item.deletedAt).not.toBeNull();
  });

  it.each([
    ['a different patch', 1, { crossedOff: false }, ITEM],
    ['a different patch field', 1, { name: 'Other' }, ITEM],
    ['a different base revision', 2, { crossedOff: true }, ITEM],
    ['a different item', 1, { crossedOff: true }, 'item-2'],
  ] as const)(
    'rejects reuse of a mutation id with %s and changes nothing',
    (_label, base, changes, itemId) => {
      addItem('item-2', LIST_1, H1, 'Milk');
      accepted(mutate(1, 1, { crossedOff: true }));
      const versionBefore = counter();
      const journalBefore = journal(ITEM);

      const result = rejected(mutate(1, base, changes, { itemId }));

      expect(result.code).toBe('MUTATION_ID_REUSED');
      expect(result.item.id).toBe(itemId);
      expect(counter()).toBe(versionBefore);
      expect(journal(ITEM)).toEqual(journalBefore);
      expect(receipts()).toHaveLength(1);
    },
  );

  it('keeps receipts independent per household for the same mutation id', () => {
    accepted(mutate(1, 1, { crossedOff: true }));

    const other = accepted(
      mutate(
        1,
        1,
        { crossedOff: true },
        { householdId: H2, listId: LIST_OTHER, itemId: ITEM_OTHER_HOUSEHOLD },
      ),
    );

    expect(other.replayed).toBe(false);
    expect(other.item.id).toBe(ITEM_OTHER_HOUSEHOLD);
    expect(receipts().map((r) => r.householdId)).toEqual([H1, H2]);
  });
});

describe('ItemService.mutate base revision', () => {
  beforeEach(() => {
    db.update(listItem)
      .set({ itemRevision: 6, prunedThroughItemRevision: 5 })
      .where(eq(listItem.id, ITEM))
      .run();
  });

  it('rejects a base below the pruning watermark with the current state and applies nothing', () => {
    const result = rejected(mutate(1, 4, { crossedOff: true }));

    expect(result).toMatchObject({
      code: 'BASE_VERSION_EXPIRED',
      itemRevision: 6,
      version: START_VERSION,
    });
    expect(result.item).toMatchObject({ id: ITEM, itemRevision: 6 });
    expect(itemRow(ITEM).crossedOffAt).toBeNull();
    expect(receipts()).toEqual([]);
    expect(counter()).toBe(START_VERSION);
  });

  it('accepts a base equal to the pruning watermark', () => {
    const response = accepted(mutate(1, 5, { crossedOff: true }));

    expect(response.itemRevision).toBe(7);
  });

  it('rejects a base ahead of the current revision and applies nothing', () => {
    const result = rejected(mutate(1, 7, { crossedOff: true }));

    expect(result).toMatchObject({
      code: 'BASE_VERSION_AHEAD',
      itemRevision: 6,
      version: START_VERSION,
    });
    expect(itemRow(ITEM).crossedOffAt).toBeNull();
    expect(receipts()).toEqual([]);
  });

  it('accepts a retry of a rejected mutation once the base is valid', () => {
    rejected(mutate(1, 4, { crossedOff: true }));

    const response = accepted(mutate(1, 6, { crossedOff: true }));

    expect(response.replayed).toBe(false);
  });
});

describe('ItemService.mutate authorization and lookup', () => {
  it('returns 404 for a missing item', () => {
    expect(
      thrownStatus(() =>
        mutate(1, 1, { crossedOff: true }, { itemId: 'nope' }),
      ),
    ).toBe(404);
  });

  it('returns 404 for a soft-deleted item without a receipt', () => {
    service.delete(H1, LIST_1, ITEM, iso(NOW));

    expect(thrownStatus(() => mutate(1, 1, { crossedOff: true }))).toBe(404);
    expect(receipts()).toEqual([]);
  });

  it('returns 404 for a soft-deleted list of the household', () => {
    addList('gone', H1, 5);

    expect(
      thrownStatus(() =>
        mutate(1, 1, { crossedOff: true }, { listId: 'gone' }),
      ),
    ).toBe(404);
  });

  it('returns 403 for a list of another household before any item lookup', () => {
    const queries = recordQueries();

    expect(
      thrownStatus(() =>
        mutate(
          1,
          1,
          { crossedOff: true },
          { listId: LIST_OTHER, itemId: ITEM_OTHER_HOUSEHOLD },
        ),
      ),
    ).toBe(403);
    expect(touching(queries, 'list_item')).toEqual([]);
    expect(touching(queries, 'item_change')).toEqual([]);
    expect(touching(queries, 'item_mutation_receipt')).toEqual([]);
    expect(itemRow(ITEM_OTHER_HOUSEHOLD).itemRevision).toBe(1);
    expect(receipts()).toEqual([]);
  });

  it("returns 404, as for a missing item, for another household's item addressed through an own list", () => {
    const missing = thrownStatus(() =>
      mutate(1, 1, { crossedOff: true }, { itemId: 'nope' }),
    );
    const queries = recordQueries();

    const status = thrownStatus(() =>
      mutate(1, 1, { crossedOff: true }, { itemId: ITEM_OTHER_HOUSEHOLD }),
    );

    expect(status).toBe(404);
    expect(status).toBe(missing);
    const itemReads = touching(queries, 'list_item');
    expect(itemReads).toHaveLength(1);
    expect(itemReads[0]?.sql).toContain('"household_id" = ?');
    expect(itemReads[0]?.sql).toContain('"list_id" = ?');
    expect(itemReads[0]?.params).toEqual([ITEM_OTHER_HOUSEHOLD, H1, LIST_1]);
    expect(touching(queries, 'item_change')).toEqual([]);
    expect(touching(queries, 'item_mutation_receipt')).toEqual([]);
    expect(itemRow(ITEM_OTHER_HOUSEHOLD).crossedOffAt).toBeNull();
    expect(receipts()).toEqual([]);
  });

  it('makes one household, list and item scoped item read for a missing item and reads no journal or receipt', () => {
    const queries = recordQueries();

    expect(
      thrownStatus(() =>
        mutate(1, 1, { crossedOff: true }, { itemId: 'nope' }),
      ),
    ).toBe(404);

    const itemReads = touching(queries, 'list_item');
    expect(itemReads).toHaveLength(1);
    expect(itemReads[0]?.params).toEqual(['nope', H1, LIST_1]);
    expect(touching(queries, 'item_change')).toEqual([]);
    expect(touching(queries, 'item_mutation_receipt')).toEqual([]);
  });

  it('scopes the item lookup and the update to the household and list', () => {
    const queries = recordQueries();

    accepted(mutate(1, 1, { crossedOff: true }));

    const itemQueries = touching(queries, 'list_item');
    const select = itemQueries.find((q) => q.sql.startsWith('select'));
    const update = itemQueries.find((q) => q.sql.startsWith('update'));
    expect(select?.params).toEqual(expect.arrayContaining([ITEM, H1, LIST_1]));
    expect(update?.sql).toContain('"household_id" = ?');
    expect(update?.sql).toContain('"list_id" = ?');
    expect(update?.params).toEqual(expect.arrayContaining([ITEM, H1, LIST_1]));
  });

  it('returns 403 for a household that does not own the addressed list', () => {
    expect(
      thrownStatus(() =>
        mutate(1, 1, { crossedOff: true }, { householdId: H2 }),
      ),
    ).toBe(403);
    expect(itemRow(ITEM).crossedOffAt).toBeNull();
  });

  it('returns the same 404 as for a missing item for an item of another list of the household', () => {
    const missing = thrownStatus(() =>
      mutate(1, 1, { crossedOff: true }, { listId: LIST_2, itemId: 'nope' }),
    );
    const queries = recordQueries();

    const status = thrownStatus(() =>
      mutate(1, 1, { crossedOff: true }, { listId: LIST_2 }),
    );

    expect(status).toBe(404);
    expect(status).toBe(missing);
    const itemReads = touching(queries, 'list_item');
    expect(itemReads).toHaveLength(1);
    expect(itemReads[0]?.params).toEqual([ITEM, H1, LIST_2]);
    expect(touching(queries, 'item_change')).toEqual([]);
    expect(touching(queries, 'item_mutation_receipt')).toEqual([]);
    expect(itemRow(ITEM)).toMatchObject({
      crossedOffAt: null,
      itemRevision: 1,
    });
    expect(receipts()).toEqual([]);
  });

  it("ignores another household's journal when computing conflicts", () => {
    db.insert(itemChange)
      .values({
        itemId: ITEM,
        householdId: H2,
        itemRevision: 5,
        mutationId: 'foreign',
        fields: '["name"]',
        createdAt: NOW,
      })
      .run();

    const response = accepted(mutate(1, 1, { name: 'Mine' }));

    expect(response.conflicts).toEqual([]);
    expect(response.appliedFields).toEqual(['name']);
  });
});

describe('ItemService.mutate atomicity', () => {
  const assertUntouched = (versionBefore: number) => {
    expect(itemRow(ITEM)).toMatchObject({
      crossedOffAt: null,
      itemRevision: 1,
      version: START_VERSION,
    });
    expect(counter()).toBe(versionBefore);
    expect(journal(ITEM)).toEqual([]);
    expect(receipts()).toEqual([]);
    expect(published).toEqual([]);
  };

  it('rolls back the row, version, journal and receipt when the journal write fails', () => {
    db.$client.exec(
      "CREATE TRIGGER fail_journal BEFORE INSERT ON item_change BEGIN SELECT RAISE(ABORT, 'journal failed'); END",
    );

    expect(() => mutate(1, 1, { crossedOff: true })).toThrow('journal failed');

    assertUntouched(START_VERSION);
  });

  it('rolls back the row, version and journal when the receipt write fails', () => {
    db.$client.exec(
      "CREATE TRIGGER fail_receipt BEFORE INSERT ON item_mutation_receipt BEGIN SELECT RAISE(ABORT, 'receipt failed'); END",
    );

    expect(() => mutate(1, 1, { crossedOff: true })).toThrow('receipt failed');

    assertUntouched(START_VERSION);
  });
});

describe('ItemService.put item revision', () => {
  it('creates an item at revision 1 with no journal entry', () => {
    const result = service.put(H1, LIST_1, 'new-item', putBody('Bread'));

    expect(result.item.itemRevision).toBe(1);
    expect(journal('new-item')).toEqual([]);
  });

  it('advances the revision and journals the changed fields on a rename', () => {
    const result = service.put(H1, LIST_1, ITEM, putBody('Granny Smith'));

    expect(result.item.itemRevision).toBe(2);
    expect(result.item.version).toBe(START_VERSION + 1);
    expect(journal(ITEM)).toMatchObject([
      { itemRevision: 2, fields: '["name"]', householdId: H1, createdAt: NOW },
    ]);
    expect(journal(ITEM)[0]?.mutationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('journals both fields when a PUT changes name and crossedOff', () => {
    service.put(H1, LIST_1, ITEM, putBody('Pears', true));

    expect(journal(ITEM)[0]?.fields).toBe('["name","crossedOff"]');
  });

  it('keeps the revision and journal when a PUT only revives a deleted item', () => {
    service.delete(H1, LIST_1, ITEM, iso(NOW));

    const result = service.put(H1, LIST_1, ITEM, putBody('Apples'));

    expect(result.applied).toBe(true);
    expect(result.item.itemRevision).toBe(1);
    expect(journal(ITEM)).toEqual([]);
  });

  it('keeps the revision when the PUT is an ignored no-op', () => {
    const result = service.put(H1, LIST_1, ITEM, putBody('Apples'));

    expect(result.applied).toBe(false);
    expect(result.item.itemRevision).toBe(1);
    expect(journal(ITEM)).toEqual([]);
  });

  it('advances the revision and journals crossedOff when a same-name create merges into a live item', () => {
    const result = service.put(
      H1,
      LIST_1,
      'duplicate',
      putBody('apples', true),
    );

    expect(result.mergedFromId).toBe('duplicate');
    expect(result.item.itemRevision).toBe(2);
    expect(journal(ITEM)).toMatchObject([
      { itemRevision: 2, fields: '["crossedOff"]' },
    ]);
  });

  it('does not touch the revision when soft-deleting', () => {
    service.delete(H1, LIST_1, ITEM, iso(NOW));

    expect(itemRow(ITEM).itemRevision).toBe(1);
    expect(journal(ITEM)).toEqual([]);
  });
});

describe('ItemService.put authorization and lookup', () => {
  const put = (
    itemId: string,
    body: PutItemBody,
    target: { householdId?: string; listId?: string } = {},
  ) =>
    service.put(
      target.householdId ?? H1,
      target.listId ?? LIST_1,
      itemId,
      body,
    );

  const itemCount = () => db.select().from(listItem).all().length;

  it('returns 403 for a list of another household before any item, journal or receipt lookup', () => {
    const queries = recordQueries();

    expect(
      thrownStatus(() =>
        put(ITEM_OTHER_HOUSEHOLD, putBody('Plums'), { listId: LIST_OTHER }),
      ),
    ).toBe(403);

    expect(touching(queries, 'list_item')).toEqual([]);
    expect(touching(queries, 'item_change')).toEqual([]);
    expect(touching(queries, 'item_mutation_receipt')).toEqual([]);
    expect(itemRow(ITEM_OTHER_HOUSEHOLD).name).toBe('Pears');
  });

  it("returns 404 for another household's item id addressed through an own list and changes nothing", () => {
    const queries = recordQueries();

    const status = thrownStatus(() =>
      put(ITEM_OTHER_HOUSEHOLD, putBody('Plums', true)),
    );

    expect(status).toBe(404);
    const itemSelects = touching(queries, 'list_item').filter((q) =>
      q.sql.startsWith('select'),
    );
    expect(itemSelects[0]?.sql).toContain('"household_id" = ?');
    expect(itemSelects[0]?.sql).toContain('"list_id" = ?');
    expect(itemSelects[0]?.params).toEqual([ITEM_OTHER_HOUSEHOLD, H1, LIST_1]);
    expect(itemRow(ITEM_OTHER_HOUSEHOLD)).toMatchObject({
      householdId: H2,
      listId: LIST_OTHER,
      name: 'Pears',
      crossedOffAt: null,
      itemRevision: 1,
    });
    expect(itemCount()).toBe(2);
    expect(journal(ITEM_OTHER_HOUSEHOLD)).toEqual([]);
    expect(counter()).toBe(START_VERSION);
    expect(published).toEqual([]);
    expect(db.select().from(itemSuggestion).all()).toEqual([]);
  });

  it('returns 404 for an item id of another list of the household and changes nothing', () => {
    const status = thrownStatus(() =>
      put(ITEM, putBody('Apples', true), { listId: LIST_2 }),
    );

    expect(status).toBe(404);
    expect(itemRow(ITEM)).toMatchObject({
      listId: LIST_1,
      crossedOffAt: null,
      itemRevision: 1,
    });
    expect(itemCount()).toBe(2);
    expect(journal(ITEM)).toEqual([]);
    expect(counter()).toBe(START_VERSION);
    expect(published).toEqual([]);
  });

  it('answers a foreign item id and an own-household other-list item id with the same status and body', () => {
    const errorOf = (fn: () => unknown) => {
      try {
        fn();
      } catch (err) {
        return err as HTTPException;
      }
      throw new Error('expected the put to throw');
    };

    const foreign = errorOf(() => put(ITEM_OTHER_HOUSEHOLD, putBody('Plums')));
    const otherList = errorOf(() =>
      put(ITEM, putBody('Plums'), { listId: LIST_2 }),
    );

    expect(foreign.status).toBe(404);
    expect(otherList.status).toBe(404);
    expect(foreign.message).toBe(otherList.message);
  });

  it.each([
    ['a foreign item id', ITEM_OTHER_HOUSEHOLD, LIST_1],
    ['an other-list item id', ITEM, LIST_2],
  ])(
    'answers a same-name create with %s like a missing-scope id and leaves the local item untouched',
    async (_label, id, listId) => {
      addItem('local-pears', listId, H1, 'Pears');
      const errorOf = (fn: () => unknown) => {
        try {
          fn();
        } catch (err) {
          return err as HTTPException;
        }
        throw new Error('expected the put to throw');
      };
      const items = db.select().from(listItem).all();
      const suggestions = db.select().from(itemSuggestion).all();

      const collided = errorOf(() =>
        put(id, putBody('pears', true), { listId }),
      );
      const plain = errorOf(() => put(id, putBody('Plums'), { listId }));

      expect(collided.status).toBe(404);
      expect(collided.status).toBe(plain.status);
      expect(await collided.getResponse().text()).toBe(
        await plain.getResponse().text(),
      );
      expect(db.select().from(listItem).all()).toEqual(items);
      expect(itemRow('local-pears')).toMatchObject({
        crossedOffAt: null,
        version: START_VERSION,
        itemRevision: 1,
      });
      expect(counter()).toBe(START_VERSION);
      expect(db.select().from(itemChange).all()).toEqual([]);
      expect(db.select().from(itemSuggestion).all()).toEqual(suggestions);
      expect(published).toEqual([]);
    },
  );

  it('merges an unused id with a same-name local item as before and leaves no candidate row', () => {
    const result = put('unused', putBody('apples', true));

    expect(result).toMatchObject({
      created: false,
      applied: true,
      mergedFromId: 'unused',
    });
    expect(result.item).toMatchObject({
      id: ITEM,
      name: 'Apples',
      itemRevision: 2,
      version: START_VERSION + 1,
    });
    expect(
      db.select().from(listItem).where(eq(listItem.id, 'unused')).all(),
    ).toEqual([]);
    expect(counter()).toBe(START_VERSION + 1);
    expect(journal(ITEM)).toMatchObject([
      { itemRevision: 2, fields: '["crossedOff"]' },
    ]);
    expect(db.select().from(itemSuggestion).all()).toEqual([]);
    expect(published).toEqual([START_VERSION + 1]);
  });

  it('does not advance the cursor or leave a candidate when the same-name merge is a no-op', () => {
    const before = db.select().from(listItem).all();

    const result = put('unused', putBody('apples', false));

    expect(result).toMatchObject({
      created: false,
      applied: false,
      mergedFromId: 'unused',
    });
    expect(db.select().from(listItem).all()).toEqual(before);
    expect(counter()).toBe(START_VERSION);
    expect(published).toEqual([]);
  });

  it('creates an item for an unused id on an authorized list under exactly one version', () => {
    const result = put('fresh', putBody('Bread'));

    expect(result).toMatchObject({ created: true, applied: true });
    expect(result.item).toMatchObject({
      id: 'fresh',
      name: 'Bread',
      version: START_VERSION + 1,
      itemRevision: 1,
      deletedAt: null,
    });
    expect(itemRow('fresh')).toMatchObject({
      householdId: H1,
      listId: LIST_1,
      createdAt: NOW,
      deletedAt: null,
    });
    expect(counter()).toBe(START_VERSION + 1);
    expect(journal('fresh')).toEqual([]);
    expect(db.select().from(itemSuggestion).all()).toMatchObject([
      { householdId: H1, nameKey: 'bread', useCount: 1 },
    ]);
    expect(published).toEqual([START_VERSION + 1]);
  });

  it('never reads a list item by id alone, even when the id is taken elsewhere', () => {
    addItem('local-pears', LIST_1, H1, 'Pears');
    const queries = recordQueries();

    thrownStatus(() => put(ITEM_OTHER_HOUSEHOLD, putBody('pears')));

    const selects = touching(queries, 'list_item').filter((q) =>
      q.sql.startsWith('select'),
    );
    expect(selects.length).toBeGreaterThan(0);
    for (const select of selects) {
      expect(select.sql).toContain('"list_id" = ?');
      expect(select.params).not.toEqual([ITEM_OTHER_HOUSEHOLD]);
    }
    const reservation = touching(queries, 'list_item').filter((q) =>
      q.sql.startsWith('insert'),
    );
    expect(reservation).toHaveLength(1);
    expect(reservation[0]?.sql).toMatch(/on conflict \(.*"id".*\) do nothing/);
  });

  it('still updates an existing item of the addressed list', () => {
    const result = put(ITEM, putBody('Granny Smith'));

    expect(result).toMatchObject({ created: false, applied: true });
    expect(itemRow(ITEM).name).toBe('Granny Smith');
  });

  it('returns 404 for a soft-deleted list of the household', () => {
    addList('gone', H1, 5);

    expect(
      thrownStatus(() => put('fresh', putBody('Bread'), { listId: 'gone' })),
    ).toBe(404);
    expect(itemCount()).toBe(2);
  });
});

describe('ItemService favourite', () => {
  const at = (clock: string) => Date.parse(`2026-11-13T${clock}.000Z`);
  const T1001 = at('10:01:00');
  const T1001_30 = at('10:01:30');
  const T1002 = at('10:02:00');
  const T1003 = at('10:03:00');

  function favMutate(
    n: number,
    baseItemRevision: number,
    favorite: boolean,
    favoriteChangedAt: number,
    extra: ItemMutationBody['changes'] = {},
    target: { householdId?: string; listId?: string; itemId?: string } = {},
  ): ItemMutationResult {
    return service.mutate(
      target.householdId ?? H1,
      target.listId ?? LIST_1,
      target.itemId ?? ITEM,
      {
        mutationId: mutationId(n),
        baseItemRevision,
        changes: { ...extra, favorite },
        favoriteChangedAt: iso(favoriteChangedAt),
      },
    );
  }

  function putFav(
    itemId: string,
    name: string,
    options: { favorite?: boolean; crossedOff?: boolean; at?: number } = {},
  ) {
    return service.put(H1, LIST_1, itemId, {
      name,
      crossedOff: options.crossedOff ?? false,
      ...(options.favorite !== undefined && { favorite: options.favorite }),
      changedAt: iso(options.at ?? NOW),
    });
  }

  function setFavorite(id: string, favorite: boolean, intentAt: number | null) {
    db.update(listItem)
      .set({ favorite, favoriteIntentAt: intentAt })
      .where(eq(listItem.id, id))
      .run();
  }

  describe('mutation', () => {
    it('applies a favourite change as one field change and leaves name, cross-off and suggestions alone', () => {
      addItem('crossed', LIST_1, H1, 'Eggs', { crossedOffAt: 5 });

      const response = accepted(
        favMutate(1, 1, true, T1001, {}, { itemId: 'crossed' }),
      );

      expect(response).toMatchObject({
        appliedFields: ['favorite'],
        conflicts: [],
        itemRevision: 2,
        version: START_VERSION + 1,
        replayed: false,
      });
      expect(response.item).toMatchObject({
        id: 'crossed',
        name: 'Eggs',
        crossedOffAt: iso(5),
        favorite: true,
      });
      expect(itemRow('crossed')).toMatchObject({
        name: 'Eggs',
        nameKey: 'eggs',
        crossedOffAt: 5,
        favorite: true,
        favoriteIntentAt: T1001,
      });
      expect(db.select().from(itemSuggestion).all()).toEqual([]);
      expect(counter()).toBe(START_VERSION + 1);
      expect(published).toEqual([START_VERSION + 1]);
    });

    it('writes the journal entry and a receipt that records the intent time', () => {
      accepted(favMutate(1, 1, true, T1001));

      expect(journal(ITEM)).toMatchObject([
        { itemRevision: 2, fields: '["favorite"]', mutationId: mutationId(1) },
      ]);
      expect(receipts()).toMatchObject([
        {
          changes: `{"favorite":true,"favoriteChangedAt":${T1001}}`,
          appliedFields: '["favorite"]',
          conflicts: '[]',
        },
      ]);
    });

    it('unfavourites a favourite item', () => {
      setFavorite(ITEM, true, T1001);

      const response = accepted(favMutate(1, 1, false, T1002));

      expect(response.appliedFields).toEqual(['favorite']);
      expect(response.item.favorite).toBe(false);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: T1002,
      });
    });

    it.each(['rename', 'cross off'] as const)(
      'keeps both a %s and a favourite from the same base, in either arrival order',
      (kind) => {
        const other: ItemMutationBody['changes'] =
          kind === 'rename' ? { name: 'Granny Smith' } : { crossedOff: true };
        const arrivals = [
          () => mutate(1, 1, other),
          () => favMutate(2, 1, true, T1001),
        ];
        for (const arrival of [arrivals, [...arrivals].reverse()]) {
          db.update(listItem)
            .set({
              name: 'Apples',
              nameKey: 'apples',
              crossedOffAt: null,
              favorite: false,
              favoriteIntentAt: null,
              itemRevision: 1,
            })
            .where(eq(listItem.id, ITEM))
            .run();
          db.delete(itemMutationReceipt).run();
          db.delete(itemChange).run();

          const results = arrival.map((run) => accepted(run()));

          expect(results.flatMap((r) => r.conflicts)).toEqual([]);
          expect(itemRow(ITEM)).toMatchObject({
            name: kind === 'rename' ? 'Granny Smith' : 'Apples',
            crossedOffAt: kind === 'rename' ? null : NOW,
            favorite: true,
            itemRevision: 3,
          });
        }
      },
    );

    it('changes favorite with a rename in one request under one version and one journal entry', () => {
      const response = accepted(
        favMutate(1, 1, true, T1001, { name: 'Pears' }),
      );

      expect(response.appliedFields).toEqual(['name', 'favorite']);
      expect(response.itemRevision).toBe(2);
      expect(counter()).toBe(START_VERSION + 1);
      expect(journal(ITEM)).toMatchObject([{ fields: '["name","favorite"]' }]);
    });

    it('does not change favorite for a rename or cross-off only request', () => {
      setFavorite(ITEM, true, T1001);

      accepted(mutate(1, 1, { name: 'Pears' }));
      accepted(mutate(2, 2, { crossedOff: true }));

      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1001,
      });
    });

    it('accepts a stale request that equals the server value without a conflict, a version change or a journal entry', () => {
      accepted(favMutate(1, 1, true, T1001));
      const before = { counter: counter(), published: [...published] };

      const response = accepted(favMutate(2, 1, true, T1003));

      expect(response).toMatchObject({
        appliedFields: [],
        conflicts: [],
        itemRevision: 2,
        version: START_VERSION + 1,
        replayed: false,
      });
      expect(response.item.favorite).toBe(true);
      expect(counter()).toBe(before.counter);
      expect(published).toEqual(before.published);
      expect(journal(ITEM)).toHaveLength(1);
      expect(receipts()).toHaveLength(2);
    });

    it('does not advance the ordering metadata for a stale or current repeated favourite', () => {
      accepted(favMutate(1, 1, true, T1001));

      accepted(favMutate(2, 1, true, T1003));
      accepted(favMutate(3, 2, true, T1003));

      expect(itemRow(ITEM).favoriteIntentAt).toBe(T1001);
    });

    it('applies a later stale differing favourite without a conflict, advancing the version once', () => {
      accepted(favMutate(1, 1, true, T1001));

      const response = accepted(favMutate(2, 1, false, T1003));

      expect(response).toMatchObject({
        appliedFields: ['favorite'],
        conflicts: [],
        itemRevision: 3,
        version: START_VERSION + 2,
      });
      expect(response.item.favorite).toBe(false);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: T1003,
      });
      expect(journal(ITEM)).toHaveLength(2);
    });

    it('acknowledges an older stale differing favourite without a conflict, a change or a version', () => {
      accepted(favMutate(1, 1, true, T1002));
      const before = { counter: counter(), published: [...published] };

      const response = accepted(favMutate(2, 1, false, T1001));

      expect(response).toMatchObject({
        appliedFields: [],
        conflicts: [],
        itemRevision: 2,
        version: START_VERSION + 1,
        replayed: false,
      });
      expect(response.item.favorite).toBe(true);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1002,
        itemRevision: 2,
      });
      expect(counter()).toBe(before.counter);
      expect(published).toEqual(before.published);
      expect(journal(ITEM)).toHaveLength(1);
      expect(receipts()[1]).toMatchObject({
        appliedFields: '[]',
        conflicts: '[]',
      });
    });

    it('replays the acknowledgement of a superseded favourite without a conflict or a version', () => {
      accepted(favMutate(1, 1, true, T1002));
      accepted(favMutate(2, 1, false, T1001));
      const countBefore = counter();

      const replay = accepted(favMutate(2, 1, false, T1001));

      expect(replay).toMatchObject({
        replayed: true,
        appliedFields: [],
        conflicts: [],
      });
      expect(counter()).toBe(countBefore);
    });

    it('applies a stale rename and a later favourite while keeping a conflicting rename reported', () => {
      accepted(favMutate(1, 1, true, T1001, { name: 'Online name' }));

      const response = accepted(
        favMutate(2, 1, false, T1003, { name: 'Pears' }),
      );

      expect(response.appliedFields).toEqual(['favorite']);
      expect(response.conflicts).toEqual([
        { field: 'name', attemptedValue: 'Pears', serverValue: 'Online Name' },
      ]);
      expect(itemRow(ITEM)).toMatchObject({
        name: 'Online Name',
        favorite: false,
      });
    });

    it('applies a rename and acknowledges a superseded favourite from one stale request', () => {
      accepted(favMutate(1, 1, true, T1002));

      const response = accepted(
        favMutate(2, 1, false, T1001, { name: 'Pears' }),
      );

      expect(response.appliedFields).toEqual(['name']);
      expect(response.conflicts).toEqual([]);
      expect(itemRow(ITEM)).toMatchObject({ name: 'Pears', favorite: true });
    });

    it.each<[string, ItemMutationBody['changes']]>([
      ['name', { name: 'Online name' }],
      ['crossedOff', { crossedOff: true }],
    ])(
      'accepts a stale %s change equal to the server value without a conflict, a version or a journal entry',
      (_field, change) => {
        accepted(mutate(1, 1, change));
        const countBefore = counter();
        published.length = 0;

        const response = accepted(mutate(2, 1, change));

        expect(response).toMatchObject({
          appliedFields: [],
          conflicts: [],
          itemRevision: 2,
          version: countBefore,
        });
        expect(counter()).toBe(countBefore);
        expect(published).toEqual([]);
        expect(journal(ITEM)).toHaveLength(1);
      },
    );

    it('does not advance the ordering metadata for a no-op favourite', () => {
      setFavorite(ITEM, true, T1001);

      const response = accepted(favMutate(1, 1, true, T1003));

      expect(response.appliedFields).toEqual([]);
      expect(itemRow(ITEM).favoriteIntentAt).toBe(T1001);
      expect(counter()).toBe(START_VERSION);
      expect(journal(ITEM)).toEqual([]);
    });

    it('records an explicit unfavourite on a non-favourite item without changing state or version', () => {
      const response = accepted(favMutate(1, 1, false, T1002));

      expect(response).toMatchObject({
        appliedFields: [],
        conflicts: [],
        itemRevision: 1,
        version: START_VERSION,
      });
      expect(response.item).toMatchObject({
        favorite: false,
        version: START_VERSION,
        itemRevision: 1,
      });
      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: T1002,
        version: START_VERSION,
        itemRevision: 1,
        updatedAt: 1,
      });
      expect(counter()).toBe(START_VERSION);
      expect(published).toEqual([]);
      expect(journal(ITEM)).toEqual([]);
      expect(receipts()).toHaveLength(1);
    });

    it('records the explicit unfavourite also when the request is stale against a newer change', () => {
      accepted(mutate(1, 1, { name: 'Pears' }));

      accepted(favMutate(2, 1, false, T1002));

      expect(itemRow(ITEM)).toMatchObject({
        favoriteIntentAt: T1002,
        itemRevision: 2,
      });
    });

    it('does not record an intent when the request omits favorite', () => {
      accepted(mutate(1, 1, { name: 'Pears' }));
      accepted(mutate(2, 2, { crossedOff: true }));

      expect(itemRow(ITEM).favoriteIntentAt).toBeNull();
      expect(itemRow(ITEM).favorite).toBe(false);
    });

    it('does not acknowledge an unfavourite whose intent cannot be stored', () => {
      db.$client.exec(
        "CREATE TRIGGER fail_intent BEFORE UPDATE OF favorite_intent_at ON list_item BEGIN SELECT RAISE(ABORT, 'intent failed'); END",
      );

      expect(() => favMutate(1, 1, false, T1002)).toThrow('intent failed');

      expect(itemRow(ITEM).favoriteIntentAt).toBeNull();
      expect(receipts()).toEqual([]);
      expect(published).toEqual([]);
    });

    it('rolls back a favourite change when the receipt cannot be written', () => {
      db.$client.exec(
        "CREATE TRIGGER fail_receipt BEFORE INSERT ON item_mutation_receipt BEGIN SELECT RAISE(ABORT, 'receipt failed'); END",
      );

      expect(() => favMutate(1, 1, true, T1001)).toThrow('receipt failed');

      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: null,
        itemRevision: 1,
      });
      expect(journal(ITEM)).toEqual([]);
    });
  });

  describe('ordering of intents', () => {
    it('lets a later explicit unfavourite recorded first beat an older favourite arriving after it, with no review', () => {
      accepted(favMutate(1, 1, false, T1002));

      const response = accepted(favMutate(2, 1, true, T1001_30));

      expect(response).toMatchObject({
        appliedFields: [],
        conflicts: [],
        version: START_VERSION,
      });
      expect(response.item.favorite).toBe(false);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: T1002,
      });
      expect(counter()).toBe(START_VERSION);
    });

    it('lets a later favourite win over an older recorded unfavourite', () => {
      accepted(favMutate(1, 1, false, T1001));

      const response = accepted(favMutate(2, 1, true, T1002));

      expect(response.appliedFields).toEqual(['favorite']);
      expect(response.conflicts).toEqual([]);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1002,
      });
    });

    it('lets a later favourite applied first win over an older unfavourite arriving after it, with no review', () => {
      accepted(favMutate(1, 1, true, T1002));

      const response = accepted(favMutate(2, 1, false, T1001));

      expect(response.appliedFields).toEqual([]);
      expect(response.conflicts).toEqual([]);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1002,
      });
    });

    it('resolves equal timestamps to unfavourite when the favourite arrives first', () => {
      accepted(favMutate(1, 1, true, T1002));

      const response = accepted(favMutate(2, 1, false, T1002));

      expect(response.appliedFields).toEqual(['favorite']);
      expect(response.conflicts).toEqual([]);
      expect(itemRow(ITEM).favorite).toBe(false);
    });

    it('resolves equal timestamps to unfavourite when the unfavourite arrives first, with no review', () => {
      accepted(favMutate(1, 1, false, T1002));

      const response = accepted(favMutate(2, 1, true, T1002));

      expect(response).toMatchObject({ appliedFields: [], conflicts: [] });
      expect(itemRow(ITEM).favorite).toBe(false);
      expect(counter()).toBe(START_VERSION);
    });

    it.each([
      ['older first', T1001, T1002],
      ['newer first', T1002, T1001],
    ])(
      'keeps equal-valued favourite intents favourite whatever the arrival order (%s)',
      (_label, first, second) => {
        accepted(favMutate(1, 1, true, first));
        const response = accepted(favMutate(2, 1, true, second));

        expect(response.conflicts).toEqual([]);
        expect(response.appliedFields).toEqual([]);
        expect(itemRow(ITEM)).toMatchObject({
          favorite: true,
          favoriteIntentAt: first,
        });
      },
    );

    it('accepts a device action time far in the future without correcting the clock skew', () => {
      const future = NOW + 5 * HOUR;

      accepted(favMutate(1, 1, true, future));

      expect(itemRow(ITEM).favoriteIntentAt).toBe(future);
    });

    it('applies the first intent on a migrated item whatever its action time', () => {
      accepted(favMutate(1, 1, true, 0));

      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: 0,
      });
    });
  });

  describe('idempotency, missing history and lookup', () => {
    it('replays the stored answer for the same favourite mutation without a second version', () => {
      accepted(favMutate(1, 1, true, T1001));
      const countBefore = counter();

      const replay = accepted(favMutate(1, 1, true, T1001));

      expect(replay).toMatchObject({
        replayed: true,
        appliedFields: ['favorite'],
        conflicts: [],
      });
      expect(counter()).toBe(countBefore);
      expect(journal(ITEM)).toHaveLength(1);
    });

    it.each([
      ['another action time', () => favMutate(1, 1, true, T1002)],
      ['another value', () => favMutate(1, 1, false, T1001)],
    ])('rejects a reused mutation id with %s', (_label, run) => {
      accepted(favMutate(1, 1, true, T1001));

      expect(rejected(run()).code).toBe('MUTATION_ID_REUSED');
      expect(itemRow(ITEM).favoriteIntentAt).toBe(T1001);
    });

    it.each([true, false])(
      'rejects a favourite %s whose base is older than the retained history, keeping the value and recording nothing',
      (favorite) => {
        db.update(listItem)
          .set({ itemRevision: 6, prunedThroughItemRevision: 5 })
          .where(eq(listItem.id, ITEM))
          .run();

        const result = rejected(favMutate(1, 4, favorite, T1002));

        expect(result).toMatchObject({
          code: 'BASE_VERSION_EXPIRED',
          itemRevision: 6,
          version: START_VERSION,
        });
        expect(result.item.favorite).toBe(false);
        expect(itemRow(ITEM)).toMatchObject({
          favorite: false,
          favoriteIntentAt: null,
          itemRevision: 6,
        });
        expect(receipts()).toEqual([]);
        expect(counter()).toBe(START_VERSION);
        expect(published).toEqual([]);
      },
    );

    it('answers 404 to a late favourite update for a deleted item and does not resurrect it', () => {
      setFavorite(ITEM, true, T1001);
      service.delete(H1, LIST_1, ITEM, iso(NOW));
      const countBefore = counter();

      expect(thrownStatus(() => favMutate(1, 1, true, T1003))).toBe(404);

      expect(itemRow(ITEM)).toMatchObject({
        deletedAt: NOW,
        favorite: false,
        favoriteIntentAt: null,
      });
      expect(receipts()).toEqual([]);
      expect(counter()).toBe(countBefore);
    });

    it('answers 403 for a list of another household before any item lookup', () => {
      const queries = recordQueries();

      expect(
        thrownStatus(() =>
          favMutate(
            1,
            1,
            true,
            T1001,
            {},
            { listId: LIST_OTHER, itemId: ITEM_OTHER_HOUSEHOLD },
          ),
        ),
      ).toBe(403);

      expect(touching(queries, 'list_item')).toEqual([]);
      expect(itemRow(ITEM_OTHER_HOUSEHOLD).favorite).toBe(false);
    });

    it.each([
      ['an item of another household', ITEM_OTHER_HOUSEHOLD],
      ['an unknown item', 'no-such-item'],
    ])(
      'answers 404 for %s through an own list and changes nothing',
      (_l, id) => {
        expect(
          thrownStatus(() => favMutate(1, 1, true, T1001, {}, { itemId: id })),
        ).toBe(404);

        expect(itemRow(ITEM_OTHER_HOUSEHOLD)).toMatchObject({
          favorite: false,
          favoriteIntentAt: null,
        });
        expect(counter()).toBe(START_VERSION);
      },
    );
  });

  describe('legacy upsert', () => {
    it('defaults a new item to not favourite without an intent when favorite is omitted', () => {
      const result = putFav('new-item', 'Bread');

      expect(result).toMatchObject({ created: true, applied: true });
      expect(result.item.favorite).toBe(false);
      expect(itemRow('new-item')).toMatchObject({
        favorite: false,
        favoriteIntentAt: null,
      });
    });

    it('creates a favourite item at its creation time, unclamped, for an explicit true', () => {
      const result = putFav('new-item', 'Bread', {
        favorite: true,
        at: NOW + HOUR,
      });

      expect(result.item.favorite).toBe(true);
      expect(itemRow('new-item')).toMatchObject({
        favorite: true,
        favoriteIntentAt: NOW + HOUR,
        updatedAt: NOW,
      });
      expect(journal('new-item')).toEqual([]);
    });

    it('creates a non-favourite item for an explicit false and records no intent', () => {
      const result = putFav('new-item', 'Bread', {
        favorite: false,
        at: T1001,
      });

      expect(result.item.favorite).toBe(false);
      expect(itemRow('new-item').favoriteIntentAt).toBeNull();
    });

    it('preserves an existing favourite and its metadata when favorite is omitted', () => {
      setFavorite(ITEM, true, T1001);

      const result = putFav(ITEM, 'Granny Smith', { at: T1003 });

      expect(result.item.favorite).toBe(true);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1001,
      });
      expect(journal(ITEM)).toMatchObject([{ fields: '["name"]' }]);
    });

    it('treats an omitted favorite on a state-identical existing favourite as an ignored no-op', () => {
      setFavorite(ITEM, true, T1001);

      const result = putFav(ITEM, 'Apples');

      expect(result.applied).toBe(false);
      expect(itemRow(ITEM)).toMatchObject({ favorite: true, itemRevision: 1 });
      expect(counter()).toBe(START_VERSION);
    });

    it('applies an explicit favourite to an existing item whose name and cross-off are unchanged', () => {
      const result = putFav(ITEM, 'Apples', { favorite: true, at: T1001 });

      expect(result).toMatchObject({ created: false, applied: true });
      expect(result.item).toMatchObject({
        favorite: true,
        itemRevision: 2,
        version: START_VERSION + 1,
      });
      expect(journal(ITEM)).toMatchObject([{ fields: '["favorite"]' }]);
      expect(itemRow(ITEM).favoriteIntentAt).toBe(T1001);
      expect(db.select().from(itemSuggestion).all()).toEqual([]);
      expect(published).toEqual([START_VERSION + 1]);
    });

    it('journals a rename and a favourite together under one version', () => {
      putFav(ITEM, 'Pears', { favorite: true, at: T1001 });

      expect(journal(ITEM)).toMatchObject([{ fields: '["name","favorite"]' }]);
      expect(counter()).toBe(START_VERSION + 1);
    });

    it('orders the favourite by its own time when the rest of the write is stale', () => {
      addItem('stale', LIST_1, H1, 'Stale', { updatedAt: NOW });

      const result = putFav('stale', 'Other', {
        favorite: true,
        at: NOW - HOUR,
      });

      expect(result.applied).toBe(true);
      expect(itemRow('stale')).toMatchObject({
        name: 'Stale',
        favorite: true,
        favoriteIntentAt: NOW - HOUR,
        updatedAt: NOW,
      });
    });

    it('records an explicit unfavourite on a non-favourite item without a version or an applied write', () => {
      const result = putFav(ITEM, 'Apples', { favorite: false, at: T1002 });

      expect(result.applied).toBe(false);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: T1002,
        itemRevision: 1,
      });
      expect(counter()).toBe(START_VERSION);
      expect(published).toEqual([]);
    });

    it('unfavourites with a newer explicit false and ignores an older one', () => {
      setFavorite(ITEM, true, T1002);

      const older = putFav(ITEM, 'Apples', { favorite: false, at: T1001 });
      expect(older.applied).toBe(false);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1002,
      });

      const newer = putFav(ITEM, 'Apples', { favorite: false, at: T1003 });
      expect(newer).toMatchObject({ applied: true });
      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: T1003,
      });
      expect(journal(ITEM)).toMatchObject([{ fields: '["favorite"]' }]);
    });

    it('keeps a favourite when a same-name copy omits favorite', () => {
      setFavorite(ITEM, true, T1001);

      const result = putFav('dup', 'apples', { crossedOff: true });

      expect(result).toMatchObject({ applied: true, mergedFromId: 'dup' });
      expect(result.item).toMatchObject({ id: ITEM, favorite: true });
      expect(journal(ITEM)).toMatchObject([{ fields: '["crossedOff"]' }]);
      expect(itemRow(ITEM).favoriteIntentAt).toBe(T1001);
    });

    it('keeps a favourite when a same-name copy is created with an explicit false', () => {
      setFavorite(ITEM, true, T1001);

      const result = putFav('dup', 'apples', { favorite: false, at: T1003 });

      expect(result.applied).toBe(false);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1001,
      });
    });

    it('treats a same-name copy created as favourite for an already favourite item as a no-op', () => {
      setFavorite(ITEM, true, T1001);

      const result = putFav('dup', 'apples', { favorite: true, at: T1003 });

      expect(result).toMatchObject({ applied: false, mergedFromId: 'dup' });
      expect(itemRow(ITEM).favoriteIntentAt).toBe(T1001);
      expect(counter()).toBe(START_VERSION);
    });

    it('favourites a non-favourite item through a same-name copy created as favourite', () => {
      const result = putFav('dup', 'apples', { favorite: true, at: T1001 });

      expect(result).toMatchObject({ applied: true, mergedFromId: 'dup' });
      expect(result.item.favorite).toBe(true);
      expect(journal(ITEM)).toMatchObject([{ fields: '["favorite"]' }]);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1001,
      });
    });

    it('journals a cross-off and a favourite of a same-name copy together', () => {
      putFav('dup', 'apples', { favorite: true, crossedOff: true, at: T1001 });

      expect(journal(ITEM)).toMatchObject([
        { fields: '["crossedOff","favorite"]' },
      ]);
    });

    it('orders a stale same-name copy created as favourite by its own time', () => {
      db.update(listItem)
        .set({ updatedAt: NOW })
        .where(eq(listItem.id, ITEM))
        .run();

      const result = putFav('dup', 'apples', {
        favorite: true,
        at: NOW - HOUR,
      });

      expect(result.applied).toBe(true);
      expect(itemRow(ITEM)).toMatchObject({ favorite: true, updatedAt: NOW });
    });

    it('does not insert a row for the merged copy', () => {
      putFav('dup', 'apples', { favorite: true, at: T1001 });

      expect(
        db.select().from(listItem).where(eq(listItem.id, 'dup')).all(),
      ).toEqual([]);
    });

    it('answers 403 for an explicit favourite on a list of another household', () => {
      expect(
        thrownStatus(() =>
          service.put(H1, LIST_OTHER, ITEM_OTHER_HOUSEHOLD, {
            ...putBody('Pears'),
            favorite: true,
          }),
        ),
      ).toBe(403);
      expect(itemRow(ITEM_OTHER_HOUSEHOLD).favorite).toBe(false);
    });
  });

  describe('worked example: same-name copies and an explicit unfavourite', () => {
    const MILK = 'alex-milk';
    const alexUnfavourite = () =>
      favMutate(1, 1, false, T1002, {}, { itemId: MILK });

    it('ends not favourite when the copy and the 10:03 no-op arrive before the 10:02 unfavourite', () => {
      putFav(MILK, 'Milk', { favorite: true, at: T1001 });
      putFav('sam-milk', 'milk', { favorite: true, at: T1001_30 });
      const staleSam = putFav('sam-2-milk', 'MILK', {
        favorite: true,
        at: T1003,
      });

      expect(staleSam.applied).toBe(false);
      expect(itemRow(MILK)).toMatchObject({
        favorite: true,
        favoriteIntentAt: T1001,
      });

      const response = accepted(alexUnfavourite());

      expect(response.appliedFields).toEqual(['favorite']);
      expect(itemRow(MILK)).toMatchObject({
        favorite: false,
        favoriteIntentAt: T1002,
      });
    });

    it('ends not favourite when the 10:02 unfavourite arrives before the 10:01:30 copy', () => {
      putFav(MILK, 'Milk', { favorite: true, at: T1001 });
      accepted(alexUnfavourite());
      const countBefore = counter();

      const sam = putFav('sam-milk', 'milk', { favorite: true, at: T1001_30 });

      expect(sam).toMatchObject({ applied: false, mergedFromId: 'sam-milk' });
      expect(itemRow(MILK)).toMatchObject({
        favorite: false,
        favoriteIntentAt: T1002,
      });
      expect(counter()).toBe(countBefore);
    });
  });

  describe('tombstones and re-adding', () => {
    it('clears the favourite state when a favourite item is deleted', () => {
      setFavorite(ITEM, true, T1001);

      service.delete(H1, LIST_1, ITEM, iso(NOW));

      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: null,
        deletedAt: NOW,
      });
      const tombstone = new SyncService(db)
        .getChanges(H1, START_VERSION)
        .items.find((i) => i.id === ITEM)!;
      expect(tombstone).toMatchObject({ favorite: false, deletedAt: iso(NOW) });
    });

    it('keeps the favourite of a live item when a stale single delete is refused', () => {
      setFavorite(ITEM, true, T1001);
      db.update(listItem)
        .set({ updatedAt: NOW + 1000 })
        .run();

      const result = service.delete(H1, LIST_1, ITEM, iso(NOW));

      expect(result).toMatchObject({
        status: 'stale',
        item: { favorite: true, deletedAt: null },
      });
    });

    it('deletes favourite and non-favourite items in a batch of 500 and reports tombstones as not favourite', () => {
      const ids = Array.from({ length: 500 }, (_, i) => `bulk-${i}`);
      ids.forEach((id, i) =>
        addItem(id, LIST_1, H1, id, {
          favorite: i % 2 === 0,
          favoriteIntentAt: i % 2 === 0 ? T1001 : null,
        }),
      );

      service.deleteBatch(H1, LIST_1, ids, iso(NOW));

      const rows = db
        .select()
        .from(listItem)
        .all()
        .filter((r) => ids.includes(r.id));
      expect(rows).toHaveLength(500);
      expect(rows.every((r) => r.deletedAt === NOW && !r.favorite)).toBe(true);
      expect(rows.every((r) => r.favoriteIntentAt === null)).toBe(true);
      expect(counter()).toBe(START_VERSION + 1);
      const synced = new SyncService(db)
        .getChanges(H1, START_VERSION)
        .items.filter((i) => ids.includes(i.id));
      expect(synced).toHaveLength(500);
      expect(synced.every((i) => i.favorite === false)).toBe(true);
    });

    it('does not touch the items that are not in the batch', () => {
      setFavorite(ITEM, true, T1001);
      addItem('crossed', LIST_1, H1, 'Eggs', {
        crossedOffAt: 5,
        favorite: true,
      });

      service.deleteBatch(H1, LIST_1, ['crossed'], iso(NOW));

      expect(itemRow(ITEM)).toMatchObject({ favorite: true, deletedAt: null });
      expect(itemRow('crossed')).toMatchObject({
        favorite: false,
        deletedAt: NOW,
      });
    });

    it('creates an active non-favourite item when a deleted favourite is added again with the same name', () => {
      setFavorite(ITEM, true, T1001);
      service.delete(H1, LIST_1, ITEM, iso(NOW));

      const result = putFav('readded', 'Apples');

      expect(result).toMatchObject({ created: true, applied: true });
      expect(result.item.favorite).toBe(false);
      expect(itemRow('readded')).toMatchObject({
        favorite: false,
        favoriteIntentAt: null,
        deletedAt: null,
      });
    });

    it('restores a deleted favourite as an active non-favourite when the legacy upsert omits favorite', () => {
      setFavorite(ITEM, true, T1001);
      service.delete(H1, LIST_1, ITEM, iso(NOW));

      const result = putFav(ITEM, 'Apples');

      expect(result).toMatchObject({ created: false, applied: true });
      expect(result.item).toMatchObject({ favorite: false, deletedAt: null });
      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: null,
        deletedAt: null,
      });
    });

    it('does not carry a stored favourite of a tombstone row into the restore or its journal', () => {
      addItem('ghost', LIST_1, H1, 'Ghost', {
        deletedAt: NOW,
        updatedAt: NOW,
        favorite: true,
        favoriteIntentAt: T1001,
      });

      const result = putFav('ghost', 'Ghost');

      expect(result.item.favorite).toBe(false);
      expect(itemRow('ghost')).toMatchObject({
        favorite: false,
        favoriteIntentAt: null,
      });
      expect(journal('ghost')).toEqual([]);
    });

    it('restores as a favourite only for an explicit favourite in the restoring request', () => {
      service.delete(H1, LIST_1, ITEM, iso(NOW));

      const result = putFav(ITEM, 'Apples', { favorite: true });

      expect(result.item.favorite).toBe(true);
      expect(itemRow(ITEM)).toMatchObject({
        favorite: true,
        favoriteIntentAt: NOW,
        deletedAt: null,
      });
      expect(journal(ITEM)).toMatchObject([{ fields: '["favorite"]' }]);
    });

    it('does not resurrect a deleted item for a stale legacy write with a favourite', () => {
      service.delete(H1, LIST_1, ITEM, iso(NOW));
      const countBefore = counter();

      const result = putFav(ITEM, 'Apples', { favorite: true, at: NOW - HOUR });

      expect(result.applied).toBe(false);
      expect(result.item).toMatchObject({
        favorite: false,
        deletedAt: iso(NOW),
      });
      expect(itemRow(ITEM)).toMatchObject({
        favorite: false,
        favoriteIntentAt: null,
        deletedAt: NOW,
      });
      expect(counter()).toBe(countBefore);
    });
  });
});
