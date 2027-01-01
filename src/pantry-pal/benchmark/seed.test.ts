import { hashPassword } from 'better-auth/crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import type { Suggestion, SyncResponse } from '@pantry-pal/shared';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  createDatabase,
  openSqlite,
  runMigrations,
} from '../src/db/database.js';
import { SuggestionService } from '../src/services/suggestion-service.js';
import { SyncService } from '../src/services/sync-service.js';
import { seedFixture } from './seed.js';
import type { SeededHousehold } from './seed.js';

const NOW = Date.UTC(2027, 0, 15);
const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD = 'synthetic-test-password';

const open: ReturnType<typeof openSqlite>[] = [];

function seeded(now = NOW, passwordHash = 'not-a-real-hash') {
  const sqlite = openSqlite(':memory:');
  open.push(sqlite);
  const db = createDatabase(sqlite);
  runMigrations(db);
  return { sqlite, db, fixture: seedFixture(db, { now, passwordHash }) };
}

afterEach(() => {
  for (const sqlite of open.splice(0)) sqlite.close();
});

/** Every row of the seeded tables without its timestamps. */
function contents(sqlite: ReturnType<typeof openSqlite>) {
  const timestamps = /(_at|At)$/;
  return [
    'household',
    'user',
    'account',
    'household_member',
    'shopping_list',
    'list_item',
    'item_suggestion',
    'change_counter',
  ].map((table) =>
    (
      sqlite.prepare(`select * from "${table}" order by rowid`).all() as Record<
        string,
        unknown
      >[]
    ).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([column, value]) => [
          column,
          // Presence of a timestamp is state (crossed off, deleted); its value is not compared.
          timestamps.test(column) ? value === null : value,
        ]),
      ),
    ),
  );
}

describe('seedFixture', () => {
  it.each(['a', 'b'] as const)(
    'gives household %s the approved counts',
    (key) => {
      const { sqlite, fixture } = seeded();
      const household = fixture.households[key];
      const count = (where: string) =>
        sqlite
          .prepare(
            `select count(*) from list_item where household_id = ? and ${where}`,
          )
          .pluck()
          .get(household.householdId);
      const onLargest = `list_id = '${household.largestListId}' and deleted_at is null`;

      expect(household.lists).toHaveLength(10);
      expect(count('deleted_at is null')).toBe(500);
      expect(count('deleted_at is not null')).toBe(500);
      expect(count(onLargest)).toBe(100);
      expect(count(`${onLargest} and crossed_off_at is null`)).toBe(70);
      expect(count(`${onLargest} and crossed_off_at is not null`)).toBe(30);
      expect(
        count(`${onLargest} and crossed_off_at is null and favorite = 1`),
      ).toBe(7);
      expect(
        sqlite
          .prepare(
            'select count(*) from item_suggestion where household_id = ?',
          )
          .pluck()
          .get(household.householdId),
      ).toBe(300);
      expect(
        household.lists.slice(1).reduce((sum, list) => sum + list.liveItems, 0),
      ).toBe(400);
    },
  );

  it('keeps tombstones inside the 30 day retention period', () => {
    const { sqlite } = seeded();

    const oldest = sqlite
      .prepare('select min(deleted_at) from list_item')
      .pluck()
      .get() as number;

    expect(NOW - oldest).toBeLessThan(3 * DAY_MS);
  });

  it('leaves at least 8 names matching "s" that are not active on the largest list', () => {
    const { sqlite, db, fixture } = seeded();
    const { householdId, largestListId } = fixture.households.a;
    const active = new Set(
      sqlite
        .prepare(
          'select name_key from list_item where list_id = ? and deleted_at is null and crossed_off_at is null',
        )
        .pluck()
        .all(largestListId),
    );

    const matching = new SuggestionService(db)
      .list(householdId)
      .map((entry) => nameKey(entry.name))
      .filter(
        (key) =>
          (key.startsWith('s') || key.includes(' s')) && !active.has(key),
      );

    expect(matching.length).toBeGreaterThanOrEqual(8);
  });

  it('queues 25 changes that all apply to the largest list', () => {
    const { sqlite, fixture } = seeded();
    const { largestListId, offlineChanges } = fixture.households.a;
    const liveKeys = sqlite
      .prepare(
        'select name_key from list_item where list_id = ? and deleted_at is null',
      )
      .pluck()
      .all(largestListId);
    const activeIds = sqlite
      .prepare(
        'select id from list_item where list_id = ? and deleted_at is null and crossed_off_at is null and favorite = 0',
      )
      .pluck()
      .all(largestListId);

    expect(offlineChanges.adds.length + offlineChanges.crossOffs.length).toBe(
      25,
    );
    expect(new Set(offlineChanges.adds).size).toBe(offlineChanges.adds.length);
    for (const name of offlineChanges.adds) {
      expect(liveKeys).not.toContain(nameKey(name));
    }
    for (const { id } of offlineChanges.crossOffs) {
      expect(activeIds).toContain(id);
    }
  });

  it('changes exactly 50 items of each household after the cursor', () => {
    const { db, fixture } = seeded();
    const sync = new SyncService(db);

    for (const household of Object.values(fixture.households)) {
      const changes = sync.getChanges(
        household.householdId,
        fixture.syncCursor,
      );

      expect(changes.lists).toEqual([]);
      expect(changes.items).toHaveLength(50);
      expect(changes.items.every((item) => item.deletedAt === null)).toBe(true);
    }
  });

  it('is identical between seedings apart from timestamps', () => {
    const first = seeded(NOW);
    const second = seeded(NOW + DAY_MS);

    expect(contents(second.sqlite)).toEqual(contents(first.sqlite));
    expect(second.fixture).toEqual(first.fixture);
  });

  it('returns no household B row to any household A read', async () => {
    const { db, fixture } = seeded(Date.now(), await hashPassword(PASSWORD));
    const origin = 'http://localhost';
    const app = createApp({
      config: loadConfig({ PUBLIC_ORIGIN: origin }),
      db,
    });
    const signIn = await app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        email: fixture.households.a.email,
        password: PASSWORD,
      }),
    });
    const cookie = signIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const read = async <T>(route: string): Promise<T> => {
      const response = await app.request(route, { headers: { cookie } });
      expect(response.status).toBe(200);
      return (await response.json()) as T;
    };
    const { a, b } = fixture.households;
    const listIds = (household: SeededHousehold) =>
      household.lists.map((list) => list.id);

    for (const since of [0, fixture.syncCursor]) {
      const sync = await read<SyncResponse>(`/api/sync?since=${since}`);

      expect(sync.items.length).toBeGreaterThan(0);
      for (const item of sync.items) expect(listIds(a)).toContain(item.listId);
      for (const list of sync.lists) expect(listIds(b)).not.toContain(list.id);
    }
    const { suggestions } = await read<{ suggestions: Suggestion[] }>(
      '/api/suggestions',
    );
    expect(suggestions).toHaveLength(300);
    expect(
      suggestions.filter((entry) => entry.name.endsWith(' Control')),
    ).toEqual([]);
    const foreign = await app.request(
      `/api/lists/${b.largestListId}/items/${b.offlineChanges.crossOffs[0]!.id}`,
      {
        method: 'PUT',
        headers: { origin, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Intruder',
          crossedOff: false,
          changedAt: new Date().toISOString(),
        }),
      },
    );
    expect(foreign.status).toBe(403);
  });
});
