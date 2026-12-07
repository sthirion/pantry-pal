import { eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it } from 'vitest';
import { positionBetween } from '@pantry-pal/shared';
import type { ItemMoveBody } from '@pantry-pal/shared';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import {
  itemChange,
  itemMutationReceipt,
  listItem,
  shoppingList,
} from '../db/schema.js';
import { HouseholdEventHub } from '../realtime/household-event-hub.js';
import type { ItemMoveResult } from './item-move.js';
import { ItemService } from './item-service.js';

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const H1 = 'household-1';
const H2 = 'household-2';
const LIST_1 = 'list-1';
const LIST_2 = 'list-2';
const LIST_OTHER = 'list-other';
const MILK = 'item-milk';
const EGGS = 'item-eggs';
const BREAD = 'item-bread';
const iso = (ms: number) => new Date(ms).toISOString();
/** Device action time of the nth write: each is later than the one before, all before the server clock. */
const at = (n: number) => iso(NOW - 100_000 + n * 1000);
const rev = (n: number) =>
  `0192f0c2-2222-7000-8000-${n.toString(16).padStart(12, '0')}`;
const mutationId = (n: number) =>
  `0192f0c2-1111-7000-8000-${n.toString(16).padStart(12, '0')}`;

const T0 = '2026-11-13T10:00:00Z';
const T1 = '2026-11-13T10:00:05Z';

let db: AppDatabase;
let published: number[];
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

const move = (
  n: number,
  position: string,
  movedAt: string,
  extra: Partial<ItemMoveBody> = {},
): ItemMoveBody => ({
  moveRevision: rev(n),
  baseItemRevision: 1,
  position,
  movedAt,
  ...extra,
});

function accepted(result: ItemMoveResult) {
  if (result.status !== 'accepted') {
    throw new Error(`expected accepted, got ${result.code}`);
  }
  return result.response;
}

function rejected(result: ItemMoveResult) {
  if (result.status !== 'rejected') throw new Error('expected rejected');
  return result;
}

const row = (id: string) =>
  db.select().from(listItem).where(eq(listItem.id, id)).get()!;

const counter = () =>
  (
    db.$client.prepare('SELECT value FROM change_counter').get() as {
      value: number;
    }
  ).value;

const journal = (id: string) =>
  db
    .select()
    .from(itemChange)
    .where(eq(itemChange.itemId, id))
    .all()
    .sort((a, b) => a.itemRevision - b.itemRevision)
    .map((entry) => ({
      revision: entry.itemRevision,
      mutationId: entry.mutationId,
      fields: JSON.parse(entry.fields) as string[],
    }));

const receipts = () => db.select().from(itemMutationReceipt).all();

/** The live active items of a list's favourite group in position order. */
function order(listId: string, favorite = false): string[] {
  return db
    .select()
    .from(listItem)
    .all()
    .filter(
      (r) =>
        r.listId === listId &&
        r.deletedAt === null &&
        r.crossedOffAt === null &&
        r.favorite === favorite,
    )
    .sort((a, b) => (a.position ?? '￿').localeCompare(b.position ?? '￿'))
    .map((r) => r.id);
}

const put = (
  id: string,
  name: string,
  n: number,
  o: { crossedOff?: boolean; favorite?: boolean; listId?: string } = {},
) =>
  service.put(H1, o.listId ?? LIST_1, id, {
    name,
    crossedOff: o.crossedOff ?? false,
    changedAt: at(n),
    ...(o.favorite !== undefined && { favorite: o.favorite }),
  });

function mutate(
  n: number,
  id: string,
  base: number,
  changes: { name?: string; crossedOff?: boolean; favorite?: boolean },
  favoriteChangedAt?: string,
) {
  return service.mutate(H1, LIST_1, id, {
    mutationId: mutationId(n),
    baseItemRevision: base,
    changes,
    ...(favoriteChangedAt !== undefined && { favoriteChangedAt }),
  });
}

function thrownStatus(fn: () => unknown): number | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof HTTPException ? err.status : undefined;
  }
  return undefined;
}

