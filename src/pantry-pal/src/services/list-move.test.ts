import { eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it } from 'vitest';
import { positionBetween } from '@pantry-pal/shared';
import type { ListMoveBody } from '@pantry-pal/shared';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import { listChange, listMutationReceipt, shoppingList } from '../db/schema.js';
import { HouseholdEventHub } from '../realtime/household-event-hub.js';
import type { ListMoveResult } from './list-move.js';
import { ListService } from './list-service.js';

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const CREATED = NOW - 100_000;
const H1 = 'household-1';
const H2 = 'household-2';
const ID_A = '0192f0c2-0000-7000-8000-00000000000a';
const ID_B = '0192f0c2-0000-7000-8000-00000000000b';
const ID_C = '0192f0c2-0000-7000-8000-00000000000c';
const ID_FAV = '0192f0c2-0000-7000-8000-0000000000f1';
const ID_MISSING = '0192f0c2-0000-7000-8000-0000000000ff';
const iso = (ms: number) => new Date(ms).toISOString();
const rev = (n: number) =>
  `0192f0c2-2222-7000-8000-${n.toString(16).padStart(12, '0')}`;
const mutationId = (n: number) =>
  `0192f0c2-1111-7000-8000-${n.toString(16).padStart(12, '0')}`;

const T0 = '2026-11-13T10:00:00Z';
const T1 = '2026-11-13T10:00:05Z';
const T2 = '2026-11-13T10:00:05.001Z';

let db: AppDatabase;
let published: number[];
let service: ListService;

const move = (
  n: number,
  position: string,
  movedAt: string,
  extra: Partial<ListMoveBody> = {},
): ListMoveBody => ({
  moveRevision: rev(n),
  baseListRevision: 1,
  position,
  movedAt,
  ...extra,
});

function accepted(result: ListMoveResult) {
  if (result.status !== 'accepted') {
    throw new Error(`expected accepted, got ${result.code}`);
  }
  return result.response;
}

function rejected(result: ListMoveResult) {
  if (result.status !== 'rejected') throw new Error('expected rejected');
  return result;
}

const listRow = (id: string) =>
  db.select().from(shoppingList).where(eq(shoppingList.id, id)).get()!;

const counter = () =>
  (
    db.$client.prepare('SELECT value FROM change_counter').get() as {
      value: number;
    }
  ).value;

const journal = (id: string) =>
  db
    .select()
    .from(listChange)
    .where(eq(listChange.listId, id))
    .all()
    .sort((a, b) => a.listRevision - b.listRevision)
    .map((entry) => ({
      revision: entry.listRevision,
      mutationId: entry.mutationId,
      fields: JSON.parse(entry.fields) as string[],
    }));

const receipts = () => db.select().from(listMutationReceipt).all();

/** The live non-favourite or favourite lists of a household in position order. */
function order(householdId: string, favorite = false): string[] {
  return db
    .select()
    .from(shoppingList)
    .all()
    .filter(
      (r) =>
        r.householdId === householdId &&
        r.deletedAt === null &&
        r.favorite === favorite,
    )
    .sort((a, b) => (a.position ?? '￿').localeCompare(b.position ?? '￿'))
    .map((r) => r.id);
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
  service = new ListService(db, hub, () => NOW);
  for (const [id, name] of [
    [ID_A, 'Apples'],
    [ID_B, 'Bread'],
    [ID_C, 'Cheese'],
  ] as const) {
    service.put(H1, id, { name, changedAt: iso(CREATED) });
  }
  published.length = 0;
});

describe('ListService.put placement', () => {
  it('places each new list at the end of its household group', () => {
    expect(order(H1)).toEqual([ID_A, ID_B, ID_C]);
    const keys = [ID_A, ID_B, ID_C].map((id) => listRow(id).position!);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(3);
  });

  it('keeps each household in its own group', () => {
    service.put(H2, ID_MISSING, { name: 'Apples', changedAt: iso(CREATED) });

    expect(order(H2)).toEqual([ID_MISSING]);
    expect(order(H1)).toEqual([ID_A, ID_B, ID_C]);
  });

  it('places a new favourite list at the end of the favourite group, not among the rest', () => {
    service.put(H1, ID_FAV, {
      name: 'Fav',
      changedAt: iso(CREATED),
      favorite: true,
    });
    service.put(H1, ID_MISSING, {
      name: 'Fav 2',
      changedAt: iso(CREATED),
      favorite: true,
    });

    expect(order(H1, true)).toEqual([ID_FAV, ID_MISSING]);
    expect(order(H1)).toEqual([ID_A, ID_B, ID_C]);
  });

  it('places a restored list at the end of its group', () => {
    service.delete(H1, ID_A, iso(NOW));
    service.put(H1, ID_A, { name: 'Apples', changedAt: iso(NOW) });

    expect(order(H1)).toEqual([ID_B, ID_C, ID_A]);
    expect(listRow(ID_A).positionMovedAt).toBeNull();
  });
});

