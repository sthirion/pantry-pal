import { eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  ListChanges,
  ListMutationBody,
  PutListBody,
} from '@pantry-pal/shared';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import { listChange, listMutationReceipt, shoppingList } from '../db/schema.js';
import { HouseholdEventHub } from '../realtime/household-event-hub.js';
import { ListService } from './list-service.js';
import type { ListMutationResult } from './list-mutation.js';

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const CREATED = NOW - 100_000;
const H1 = 'household-1';
const H2 = 'household-2';
const ID_A = '0192f0c2-0000-7000-8000-00000000000a';
const ID_B = '0192f0c2-0000-7000-8000-00000000000b';
const ID_GONE = '0192f0c2-0000-7000-8000-0000000000ff';
const iso = (ms: number) => new Date(ms).toISOString();
const mutationId = (n: number) =>
  `0192f0c2-1111-7000-8000-${n.toString(16).padStart(12, '0')}`;

let db: AppDatabase;
let hub: HouseholdEventHub;
let published: number[];
let service: ListService;

const legacy = (name: string, changedAt: number): PutListBody => ({
  name,
  changedAt: iso(changedAt),
});

const mutation = (
  n: number,
  baseListRevision: number,
  changes: ListChanges,
): ListMutationBody => ({
  mutationId: mutationId(n),
  baseListRevision,
  changes,
});

function accepted(result: ListMutationResult) {
  if (result.status !== 'accepted') {
    throw new Error(`expected accepted, got ${result.code}`);
  }
  return result.response;
}

function listRow(id: string) {
  return db.select().from(shoppingList).where(eq(shoppingList.id, id)).get();
}

function counter(): number {
  return (
    db.$client.prepare('SELECT value FROM change_counter').get() as {
      value: number;
    }
  ).value;
}

function journal(id: string) {
  return db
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
}

const receipts = () => db.select().from(listMutationReceipt).all();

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
  hub = new HouseholdEventHub();
  published = [];
  hub.subscribe(H1, (version) => published.push(version));
  service = new ListService(db, hub, () => NOW);
  service.put(H1, ID_A, legacy('Costco', CREATED));
  published.length = 0;
});