beforeEach(() => {
  db = createDatabase(openSqlite(':memory:'));
  runMigrations(db);
  const hub = new HouseholdEventHub();
  published = [];
  hub.subscribe(H1, (version) => published.push(version));
  service = new ItemService(db, hub, () => NOW);
  addList(LIST_1, H1);
  addList(LIST_2, H1);
  addList(LIST_OTHER, H2);
  put(MILK, 'Milk', 1);
  put(EGGS, 'Eggs', 2);
  put(BREAD, 'Bread', 3);
  published.length = 0;
});

describe('ItemService placement', () => {
  it('places each new item at the end of its list group', () => {
    expect(order(LIST_1)).toEqual([MILK, EGGS, BREAD]);
    const keys = [MILK, EGGS, BREAD].map((id) => row(id).position!);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(3);
  });

  it('orders each list independently', () => {
    put('item-other', 'Rice', 4, { listId: LIST_2 });

    expect(order(LIST_2)).toEqual(['item-other']);
    expect(order(LIST_1)).toEqual([MILK, EGGS, BREAD]);
  });

  it('places a new favourite item at the end of the favourite group', () => {
    put('fav-1', 'Tea', 4, { favorite: true });
    put('fav-2', 'Coffee', 5, { favorite: true });

    expect(order(LIST_1, true)).toEqual(['fav-1', 'fav-2']);
    expect(order(LIST_1)).toEqual([MILK, EGGS, BREAD]);
  });

  it('places an item restored by a legacy write at the top of its group', () => {
    put(BREAD, 'Bread', 4, { crossedOff: true });
    put(BREAD, 'Bread', 5);

    expect(order(LIST_1)).toEqual([BREAD, MILK, EGGS]);
  });

  it('places an item restored by a mutation at the top of its group', () => {
    put(BREAD, 'Bread', 4, { crossedOff: true });
    mutate(1, BREAD, 2, { crossedOff: false });

    expect(order(LIST_1)).toEqual([BREAD, MILK, EGGS]);
  });

  it('places an item re-added by name at the top of its group', () => {
    put(BREAD, 'Bread', 4, { crossedOff: true });

    const result = put('item-new-bread', 'bread', 5);

    expect(result).toMatchObject({
      created: false,
      mergedFromId: 'item-new-bread',
    });
    expect(order(LIST_1)).toEqual([BREAD, MILK, EGGS]);
  });

  it('restores into the favourite group the item currently belongs to', () => {
    put('fav-1', 'Tea', 4, { favorite: true });
    put('fav-2', 'Coffee', 5, { favorite: true });
    put('fav-2', 'Coffee', 6, { crossedOff: true });
    put('fav-2', 'Coffee', 7);

    expect(order(LIST_1, true)).toEqual(['fav-2', 'fav-1']);
    expect(order(LIST_1)).toEqual([MILK, EGGS, BREAD]);
  });

  it('places an undeleted item at the end of its group', () => {
    service.delete(H1, LIST_1, MILK, at(4));
    put(MILK, 'Milk', 5);

    expect(order(LIST_1)).toEqual([EGGS, BREAD, MILK]);
  });

  it('resets the move register on a restore so the top placement is not a move', () => {
    service.move(H1, LIST_1, BREAD, move(1, 'V1', T0));
    put(BREAD, 'Bread', 4, { crossedOff: true });
    put(BREAD, 'Bread', 5);

    expect(row(BREAD)).toMatchObject({
      positionMovedAt: null,
      positionMoveRevision: null,
    });
  });
});