describe('ListService.move applying', () => {
  it('moves a list between two others with a new version, revision, journal entry and receipt', () => {
    const position = positionBetween(
      listRow(ID_A).position,
      listRow(ID_B).position,
    )!;

    const response = accepted(service.move(H1, ID_C, move(1, position, T0)));

    expect(order(H1)).toEqual([ID_A, ID_C, ID_B]);
    expect(response).toMatchObject({
      moveRevision: rev(1),
      applied: true,
      appliedFields: ['position'],
      conflicts: [],
      replayed: false,
      listRevision: 2,
      version: counter(),
      list: { id: ID_C, position, listRevision: 2 },
    });
    expect(journal(ID_C)).toEqual([
      { revision: 2, mutationId: rev(1), fields: ['position'] },
    ]);
    expect(receipts()).toHaveLength(1);
    expect(published).toEqual([counter()]);
  });

  it('stores the device action time and revision as the move register and leaves updatedAt', () => {
    service.move(H1, ID_C, move(1, 'V1', T0));

    expect(listRow(ID_C)).toMatchObject({
      position: 'V1',
      positionMovedAt: Date.parse(T0),
      positionMoveRevision: rev(1),
      updatedAt: CREATED,
    });
  });

  it('does not clamp a device action time ahead of the server clock', () => {
    const future = '2026-11-14T00:00:00.000Z';

    service.move(H1, ID_C, move(1, 'V1', future));

    expect(listRow(ID_C).positionMovedAt).toBe(Date.parse(future));
  });

  it('moves a list to the top and to the end of its group', () => {
    const top = positionBetween(null, listRow(ID_A).position)!;
    const end = positionBetween(listRow(ID_C).position, null)!;

    service.move(H1, ID_C, move(1, top, T0));
    expect(order(H1)).toEqual([ID_C, ID_A, ID_B]);

    service.move(H1, ID_C, move(2, end, T1, { baseListRevision: 2 }));
    expect(order(H1)).toEqual([ID_A, ID_B, ID_C]);
  });

  it('keeps a move inside its favourite group', () => {
    service.put(H1, ID_FAV, {
      name: 'Fav',
      changedAt: iso(CREATED),
      favorite: true,
    });
    db.update(shoppingList)
      .set({ position: 'M' })
      .where(eq(shoppingList.id, ID_FAV))
      .run();
    const favKey = listRow(ID_FAV).position!;

    // The key is free in the other group, so nothing is renumbered, even though the favourite holds it.
    const response = accepted(service.move(H1, ID_B, move(1, favKey, T0)));

    expect(response.list.position).toBe(favKey);
    expect(listRow(ID_FAV).position).toBe(favKey);
    expect(listRow(ID_FAV).listRevision).toBe(1);
    expect(order(H1, true)).toEqual([ID_FAV]);
    expect(order(H1)).toHaveLength(3);
  });

  it('does not touch the other lists when the key is free', () => {
    const before = [ID_A, ID_B].map((id) => listRow(id));

    service.move(H1, ID_C, move(1, 'V1', T0));

    expect([ID_A, ID_B].map((id) => listRow(id))).toEqual(before);
  });

  it('projects the position in the list contract', () => {
    const response = accepted(service.move(H1, ID_C, move(1, 'V1', T0)));

    expect(response.list.position).toBe('V1');
  });
});