describe('ListService.mutate applying fields', () => {
  it('applies a favorite change with a new version, revision, journal entry and receipt', () => {
    const response = accepted(
      service.mutate(H1, ID_A, mutation(1, 1, { favorite: true })),
    );

    expect(response).toMatchObject({
      mutationId: mutationId(1),
      listRevision: 2,
      version: 2,
      appliedFields: ['favorite'],
      conflicts: [],
      replayed: false,
      list: { id: ID_A, favorite: true, color: null, listRevision: 2 },
    });
    expect(journal(ID_A)).toEqual([
      { revision: 2, mutationId: mutationId(1), fields: ['favorite'] },
    ]);
    expect(receipts()).toHaveLength(1);
    expect(published).toEqual([2]);
  });

  it('leaves updatedAt alone for favorite and color changes', () => {
    service.mutate(H1, ID_A, mutation(1, 1, { favorite: true, color: 'red' }));

    expect(listRow(ID_A)?.updatedAt).toBe(CREATED);
  });

  it('sets, then clears, a colour and treats an omitted field as unchanged', () => {
    service.mutate(H1, ID_A, mutation(1, 1, { favorite: true, color: 'teal' }));

    const cleared = accepted(
      service.mutate(H1, ID_A, mutation(2, 2, { color: null })),
    );

    expect(cleared.appliedFields).toEqual(['color']);
    expect(cleared.list).toMatchObject({ color: null, favorite: true });
    const unchanged = accepted(
      service.mutate(H1, ID_A, mutation(3, 3, { favorite: false })),
    );
    expect(unchanged.list).toMatchObject({ color: null, favorite: false });
  });

  it('renames with a new nameKey and moves updatedAt to server time', () => {
    const response = accepted(
      service.mutate(H1, ID_A, mutation(1, 1, { name: 'Bulk Store' })),
    );

    expect(response.appliedFields).toEqual(['name']);
    expect(response.list).toMatchObject({
      name: 'Bulk Store',
      updatedAt: iso(NOW),
    });
    expect(listRow(ID_A)?.nameKey).toBe('bulk store');
  });

  it('never moves updatedAt backwards on a rename', () => {
    db.update(shoppingList)
      .set({ updatedAt: NOW + 5000 })
      .where(eq(shoppingList.id, ID_A))
      .run();

    service.mutate(H1, ID_A, mutation(1, 1, { name: 'Bulk' }));

    expect(listRow(ID_A)?.updatedAt).toBe(NOW + 5000);
  });

  it('allows a rename that only changes the casing of its own name', () => {
    const response = accepted(
      service.mutate(H1, ID_A, mutation(1, 1, { name: 'COSTCO' })),
    );
    expect(response.appliedFields).toEqual(['name']);
  });

  it('applies several fields in one revision, one version and one journal entry', () => {
    const response = accepted(
      service.mutate(
        H1,
        ID_A,
        mutation(1, 1, { color: 'blue', favorite: true, name: 'Bulk' }),
      ),
    );

    expect(response.appliedFields).toEqual(['name', 'favorite', 'color']);
    expect(response.listRevision).toBe(2);
    expect(counter()).toBe(2);
    expect(journal(ID_A)).toEqual([
      {
        revision: 2,
        mutationId: mutationId(1),
        fields: ['name', 'favorite', 'color'],
      },
    ]);
    expect(published).toEqual([2]);
  });

  it('records a no-op as a receipt without a version, revision, journal entry or event', () => {
    const response = accepted(
      service.mutate(
        H1,
        ID_A,
        mutation(1, 1, { favorite: false, color: null }),
      ),
    );

    expect(response).toMatchObject({
      appliedFields: [],
      conflicts: [],
      listRevision: 1,
      version: 1,
    });
    expect(counter()).toBe(1);
    expect(journal(ID_A)).toEqual([]);
    expect(receipts()).toHaveLength(1);
    expect(published).toEqual([]);
  });

  it('leaves the items of the list untouched', () => {
    db.$client
      .prepare(
        "INSERT INTO list_item (id, household_id, list_id, name, name_key, version, created_at, updated_at) VALUES ('i1', ?, ?, 'Milk', 'milk', 1, 1, 1)",
      )
      .run(H1, ID_A);

    service.mutate(H1, ID_A, mutation(1, 1, { name: 'Bulk', favorite: true }));

    expect(
      db.$client
        .prepare('SELECT name, deleted_at, version FROM list_item')
        .all(),
    ).toEqual([{ name: 'Milk', deleted_at: null, version: 1 }]);
  });
});

type Pair = readonly [ListChanges, ListChanges];
const PAIRS: ReadonlyArray<readonly [string, Pair]> = [
  ['rename and favorite', [{ name: 'Bulk' }, { favorite: true }]],
  ['rename and colour', [{ name: 'Bulk' }, { color: 'teal' }]],
  ['favorite and colour', [{ favorite: true }, { color: 'teal' }]],
];

describe('ListService.mutate different fields merge', () => {
  it.each(
    PAIRS.flatMap(([label, pair]) => [
      [label, 'first', pair] as const,
      [label, 'second', pair] as const,
    ]),
  )(
    'keeps both changes for %s when the %s device arrives first',
    (_, first, pair) => {
      const [a, b] = pair;
      const [early, late] = first === 'first' ? [a, b] : [b, a];

      const one = accepted(service.mutate(H1, ID_A, mutation(1, 1, early)));
      const two = accepted(service.mutate(H1, ID_A, mutation(2, 1, late)));

      expect(one.conflicts).toEqual([]);
      expect(two.conflicts).toEqual([]);
      expect(two.appliedFields).toEqual(Object.keys(late));
      expect(two.listRevision).toBe(3);
      expect(listRow(ID_A)).toMatchObject({
        name: a.name ?? b.name ?? 'Costco',
        favorite: a.favorite ?? b.favorite ?? false,
        color: a.color ?? b.color ?? null,
      });
    },
  );
});