describe('ItemService crossed-off items are not reordered', () => {
  it('keeps the position of a crossed-off item and the keys of the others', () => {
    const before = [MILK, EGGS].map((id) => row(id).position);
    const breadKey = row(BREAD).position;

    put(BREAD, 'Bread', 4, { crossedOff: true });

    expect([MILK, EGGS].map((id) => row(id).position)).toEqual(before);
    expect(row(BREAD).position).toBe(breadKey);
    expect(order(LIST_1)).toEqual([MILK, EGGS]);
  });

  it('rejects a move of a crossed-off item with position_conflict and changes nothing', () => {
    put(BREAD, 'Bread', 4, { crossedOff: true });
    const before = row(BREAD);
    const version = counter();
    published.length = 0;

    const result = rejected(
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(1, 'V1', T0, { baseItemRevision: 2 }),
      ),
    );

    expect(result).toMatchObject({
      code: 'position_conflict',
      item: { id: BREAD, crossedOffAt: expect.any(String) },
    });
    expect(row(BREAD)).toEqual(before);
    expect(counter()).toBe(version);
    expect(published).toEqual([]);
    expect(receipts()).toEqual([]);
  });

  it('rejects a move based before the item was crossed off and restored', () => {
    mutate(1, BREAD, 1, { crossedOff: true });
    mutate(2, BREAD, 2, { crossedOff: false });

    const result = rejected(service.move(H1, LIST_1, BREAD, move(1, 'V1', T0)));

    expect(result.code).toBe('position_conflict');
  });

  it('accepts a move based after the item was restored', () => {
    mutate(1, BREAD, 1, { crossedOff: true });
    mutate(2, BREAD, 2, { crossedOff: false });

    const response = accepted(
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(1, 'V1', T0, { baseItemRevision: 3 }),
      ),
    );

    expect(response.applied).toBe(true);
  });

  it('leaves a crossed-off item out of a rebalance of the active group', () => {
    put(BREAD, 'Bread', 4, { crossedOff: true });
    db.update(listItem)
      .set({ position: 'V' })
      .where(eq(listItem.id, MILK))
      .run();
    db.update(listItem)
      .set({ position: 'V' })
      .where(eq(listItem.id, EGGS))
      .run();
    const crossed = row(BREAD);

    service.move(H1, LIST_1, EGGS, move(1, 'V', T0));

    expect(row(BREAD)).toEqual(crossed);
    expect(order(LIST_1)).toEqual([EGGS, MILK]);
  });

  it('does not count a crossed-off item key as taken by an active move', () => {
    put(BREAD, 'Bread', 4, { crossedOff: true });
    const crossedKey = row(BREAD).position!;

    const response = accepted(
      service.move(H1, LIST_1, MILK, move(1, crossedKey, T0)),
    );

    expect(response.item.position).toBe(crossedKey);
    expect(row(EGGS).itemRevision).toBe(1);
  });
});

describe('ItemService.move applying', () => {
  it('moves an item between two others with a new version, revision, journal entry and receipt', () => {
    const position = positionBetween(row(MILK).position, row(EGGS).position)!;

    const response = accepted(
      service.move(H1, LIST_1, BREAD, move(1, position, T0)),
    );

    expect(order(LIST_1)).toEqual([MILK, BREAD, EGGS]);
    expect(response).toMatchObject({
      moveRevision: rev(1),
      applied: true,
      appliedFields: ['position'],
      conflicts: [],
      replayed: false,
      itemRevision: 2,
      version: counter(),
      item: { id: BREAD, position, itemRevision: 2 },
    });
    expect(journal(BREAD)).toEqual([
      { revision: 2, mutationId: rev(1), fields: ['position'] },
    ]);
    expect(receipts()).toHaveLength(1);
    expect(published).toEqual([counter()]);
  });

  it('stores the device action time and revision and leaves updatedAt alone', () => {
    const updatedAt = row(BREAD).updatedAt;

    service.move(H1, LIST_1, BREAD, move(1, 'V1', T0));

    expect(row(BREAD)).toMatchObject({
      position: 'V1',
      positionMovedAt: Date.parse(T0),
      positionMoveRevision: rev(1),
      updatedAt,
    });
  });

  it('does not clamp a device action time ahead of the server clock', () => {
    const future = '2026-11-14T00:00:00.000Z';

    service.move(H1, LIST_1, BREAD, move(1, 'V1', future));

    expect(row(BREAD).positionMovedAt).toBe(Date.parse(future));
  });

  it('moves an item to the top and to the end of its group', () => {
    const top = positionBetween(null, row(MILK).position)!;
    const end = positionBetween(row(BREAD).position, null)!;

    service.move(H1, LIST_1, BREAD, move(1, top, T0));
    expect(order(LIST_1)).toEqual([BREAD, MILK, EGGS]);

    service.move(H1, LIST_1, BREAD, move(2, end, T1, { baseItemRevision: 2 }));
    expect(order(LIST_1)).toEqual([MILK, EGGS, BREAD]);
  });

  it('keeps a move inside its favourite group', () => {
    put('fav-1', 'Tea', 4, { favorite: true });
    db.update(listItem)
      .set({ position: 'M' })
      .where(eq(listItem.id, 'fav-1'))
      .run();
    const favKey = row('fav-1').position!;

    // The key is free in the other group, so nothing is renumbered, even though the favourite holds it.
    service.move(H1, LIST_1, EGGS, move(1, favKey, T0));

    expect(row(EGGS).position).toBe(favKey);
    expect(row('fav-1')).toMatchObject({ position: favKey, itemRevision: 1 });
    expect(order(LIST_1, true)).toEqual(['fav-1']);
  });

  it('does not touch the other items when the key is free', () => {
    const before = [MILK, EGGS].map(row);

    service.move(H1, LIST_1, BREAD, move(1, 'V1', T0));

    expect([MILK, EGGS].map(row)).toEqual(before);
  });
});

