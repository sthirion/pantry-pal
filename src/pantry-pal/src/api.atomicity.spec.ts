import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import { createHousehold, createUser } from './admin-commands.js';
import { ORIGIN, useHarness } from './api.harness.js';
import {
  barcodePairing,
  changeCounter,
  itemChange,
  itemMutationReceipt,
  itemSuggestion,
  listChange,
  listItem,
  listMutationReceipt,
  shoppingList,
} from './db/schema.js';
import { HouseholdEventHub } from './realtime/household-event-hub.js';
import { NotificationService } from './services/notification-service.js';
import { vapidEnv } from './vapid-keys.harness.js';

const PASSWORD = 'correct horse';
const INTERNAL =
  '{"error":{"code":"internal_error","message":"An unexpected error occurred."}}';
const TRIGGER_DETAIL = 'secret-trigger-detail';

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const minutes = (n: number) => NOW + n * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const STORED = minutes(-60);
const NEWER = iso(minutes(-30));

const uuid = (prefix: string, n: number) =>
  `${prefix}-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const WEEKLY = uuid('0192f0c2', 1);
const PARTY = uuid('0192f0c2', 2);
const THEIRS = uuid('0192f0c2', 3);
const WEEKLY_MILK = uuid('0192f0c3', 1);
const PARTY_MILK = uuid('0192f0c3', 2);
const THEIR_MILK = uuid('0192f0c3', 3);
const NEW_ITEM = uuid('0192f0c3', 4);
const MUTATION = uuid('0192f0c4', 1);
const BARCODE = '4006381333931';

const hub = new HouseholdEventHub();
let signIns = 0;

interface FailurePoint {
  event: 'INSERT' | 'UPDATE';
  table: string;
  when?: string;
}

describe('API atomicity under injected write failures', () => {
  // Push is configured so that accepted item changes reach the notification service.
  const ctx = useHarness({
    eventHub: hub,
    now: () => NOW,
    env: vapidEnv(),
  });

  let h1: string;
  let h2: string;
  let cookie: string;
  let events: number[];
  let otherEvents: number[];
  let notified: ReturnType<typeof vi.spyOn>;
  const unsubscribers: Array<() => void> = [];

  function watch(householdId: string): number[] {
    const versions: number[] = [];
    unsubscribers.push(
      hub.subscribe(householdId, (version) => versions.push(version)),
    );
    return versions;
  }

  const counter = () =>
    ctx.h.db.select().from(changeCounter).where(eq(changeCounter.id, 1)).get()!
      .value;

  function bump() {
    const version = counter() + 1;
    ctx.h.db
      .update(changeCounter)
      .set({ value: version })
      .where(eq(changeCounter.id, 1))
      .run();
    return version;
  }

  function seedList(id: string, name: string, householdId: string) {
    ctx.h.db
      .insert(shoppingList)
      .values({
        id,
        householdId,
        name,
        nameKey: nameKey(name),
        version: bump(),
        createdAt: STORED,
        updatedAt: STORED,
      })
      .run();
  }

  function seedMilk(id: string, listId: string, householdId: string) {
    ctx.h.db
      .insert(listItem)
      .values({
        id,
        householdId,
        listId,
        name: 'Milk',
        nameKey: 'milk',
        version: bump(),
        createdAt: STORED,
        updatedAt: STORED,
      })
      .run();
  }

  /** The saved name and barcode pairing for Milk. */
  function seedManagedMilk(householdId: string) {
    ctx.h.db
      .insert(itemSuggestion)
      .values({
        householdId,
        nameKey: 'milk',
        name: 'Milk',
        useCount: 3,
        lastUsedAt: STORED,
      })
      .run();
    ctx.h.db
      .insert(barcodePairing)
      .values({
        householdId,
        barcode: BARCODE,
        name: 'Milk',
        version: bump(),
        createdAt: STORED,
        updatedAt: STORED,
      })
      .run();
  }

  /** Every row the writes under test can touch, plus the change counter. */
  function snapshot() {
    const rows = <T>(all: T[]) =>
      all.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const { db } = ctx.h;
    return {
      lists: rows(db.select().from(shoppingList).all()),
      items: rows(db.select().from(listItem).all()),
      suggestions: rows(db.select().from(itemSuggestion).all()),
      pairings: rows(db.select().from(barcodePairing).all()),
      itemJournal: rows(db.select().from(itemChange).all()),
      listJournal: rows(db.select().from(listChange).all()),
      itemReceipts: rows(db.select().from(itemMutationReceipt).all()),
      listReceipts: rows(db.select().from(listMutationReceipt).all()),
      counter: counter(),
    };
  }

  function otherHousehold() {
    const all = snapshot();
    const theirs = <T extends { householdId: string }>(rows: T[]) =>
      rows.filter((row) => row.householdId === h2);
    return {
      lists: theirs(all.lists),
      items: theirs(all.items),
      suggestions: theirs(all.suggestions),
      pairings: theirs(all.pairings),
      itemJournal: theirs(all.itemJournal),
      listJournal: theirs(all.listJournal),
      itemReceipts: theirs(all.itemReceipts),
      listReceipts: theirs(all.listReceipts),
    };
  }

  function inject({ event, table, when }: FailurePoint) {
    ctx.h.sqlite.exec(
      `CREATE TRIGGER injected_failure BEFORE ${event} ON ${table}
       ${when ? `WHEN ${when}` : ''}
       BEGIN SELECT RAISE(ABORT, '${TRIGGER_DETAIL}'); END`,
    );
  }

  const heal = () => ctx.h.sqlite.exec('DROP TRIGGER injected_failure');

  const call = (method: string, path: string, body?: unknown) =>
    ctx.get(path, {
      method,
      headers: {
        Origin: ORIGIN,
        Cookie: cookie,
        'X-Pantry-Household': h1,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const renameSaved = () =>
    call('PATCH', '/api/suggestions/milk', { name: 'Oat Milk' });
  const createItem = () =>
    call('PUT', `/api/lists/${WEEKLY}/items/${NEW_ITEM}`, {
      name: 'Bread',
      crossedOff: false,
      changedAt: NEWER,
    });
  const renameItem = () =>
    call('PUT', `/api/lists/${WEEKLY}/items/${WEEKLY_MILK}`, {
      mutationId: MUTATION,
      baseItemRevision: 1,
      changes: { name: 'Oat Milk' },
    });
  const moveItem = () =>
    call('PUT', `/api/lists/${WEEKLY}/items/${WEEKLY_MILK}`, {
      moveRevision: MUTATION,
      baseItemRevision: 1,
      position: 'V1',
      movedAt: NEWER,
      changes: { name: 'Oat Milk' },
    });
  const moveList = () =>
    call('PUT', `/api/lists/${WEEKLY}`, {
      moveRevision: MUTATION,
      baseListRevision: 1,
      position: 'V1',
      movedAt: NEWER,
      changes: { name: 'Groceries' },
    });
  const deleteList = () =>
    call(
      'DELETE',
      `/api/lists/${WEEKLY}?changedAt=${encodeURIComponent(NEWER)}`,
    );

  /** Sends a request that must fail and checks that nothing at all happened. */
  async function expectRolledBack(send: () => Promise<Response>) {
    const before = snapshot();

    const res = await send();

    expect(res.status).toBe(500);
    expect(await res.text()).toBe(INTERNAL);
    expect(snapshot()).toEqual(before);
    expect(events).toEqual([]);
    expect(otherEvents).toEqual([]);
    expect(notified).not.toHaveBeenCalled();
  }

  beforeEach(async () => {
    notified = vi
      .spyOn(NotificationService.prototype, 'accept')
      .mockImplementation(() => {});
    h1 = createHousehold(ctx.h.db, { name: 'Household One' });
    h2 = createHousehold(ctx.h.db, { name: 'Household Two' });
    const email = 'a1@test.com';
    await createUser(ctx.h.db, { email, name: 'a1', household: h1 }, () =>
      Promise.resolve(PASSWORD),
    );
    const signIn = await ctx.get('/api/auth/sign-in/email', {
      method: 'POST',
      // A new address per sign-in keeps the auth rate limit out of the way.
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': `198.51.100.${(signIns += 1)}`,
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(signIn.status).toBe(200);
    cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    seedList(WEEKLY, 'Weekly', h1);
    seedList(PARTY, 'Party', h1);
    seedList(THEIRS, 'Weekly', h2);
    seedMilk(WEEKLY_MILK, WEEKLY, h1);
    seedMilk(PARTY_MILK, PARTY, h1);
    seedMilk(THEIR_MILK, THEIRS, h2);
    seedManagedMilk(h1);
    seedManagedMilk(h2);
    events = watch(h1);
    otherEvents = watch(h2);
  });

  afterEach(() => {
    unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
    vi.restoreAllMocks();
  });

  describe('saved-name rename', () => {
    // Items are renamed in list-name order (Party, then Weekly), then pairings, then the saved name.
    it.each<[string, FailurePoint]>([
      [
        'the second item update',
        {
          event: 'UPDATE',
          table: 'list_item',
          when: `OLD.id = '${WEEKLY_MILK}'`,
        },
      ],
      [
        'the second journal entry',
        {
          event: 'INSERT',
          table: 'item_change',
          when: `NEW.item_id = '${WEEKLY_MILK}'`,
        },
      ],
      ['the pairing update', { event: 'UPDATE', table: 'barcode_pairing' }],
      [
        'the final saved-name insert',
        { event: 'INSERT', table: 'item_suggestion' },
      ],
    ])(
      'PATCH /api/suggestions/:nameKey when %s fails returns a generic 500 and changes nothing',
      async (_label, failure) => {
        // Given
        inject(failure);

        // When / Then
        await expectRolledBack(renameSaved);
      },
    );

    it('PATCH /api/suggestions/:nameKey sent again after a failure renames everything and publishes once', async () => {
      // Given a request that failed on its last write
      inject({ event: 'INSERT', table: 'item_suggestion' });
      expect((await renameSaved()).status).toBe(500);
      heal();
      const theirs = otherHousehold();
      const before = counter();

      // When
      const res = await renameSaved();

      // Then
      expect(res.status).toBe(200);
      const after = snapshot();
      expect(
        after.items.filter((r) => r.householdId === h1).map((r) => r.name),
      ).toEqual(['Oat Milk', 'Oat Milk']);
      expect(after.pairings.find((r) => r.householdId === h1)?.name).toBe(
        'Oat Milk',
      );
      expect(after.suggestions.filter((r) => r.householdId === h1)).toEqual([
        expect.objectContaining({ nameKey: 'oat milk', useCount: 3 }),
      ]);
      expect(after.itemJournal.map((r) => r.itemId).sort()).toEqual([
        WEEKLY_MILK,
        PARTY_MILK,
      ]);
      expect(events).toEqual([before + 1]);
      expect(otherHousehold()).toEqual(theirs);
      expect(otherEvents).toEqual([]);
    });
  });

  describe('item writes', () => {
    it('PUT item when the last write fails sends no notification, and the same request then succeeds completely', async () => {
      // Given
      inject({ event: 'INSERT', table: 'item_suggestion' });
      await expectRolledBack(createItem);
      heal();
      const theirs = otherHousehold();
      const before = counter();

      // When
      const res = await createItem();

      // Then
      expect(res.status).toBe(201);
      const after = snapshot();
      expect(after.items.find((r) => r.id === NEW_ITEM)).toMatchObject({
        name: 'Bread',
        deletedAt: null,
        version: before + 1,
      });
      expect(after.suggestions.map((r) => r.nameKey)).toContain('bread');
      expect(events).toEqual([before + 1]);
      expect(notified).toHaveBeenCalledTimes(1);
      expect(otherHousehold()).toEqual(theirs);
      expect(otherEvents).toEqual([]);
    });

    it.each<[string, () => Promise<Response>, FailurePoint]>([
      [
        'mutation when the pairing rename fails',
        renameItem,
        { event: 'UPDATE', table: 'barcode_pairing' },
      ],
      [
        'mutation when the receipt insert fails',
        renameItem,
        { event: 'INSERT', table: 'item_mutation_receipt' },
      ],
      [
        'move when the receipt insert fails',
        moveItem,
        { event: 'INSERT', table: 'item_mutation_receipt' },
      ],
    ])(
      'PUT item %s rolls back the whole rename, and the same request then succeeds',
      async (_label, send, failure) => {
        // Given
        inject(failure);
        await expectRolledBack(send);
        heal();
        const theirs = otherHousehold();
        const before = counter();

        // When
        const res = await send();

        // Then
        expect(res.status).toBe(200);
        const after = snapshot();
        expect(
          after.items.filter((r) => r.householdId === h1).map((r) => r.name),
        ).toEqual(['Oat Milk', 'Oat Milk']);
        expect(after.pairings.find((r) => r.householdId === h1)?.name).toBe(
          'Oat Milk',
        );
        expect(after.itemReceipts).toHaveLength(1);
        expect(events).toEqual([before + 1]);
        expect(otherHousehold()).toEqual(theirs);
        expect(otherEvents).toEqual([]);
      },
    );
  });

  describe('list writes', () => {
    it('DELETE list when the item update fails sends no notification, and the same request then succeeds completely', async () => {
      // Given
      inject({ event: 'UPDATE', table: 'list_item' });
      await expectRolledBack(deleteList);
      heal();
      const theirs = otherHousehold();
      const before = counter();

      // When
      const res = await deleteList();

      // Then
      expect(res.status).toBe(204);
      const after = snapshot();
      expect(
        after.lists.find((r) => r.id === WEEKLY)?.deletedAt,
      ).not.toBeNull();
      expect(
        after.items.find((r) => r.id === WEEKLY_MILK)?.deletedAt,
      ).not.toBeNull();
      expect(events).toEqual([before + 1]);
      expect(notified).toHaveBeenCalledTimes(1);
      expect(otherHousehold()).toEqual(theirs);
      expect(otherEvents).toEqual([]);
    });

    it('PUT list move when the receipt insert fails rolls back, and the same request then succeeds', async () => {
      // Given
      inject({ event: 'INSERT', table: 'list_mutation_receipt' });
      await expectRolledBack(moveList);
      heal();
      const theirs = otherHousehold();
      const before = counter();

      // When
      const res = await moveList();

      // Then
      expect(res.status).toBe(200);
      const after = snapshot();
      expect(after.lists.find((r) => r.id === WEEKLY)).toMatchObject({
        name: 'Groceries',
        positionMoveRevision: MUTATION,
        version: before + 1,
      });
      // The seeded lists have no position yet, so the move also renumbers and journals Party.
      expect(after.listJournal.map((r) => r.listId).sort()).toEqual([
        WEEKLY,
        PARTY,
      ]);
      expect(after.listReceipts).toHaveLength(1);
      expect(events).toEqual([before + 1]);
      expect(otherHousehold()).toEqual(theirs);
      expect(otherEvents).toEqual([]);
    });
  });
});