describe('ListService.move latest movedAt wins', () => {
  const early = (position: string) => move(1, position, T0);
  const late = (position: string) => move(2, position, T1);

  it.each([
    ['earlier first', 0],
    ['later first', 1],
  ])('converges on the later move when the %s arrives', (_label, flip) => {
    const first = positionBetween(
      listRow(ID_A).position,
      listRow(ID_B).position,
    )!;
    const second = positionBetween(
      listRow(ID_B).position,
      listRow(ID_C).position,
    )!;
    const moves = [early(first), late(second)];
    if (flip) moves.reverse();

    const results = moves.map((body) => accepted(service.move(H1, ID_C, body)));

    expect(listRow(ID_C).position).toBe(second);
    expect(listRow(ID_C).positionMoveRevision).toBe(rev(2));
    expect(results.map((r) => r.applied)).toEqual(
      flip ? [true, false] : [true, true],
    );
  });

  it('acknowledges a losing move with a position conflict and changes nothing', () => {
    service.move(H1, ID_C, late('V1'));
    const version = counter();
    published.length = 0;

    const response = accepted(service.move(H1, ID_C, early('V2')));

    expect(response).toMatchObject({
      applied: false,
      appliedFields: [],
      conflicts: [
        { field: 'position', attemptedValue: 'V2', serverValue: 'V1' },
      ],
      listRevision: 2,
      replayed: false,
    });
    expect(listRow(ID_C).position).toBe('V1');
    expect(counter()).toBe(version);
    expect(published).toEqual([]);
    expect(journal(ID_C)).toHaveLength(1);
    expect(receipts()).toHaveLength(2);
  });

  it('beats a move that is only one millisecond older', () => {
    service.move(H1, ID_C, move(1, 'V1', T1));

    const response = accepted(service.move(H1, ID_C, move(2, 'V2', T2)));

    expect(response.applied).toBe(true);
    expect(listRow(ID_C).position).toBe('V2');
  });

  it.each([
    ['lower revision first', [1, 2]],
    ['higher revision first', [2, 1]],
  ])(
    'breaks an equal movedAt by the higher moveRevision, %s',
    (_label, ids) => {
      for (const n of ids) service.move(H1, ID_C, move(n, `V${n}`, T0));

      expect(listRow(ID_C)).toMatchObject({
        position: 'V2',
        positionMoveRevision: rev(2),
      });
    },
  );

  it('keeps the stored position when an equal movedAt arrives from a lower revision', () => {
    service.move(H1, ID_C, move(5, 'V5', T0));

    const response = accepted(service.move(H1, ID_C, move(4, 'V4', T0)));

    expect(response.applied).toBe(false);
    expect(listRow(ID_C).position).toBe('V5');
  });

  it('compares movedAt as an instant, not as text', () => {
    service.move(H1, ID_C, move(1, 'V1', '2026-11-13T10:00:00.5Z'));

    const response = accepted(
      service.move(H1, ID_C, move(2, 'V2', '2026-11-13T10:00:00.25Z')),
    );

    expect(response.applied).toBe(false);
    expect(listRow(ID_C).position).toBe('V1');
  });

  it('lets a later move win over a legacy-placed list that has no move register', () => {
    expect(listRow(ID_C).positionMovedAt).toBeNull();

    expect(accepted(service.move(H1, ID_C, move(1, 'V1', T0))).applied).toBe(
      true,
    );
  });
});

describe('ListService.move independent fields', () => {
  it('applies a rename and colour with a winning move', () => {
    const response = accepted(
      service.move(
        H1,
        ID_C,
        move(1, 'V1', T0, { changes: { name: 'Cheddar', color: 'blue' } }),
      ),
    );

    expect(response.appliedFields).toEqual(['name', 'color', 'position']);
    expect(response.list).toMatchObject({
      name: 'Cheddar',
      color: 'blue',
      position: 'V1',
    });
    expect(listRow(ID_C)).toMatchObject({
      nameKey: 'cheddar',
      updatedAt: NOW,
    });
  });

  it('still applies the rename when the move loses the position race', () => {
    service.move(H1, ID_C, move(1, 'V1', T1));

    const response = accepted(
      service.move(
        H1,
        ID_C,
        move(2, 'V2', T0, { changes: { name: 'Cheddar' } }),
      ),
    );

    expect(response).toMatchObject({
      applied: false,
      appliedFields: ['name'],
      conflicts: [{ field: 'position', serverValue: 'V1' }],
      list: { name: 'Cheddar', position: 'V1' },
      listRevision: 3,
    });
    expect(journal(ID_C).at(-1)).toMatchObject({ fields: ['name'] });
  });

  it('applies the position over a newer rename and reports the name conflict', () => {
    service.mutate(H1, ID_C, {
      mutationId: mutationId(1),
      baseListRevision: 1,
      changes: { name: 'Cheddar' },
    });

    const response = accepted(
      service.move(H1, ID_C, move(1, 'V1', T0, { changes: { name: 'Brie' } })),
    );

    expect(response.appliedFields).toEqual(['position']);
    expect(response.conflicts).toEqual([
      { field: 'name', attemptedValue: 'Brie', serverValue: 'Cheddar' },
    ]);
    expect(response.list).toMatchObject({ name: 'Cheddar', position: 'V1' });
  });

  it('applies a stale-based move over a newer colour change without overwriting the colour', () => {
    service.mutate(H1, ID_C, {
      mutationId: mutationId(1),
      baseListRevision: 1,
      changes: { color: 'red' },
    });

    const response = accepted(service.move(H1, ID_C, move(1, 'V1', T0)));

    expect(response.list).toMatchObject({ color: 'red', position: 'V1' });
    expect(response.appliedFields).toEqual(['position']);
  });

  it('does not let a later favourite change be overwritten by an older move base', () => {
    service.mutate(H1, ID_C, {
      mutationId: mutationId(1),
      baseListRevision: 1,
      changes: { favorite: true },
    });

    const result = service.move(H1, ID_C, move(1, 'V1', T0));

    expect(rejected(result).code).toBe('position_conflict');
    expect(listRow(ID_C)).toMatchObject({ favorite: true });
  });

  it('rolls back everything when the rename collides with another list', () => {
    const version = counter();

    const status = thrownStatus(() =>
      service.move(H1, ID_C, move(1, 'V1', T0, { changes: { name: 'bread' } })),
    );

    expect(status).toBe(409);
    expect(listRow(ID_C)).toMatchObject({ name: 'Cheese', listRevision: 1 });
    expect(listRow(ID_C).position).not.toBe('V1');
    expect(counter()).toBe(version);
    expect(receipts()).toEqual([]);
  });
});