describe('ItemService.move latest movedAt wins', () => {
  it.each([
    ['earlier first', false],
    ['later first', true],
  ])('converges on the later move when the %s arrives', (_label, flip) => {
    const first = positionBetween(row(MILK).position, row(EGGS).position)!;
    const second = positionBetween(row(EGGS).position, row(BREAD).position)!;
    const moves = [move(1, first, T0), move(2, second, T1)];
    if (flip) moves.reverse();

    const results = moves.map((body) =>
      accepted(service.move(H1, LIST_1, BREAD, body)),
    );

    expect(row(BREAD)).toMatchObject({
      position: second,
      positionMoveRevision: rev(2),
    });
    expect(results.map((r) => r.applied)).toEqual(
      flip ? [true, false] : [true, true],
    );
    expect(order(LIST_1)).toEqual([MILK, EGGS, BREAD]);
  });

  it('acknowledges a losing move with a position conflict and changes nothing', () => {
    service.move(H1, LIST_1, BREAD, move(2, 'V1', T1));
    const version = counter();
    published.length = 0;

    const response = accepted(
      service.move(H1, LIST_1, BREAD, move(1, 'V2', T0)),
    );

    expect(response).toMatchObject({
      applied: false,
      appliedFields: [],
      conflicts: [
        { field: 'position', attemptedValue: 'V2', serverValue: 'V1' },
      ],
      itemRevision: 2,
    });
    expect(row(BREAD).position).toBe('V1');
    expect(counter()).toBe(version);
    expect(published).toEqual([]);
    expect(journal(BREAD)).toHaveLength(1);
    expect(receipts()).toHaveLength(2);
  });

  it.each([
    ['lower revision first', [1, 2]],
    ['higher revision first', [2, 1]],
  ])(
    'breaks an equal movedAt by the higher moveRevision, %s',
    (_label, ids) => {
      for (const n of ids)
        service.move(H1, LIST_1, BREAD, move(n, `V${n}`, T0));

      expect(row(BREAD)).toMatchObject({
        position: 'V2',
        positionMoveRevision: rev(2),
      });
    },
  );

  it('keeps the stored position when an equal movedAt arrives from a lower revision', () => {
    service.move(H1, LIST_1, BREAD, move(5, 'V5', T0));

    const response = accepted(
      service.move(H1, LIST_1, BREAD, move(4, 'V4', T0)),
    );

    expect(response.applied).toBe(false);
    expect(row(BREAD).position).toBe('V5');
  });

  it('compares movedAt as an instant, not as text', () => {
    service.move(H1, LIST_1, BREAD, move(1, 'V1', '2026-11-13T10:00:00.5Z'));

    const response = accepted(
      service.move(H1, LIST_1, BREAD, move(2, 'V2', '2026-11-13T10:00:00.25Z')),
    );

    expect(response.applied).toBe(false);
    expect(row(BREAD).position).toBe('V1');
  });

  it('wins over an item with no move register, as after a create or restore', () => {
    expect(row(BREAD).positionMovedAt).toBeNull();

    expect(
      accepted(service.move(H1, LIST_1, BREAD, move(1, 'V1', T0))).applied,
    ).toBe(true);
  });

  it('lets moves of different items both apply and keeps every item', () => {
    accepted(service.move(H1, LIST_1, MILK, move(1, 'Y', T0)));
    accepted(service.move(H1, LIST_1, EGGS, move(2, 'Z', T0)));

    expect(order(LIST_1)).toEqual([BREAD, MILK, EGGS]);
    expect(new Set(order(LIST_1)).size).toBe(3);
  });
});