describe('ListService.mutate same-field conflicts', () => {
  const CASES = [
    ['color', 'red', 'blue'],
    ['favorite', true, false],
    ['name', 'Bulk', 'Warehouse'],
  ] as const;

  it.each(
    CASES.flatMap(([field, a, b]) => [
      [field, a, b] as const,
      [field, b, a] as const,
    ]),
  )(
    'keeps the first %s value %j and reports the attempted %j as a conflict',
    (field, winner, loser) => {
      // A fresh favorite of `false` equals the stored value, so start that case from `true`.
      if (field === 'favorite' && winner === false) {
        service.mutate(H1, ID_A, mutation(9, 1, { favorite: true }));
      }
      const base = field === 'favorite' && winner === false ? 2 : 1;
      accepted(
        service.mutate(H1, ID_A, mutation(1, base, { [field]: winner })),
      );

      const second = accepted(
        service.mutate(H1, ID_A, mutation(2, base, { [field]: loser })),
      );

      expect(second.appliedFields).toEqual([]);
      expect(second.conflicts).toEqual([
        { field, serverValue: winner, attemptedValue: loser },
      ]);
      expect(second.list[field]).toBe(winner);
      expect(second.listRevision).toBe(base + 1);
    },
  );

  it('does not treat the same value on the same field as a conflict', () => {
    service.mutate(H1, ID_A, mutation(1, 1, { favorite: true }));

    const second = accepted(
      service.mutate(H1, ID_A, mutation(2, 1, { favorite: true })),
    );

    expect(second.conflicts).toEqual([]);
    expect(second.appliedFields).toEqual([]);
    expect(second.listRevision).toBe(2);
  });

  it('applies the other fields of a mutation whose colour conflicts', () => {
    service.mutate(H1, ID_A, mutation(1, 1, { color: 'red' }));

    const second = accepted(
      service.mutate(
        H1,
        ID_A,
        mutation(2, 1, { color: 'blue', favorite: true }),
      ),
    );

    expect(second.appliedFields).toEqual(['favorite']);
    expect(second.conflicts).toEqual([
      { field: 'color', serverValue: 'red', attemptedValue: 'blue' },
    ]);
    expect(listRow(ID_A)).toMatchObject({ color: 'red', favorite: true });
  });

  it('reports a conflict only for fields changed after the base revision', () => {
    service.mutate(H1, ID_A, mutation(1, 1, { color: 'red' }));

    const second = accepted(
      service.mutate(H1, ID_A, mutation(2, 2, { color: 'blue' })),
    );

    expect(second.conflicts).toEqual([]);
    expect(second.appliedFields).toEqual(['color']);
  });

  it('sees a legacy rename from an older client as an overlap on name only', () => {
    service.put(H1, ID_A, legacy('Bulk', NOW - 5000));

    const response = accepted(
      service.mutate(
        H1,
        ID_A,
        mutation(1, 1, { name: 'Warehouse', favorite: true }),
      ),
    );

    expect(response.appliedFields).toEqual(['favorite']);
    expect(response.conflicts).toEqual([
      { field: 'name', serverValue: 'Bulk', attemptedValue: 'Warehouse' },
    ]);
  });

  it('keeps a rejected duplicate rename from touching other fields', () => {
    service.put(H1, ID_B, legacy('Aldi', CREATED + 1));
    published.length = 0;
    const versionBefore = counter();

    expect(
      thrownStatus(() =>
        service.mutate(
          H1,
          ID_A,
          mutation(1, 1, { name: ' aldi ', favorite: true }),
        ),
      ),
    ).toBe(409);

    expect(listRow(ID_A)).toMatchObject({ name: 'Costco', favorite: false });
    expect(counter()).toBe(versionBefore);
    expect(receipts()).toEqual([]);
    expect(journal(ID_A)).toEqual([]);
    expect(published).toEqual([]);
  });
});