describe('ListService.move replay and rejection', () => {
  it('replays an identical move without a new version, revision, journal entry or event', () => {
    const first = accepted(service.move(H1, ID_C, move(1, 'V1', T0)));
    const version = counter();
    published.length = 0;

    const replay = accepted(service.move(H1, ID_C, move(1, 'V1', T0)));

    expect(replay).toEqual({ ...first, replayed: true });
    expect(counter()).toBe(version);
    expect(published).toEqual([]);
    expect(journal(ID_C)).toHaveLength(1);
    expect(receipts()).toHaveLength(1);
  });

  it('replays a move that lost with its original conflicts', () => {
    service.move(H1, ID_C, move(1, 'V1', T1));
    const lost = accepted(service.move(H1, ID_C, move(2, 'V2', T0)));

    const replay = accepted(service.move(H1, ID_C, move(2, 'V2', T0)));

    expect(replay).toMatchObject({
      applied: false,
      conflicts: lost.conflicts,
      replayed: true,
    });
    expect(listRow(ID_C).position).toBe('V1');
  });

  it('treats the same instant written with and without milliseconds as one move', () => {
    service.move(H1, ID_C, move(1, 'V1', '2026-11-13T10:00:00Z'));

    const replay = accepted(
      service.move(H1, ID_C, move(1, 'V1', '2026-11-13T10:00:00.000Z')),
    );

    expect(replay.replayed).toBe(true);
  });

  it.each([
    ['a different position', move(1, 'V2', T0)],
    ['a different movedAt', move(1, 'V1', T1)],
    ['a different base revision', move(1, 'V1', T0, { baseListRevision: 2 })],
    ['a different rename', move(1, 'V1', T0, { changes: { name: 'Brie' } })],
    ['a different colour', move(1, 'V1', T0, { changes: { color: 'red' } })],
  ])(
    'rejects MUTATION_ID_REUSED for %s under the same moveRevision',
    (_l, body) => {
      service.move(H1, ID_C, move(1, 'V1', T0));
      service.mutate(H1, ID_C, {
        mutationId: mutationId(9),
        baseListRevision: 2,
        changes: { color: 'teal' },
      });
      const before = listRow(ID_C);

      const result = rejected(service.move(H1, ID_C, body));

      expect(result.code).toBe('MUTATION_ID_REUSED');
      expect(result.list.id).toBe(ID_C);
      expect(listRow(ID_C)).toEqual(before);
    },
  );

  it('rejects MUTATION_ID_REUSED when the same moveRevision targets another list', () => {
    service.move(H1, ID_C, move(1, 'V1', T0));

    const result = rejected(service.move(H1, ID_B, move(1, 'V1', T0)));

    expect(result.code).toBe('MUTATION_ID_REUSED');
    expect(result.list.id).toBe(ID_B);
  });

  it('rejects BASE_VERSION_AHEAD when the base revision is newer than the list', () => {
    const result = rejected(
      service.move(H1, ID_C, move(1, 'V1', T0, { baseListRevision: 2 })),
    );

    expect(result).toMatchObject({
      code: 'BASE_VERSION_AHEAD',
      listRevision: 1,
      version: counter(),
    });
    expect(listRow(ID_C).position).not.toBe('V1');
    expect(receipts()).toEqual([]);
  });

  it('rejects BASE_VERSION_EXPIRED when the base revision is older than retained history', () => {
    db.update(shoppingList)
      .set({ listRevision: 5, prunedThroughListRevision: 3 })
      .where(eq(shoppingList.id, ID_C))
      .run();

    const result = rejected(
      service.move(H1, ID_C, move(1, 'V1', T0, { baseListRevision: 2 })),
    );

    expect(result.code).toBe('BASE_VERSION_EXPIRED');
    expect(result.listRevision).toBe(5);
    expect(
      accepted(
        service.move(H1, ID_C, move(2, 'V1', T0, { baseListRevision: 3 })),
      ).applied,
    ).toBe(true);
  });

  it('rejects position_conflict when the list changed favourite group after the base', () => {
    service.mutate(H1, ID_C, {
      mutationId: mutationId(1),
      baseListRevision: 1,
      changes: { favorite: true },
    });
    const version = counter();
    published.length = 0;

    const result = rejected(service.move(H1, ID_C, move(1, 'V1', T0)));

    expect(result).toMatchObject({
      code: 'position_conflict',
      listRevision: 2,
      list: { id: ID_C, favorite: true },
    });
    expect(counter()).toBe(version);
    expect(published).toEqual([]);
    expect(receipts()).toHaveLength(1);
  });

  it('accepts a move whose base already includes the favourite change', () => {
    service.mutate(H1, ID_C, {
      mutationId: mutationId(1),
      baseListRevision: 1,
      changes: { favorite: true },
    });

    const response = accepted(
      service.move(H1, ID_C, move(1, 'V1', T0, { baseListRevision: 2 })),
    );

    expect(response.applied).toBe(true);
  });

  it('answers 404 for an unknown list and for a soft-deleted list', () => {
    expect(
      thrownStatus(() => service.move(H1, ID_MISSING, move(1, 'V1', T0))),
    ).toBe(404);

    service.delete(H1, ID_C, iso(NOW));
    expect(thrownStatus(() => service.move(H1, ID_C, move(1, 'V1', T0)))).toBe(
      404,
    );
  });

  it('answers 403 for another household list and changes nothing', () => {
    const before = listRow(ID_C);
    const version = counter();

    expect(thrownStatus(() => service.move(H2, ID_C, move(1, 'V1', T0)))).toBe(
      403,
    );

    expect(listRow(ID_C)).toEqual(before);
    expect(counter()).toBe(version);
    expect(receipts()).toEqual([]);
  });

  it('does not accept a replayed moveRevision from another household', () => {
    service.put(H2, ID_MISSING, { name: 'Other', changedAt: iso(CREATED) });
    service.move(H1, ID_C, move(1, 'V1', T0));

    const response = accepted(service.move(H2, ID_MISSING, move(1, 'V1', T0)));

    expect(response.replayed).toBe(false);
    expect(listRow(ID_MISSING).position).toBe('V1');
  });
});