describe('ItemService.move independent fields', () => {
  it('applies a rename with a winning move', () => {
    const response = accepted(
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(1, 'V1', T0, { changes: { name: 'Sourdough' } }),
      ),
    );

    expect(response.appliedFields).toEqual(['name', 'position']);
    expect(response.item).toMatchObject({ name: 'Sourdough', position: 'V1' });
    expect(row(BREAD).nameKey).toBe('sourdough');
  });

  it('title-cases a lower-case rename, propagates it, and replays the same retry', () => {
    put('milk-party', 'Milk', 4, { listId: LIST_2 });
    const body = move(1, 'V1', T0, { changes: { name: 'oat milk' } });

    const response = accepted(service.move(H1, LIST_1, MILK, body));

    expect(response.item).toMatchObject({ name: 'Oat Milk', position: 'V1' });
    expect(row(MILK)).toMatchObject({ name: 'Oat Milk', nameKey: 'oat milk' });
    expect(row('milk-party')).toMatchObject({
      name: 'Oat Milk',
      nameKey: 'oat milk',
    });
    const version = counter();

    const replay = accepted(service.move(H1, LIST_1, MILK, body));

    expect(replay.replayed).toBe(true);
    expect(counter()).toBe(version);
  });

  it('still applies the rename when the move loses the position race', () => {
    service.move(H1, LIST_1, BREAD, move(1, 'V1', T1));

    const response = accepted(
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(2, 'V2', T0, { changes: { name: 'Sourdough' } }),
      ),
    );

    expect(response).toMatchObject({
      applied: false,
      appliedFields: ['name'],
      conflicts: [{ field: 'position', serverValue: 'V1' }],
      item: { name: 'Sourdough', position: 'V1' },
      itemRevision: 3,
    });
    expect(journal(BREAD).at(-1)).toMatchObject({ fields: ['name'] });
  });

  it('applies the position over a newer rename and reports the name conflict', () => {
    mutate(1, BREAD, 1, { name: 'Sourdough' });

    const response = accepted(
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(1, 'V1', T0, { changes: { name: 'Rye' } }),
      ),
    );

    expect(response.appliedFields).toEqual(['position']);
    expect(response.conflicts).toEqual([
      { field: 'name', attemptedValue: 'Rye', serverValue: 'Sourdough' },
    ]);
    expect(response.item).toMatchObject({ name: 'Sourdough', position: 'V1' });
  });

  it('rejects a move based before a favourite change, keeping the favourite', () => {
    mutate(1, BREAD, 1, { favorite: true }, at(10));

    const result = rejected(service.move(H1, LIST_1, BREAD, move(1, 'V1', T0)));

    expect(result.code).toBe('position_conflict');
    expect(row(BREAD)).toMatchObject({ favorite: true });
    expect(row(BREAD).position).not.toBe('V1');
  });

  it('does not touch crossed-off or favourite state with a move', () => {
    service.move(H1, LIST_1, BREAD, move(1, 'V1', T0));

    expect(row(BREAD)).toMatchObject({
      crossedOffAt: null,
      favorite: false,
      favoriteIntentAt: null,
    });
  });

  it('rolls back everything when the rename collides with another item', () => {
    const version = counter();

    const status = thrownStatus(() =>
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(1, 'V1', T0, { changes: { name: 'MILK' } }),
      ),
    );

    expect(status).toBe(409);
    expect(row(BREAD)).toMatchObject({ name: 'Bread', itemRevision: 1 });
    expect(row(BREAD).position).not.toBe('V1');
    expect(counter()).toBe(version);
    expect(receipts()).toEqual([]);
  });
});