describe('ListService.mutate idempotency', () => {
  it('replays an identical mutation with its original result and no new revision', () => {
    const first = accepted(
      service.mutate(H1, ID_A, mutation(1, 1, { favorite: true })),
    );
    published.length = 0;

    const replay = accepted(
      service.mutate(H1, ID_A, mutation(1, 1, { favorite: true })),
    );

    expect(replay).toEqual({ ...first, replayed: true });
    expect(counter()).toBe(2);
    expect(listRow(ID_A)?.listRevision).toBe(2);
    expect(published).toEqual([]);
  });

  it('replays the recorded conflicts and applied fields, not a fresh merge', () => {
    service.mutate(H1, ID_A, mutation(1, 1, { color: 'red' }));
    const first = accepted(
      service.mutate(
        H1,
        ID_A,
        mutation(2, 1, { color: 'blue', favorite: true }),
      ),
    );

    const replay = accepted(
      service.mutate(
        H1,
        ID_A,
        mutation(2, 1, { color: 'blue', favorite: true }),
      ),
    );

    expect(replay.appliedFields).toEqual(['favorite']);
    expect(replay.conflicts).toEqual(first.conflicts);
    expect(replay.replayed).toBe(true);
  });

  it('treats the same patch with its keys in another order as the same mutation', () => {
    service.mutate(H1, ID_A, mutation(1, 1, { favorite: true, color: 'red' }));

    const replay = accepted(
      service.mutate(
        H1,
        ID_A,
        mutation(1, 1, { color: 'red', favorite: true }),
      ),
    );

    expect(replay.replayed).toBe(true);
  });

  it.each([
    ['another body', 1, { favorite: false, color: 'red' } as ListChanges],
    [
      'another base revision',
      2,
      { favorite: true, color: 'red' } as ListChanges,
    ],
  ])('rejects a reused mutation id with %s', (_, base, changes) => {
    service.mutate(H1, ID_A, mutation(1, 1, { favorite: true, color: 'red' }));
    service.mutate(H1, ID_A, mutation(2, 2, { name: 'Bulk' }));
    const versionBefore = counter();

    const result = service.mutate(H1, ID_A, mutation(1, base, changes));

    expect(result).toMatchObject({
      status: 'rejected',
      code: 'MUTATION_ID_REUSED',
      list: { id: ID_A, name: 'Bulk', favorite: true },
      listRevision: 3,
      version: versionBefore,
    });
    expect(counter()).toBe(versionBefore);
  });

  it('rejects a mutation id already used for another list', () => {
    service.put(H1, ID_B, legacy('Aldi', CREATED + 1));
    service.mutate(H1, ID_A, mutation(1, 1, { favorite: true }));

    const result = service.mutate(H1, ID_B, mutation(1, 1, { favorite: true }));

    expect(result).toMatchObject({
      status: 'rejected',
      code: 'MUTATION_ID_REUSED',
      list: { id: ID_B, favorite: false },
    });
  });

  it('scopes receipts to the household', () => {
    service.put(H2, ID_B, legacy('Theirs', CREATED));
    service.mutate(H1, ID_A, mutation(1, 1, { favorite: true }));

    const response = accepted(
      service.mutate(H2, ID_B, mutation(1, 1, { favorite: true })),
    );

    expect(response.replayed).toBe(false);
    expect(listRow(ID_B)?.favorite).toBe(true);
  });
});

