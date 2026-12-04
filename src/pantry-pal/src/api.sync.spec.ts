import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import type { ListColor } from '@pantry-pal/shared';
import { createHousehold, createUser } from './admin-commands.js';
import { runCli } from './admin-cli.js';
import { ORIGIN, useHarness } from './api.harness.js';
import {
  changeCounter,
  householdMember,
  itemSuggestion,
  listItem,
  maintenanceState,
  shoppingList,
  syncState,
} from './db/schema.js';
import { MaintenanceService } from './services/maintenance-service.js';

const PASSWORD = 'correct horse';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-13T12:00:00.000Z');

const listId = (n: number) =>
  `0192f0c2-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const itemId = (n: number) =>
  `0192f0c3-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const mid = (n: number) =>
  `0192f0c4-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

let ipCounter = 0;
const nextIp = () => `203.0.113.${(ipCounter += 1) % 250}`;

interface SyncList {
  id: string;
  name: string;
  favorite: boolean;
  color: string | null;
  listRevision: number;
  version: number;
  updatedAt: string;
  deletedAt: string | null;
}

interface SyncBody {
  version: number;
  full: boolean;
  lists: SyncList[];
  items: Array<{
    id: string;
    version: number;
    deletedAt: string | null;
    favorite: boolean;
  }>;
}

describe('Sync, suggestions and purge API', () => {
  const ctx = useHarness({ now: () => NOW });

  let h1: string;
  let h2: string;
  let cookieA = '';
  let cookieB = '';
  let cookieNoHousehold = '';

  async function signedInCookie(
    email: string,
    householdId: string,
    detach = false,
  ) {
    const userId = await createUser(
      ctx.h.db,
      { email, name: email.split('@')[0], household: householdId },
      () => Promise.resolve(PASSWORD),
    );
    if (detach) {
      ctx.h.db
        .delete(householdMember)
        .where(eq(householdMember.userId, userId))
        .run();
    }
    const res = await ctx.get('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': nextIp(),
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    return res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  }

  function get(path: string, cookie: string | null = cookieA) {
    const headers: Record<string, string> = { Origin: ORIGIN };
    if (cookie) headers.Cookie = cookie;
    return ctx.get(path, { headers });
  }

  const sync = async (since: string, cookie: string | null = cookieA) => {
    const res = await get(`/api/sync?since=${since}`, cookie);
    return { res, body: (await res.json()) as SyncBody };
  };

  function seedList(o: {
    n: number;
    householdId?: string;
    version: number;
    deletedAt?: number | null;
    favorite?: boolean;
    color?: ListColor | null;
    listRevision?: number;
  }) {
    const name = `List ${o.n}`;
    ctx.h.db
      .insert(shoppingList)
      .values({
        id: listId(o.n),
        householdId: o.householdId ?? h1,
        name,
        nameKey: nameKey(name),
        version: o.version,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: o.deletedAt ?? null,
        favorite: o.favorite ?? false,
        color: o.color ?? null,
        listRevision: o.listRevision ?? 1,
      })
      .run();
  }

  function seedItem(o: {
    n: number;
    list: number;
    householdId?: string;
    version: number;
    favorite?: boolean;
    deletedAt?: number | null;
  }) {
    const name = `Item ${o.n}`;
    ctx.h.db
      .insert(listItem)
      .values({
        id: itemId(o.n),
        householdId: o.householdId ?? h1,
        listId: listId(o.list),
        name,
        nameKey: nameKey(name),
        crossedOffAt: null,
        favorite: o.favorite ?? false,
        version: o.version,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: o.deletedAt ?? null,
      })
      .run();
  }

  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();

  beforeEach(async () => {
    h1 = createHousehold(ctx.h.db, { name: 'Household One' });
    h2 = createHousehold(ctx.h.db, { name: 'Household Two' });
    cookieA = await signedInCookie('a@test.com', h1);
    cookieB = await signedInCookie('b@test.com', h2);
    cookieNoHousehold = '';
  });

  describe('GET /api/sync', () => {
    beforeEach(() => {
      // h1: live list v1, deleted list v2, live item v3, deleted item v4; h2: live list v5, item v6
      seedList({ n: 1, version: 1 });
      seedList({ n: 2, version: 2, deletedAt: NOW - DAY });
      seedItem({ n: 1, list: 1, version: 3 });
      seedItem({ n: 2, list: 1, version: 4, deletedAt: NOW - DAY });
      seedList({ n: 10, householdId: h2, version: 5 });
      seedItem({ n: 10, list: 10, householdId: h2, version: 6 });
    });

    it('Sync_WithSinceZero_ReturnsAllLiveAndDeletedRowsAndHighestVersion', async () => {
      // Given
      const since = '0';

      // When
      const { res, body } = await sync(since);

      // Then
      expect(res.status).toBe(200);
      expect(body.full).toBe(false);
      expect(body.version).toBe(4);
      expect(ids(body.lists)).toEqual([listId(1), listId(2)]);
      expect(ids(body.items)).toEqual([itemId(1), itemId(2)]);
      expect(body.items.find((i) => i.id === itemId(2))?.deletedAt).not.toBe(
        null,
      );
    });

    it('Sync_WithoutSince_DefaultsToZero', async () => {
      // Given
      const path = '/api/sync';

      // When
      const res = await get(path);

      // Then
      const body = (await res.json()) as SyncBody;
      expect(res.status).toBe(200);
      expect(body.items).toHaveLength(2);
    });

    it('Sync_WithSinceN_ReturnsOnlyRowsNewerIncludingTombstones', async () => {
      // Given
      const since = '2';

      // When
      const { res, body } = await sync(since);

      // Then
      expect(res.status).toBe(200);
      expect(body.full).toBe(false);
      expect(body.lists).toEqual([]);
      expect(ids(body.items)).toEqual([itemId(1), itemId(2)]);
      expect(body.items.every((i) => i.version > 2)).toBe(true);
      expect(body.items.find((i) => i.id === itemId(2))?.deletedAt).not.toBe(
        null,
      );
    });

    it('Sync_WithSinceAtHighestVersion_ReturnsNoRows', async () => {
      // Given
      const since = '4';

      // When
      const { res, body } = await sync(since);

      // Then
      expect(res.status).toBe(200);
      expect(body.version).toBe(4);
      expect(body.lists).toEqual([]);
      expect(body.items).toEqual([]);
    });

    it('Sync_WithFavouriteItems_ReportsFavoriteTrueForLiveAndFalseForTombstones', async () => {
      // Given a live favourite item and a tombstone whose row still holds favorite true
      seedItem({ n: 3, list: 1, version: 7, favorite: true });
      seedItem({
        n: 4,
        list: 1,
        version: 8,
        favorite: true,
        deletedAt: NOW - DAY,
      });

      // When the household syncs from the earlier cursor
      const { res, body } = await sync('4');

      // Then only the live item is a favourite
      expect(res.status).toBe(200);
      expect(
        Object.fromEntries(body.items.map((i) => [i.id, i.favorite])),
      ).toEqual({ [itemId(3)]: true, [itemId(4)]: false });
    });

    it('Sync_ForAnotherHousehold_NeverReturnsForeignRows', async () => {
      // Given
      const cookie = cookieB;

      // When
      const { res, body } = await sync('0', cookie);

      // Then
      expect(res.status).toBe(200);
      expect(body.version).toBe(6);
      expect(ids(body.lists)).toEqual([listId(10)]);
      expect(ids(body.items)).toEqual([itemId(10)]);
    });

    it('Sync_WithSinceBelowPurgeHorizon_ReturnsFullSnapshotOfLiveRowsOnly', async () => {
      // Given
      ctx.h.db
        .insert(syncState)
        .values({ householdId: h1, purgedThroughVersion: 3 })
        .run();

      // When
      const { res, body } = await sync('2');

      // Then
      expect(res.status).toBe(200);
      expect(body.full).toBe(true);
      expect(ids(body.lists)).toEqual([listId(1)]);
      expect(ids(body.items)).toEqual([itemId(1)]);
      expect(body.version).toBe(4);
    });

    it('Sync_WithSinceEqualToPurgeHorizon_ReturnsDelta', async () => {
      // Given
      ctx.h.db
        .insert(syncState)
        .values({ householdId: h1, purgedThroughVersion: 3 })
        .run();

      // When
      const { res, body } = await sync('3');

      // Then
      expect(res.status).toBe(200);
      expect(body.full).toBe(false);
      expect(ids(body.items)).toEqual([itemId(2)]);
    });

    it('Sync_PurgeHorizonOfOtherHousehold_DoesNotAffectCaller', async () => {
      // Given
      ctx.h.db
        .insert(syncState)
        .values({ householdId: h2, purgedThroughVersion: 100 })
        .run();

      // When
      const { body } = await sync('0');

      // Then
      expect(body.full).toBe(false);
    });

    it.each(['abc', '-1', '1.5', '', '1e3', '99999999999999999999'])(
      'Sync_WithInvalidSince_%j_Returns400ValidationFailed',
      async (since) => {
        // Given
        const value = encodeURIComponent(since);

        // When
        const res = await get(`/api/sync?since=${value}`);

        // Then
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.code).toBe('validation_failed');
        expect(body.error.message).toBe('Request is invalid.');
        expect(body.error.details).toHaveLength(1);
      },
    );

    it('Sync_WithoutAuthentication_Returns401', async () => {
      // Given
      const cookie = null;

      // When
      const res = await get('/api/sync?since=0', cookie);

      // Then
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe('unauthenticated');
    });

    it('Sync_WhenUserHasNoHousehold_Returns403', async () => {
      // Given
      cookieNoHousehold = await signedInCookie('n@test.com', h1, true);

      // When
      const res = await get('/api/sync?since=0', cookieNoHousehold);

      // Then
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe('forbidden');
    });

    it('Sync_ForHouseholdWithoutData_ReturnsVersionZeroAndEmptyArrays', async () => {
      // Given
      ctx.h.db.delete(listItem).where(eq(listItem.householdId, h2)).run();
      ctx.h.db
        .delete(shoppingList)
        .where(eq(shoppingList.householdId, h2))
        .run();

      // When
      const { res, body } = await sync('0', cookieB);

      // Then
      expect(res.status).toBe(200);
      expect(body).toEqual({
        version: 0,
        full: false,
        lists: [],
        items: [],
        barcodes: [],
      });
    });
  });

  describe('GET /api/sync list favourite, colour and revision', () => {
    type Patch = { name?: string; favorite?: boolean; color?: string | null };
    type Row = [string, Patch, Patch];

    const setCounter = (value: number) =>
      ctx.h.db
        .update(changeCounter)
        .set({ value })
        .where(eq(changeCounter.id, 1))
        .run();

    function mutateList(
      id: string,
      body: Record<string, unknown>,
      cookie = cookieA,
    ) {
      return ctx.get(`/api/lists/${id}`, {
        method: 'PUT',
        headers: {
          Origin: ORIGIN,
          Cookie: cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          mutationId: mid(1),
          baseListRevision: 1,
          changes: { favorite: true },
          ...body,
        }),
      });
    }

    const bothOrders = (rows: Row[]): Row[] =>
      rows.flatMap(([label, first, second]): Row[] => [
        [`${label}_FirstChangeArrivesFirst`, first, second],
        [`${label}_SecondChangeArrivesFirst`, second, first],
      ]);

    const listOf = (body: SyncBody, n: number) =>
      body.lists.find((l) => l.id === listId(n));

    it('Sync_WithListsStoredWithoutNewValues_ReadsNotFavoriteNoColorRevisionOne', async () => {
      // Given a list stored with only the pre-existing columns set
      ctx.h.sqlite
        .prepare(
          'INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, 1)',
        )
        .run(listId(1), h1, 'Legacy', 'legacy');

      // When syncing from the beginning
      const { res, body } = await sync('0');

      // Then the list reads with the column defaults
      expect(res.status).toBe(200);
      expect(listOf(body, 1)).toEqual({
        id: listId(1),
        name: 'Legacy',
        favorite: false,
        color: null,
        position: null,
        listRevision: 1,
        version: 1,
        updatedAt: new Date(1).toISOString(),
        deletedAt: null,
      });
    });

    it('Sync_WithFavoriteColoredList_ReturnsBothValuesAndRevision', async () => {
      // Given a favourite purple list at revision 4 next to a plain one
      seedList({
        n: 1,
        version: 1,
        favorite: true,
        color: 'purple',
        listRevision: 4,
      });
      seedList({ n: 2, version: 2 });

      // When syncing from the beginning
      const { body } = await sync('0');

      // Then each list carries its own values
      expect(listOf(body, 1)).toMatchObject({
        favorite: true,
        color: 'purple',
        listRevision: 4,
      });
      expect(listOf(body, 2)).toMatchObject({
        favorite: false,
        color: null,
        listRevision: 1,
      });
    });

    it('Sync_AfterFavoriteMutation_ReturnsOnlyThatListInTheDeltaWithTheNewValue', async () => {
      // Given two lists and a client at the current cursor
      seedList({ n: 1, version: 1 });
      seedList({ n: 2, version: 2 });
      setCounter(2);
      const before = await sync('0');
      expect(before.body.version).toBe(2);

      // When the first list is favourited
      const changed = await mutateList(listId(1), {});
      expect(changed.status).toBe(200);

      // Then the delta from the old cursor holds only that list with the new values
      const { body } = await sync('2');
      expect(body.version).toBe(3);
      expect(body.lists).toHaveLength(1);
      expect(listOf(body, 1)).toMatchObject({
        favorite: true,
        listRevision: 2,
        version: 3,
      });
    });

    it.each(
      bothOrders([
        [
          'Sync_AfterRenameAndFavorite',
          { name: 'Weekly shop' },
          { favorite: true },
        ],
        [
          'Sync_AfterRenameAndColor',
          { name: 'Weekly shop' },
          { color: 'teal' },
        ],
        ['Sync_AfterFavoriteAndColor', { favorite: true }, { color: 'blue' }],
      ]),
    )(
      '%s_ReturnsTheMergedListFromTwoDevicesOnTheSameRevision',
      async (_label, early, late) => {
        // Given a list both devices hold at revision 1
        seedList({ n: 1, version: 1 });
        setCounter(1);

        // When the two devices change different fields in either order, both based on revision 1
        const first = await mutateList(listId(1), {
          mutationId: mid(1),
          changes: early,
        });
        const second = await mutateList(listId(1), {
          mutationId: mid(2),
          changes: late,
        });

        // Then a client syncing afterwards reads both changes at revision 3
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        const { body } = await sync('0');
        expect(listOf(body, 1)).toMatchObject({
          name: 'List 1',
          favorite: false,
          color: null,
          ...early,
          ...late,
          listRevision: 3,
          version: 3,
        });
      },
    );

    it.each(
      bothOrders([
        ['Sync_AfterSameColorChanges', { color: 'teal' }, { color: 'blue' }],
        [
          'Sync_AfterSameNameChanges',
          { name: 'Weekly shop' },
          { name: 'Big shop' },
        ],
      ]),
    )(
      '%s_ReturnsTheArrivedValueAndNoDeltaForTheConflict',
      async (_label, early, late) => {
        // Given a list both devices hold at revision 1
        seedList({ n: 1, version: 1 });
        setCounter(1);
        const field = Object.keys(early)[0] as keyof Patch;

        // When both devices change the same field and the second arrives after the first
        const first = await mutateList(listId(1), {
          mutationId: mid(1),
          changes: early,
        });
        const cursor = (await sync('0')).body.version;
        const second = await mutateList(listId(1), {
          mutationId: mid(2),
          changes: late,
        });

        // Then the conflicting change adds nothing to the delta and the first value stands
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        expect((await second.json()).conflicts).toHaveLength(1);
        const delta = await sync(String(cursor));
        expect(delta.body.version).toBe(cursor);
        expect(delta.body.lists).toEqual([]);
        expect(listOf((await sync('0')).body, 1)).toMatchObject({
          [field]: early[field],
          listRevision: 2,
        });
      },
    );

    it('Sync_AfterDelete_ReturnsTombstoneWithFavoriteColorAndRevision', async () => {
      // Given a list favourited and coloured by mutations
      seedList({ n: 1, version: 1 });
      setCounter(1);
      await mutateList(listId(1), { mutationId: mid(1) });
      await mutateList(listId(1), {
        mutationId: mid(2),
        baseListRevision: 2,
        changes: { color: 'green' },
      });
      const cursor = (await sync('0')).body.version;

      // When the list is deleted
      const deleted = await ctx.get(
        `/api/lists/${listId(1)}?changedAt=${encodeURIComponent(new Date(NOW).toISOString())}`,
        { method: 'DELETE', headers: { Origin: ORIGIN, Cookie: cookieA } },
      );
      expect(deleted.status).toBe(204);

      // Then the tombstone keeps the values and the revision
      const { body } = await sync(String(cursor));
      expect(listOf(body, 1)).toMatchObject({
        favorite: true,
        color: 'green',
        listRevision: 3,
        version: cursor + 1,
      });
      expect(listOf(body, 1)?.deletedAt).not.toBeNull();
    });

    it('Sync_AfterMutationInAnotherHousehold_LeavesTheCallerUnchanged', async () => {
      // Given a list in each household
      seedList({ n: 1, version: 1 });
      seedList({ n: 10, householdId: h2, version: 2 });
      setCounter(2);

      // When household one favourites its list
      expect((await mutateList(listId(1), {})).status).toBe(200);

      // Then household two sees neither a new version nor changed values
      const { body } = await sync('0', cookieB);
      expect(body.version).toBe(2);
      expect(ids(body.lists)).toEqual([listId(10)]);
      expect(listOf(body, 10)).toMatchObject({
        favorite: false,
        color: null,
        listRevision: 1,
      });
    });

    it('Sync_AfterMutationOfAnotherHouseholdList_Returns403AndLeavesTheListUnchanged', async () => {
      // Given a list in household two
      seedList({ n: 10, householdId: h2, version: 1 });
      setCounter(1);

      // When household one tries to favourite it
      const res = await mutateList(listId(10), {});

      // Then it is forbidden and the owner still reads the defaults
      expect(res.status).toBe(403);
      const { body } = await sync('0', cookieB);
      expect(listOf(body, 10)).toMatchObject({
        favorite: false,
        listRevision: 1,
      });
    });

    it('Sync_AfterMutationWithoutAuthentication_Returns401AndLeavesTheListUnchanged', async () => {
      // Given a list in household one
      seedList({ n: 1, version: 1 });
      setCounter(1);

      // When a mutation is sent without a session
      const res = await ctx.get(`/api/lists/${listId(1)}`, {
        method: 'PUT',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mutationId: mid(1),
          baseListRevision: 1,
          changes: { favorite: true },
        }),
      });

      // Then it is unauthenticated and the list still reads the defaults
      expect(res.status).toBe(401);
      const { body } = await sync('0');
      expect(listOf(body, 1)).toMatchObject({
        favorite: false,
        listRevision: 1,
      });
    });
  });

  describe('GET /api/suggestions', () => {
    function seedSuggestion(
      householdId: string,
      key: string,
      lastUsedAt: number,
      useCount = 1,
    ) {
      ctx.h.db
        .insert(itemSuggestion)
        .values({ householdId, nameKey: key, name: key, useCount, lastUsedAt })
        .run();
    }

    it('Suggestions_WithHistory_ReturnsMostRecentlyUsedFirst', async () => {
      // Given
      seedSuggestion(h1, 'milk', NOW - 3 * DAY, 4);
      seedSuggestion(h1, 'eggs', NOW - 1 * DAY, 2);
      seedSuggestion(h1, 'bread', NOW - 2 * DAY);

      // When
      const res = await get('/api/suggestions');

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        suggestions: [
          {
            name: 'eggs',
            useCount: 2,
            lastUsedAt: new Date(NOW - DAY).toISOString(),
          },
          {
            name: 'bread',
            useCount: 1,
            lastUsedAt: new Date(NOW - 2 * DAY).toISOString(),
          },
          {
            name: 'milk',
            useCount: 4,
            lastUsedAt: new Date(NOW - 3 * DAY).toISOString(),
          },
        ],
      });
    });

    it('Suggestions_WithoutHistory_ReturnsEmptyList', async () => {
      // Given
      const cookie = cookieB;

      // When
      const res = await get('/api/suggestions', cookie);

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ suggestions: [] });
    });

    it('Suggestions_WithMoreThan2000Entries_ReturnsNewest2000', async () => {
      // Given
      ctx.h.sqlite.transaction(() => {
        for (let i = 0; i < 2005; i += 1) {
          seedSuggestion(h1, `item-${i.toString().padStart(4, '0')}`, NOW - i);
        }
      })();

      // When
      const res = await get('/api/suggestions');

      // Then
      const { suggestions } = (await res.json()) as {
        suggestions: Array<{ name: string }>;
      };
      expect(res.status).toBe(200);
      expect(suggestions).toHaveLength(2000);
      expect(suggestions[0].name).toBe('item-0000');
      expect(suggestions[1999].name).toBe('item-1999');
    });

    it('Suggestions_FromAnotherHousehold_AreNeverReturned', async () => {
      // Given
      seedSuggestion(h2, 'secret-item', NOW);
      seedSuggestion(h1, 'mine', NOW - DAY);

      // When
      const res = await get('/api/suggestions');

      // Then
      const { suggestions } = (await res.json()) as {
        suggestions: Array<{ name: string }>;
      };
      expect(suggestions.map((s) => s.name)).toEqual(['mine']);
    });

    it('Suggestions_WithoutAuthentication_Returns401', async () => {
      // Given
      const cookie = null;

      // When
      const res = await get('/api/suggestions', cookie);

      // Then
      expect(res.status).toBe(401);
    });

    it('Suggestions_WhenUserHasNoHousehold_Returns403', async () => {
      // Given
      cookieNoHousehold = await signedInCookie('n@test.com', h1, true);

      // When
      const res = await get('/api/suggestions', cookieNoHousehold);

      // Then
      expect(res.status).toBe(403);
    });
  });

  describe('DELETE /api/suggestions/:nameKey', () => {
    function seedSaved(householdId: string, name: string) {
      ctx.h.db
        .insert(itemSuggestion)
        .values({
          householdId,
          nameKey: nameKey(name),
          name,
          useCount: 1,
          lastUsedAt: NOW,
        })
        .run();
    }

    function seedNamedList(
      n: number,
      name: string,
      householdId = h1,
      deleted = false,
    ) {
      ctx.h.db
        .insert(shoppingList)
        .values({
          id: listId(n),
          householdId,
          name,
          nameKey: nameKey(name),
          version: n,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: deleted ? NOW : null,
        })
        .run();
    }

    function seedNamedItem(
      n: number,
      list: number,
      name: string,
      o: { crossedOff?: boolean; deleted?: boolean; householdId?: string } = {},
    ) {
      ctx.h.db
        .insert(listItem)
        .values({
          id: itemId(n),
          householdId: o.householdId ?? h1,
          listId: listId(list),
          name,
          nameKey: nameKey(name),
          crossedOffAt: o.crossedOff ? NOW : null,
          version: 100 + n,
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: o.deleted ? NOW : null,
        })
        .run();
    }

    function remove(
      segment: string,
      o: {
        cookie?: string | null;
        household?: string | null;
        query?: string;
      } = {},
    ) {
      const cookie = o.cookie === undefined ? cookieA : o.cookie;
      const household = o.household === undefined ? h1 : o.household;
      const headers: Record<string, string> = { Origin: ORIGIN };
      if (cookie) headers.Cookie = cookie;
      if (household) headers['X-Pantry-Household'] = household;
      return ctx.get(`/api/suggestions/${segment}${o.query ?? ''}`, {
        method: 'DELETE',
        headers,
      });
    }

    async function savedNames(cookie = cookieA) {
      const res = await get('/api/suggestions', cookie);
      const body = (await res.json()) as {
        suggestions: Array<{ name: string }>;
      };
      return body.suggestions.map((s) => s.name);
    }

    it('Delete_WhenNotOnAnyList_Returns204AndRemovesFromSuggestions', async () => {
      // Given
      seedSaved(h1, 'Milk');
      seedSaved(h1, 'Eggs');

      // When
      const res = await remove('milk');

      // Then
      expect(res.status).toBe(204);
      expect(await res.text()).toBe('');
      expect(await savedNames()).toEqual(['Eggs']);
    });

    it('Delete_WhenOnActiveItems_Returns409WithListsSortedByName', async () => {
      // Given
      seedSaved(h1, 'Milk');
      seedNamedList(1, 'Zebra');
      seedNamedList(2, 'apple');
      seedNamedList(3, 'Other');
      seedNamedItem(1, 1, 'Milk');
      seedNamedItem(2, 2, 'Milk');
      seedNamedItem(3, 3, 'Bread');

      // When
      const res = await remove('milk');

      // Then
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: {
          code: 'name_in_use',
          message: 'The name is on a list.',
          details: {
            code: 'nameInUse',
            lists: [
              { id: listId(2), name: 'apple' },
              { id: listId(1), name: 'Zebra' },
            ],
          },
        },
      });
      expect(await savedNames()).toEqual(['Milk']);
    });

    it('Delete_WhenOnlyOnCrossedOffItem_Returns409', async () => {
      // Given
      seedSaved(h1, 'Milk');
      seedNamedList(1, 'Weekly');
      seedNamedItem(1, 1, 'Milk', { crossedOff: true });

      // When
      const res = await remove('milk');

      // Then
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        error: { details: { lists: [{ id: listId(1), name: 'Weekly' }] } },
      });
    });

    it('Delete_WhenOnlyItemIsDeleted_Returns204', async () => {
      // Given
      seedSaved(h1, 'Milk');
      seedNamedList(1, 'Weekly');
      seedNamedItem(1, 1, 'Milk', { deleted: true });

      // When
      const res = await remove('milk');

      // Then
      expect(res.status).toBe(204);
    });

    it('Delete_WhenOnlyListIsDeleted_Returns204', async () => {
      // Given
      seedSaved(h1, 'Milk');
      seedNamedList(1, 'Old', h1, true);
      seedNamedItem(1, 1, 'Milk');

      // When
      const res = await remove('milk');

      // Then
      expect(res.status).toBe(204);
    });

    it('Delete_WhenAnotherHouseholdHasTheNameOnAList_Returns204', async () => {
      // Given
      seedSaved(h1, 'Milk');
      seedNamedList(10, 'Theirs', h2);
      seedNamedItem(10, 10, 'Milk', { householdId: h2 });

      // When
      const res = await remove('milk');

      // Then
      expect(res.status).toBe(204);
    });

    it('Delete_WithDifferentCaseAndSpacing_MatchesByNameKey', async () => {
      // Given
      seedSaved(h1, 'Whole Milk');
      seedNamedList(1, 'Weekly');
      seedNamedItem(1, 1, '  WHOLE   milk ');

      // When
      const inUse = await remove('%20WHOLE%20%20Milk%20');
      ctx.h.db.delete(listItem).run();
      const gone = await remove('whole%20milk');

      // Then
      expect(inUse.status).toBe(409);
      expect(gone.status).toBe(204);
    });

    it('Delete_WhenNameUnknown_Returns404', async () => {
      // Given
      seedSaved(h1, 'Milk');

      // When
      const res = await remove('eggs');

      // Then
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({
        error: { code: 'not_found', message: 'Not found.' },
      });
    });

    it('Delete_OfAnotherHouseholdsName_Returns404AndLeavesItUntouched', async () => {
      // Given
      seedSaved(h2, 'Secret');

      // When
      const res = await remove('secret');

      // Then
      expect(res.status).toBe(404);
      expect(await savedNames(cookieB)).toEqual(['Secret']);
    });

    it('Delete_WithoutAuthentication_Returns401', async () => {
      // Given
      seedSaved(h1, 'Milk');

      // When
      const res = await remove('milk', { cookie: null });

      // Then
      expect(res.status).toBe(401);
      expect(await savedNames()).toEqual(['Milk']);
    });

    it('Delete_WithoutHouseholdHeader_Returns403', async () => {
      // Given
      seedSaved(h1, 'Milk');

      // When
      const missing = await remove('milk', { household: null });
      const other = await remove('milk', { household: h2 });

      // Then
      expect([missing.status, other.status]).toEqual([403, 403]);
      expect(await savedNames()).toEqual(['Milk']);
    });

    it('Delete_WithCrossSiteOrigin_Returns403', async () => {
      // Given
      seedSaved(h1, 'Milk');

      // When
      const res = await ctx.get('/api/suggestions/milk', {
        method: 'DELETE',
        headers: {
          Origin: 'https://evil.example',
          Cookie: cookieA,
          'X-Pantry-Household': h1,
        },
      });

      // Then
      expect(res.status).toBe(403);
      expect(await savedNames()).toEqual(['Milk']);
    });

    it('Delete_WhenUserHasNoHousehold_Returns403', async () => {
      // Given
      cookieNoHousehold = await signedInCookie('n2@test.com', h1, true);

      // When
      const res = await remove('milk', { cookie: cookieNoHousehold });

      // Then
      expect(res.status).toBe(403);
    });

    it('Delete_WithBlankOrTooLongName_Returns400', async () => {
      // Given
      const blank = '%20%20';
      const tooLong = 'a'.repeat(201);
      const longEnough = 'a'.repeat(200);

      // When
      const blankRes = await remove(blank);
      const longRes = await remove(tooLong);
      const okLength = await remove(longEnough);

      // Then
      expect(blankRes.status).toBe(400);
      expect(longRes.status).toBe(400);
      expect(await longRes.json()).toMatchObject({
        error: { code: 'validation_failed' },
      });
      expect(okLength.status).toBe(404);
    });

    it('Delete_WithQueryParameters_Returns400', async () => {
      // Given
      seedSaved(h1, 'Milk');

      // When
      const res = await remove('milk', { query: '?force=1' });

      // Then
      expect(res.status).toBe(400);
      expect(await savedNames()).toEqual(['Milk']);
    });

    it.each(['AC/DC', '100% juice', 'Crème brûlée', 'a?b#c', '日本語 パン'])(
      'Delete_WithSpecialCharacters_RoundTrips: %s',
      async (name) => {
        // Given
        seedSaved(h1, name);

        // When
        const res = await remove(encodeURIComponent(nameKey(name)));

        // Then
        expect(res.status).toBe(204);
        expect(await savedNames()).toEqual([]);
      },
    );

    it('Delete_ThenAddingItemWithSameName_RecreatesSuggestion', async () => {
      // Given
      seedSaved(h1, 'Milk');
      seedNamedList(1, 'Weekly');
      await remove('milk');

      // When
      const put = await ctx.get(`/api/lists/${listId(1)}/items/${itemId(1)}`, {
        method: 'PUT',
        headers: {
          Origin: ORIGIN,
          Cookie: cookieA,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Milk',
          crossedOff: false,
          changedAt: new Date(NOW).toISOString(),
        }),
      });

      // Then
      expect(put.status).toBe(201);
      expect(await savedNames()).toEqual(['Milk']);
    });
  });

  describe('PATCH /api/suggestions/:nameKey', () => {
    const rename = (
      key: string,
      body: unknown,
      options: { cookie?: string | null; household?: string } = {},
    ) => {
      const cookie = options.cookie === undefined ? cookieA : options.cookie;
      return ctx.get(`/api/suggestions/${key}`, {
        method: 'PATCH',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          'X-Pantry-Household': options.household ?? h1,
          ...(cookie && { Cookie: cookie }),
        },
        body: JSON.stringify(body),
      });
    };

    beforeEach(() => {
      ctx.h.db
        .insert(itemSuggestion)
        .values({
          householdId: h1,
          nameKey: 'mlik',
          name: 'Mlik',
          useCount: 1,
          lastUsedAt: NOW,
        })
        .run();
    });

    it('Rename_ItemOnList_ReachesOtherDevicesThroughSync', async () => {
      // Given
      seedList({ n: 1, version: 1 });
      seedItem({ n: 1, list: 1, version: 1 });
      ctx.h.db
        .update(listItem)
        .set({ name: 'Mlik', nameKey: 'mlik' })
        .where(eq(listItem.id, itemId(1)))
        .run();
      // The seeded rows hold version 1, so the rename takes a later one.
      ctx.h.db.update(changeCounter).set({ value: 1 }).run();

      // When
      const res = await rename('mlik', { name: 'Milk' });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ suggestion: { name: 'Milk' } });
      const { body } = await sync('1');
      expect(body.items).toMatchObject([{ id: itemId(1), name: 'Milk' }]);
    });

    it('Rename_Unauthenticated_Returns401', async () => {
      const res = await rename('mlik', { name: 'Milk' }, { cookie: null });

      expect(res.status).toBe(401);
    });

    it('Rename_ForeignHouseholdHeader_Returns403', async () => {
      const res = await rename('mlik', { name: 'Milk' }, { household: h2 });

      expect(res.status).toBe(403);
    });

    it('Rename_NameSavedOnlyElsewhere_Returns404', async () => {
      const res = await rename(
        'mlik',
        { name: 'Milk' },
        { cookie: cookieB, household: h2 },
      );

      expect(res.status).toBe(404);
    });

    it('Rename_BlankName_Returns400', async () => {
      const res = await rename('mlik', { name: '  ' });

      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/suggestions/preserve-batch', () => {
    const names = [
      { id: itemId(1), name: '  Whole   Milk  ' },
      { id: itemId(2), name: 'whole milk' },
    ];

    function preserve(body: unknown, cookie: string | null = cookieA) {
      const headers: Record<string, string> = {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        'X-Pantry-Household': h1,
      };
      if (cookie) headers.Cookie = cookie;
      return ctx.get('/api/suggestions/preserve-batch', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
    }

    it('saves normalized names only once and keeps them household scoped', async () => {
      const first = await preserve({ names });
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({
        results: [
          { id: itemId(1), status: 'added' },
          { id: itemId(2), status: 'existing' },
        ],
      });
      const retry = await preserve({ names });
      expect(await retry.json()).toEqual({
        results: [
          { id: itemId(1), status: 'existing' },
          { id: itemId(2), status: 'existing' },
        ],
      });
      expect(await (await get('/api/suggestions', cookieA)).json()).toEqual({
        suggestions: [
          {
            name: 'Whole Milk',
            useCount: 1,
            lastUsedAt: new Date(NOW).toISOString(),
          },
        ],
      });
      expect(await (await get('/api/suggestions', cookieB)).json()).toEqual({
        suggestions: [],
      });
    });

    it('rejects invalid entries and client-supplied household scope without writing', async () => {
      const invalid = await preserve({
        names: [
          { id: itemId(1), name: 'Valid' },
          { id: itemId(2), name: '' },
        ],
      });
      expect(invalid.status).toBe(400);
      const body = (await invalid.json()) as {
        error: { code: string; details: { path: string }[] };
      };
      expect(body.error.code).toBe('validation_failed');
      expect(body.error.details.map((detail) => detail.path)).toContain(
        'names.1.name',
      );
      expect((await preserve({ names, householdId: h2 })).status).toBe(400);
      expect(
        (
          await ctx.get('/api/suggestions/preserve-batch?householdId=other', {
            method: 'POST',
            headers: {
              Origin: ORIGIN,
              'Content-Type': 'application/json',
              Cookie: cookieA,
              'X-Pantry-Household': h1,
            },
            body: JSON.stringify({ names }),
          })
        ).status,
      ).toBe(400);
      expect(await (await get('/api/suggestions')).json()).toEqual({
        suggestions: [],
      });
    });

    it('accepts 100 entries and rejects empty and oversized batches', async () => {
      const batch = Array.from({ length: 101 }, (_, index) => ({
        id: itemId(index + 1),
        name: `Item ${index + 1}`,
      }));
      expect((await preserve({ names: [] })).status).toBe(400);
      expect((await preserve({ names: batch })).status).toBe(400);
      expect((await preserve({ names: batch.slice(0, 100) })).status).toBe(200);
      const result = (await (await get('/api/suggestions')).json()) as {
        suggestions: unknown[];
      };
      expect(result.suggestions).toHaveLength(100);
    });

    it('rejects unauthenticated and non-member requests before accessing suggestions', async () => {
      cookieNoHousehold = await signedInCookie('n@test.com', h1, true);
      const trace = ctx.h.traceQueries();
      try {
        expect((await preserve({ names }, null)).status).toBe(401);
        expect((await preserve({ names }, cookieNoHousehold)).status).toBe(403);
        expect(
          trace.queries.some((query) => query.sql.includes('item_suggestion')),
        ).toBe(false);
      } finally {
        trace.stop();
      }
    });

    it('rejects an originating household that differs from the session before accessing suggestions', async () => {
      const trace = ctx.h.traceQueries();
      try {
        expect((await preserve({ names }, cookieB)).status).toBe(403);
        expect(
          trace.queries.some((query) => query.sql.includes('item_suggestion')),
        ).toBe(false);
      } finally {
        trace.stop();
      }
      expect(await (await get('/api/suggestions', cookieB)).json()).toEqual({
        suggestions: [],
      });
    });
  });

  describe('Daily purge', () => {
    // Old (31 days) and recent (29 days) tombstones for h1, plus an old one for h2.
    beforeEach(() => {
      seedList({ n: 1, version: 1 });
      seedItem({ n: 1, list: 1, version: 2, deletedAt: NOW - 31 * DAY });
      seedItem({ n: 2, list: 1, version: 3, deletedAt: NOW - 29 * DAY });
      seedItem({ n: 3, list: 1, version: 4 });
      seedList({ n: 10, householdId: h2, version: 5 });
      seedItem({
        n: 10,
        list: 10,
        householdId: h2,
        version: 6,
        deletedAt: NOW - 40 * DAY,
      });
    });

    const remaining = () =>
      ctx.h.db
        .select({ id: listItem.id })
        .from(listItem)
        .all()
        .map((r) => r.id)
        .sort();

    it('Purge_WithTombstonesOlderAndNewerThan30Days_RemovesOnlyOlderOnesAndSetsHorizon', async () => {
      // Given
      const service = new MaintenanceService(ctx.h.db, () => NOW);

      // When
      const result = service.purgeTombstones();

      // Then
      expect(result).toEqual({ lists: 0, items: 2, barcodes: 0 });
      expect(remaining()).toEqual([itemId(2), itemId(3)]);
      const horizons = Object.fromEntries(
        ctx.h.db
          .select()
          .from(syncState)
          .all()
          .map((r) => [r.householdId, r.purgedThroughVersion]),
      );
      expect(horizons).toEqual({ [h1]: 2, [h2]: 6 });
      expect(ctx.h.db.select().from(maintenanceState).get()?.lastRunAt).toBe(
        NOW,
      );
    });

    it('Purge_ThenSyncWithOldSince_ReturnsFullSnapshotWithoutPurgedRows', async () => {
      // Given
      new MaintenanceService(ctx.h.db, () => NOW).purgeTombstones();

      // When
      const { res, body } = await sync('1');

      // Then
      expect(res.status).toBe(200);
      expect(body.full).toBe(true);
      expect(ids(body.items)).toEqual([itemId(3)]);
    });

    it('Purge_ThenSyncWithSinceAtHorizon_ReturnsDeltaWithRecentTombstone', async () => {
      // Given
      new MaintenanceService(ctx.h.db, () => NOW).purgeTombstones();

      // When
      const { body } = await sync('2');

      // Then
      expect(body.full).toBe(false);
      expect(ids(body.items)).toEqual([itemId(2), itemId(3)]);
    });

    it('Purge_RunTwice_IsIdempotentAndKeepsHorizon', async () => {
      // Given
      const service = new MaintenanceService(ctx.h.db, () => NOW);
      service.purgeTombstones();

      // When
      const second = service.purgeTombstones();

      // Then
      expect(second).toEqual({ lists: 0, items: 0, barcodes: 0 });
      expect(
        ctx.h.db
          .select()
          .from(syncState)
          .where(eq(syncState.householdId, h1))
          .get()?.purgedThroughVersion,
      ).toBe(2);
    });

    it('Purge_WhenListDeletedOver30DaysAgoWithNoItems_RemovesList', async () => {
      // Given
      seedList({ n: 20, version: 7, deletedAt: NOW - 31 * DAY });

      // When
      const result = new MaintenanceService(
        ctx.h.db,
        () => NOW,
      ).purgeTombstones();

      // Then
      expect(result.lists).toBe(1);
      expect(
        ctx.h.db
          .select()
          .from(shoppingList)
          .where(eq(shoppingList.id, listId(20)))
          .get(),
      ).toBeUndefined();
    });

    it('Purge_ViaMaintenanceDailyCommand_PurgesAndReportsCounts', async () => {
      // Given
      const out: string[] = [];
      const io = {
        out: (line: string) => out.push(line),
        err: (line: string) => out.push(line),
        prompt: () => Promise.resolve(''),
        isInteractive: false,
      };
      // Seeds are relative to the fixed clock, so move them relative to real time.
      const shift = Date.now() - NOW;
      ctx.h.sqlite
        .prepare(
          'update list_item set deleted_at = deleted_at + ? where deleted_at is not null',
        )
        .run(shift);

      // When
      const code = await runCli(['maintenance:daily'], ctx.h.db, io);

      // Then
      expect(code).toBe(0);
      expect(out).toEqual([
        'Purged 0 lists, 2 items and 0 barcode pairings deleted more than 30 days ago.',
      ]);
      expect(remaining()).toEqual([itemId(2), itemId(3)]);
    });

    it('Purge_IsOverdue_WhenNeverRunOrRunMoreThan24HoursAgo', async () => {
      // Given
      const service = new MaintenanceService(ctx.h.db, () => NOW);
      const neverRun = service.isOverdue();
      ctx.h.db
        .insert(maintenanceState)
        .values({ id: 1, lastRunAt: NOW - 25 * 60 * 60 * 1000 })
        .run();

      // When
      const stale = service.isOverdue();
      ctx.h.db
        .update(maintenanceState)
        .set({ lastRunAt: NOW - 1000 })
        .run();
      const fresh = service.isOverdue();

      // Then
      expect([neverRun, stale, fresh]).toEqual([true, true, false]);
    });
  });
});