describe('ItemService.move replay and rejection', () => {
  it('replays an identical move without a new version, revision, journal entry or event', () => {
    const first = accepted(service.move(H1, LIST_1, BREAD, move(1, 'V1', T0)));
    const version = counter();
    published.length = 0;

    const replay = accepted(service.move(H1, LIST_1, BREAD, move(1, 'V1', T0)));

    expect(replay).toEqual({ ...first, replayed: true });
    expect(counter()).toBe(version);
    expect(published).toEqual([]);
    expect(journal(BREAD)).toHaveLength(1);
    expect(receipts()).toHaveLength(1);
  });

  it('replays a move that lost with its original conflicts', () => {
    service.move(H1, LIST_1, BREAD, move(1, 'V1', T1));
    const lost = accepted(service.move(H1, LIST_1, BREAD, move(2, 'V2', T0)));

    const replay = accepted(service.move(H1, LIST_1, BREAD, move(2, 'V2', T0)));

    expect(replay).toMatchObject({
      applied: false,
      conflicts: lost.conflicts,
      replayed: true,
    });
    expect(row(BREAD).position).toBe('V1');
  });

  it('treats the same instant written with and without milliseconds as one move', () => {
    service.move(H1, LIST_1, BREAD, move(1, 'V1', '2026-11-13T10:00:00Z'));

    const replay = accepted(
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(1, 'V1', '2026-11-13T10:00:00.000Z'),
      ),
    );

    expect(replay.replayed).toBe(true);
  });

  it.each([
    ['a different position', move(1, 'V2', T0)],
    ['a different movedAt', move(1, 'V1', T1)],
    ['a different base revision', move(1, 'V1', T0, { baseItemRevision: 2 })],
    ['a different rename', move(1, 'V1', T0, { changes: { name: 'Rye' } })],
  ])(
    'rejects MUTATION_ID_REUSED for %s under the same moveRevision',
    (_l, body) => {
      service.move(H1, LIST_1, BREAD, move(1, 'V1', T0));
      const before = row(BREAD);

      const result = rejected(service.move(H1, LIST_1, BREAD, body));

      expect(result.code).toBe('MUTATION_ID_REUSED');
      expect(result.item.id).toBe(BREAD);
      expect(row(BREAD)).toEqual(before);
    },
  );

  it('rejects MUTATION_ID_REUSED when the same moveRevision targets another item', () => {
    service.move(H1, LIST_1, BREAD, move(1, 'V1', T0));

    const result = rejected(service.move(H1, LIST_1, EGGS, move(1, 'V1', T0)));

    expect(result.code).toBe('MUTATION_ID_REUSED');
    expect(result.item.id).toBe(EGGS);
  });

  it('rejects BASE_VERSION_AHEAD when the base revision is newer than the item', () => {
    const result = rejected(
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(1, 'V1', T0, { baseItemRevision: 2 }),
      ),
    );

    expect(result).toMatchObject({
      code: 'BASE_VERSION_AHEAD',
      itemRevision: 1,
      version: counter(),
    });
    expect(row(BREAD).position).not.toBe('V1');
    expect(receipts()).toEqual([]);
  });

  it('rejects BASE_VERSION_EXPIRED when the base revision is older than retained history', () => {
    db.update(listItem)
      .set({ itemRevision: 5, prunedThroughItemRevision: 3 })
      .where(eq(listItem.id, BREAD))
      .run();

    const result = rejected(
      service.move(
        H1,
        LIST_1,
        BREAD,
        move(1, 'V1', T0, { baseItemRevision: 2 }),
      ),
    );

    expect(result.code).toBe('BASE_VERSION_EXPIRED');
    expect(result.itemRevision).toBe(5);
    expect(
      accepted(
        service.move(
          H1,
          LIST_1,
          BREAD,
          move(2, 'V1', T0, { baseItemRevision: 3 }),
        ),
      ).applied,
    ).toBe(true);
  });

  it('answers 404 for an unknown item, a soft-deleted item and a missing or deleted list', () => {
    expect(
      thrownStatus(() => service.move(H1, LIST_1, 'nope', move(1, 'V1', T0))),
    ).toBe(404);

    service.delete(H1, LIST_1, MILK, at(10));
    expect(
      thrownStatus(() => service.move(H1, LIST_1, MILK, move(1, 'V1', T0))),
    ).toBe(404);

    expect(
      thrownStatus(() => service.move(H1, 'no-list', BREAD, move(1, 'V1', T0))),
    ).toBe(404);
  });

  it('answers 404 for an item that lives on another list of the household', () => {
    expect(
      thrownStatus(() => service.move(H1, LIST_2, BREAD, move(1, 'V1', T0))),
    ).toBe(404);
    expect(row(BREAD).position).not.toBe('V1');
  });

  it('answers 403 for a list of another household and changes nothing', () => {
    const before = row(BREAD);
    const version = counter();

    expect(
      thrownStatus(() => service.move(H2, LIST_1, BREAD, move(1, 'V1', T0))),
    ).toBe(403);

    expect(row(BREAD)).toEqual(before);
    expect(counter()).toBe(version);
    expect(receipts()).toEqual([]);
  });

  it('answers 404 rather than revealing an item of another household under its own list', () => {
    service.put(H2, LIST_OTHER, 'item-h2', {
      name: 'Rice',
      crossedOff: false,
      changedAt: at(4),
    });

    expect(
      thrownStatus(() =>
        service.move(H1, LIST_1, 'item-h2', move(1, 'V1', T0)),
      ),
    ).toBe(404);
    expect(row('item-h2').position).not.toBe('V1');
  });
});