describe('ListService.mutate base revision', () => {
  beforeEach(() => {
    db.update(shoppingList)
      .set({ listRevision: 5, prunedThroughListRevision: 2 })
      .where(eq(shoppingList.id, ID_A))
      .run();
  });

  it('rejects a base revision ahead of the list and applies nothing', () => {
    const versionBefore = counter();

    const result = service.mutate(H1, ID_A, mutation(1, 9, { favorite: true }));

    expect(result).toMatchObject({
      status: 'rejected',
      code: 'BASE_VERSION_AHEAD',
      list: { id: ID_A, favorite: false, listRevision: 5 },
      listRevision: 5,
    });
    expect(counter()).toBe(versionBefore);
    expect(receipts()).toEqual([]);
  });

  it('accepts a base revision equal to the current revision', () => {
    const response = accepted(
      service.mutate(H1, ID_A, mutation(1, 5, { favorite: true })),
    );
    expect(response.listRevision).toBe(6);
  });

  it('rejects a base revision older than the pruned journal and applies nothing', () => {
    const result = service.mutate(H1, ID_A, mutation(1, 1, { favorite: true }));

    expect(result).toMatchObject({
      status: 'rejected',
      code: 'BASE_VERSION_EXPIRED',
      listRevision: 5,
    });
    expect(listRow(ID_A)?.favorite).toBe(false);
    expect(receipts()).toEqual([]);
  });

  it('accepts a base revision equal to the pruned watermark', () => {
    const response = accepted(
      service.mutate(H1, ID_A, mutation(1, 2, { favorite: true })),
    );
    expect(response.appliedFields).toEqual(['favorite']);
  });
});

describe('ListService.mutate authorization and deleted lists', () => {
  it('returns 403 for a list of another household and changes nothing', () => {
    service.put(H2, ID_B, legacy('Theirs', CREATED));
    const versionBefore = counter();

    expect(
      thrownStatus(() =>
        service.mutate(H1, ID_B, mutation(1, 1, { favorite: true })),
      ),
    ).toBe(403);

    expect(listRow(ID_B)?.favorite).toBe(false);
    expect(counter()).toBe(versionBefore);
    expect(receipts()).toEqual([]);
    expect(journal(ID_B)).toEqual([]);
  });

  it('returns 404 for an unknown id and creates nothing', () => {
    expect(
      thrownStatus(() =>
        service.mutate(H1, ID_GONE, mutation(1, 1, { favorite: true })),
      ),
    ).toBe(404);

    expect(listRow(ID_GONE)).toBeUndefined();
    expect(receipts()).toEqual([]);
  });

  it('returns 404 for a deleted list and does not revive it or leave a trace', () => {
    service.delete(H1, ID_A, iso(NOW - 1000));
    const versionBefore = counter();
    published.length = 0;

    for (const changes of [
      { favorite: true },
      { color: 'teal' },
      { name: 'X' },
    ] as ListChanges[]) {
      expect(
        thrownStatus(() => service.mutate(H1, ID_A, mutation(1, 1, changes))),
      ).toBe(404);
    }

    expect(listRow(ID_A)).toMatchObject({
      deletedAt: NOW - 1000,
      favorite: false,
      color: null,
      name: 'Costco',
    });
    expect(counter()).toBe(versionBefore);
    expect(receipts()).toEqual([]);
    expect(journal(ID_A)).toEqual([]);
    expect(published).toEqual([]);
  });

  it('returns 404 for a replay once the list has been deleted', () => {
    service.mutate(H1, ID_A, mutation(1, 1, { favorite: true }));
    service.delete(H1, ID_A, iso(NOW - 1000));

    expect(
      thrownStatus(() =>
        service.mutate(H1, ID_A, mutation(1, 1, { favorite: true })),
      ),
    ).toBe(404);
  });
});

describe('ListService.mutate atomicity', () => {
  it.each(['list_change', 'list_mutation_receipt'])(
    'rolls back the list, version and journal when the %s insert fails',
    (table) => {
      db.$client.exec(
        `CREATE TRIGGER fail_write BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'write failed'); END`,
      );
      const versionBefore = counter();

      expect(() =>
        service.mutate(H1, ID_A, mutation(1, 1, { favorite: true })),
      ).toThrow('write failed');

      expect(listRow(ID_A)).toMatchObject({ favorite: false, listRevision: 1 });
      expect(counter()).toBe(versionBefore);
      expect(journal(ID_A)).toEqual([]);
      expect(receipts()).toEqual([]);
      expect(published).toEqual([]);
    },
  );
});