describe('ListService.move exhausted and equal keys', () => {
  beforeEach(() => {
    db.update(shoppingList).set({ position: 'V' }).run();
  });

  it('still moves when the target key equals an existing one, rebalancing the group', () => {
    const response = accepted(service.move(H1, ID_C, move(1, 'V', T0)));

    expect(response.applied).toBe(true);
    expect(order(H1)).toEqual([ID_C, ID_A, ID_B]);
    const keys = [ID_A, ID_B, ID_C].map((id) => listRow(id).position);
    expect(new Set(keys).size).toBe(3);
  });

  it('writes a journal entry and a new revision for every list the rebalance renumbered', () => {
    const version = counter() + 1;

    service.move(H1, ID_C, move(1, 'V', T0));

    for (const id of [ID_A, ID_B]) {
      expect(listRow(id)).toMatchObject({ listRevision: 2, version });
      expect(journal(id)).toEqual([
        { revision: 2, mutationId: expect.any(String), fields: ['position'] },
      ]);
    }
    expect(counter()).toBe(version);
  });

  it('creates a new list at the end of a group that has equal keys', () => {
    service.put(H1, ID_FAV, { name: 'New', changedAt: iso(CREATED) });

    expect(order(H1)).toEqual([ID_A, ID_B, ID_C, ID_FAV]);
    const keys = db
      .select()
      .from(shoppingList)
      .all()
      .map((r) => r.position);
    expect(new Set(keys).size).toBe(4);
  });

  it('rebalances a group whose keys are missing without losing a list', () => {
    db.update(shoppingList).set({ position: null }).run();

    service.move(H1, ID_C, move(1, 'V', T0));

    expect(order(H1)).toEqual([ID_C, ID_A, ID_B]);
    expect(order(H1)).toHaveLength(3);
  });
});