describe('ItemService.move exhausted and equal keys', () => {
  beforeEach(() => {
    db.update(listItem).set({ position: 'V' }).run();
  });

  it('still moves when the target key equals an existing one, rebalancing the group', () => {
    const response = accepted(
      service.move(H1, LIST_1, BREAD, move(1, 'V', T0)),
    );

    expect(response.applied).toBe(true);
    expect(order(LIST_1)).toEqual([BREAD, EGGS, MILK]);
    const keys = [MILK, EGGS, BREAD].map((id) => row(id).position);
    expect(new Set(keys).size).toBe(3);
  });

  it('writes a journal entry and a new revision for every item the rebalance renumbered', () => {
    const version = counter() + 1;

    service.move(H1, LIST_1, BREAD, move(1, 'V', T0));

    for (const id of [MILK, EGGS]) {
      expect(row(id)).toMatchObject({ itemRevision: 2, version });
      expect(journal(id)).toEqual([
        { revision: 2, mutationId: expect.any(String), fields: ['position'] },
      ]);
    }
    expect(counter()).toBe(version);
  });

  it('creates a new item at the end of a group that has equal keys', () => {
    put('item-new', 'Rice', 4);

    expect(order(LIST_1)).toEqual([BREAD, EGGS, MILK, 'item-new']);
    const keys = [MILK, EGGS, BREAD, 'item-new'].map((id) => row(id).position);
    expect(new Set(keys).size).toBe(4);
  });

  it('restores an item to the top of a group that has equal keys', () => {
    put(BREAD, 'Bread', 4, { crossedOff: true });
    put(BREAD, 'Bread', 5);

    expect(order(LIST_1)[0]).toBe(BREAD);
    expect(
      new Set([MILK, EGGS, BREAD].map((id) => row(id).position)).size,
    ).toBe(3);
  });

  it('rebalances a group whose keys are missing without losing an item', () => {
    db.update(listItem).set({ position: null }).run();

    service.move(H1, LIST_1, BREAD, move(1, 'V', T0));

    expect(order(LIST_1)).toEqual([BREAD, EGGS, MILK]);
  });
});
