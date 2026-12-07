import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import { createHousehold, createUser } from './admin-commands.js';
import { ORIGIN, useHarness } from './api.harness.js';
import {
  barcodePairing,
  changeCounter,
  householdMember,
  itemChange,
  itemMutationReceipt,
  itemSuggestion,
  listItem,
  shoppingList,
} from './db/schema.js';
import { HouseholdEventHub } from './realtime/household-event-hub.js';

const PASSWORD = 'correct horse';
const FORBIDDEN = '{"error":{"code":"forbidden","message":"Forbidden."}}';
const UNAUTHENTICATED =
  '{"error":{"code":"unauthenticated","message":"Authentication required."}}';
const NAME_TAKEN =
  '{"error":{"code":"name_taken","message":"Name is already in use."}}';
const NOT_FOUND = '{"error":{"code":"not_found","message":"Not found."}}';
const NAME_LENGTH = 'Must be 1 to 200 characters.';

// Server clock fixed at 2026-11-13T12:00:00.000Z; every timestamp below is relative to it.
const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const minutes = (n: number) => NOW + n * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const STORED = minutes(-60);
const LATER_STORED = minutes(-45);
const NEWER = iso(minutes(-30));

const uuid = (prefix: string, n: number) =>
  `${prefix}-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const listId = (n: number) => uuid('0192f0c2', n);
const itemId = (n: number) => uuid('0192f0c3', n);
const mid = (n: number) => uuid('0192f0c4', n);

const WEEKLY = listId(1);
const PARTY = listId(2);
const MARKET = listId(3);
const K_LIST = listId(4);
const WEEKLY_MILK = itemId(1);
const PARTY_MILK = itemId(2);
const MARKET_MILK = itemId(3);
const PARTY_OAT = itemId(4);
const K_MILK = itemId(5);
const WEEKLY_OAT = itemId(6);
const NEW_ID = itemId(0x20);

const BARCODE_MILK = '4006381333931';
const BARCODE_OTHER = '96385074';
const BARCODE_NEW = '036000291452';
const BARCODE_NEW_AS_EAN13 = '0036000291452';

let ipCounter = 0;
const nextIp = () => `198.51.100.${(ipCounter += 1) % 250}`;

const hub = new HouseholdEventHub();
const unsubscribers: Array<() => void> = [];

function watch(householdId: string): number[] {
  const versions: number[] = [];
  unsubscribers.push(
    hub.subscribe(householdId, (version) => versions.push(version)),
  );
  return versions;
}

const validation = (path: string) => ({
  error: {
    code: 'validation_failed',
    message: 'Request is invalid.',
    details: [{ path, message: NAME_LENGTH }],
  },
});

type Who = 'a1' | 'b1' | 'n1';

interface Send {
  as?: Who;
  /** `null` sends no cookie. */
  cookie?: string | null;
  /** Value of X-Pantry-Household; defaults to the caller's own household. */
  household?: string | null;
}

describe('Rename propagation API', () => {
  const ctx = useHarness({ eventHub: hub, now: () => NOW });

  let h1: string;
  let h2: string;
  const cookies = new Map<Who, string>();

  afterEach(() => {
    unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
  });

  async function cookieFor(who: Who) {
    const cached = cookies.get(who);
    if (cached) return cached;
    const householdId = who === 'b1' ? h2 : h1;
    const email = `${who}@test.com`;
    const userId = await createUser(
      ctx.h.db,
      { email, name: who, household: householdId },
      () => Promise.resolve(PASSWORD),
    );
    const res = await ctx.get('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': nextIp(),
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    if (who === 'n1') {
      ctx.h.db
        .delete(householdMember)
        .where(eq(householdMember.userId, userId))
        .run();
    }
    cookies.set(who, cookie);
    return cookie;
  }

  const ownHousehold = (who: Who) =>
    who === 'a1' ? h1 : who === 'b1' ? h2 : null;

  async function call(
    method: string,
    path: string,
    body?: unknown,
    o: Send = {},
  ) {
    const headers: Record<string, string> = { Origin: ORIGIN };
    const who = o.as ?? 'a1';
    const cookie = o.cookie === undefined ? await cookieFor(who) : o.cookie;
    if (cookie) headers.Cookie = cookie;
    const household =
      o.household === undefined ? ownHousehold(who) : o.household;
    if (household) headers['X-Pantry-Household'] = household;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return ctx.get(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  const itemUrl = (list: string, id: string) =>
    `/api/lists/${list}/items/${id}`;

  const mutate = (
    changes: Record<string, unknown>,
    o: {
      list?: string;
      id?: string;
      mutationId?: string;
      base?: number;
    } & Send = {},
  ) =>
    call(
      'PUT',
      itemUrl(o.list ?? WEEKLY, o.id ?? WEEKLY_MILK),
      {
        mutationId: o.mutationId ?? mid(1),
        baseItemRevision: o.base ?? 1,
        changes,
      },
      o,
    );

  const rename = (name: string, o: Send & { key?: string } = {}) =>
    call(
      'PATCH',
      `/api/suggestions/${encodeURIComponent(o.key ?? 'milk')}`,
      { name },
      o,
    );

  const listSuggestions = async () =>
    (await (await call('GET', '/api/suggestions')).json())
      .suggestions as Array<{
      name: string;
      useCount: number;
      lastUsedAt: string;
    }>;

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

  function seedList(id: string, name: string, householdId = h1) {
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

  function seedItem(
    id: string,
    list: string,
    name: string,
    o: {
      householdId?: string;
      crossedOffAt?: number | null;
      itemRevision?: number;
    } = {},
  ) {
    ctx.h.db
      .insert(listItem)
      .values({
        id,
        householdId: o.householdId ?? h1,
        listId: list,
        name,
        nameKey: nameKey(name),
        crossedOffAt: o.crossedOffAt ?? null,
        version: bump(),
        itemRevision: o.itemRevision ?? 1,
        createdAt: STORED,
        updatedAt: STORED,
      })
      .run();
  }

  function seedSaved(
    name: string,
    useCount: number,
    lastUsedAt = STORED,
    householdId = h1,
  ) {
    ctx.h.db
      .insert(itemSuggestion)
      .values({
        householdId,
        nameKey: nameKey(name),
        name,
        useCount,
        lastUsedAt,
      })
      .run();
  }

  function seedPairing(
    barcode: string,
    name: string,
    o: { householdId?: string; deletedAt?: number | null } = {},
  ) {
    ctx.h.db
      .insert(barcodePairing)
      .values({
        householdId: o.householdId ?? h1,
        barcode,
        name,
        version: bump(),
        createdAt: STORED,
        updatedAt: STORED,
        deletedAt: o.deletedAt ?? null,
      })
      .run();
  }

  const itemRow = (id: string) =>
    ctx.h.db.select().from(listItem).where(eq(listItem.id, id)).get()!;

  const pairingRow = (householdId: string, barcode: string) =>
    ctx.h.db
      .select()
      .from(barcodePairing)
      .where(eq(barcodePairing.barcode, barcode))
      .all()
      .find((r) => r.householdId === householdId)!;

  const journalOf = (id: string) =>
    ctx.h.db
      .select()
      .from(itemChange)
      .where(eq(itemChange.itemId, id))
      .all()
      .sort((a, b) => a.itemRevision - b.itemRevision)
      .map((r) => ({
        itemRevision: r.itemRevision,
        fields: JSON.parse(r.fields) as string[],
      }));

  function snapshot() {
    return {
      items: ctx.h.db
        .select()
        .from(listItem)
        .all()
        .sort((a, b) => a.id.localeCompare(b.id)),
      suggestions: ctx.h.db
        .select()
        .from(itemSuggestion)
        .all()
        .sort((a, b) =>
          `${a.householdId}|${a.nameKey}`.localeCompare(
            `${b.householdId}|${b.nameKey}`,
          ),
        ),
      pairings: ctx.h.db
        .select()
        .from(barcodePairing)
        .all()
        .sort((a, b) => a.barcode.localeCompare(b.barcode)),
      journal: ctx.h.db.select().from(itemChange).all(),
      receipts: ctx.h.db.select().from(itemMutationReceipt).all(),
      counter: counter(),
    };
  }

  /** Household K's rows only, so household H's changes cannot hide a leak. */
  const householdTwo = () => {
    const s = snapshot();
    return {
      items: s.items.filter((r) => r.householdId === h2),
      suggestions: s.suggestions.filter((r) => r.householdId === h2),
      pairings: s.pairings.filter((r) => r.householdId === h2),
    };
  };

  beforeEach(() => {
    cookies.clear();
    h1 = createHousehold(ctx.h.db, { name: 'Household One' });
    h2 = createHousehold(ctx.h.db, { name: 'Household Two' });
    seedList(WEEKLY, 'Weekly');
    seedList(PARTY, 'Party');
    seedList(MARKET, 'Market');
    seedList(K_LIST, 'Theirs', h2);
  });

  describe('AC-1 an in-list rename renames the managed item everywhere', () => {
    function seedMilkEverywhere() {
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
      seedItem(PARTY_MILK, PARTY, 'Milk', { crossedOffAt: STORED });
      seedSaved('Milk', 3);
      seedSaved('Bread', 1);
      seedPairing(BARCODE_MILK, 'Milk');
      seedPairing(BARCODE_OTHER, 'Bread');
    }

    it('PUT item mutation renaming Milk to "oat milk" returns 200 and renames the same entry on every list, keeping it crossed off', async () => {
      // Given
      seedMilkEverywhere();

      // When
      const res = await mutate({ name: 'oat milk' });

      // Then
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        mutationId: mid(1),
        itemRevision: 2,
        appliedFields: ['name'],
        conflicts: [],
        replayed: false,
        item: { id: WEEKLY_MILK, name: 'Oat Milk', listId: WEEKLY },
      });
      expect(itemRow(PARTY_MILK)).toMatchObject({
        name: 'Oat Milk',
        nameKey: 'oat milk',
        crossedOffAt: STORED,
        itemRevision: 2,
      });
    });

    it('PUT item mutation renaming Milk leaves Manage items with one Oat Milk, no Milk, and the same total', async () => {
      // Given
      seedMilkEverywhere();

      // When
      await mutate({ name: 'oat milk' });

      // Then
      expect(await listSuggestions()).toEqual([
        { name: 'Bread', useCount: 1, lastUsedAt: iso(STORED) },
        { name: 'Oat Milk', useCount: 3, lastUsedAt: iso(STORED) },
      ]);
    });

    it('PUT item mutation renaming Milk moves the live barcode pairing and leaves other pairings and tombstones alone', async () => {
      // Given
      seedMilkEverywhere();
      seedPairing(BARCODE_NEW, 'Milk', { deletedAt: STORED });

      // When
      await mutate({ name: 'oat milk' });

      // Then
      expect(pairingRow(h1, BARCODE_MILK).name).toBe('Oat Milk');
      expect(pairingRow(h1, BARCODE_OTHER).name).toBe('Bread');
      expect(pairingRow(h1, BARCODE_NEW).name).toBe('Milk');
    });

    it('PUT item mutation renaming Milk gives every changed row one new version and publishes it once', async () => {
      // Given
      seedMilkEverywhere();
      const events = watch(h1);
      const before = counter();

      // When
      const res = await mutate({ name: 'oat milk' });

      // Then
      const version = before + 1;
      expect(counter()).toBe(version);
      expect((await res.json()).version).toBe(version);
      expect(itemRow(WEEKLY_MILK).version).toBe(version);
      expect(itemRow(PARTY_MILK).version).toBe(version);
      expect(pairingRow(h1, BARCODE_MILK).version).toBe(version);
      expect(events).toEqual([version]);
    });

    it('PUT item mutation renaming Milk records a name change in the journal of the propagated entry', async () => {
      // Given
      seedMilkEverywhere();

      // When
      await mutate({ name: 'oat milk' });

      // Then
      expect(journalOf(PARTY_MILK)).toEqual([
        { itemRevision: 2, fields: ['name'] },
      ]);
      expect(journalOf(WEEKLY_MILK)).toEqual([
        { itemRevision: 2, fields: ['name'] },
      ]);
    });

    it('PUT item mutation renaming to a name already on the same list returns 409 name_taken and changes nothing', async () => {
      // Given
      seedMilkEverywhere();
      seedItem(WEEKLY_OAT, WEEKLY, 'Oat Milk');
      const events = watch(h1);
      const before = snapshot();

      // When
      const res = await mutate({ name: 'oat milk' });

      // Then
      expect(res.status).toBe(409);
      expect(await res.text()).toBe(NAME_TAKEN);
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it('PUT item legacy upsert renaming Milk renames the managed item on every list', async () => {
      // Given
      seedMilkEverywhere();

      // When
      const res = await call('PUT', itemUrl(WEEKLY, WEEKLY_MILK), {
        name: 'oat milk',
        crossedOff: false,
        changedAt: NEWER,
      });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        applied: true,
        item: { id: WEEKLY_MILK, name: 'Oat Milk' },
      });
      expect(itemRow(PARTY_MILK)).toMatchObject({
        name: 'Oat Milk',
        crossedOffAt: STORED,
      });
      expect(pairingRow(h1, BARCODE_MILK).name).toBe('Oat Milk');
      expect((await listSuggestions()).map((s) => s.name)).toEqual([
        'Bread',
        'Oat Milk',
      ]);
    });

    it('PUT item move with a rename renames the managed item on every list', async () => {
      // Given
      seedMilkEverywhere();

      // When
      const res = await call('PUT', itemUrl(WEEKLY, WEEKLY_MILK), {
        moveRevision: mid(9),
        baseItemRevision: 1,
        position: 'V1',
        movedAt: iso(minutes(-10)),
        changes: { name: 'oat milk' },
      });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        appliedFields: ['name', 'position'],
        item: { name: 'Oat Milk', position: 'V1' },
      });
      expect(itemRow(PARTY_MILK).name).toBe('Oat Milk');
      expect(pairingRow(h1, BARCODE_MILK).name).toBe('Oat Milk');
      expect((await listSuggestions()).map((s) => s.name)).toEqual([
        'Bread',
        'Oat Milk',
      ]);
    });
  });

  describe('AC-2 renaming into an existing managed item merges the two', () => {
    it('PUT item mutation renaming Milk to an existing saved Oat Milk folds the counts and keeps the later last-used date', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
      seedItem(PARTY_OAT, PARTY, 'Oat Milk');
      seedSaved('Milk', 3, STORED);
      seedSaved('Oat Milk', 2, LATER_STORED);
      seedPairing(BARCODE_MILK, 'Milk');

      // When
      const res = await mutate({ name: 'Oat Milk' });

      // Then
      expect(res.status).toBe(200);
      expect(await listSuggestions()).toEqual([
        { name: 'Oat Milk', useCount: 5, lastUsedAt: iso(LATER_STORED) },
      ]);
      expect(itemRow(WEEKLY_MILK).name).toBe('Oat Milk');
      expect(pairingRow(h1, BARCODE_MILK).name).toBe('Oat Milk');
      expect(itemRow(PARTY_OAT)).toMatchObject({
        name: 'Oat Milk',
        itemRevision: 1,
      });
    });

    describe('when another list holds both names', () => {
      beforeEach(() => {
        seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
        seedItem(PARTY_MILK, PARTY, 'Milk');
        seedItem(PARTY_OAT, PARTY, 'Oat Milk');
        seedItem(MARKET_MILK, MARKET, 'Milk');
        seedSaved('Milk', 3, STORED);
        seedSaved('Oat Milk', 2, LATER_STORED);
        seedPairing(BARCODE_MILK, 'Milk');
      });

      it('PUT item mutation renames the non-clashing entries and keeps the clashing one, with no duplicate name on any list', async () => {
        // When
        const res = await mutate({ name: 'oat milk' });

        // Then
        expect(res.status).toBe(200);
        expect(itemRow(WEEKLY_MILK).name).toBe('Oat Milk');
        expect(itemRow(MARKET_MILK).name).toBe('Oat Milk');
        expect(itemRow(PARTY_MILK).name).toBe('Milk');
        expect(itemRow(PARTY_OAT).name).toBe('Oat Milk');
        const partyKeys = ctx.h.db
          .select()
          .from(listItem)
          .where(eq(listItem.listId, PARTY))
          .all()
          .map((r) => r.nameKey)
          .sort();
        expect(partyKeys).toEqual(['milk', 'oat milk']);
      });

      it('PUT item mutation keeps the old saved name untouched and counts the rename as a use of the new one', async () => {
        // When
        await mutate({ name: 'oat milk' });

        // Then
        expect(await listSuggestions()).toEqual([
          { name: 'Oat Milk', useCount: 3, lastUsedAt: iso(NOW) },
          { name: 'Milk', useCount: 3, lastUsedAt: iso(STORED) },
        ]);
      });

      it('PUT item mutation keeps the barcode pairing on Milk because the saved name is still in use', async () => {
        // When
        await mutate({ name: 'oat milk' });

        // Then
        expect(pairingRow(h1, BARCODE_MILK).name).toBe('Milk');
      });
    });

    it('PUT item mutation in a partial clash creates the new saved name with one use at the rename time when none exists', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
      seedItem(PARTY_MILK, PARTY, 'Milk');
      seedItem(PARTY_OAT, PARTY, 'Oat Milk');
      seedSaved('Milk', 3, STORED);

      // When
      await mutate({ name: 'oat milk' });

      // Then
      expect(await listSuggestions()).toEqual([
        { name: 'Oat Milk', useCount: 1, lastUsedAt: iso(NOW) },
        { name: 'Milk', useCount: 3, lastUsedAt: iso(STORED) },
      ]);
    });
  });

  describe('AC-3 no saved name and case-only renames', () => {
    it('PUT item mutation on an entry with no saved name renames every entry and creates the saved name', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'milk');
      seedItem(PARTY_MILK, PARTY, 'milk');

      // When
      const res = await mutate({ name: 'Oat Milk' });

      // Then
      expect(res.status).toBe(200);
      expect(itemRow(PARTY_MILK).name).toBe('Oat Milk');
      expect(await listSuggestions()).toEqual([
        { name: 'Oat Milk', useCount: 1, lastUsedAt: iso(NOW) },
      ]);
    });

    it('PUT item mutation changing only the case renames every entry and the saved name to the title-cased text', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'whole milk');
      seedItem(PARTY_MILK, PARTY, 'whole milk');
      seedSaved('whole milk', 4);

      // When
      const res = await mutate({ name: 'Whole Milk' });

      // Then
      expect(res.status).toBe(200);
      expect(itemRow(WEEKLY_MILK).name).toBe('Whole Milk');
      expect(itemRow(PARTY_MILK)).toMatchObject({
        name: 'Whole Milk',
        nameKey: 'whole milk',
      });
      expect(await listSuggestions()).toEqual([
        { name: 'Whole Milk', useCount: 4, lastUsedAt: iso(STORED) },
      ]);
    });

    it('PUT item mutation sending the stored name returns 200 with no applied fields, no new version and no event', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
      seedItem(PARTY_MILK, PARTY, 'Milk');
      seedSaved('Milk', 3);
      const events = watch(h1);
      const before = counter();

      // When
      const res = await mutate({ name: 'Milk' });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        appliedFields: [],
        conflicts: [],
        itemRevision: 1,
      });
      expect(counter()).toBe(before);
      expect(itemRow(PARTY_MILK).itemRevision).toBe(1);
      expect(events).toEqual([]);
    });
  });

  describe('AC-4 retries and concurrent edits', () => {
    it('PUT item mutation sent twice with the same mutation id returns the stored result and renames nothing again', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
      seedItem(PARTY_MILK, PARTY, 'Milk');
      seedSaved('Milk', 3);
      await mutate({ name: 'oat milk' });
      const events = watch(h1);
      const after = snapshot();

      // When
      const res = await mutate({ name: 'oat milk' });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        mutationId: mid(1),
        appliedFields: ['name'],
        replayed: true,
        item: { name: 'Oat Milk' },
      });
      expect(snapshot()).toEqual(after);
      expect(events).toEqual([]);
    });

    it('PUT item mutation losing to a concurrent rename reports a name conflict and renames no other entry or saved name', async () => {
      // Given another member renamed the Weekly entry to Soy Milk after the queued base revision
      seedItem(WEEKLY_MILK, WEEKLY, 'Soy Milk', { itemRevision: 2 });
      ctx.h.db
        .insert(itemChange)
        .values({
          itemId: WEEKLY_MILK,
          householdId: h1,
          itemRevision: 2,
          mutationId: mid(0x50),
          fields: JSON.stringify(['name']),
          createdAt: STORED,
        })
        .run();
      seedItem(PARTY_MILK, PARTY, 'Milk');
      seedSaved('Milk', 3);
      const events = watch(h1);
      const before = counter();

      // When the queued rename to Oat Milk syncs
      const res = await mutate({ name: 'oat milk' }, { base: 1 });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        appliedFields: [],
        conflicts: [
          {
            field: 'name',
            attemptedValue: 'Oat Milk',
            serverValue: 'Soy Milk',
          },
        ],
        item: { name: 'Soy Milk' },
      });
      expect(itemRow(PARTY_MILK).name).toBe('Milk');
      expect((await listSuggestions()).map((s) => s.name)).toEqual(['Milk']);
      expect(counter()).toBe(before);
      expect(events).toEqual([]);
    });

    it('PUT item mutation queued against a propagated entry is reported as a name conflict and does not overwrite the propagated name', async () => {
      // Given device A renamed Milk on Weekly and the rename propagated to Party
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
      seedItem(PARTY_MILK, PARTY, 'Milk');
      seedSaved('Milk', 3);
      const first = await mutate({ name: 'oat milk' }, { mutationId: mid(1) });
      expect(first.status).toBe(200);

      // When device B syncs an edit of Party's Milk based on the pre-rename revision
      const res = await mutate(
        { name: 'Skim Milk' },
        { list: PARTY, id: PARTY_MILK, mutationId: mid(2), base: 1 },
      );

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        appliedFields: [],
        conflicts: [
          {
            field: 'name',
            attemptedValue: 'Skim Milk',
            serverValue: 'Oat Milk',
          },
        ],
        itemRevision: 2,
        item: { name: 'Oat Milk' },
      });
      expect(itemRow(PARTY_MILK).name).toBe('Oat Milk');
    });

    it('PUT item move retried with a receipt written before title-casing returns replayed true and changes nothing', async () => {
      // Given a legacy receipt that stored the typed lower-case name
      seedItem(WEEKLY_MILK, WEEKLY, 'Oat Milk');
      const movedAt = minutes(-10);
      ctx.h.db
        .insert(itemMutationReceipt)
        .values({
          householdId: h1,
          mutationId: mid(9),
          itemId: WEEKLY_MILK,
          baseItemRevision: 1,
          changes: JSON.stringify({
            position: 'V1',
            movedAt,
            name: 'oat milk',
          }),
          appliedFields: JSON.stringify(['name', 'position']),
          conflicts: '[]',
          createdAt: STORED,
        })
        .run();
      const events = watch(h1);
      const before = snapshot();

      // When the device retries the same move
      const res = await call('PUT', itemUrl(WEEKLY, WEEKLY_MILK), {
        moveRevision: mid(9),
        baseItemRevision: 1,
        position: 'V1',
        movedAt: iso(movedAt),
        changes: { name: 'oat milk' },
      });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        moveRevision: mid(9),
        appliedFields: ['name', 'position'],
        replayed: true,
        item: { name: 'Oat Milk' },
      });
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });
  });

  describe('AC-5 names are title-cased at every API entry point', () => {
    it('PUT item creating an item stores the title-cased normalized name and records it as a saved name', async () => {
      // Given a name typed in lower case with extra spaces
      const body = {
        name: '  whole   milk ',
        crossedOff: false,
        changedAt: NEWER,
      };

      // When
      const res = await call('PUT', itemUrl(WEEKLY, NEW_ID), body);

      // Then
      expect(res.status).toBe(201);
      expect((await res.json()).item.name).toBe('Whole Milk');
      expect(itemRow(NEW_ID)).toMatchObject({
        name: 'Whole Milk',
        nameKey: 'whole milk',
      });
      expect(await listSuggestions()).toEqual([
        { name: 'Whole Milk', useCount: 1, lastUsedAt: iso(NOW) },
      ]);
    });

    it('PUT item adding "WHOLE MILK" to a list already holding "Whole Milk" returns 200, merges into the existing entry and adds no duplicate', async () => {
      // Given the same name key in a different case
      seedItem(WEEKLY_OAT, WEEKLY, 'Whole Milk');

      // When
      const res = await call('PUT', itemUrl(WEEKLY, NEW_ID), {
        name: 'WHOLE MILK',
        crossedOff: false,
        changedAt: NEWER,
      });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        applied: false,
        mergedFromId: NEW_ID,
        item: { id: WEEKLY_OAT, name: 'Whole Milk' },
      });
      const names = ctx.h.db
        .select()
        .from(listItem)
        .where(eq(listItem.listId, WEEKLY))
        .all()
        .map((r) => r.name);
      expect(names).toEqual(['Whole Milk']);
    });

    it('PUT item mutation keeps acronyms and hyphenated words as typed apart from the first letters', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');

      // When
      const res = await mutate({ name: 'bbq semi-skimmed' });

      // Then
      expect((await res.json()).item.name).toBe('Bbq Semi-skimmed');
    });

    it('PATCH suggestion renaming to "oat milk" returns 200 with the title-cased suggestion and renames items and pairings', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
      seedItem(PARTY_MILK, PARTY, 'Milk');
      seedSaved('Milk', 3);
      seedPairing(BARCODE_MILK, 'Milk');

      // When
      const res = await rename('  oat   milk ');

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        suggestion: {
          name: 'Oat Milk',
          useCount: 3,
          lastUsedAt: iso(STORED),
        },
      });
      expect(itemRow(WEEKLY_MILK).name).toBe('Oat Milk');
      expect(itemRow(PARTY_MILK).name).toBe('Oat Milk');
      expect(pairingRow(h1, BARCODE_MILK).name).toBe('Oat Milk');
    });

    it('PATCH suggestion keeps the typed capitals of an acronym', async () => {
      // Given
      seedSaved('Sauce', 1);

      // When
      const res = await rename('BBQ sauce', { key: 'sauce' });

      // Then
      expect((await res.json()).suggestion.name).toBe('BBQ Sauce');
    });

    it('PUT barcode pairing stores the title-cased name', async () => {
      // When
      const res = await call('PUT', `/api/barcodes/${BARCODE_NEW}`, {
        name: 'semi-skimmed',
      });

      // Then
      expect(res.status).toBe(201);
      expect((await res.json()).pairing.name).toBe('Semi-skimmed');
      expect(pairingRow(h1, BARCODE_NEW_AS_EAN13).name).toBe('Semi-skimmed');
    });

    describe.each([
      ['an empty name', ''],
      ['a whitespace-only name', '   '],
      ['a 201-character name', 'a'.repeat(201)],
    ])('with %s', (_label, name) => {
      const cases: Array<[string, () => Promise<Response>, string]> = [
        [
          'PUT item',
          () =>
            call('PUT', itemUrl(WEEKLY, NEW_ID), {
              name,
              crossedOff: false,
              changedAt: NEWER,
            }),
          'name',
        ],
        ['PUT item mutation', () => mutate({ name }), 'changes.name'],
        [
          'PUT item move',
          () =>
            call('PUT', itemUrl(WEEKLY, WEEKLY_MILK), {
              moveRevision: mid(9),
              baseItemRevision: 1,
              position: 'V1',
              movedAt: iso(minutes(-10)),
              changes: { name },
            }),
          'changes.name',
        ],
        ['PATCH suggestion', () => rename(name), 'name'],
        [
          'PUT barcode pairing',
          () => call('PUT', `/api/barcodes/${BARCODE_NEW}`, { name }),
          'name',
        ],
      ];

      it.each(cases)(
        '%s returns 400 validation_failed and changes nothing',
        async (_route, send, path) => {
          // Given
          seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
          seedSaved('Milk', 3);
          const events = watch(h1);
          const before = snapshot();

          // When
          const res = await send();

          // Then
          expect(res.status).toBe(400);
          expect(await res.json()).toEqual(validation(path));
          expect(snapshot()).toEqual(before);
          expect(events).toEqual([]);
        },
      );
    });
  });

  describe('AC-6 stored names are not rewritten', () => {
    it('PUT item re-sending the stored lower-case name unchanged returns applied false and publishes nothing', async () => {
      // Given a name stored before title-casing
      seedItem(WEEKLY_MILK, WEEKLY, 'whole milk');
      seedItem(PARTY_MILK, PARTY, 'whole milk');
      seedSaved('whole milk', 4);
      const events = watch(h1);
      const before = snapshot();

      // When the client re-sends it with no other change
      const res = await call('PUT', itemUrl(WEEKLY, WEEKLY_MILK), {
        name: 'whole milk',
        crossedOff: false,
        changedAt: NEWER,
      });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        applied: false,
        item: { name: 'whole milk' },
      });
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it('PUT item crossing off a lower-case entry renames nothing and publishes only the cross-off', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'whole milk');
      seedItem(PARTY_MILK, PARTY, 'whole milk');
      seedSaved('whole milk', 4);
      seedPairing(BARCODE_MILK, 'whole milk');
      const partyBefore = itemRow(PARTY_MILK);
      const events = watch(h1);
      const before = counter();

      // When
      const res = await call('PUT', itemUrl(WEEKLY, WEEKLY_MILK), {
        name: 'whole milk',
        crossedOff: true,
        changedAt: NEWER,
      });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        applied: true,
        item: { name: 'whole milk', crossedOffAt: NEWER },
      });
      expect(itemRow(PARTY_MILK)).toEqual(partyBefore);
      expect(await listSuggestions()).toEqual([
        { name: 'whole milk', useCount: 4, lastUsedAt: iso(STORED) },
      ]);
      expect(pairingRow(h1, BARCODE_MILK).name).toBe('whole milk');
      expect(events).toEqual([before + 1]);
    });

    it('PUT item mutation restoring a lower-case entry with its stored name renames nothing else', async () => {
      // Given
      seedItem(WEEKLY_MILK, WEEKLY, 'whole milk', { crossedOffAt: STORED });
      seedItem(PARTY_MILK, PARTY, 'whole milk');
      seedSaved('whole milk', 4);

      // When
      const res = await mutate({ name: 'whole milk', crossedOff: false });

      // Then
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        appliedFields: ['crossedOff'],
        item: { name: 'whole milk', crossedOffAt: null },
      });
      expect(itemRow(PARTY_MILK)).toMatchObject({
        name: 'whole milk',
        itemRevision: 1,
      });
      expect((await listSuggestions()).map((s) => s.name)).toEqual([
        'whole milk',
      ]);
    });

    it('PUT item adding "whole milk" while the saved name is lower case stores Whole Milk and keeps the saved text', async () => {
      // Given
      seedSaved('whole milk', 2);

      // When
      const res = await call('PUT', itemUrl(WEEKLY, NEW_ID), {
        name: 'whole milk',
        crossedOff: false,
        changedAt: NEWER,
      });

      // Then
      expect(res.status).toBe(201);
      expect((await res.json()).item.name).toBe('Whole Milk');
      expect(await listSuggestions()).toEqual([
        { name: 'whole milk', useCount: 3, lastUsedAt: iso(NOW) },
      ]);
    });
  });

  describe('AC-7 authorization and household isolation', () => {
    function seedBothHouseholds() {
      seedItem(WEEKLY_MILK, WEEKLY, 'Milk');
      seedItem(PARTY_MILK, PARTY, 'Milk');
      seedSaved('Milk', 3);
      seedPairing(BARCODE_MILK, 'Milk');
      seedItem(K_MILK, K_LIST, 'Milk', { householdId: h2 });
      seedSaved('Milk', 7, STORED, h2);
      seedPairing(BARCODE_OTHER, 'Milk', { householdId: h2 });
    }

    it('PUT item mutation renaming Milk leaves the other household entries, saved names and pairings untouched', async () => {
      // Given
      seedBothHouseholds();
      const events = watch(h2);
      const before = householdTwo();

      // When
      const res = await mutate({ name: 'oat milk' });

      // Then
      expect(res.status).toBe(200);
      expect(householdTwo()).toEqual(before);
      expect(itemRow(K_MILK).name).toBe('Milk');
      expect(events).toEqual([]);
    });

    it('PATCH suggestion renaming Milk leaves the other household untouched', async () => {
      // Given
      seedBothHouseholds();
      const before = householdTwo();

      // When
      const res = await rename('oat milk');

      // Then
      expect(res.status).toBe(200);
      expect(householdTwo()).toEqual(before);
    });

    const requests: Array<[string, (o: Send) => Promise<Response>]> = [
      ['PUT item mutation', (o) => mutate({ name: 'oat milk' }, o)],
      [
        'PUT item move',
        (o) =>
          call(
            'PUT',
            itemUrl(WEEKLY, WEEKLY_MILK),
            {
              moveRevision: mid(9),
              baseItemRevision: 1,
              position: 'V1',
              movedAt: iso(minutes(-10)),
              changes: { name: 'oat milk' },
            },
            o,
          ),
      ],
      [
        'PUT item',
        (o) =>
          call(
            'PUT',
            itemUrl(WEEKLY, WEEKLY_MILK),
            { name: 'oat milk', crossedOff: false, changedAt: NEWER },
            o,
          ),
      ],
      ['PATCH suggestion', (o) => rename('oat milk', o)],
    ];

    it.each(requests)(
      '%s without a session returns 401 and changes nothing',
      async (_label, send) => {
        // Given
        seedBothHouseholds();
        const before = snapshot();

        // When
        const res = await send({ cookie: null });

        // Then
        expect(res.status).toBe(401);
        expect(await res.text()).toBe(UNAUTHENTICATED);
        expect(snapshot()).toEqual(before);
      },
    );

    it.each(requests)(
      '%s from a signed-in user with no household returns 403 and changes nothing',
      async (_label, send) => {
        // Given
        seedBothHouseholds();
        const before = snapshot();

        // When
        const res = await send({ as: 'n1' });

        // Then
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect(snapshot()).toEqual(before);
      },
    );

    it.each(requests.slice(0, 3))(
      '%s on a list of another household returns 403 and changes nothing in either household',
      async (_label, send) => {
        // Given
        seedBothHouseholds();
        const events = watch(h2);
        const before = snapshot();

        // When
        const res = await send({ as: 'b1' });

        // Then
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect(snapshot()).toEqual(before);
        expect(events).toEqual([]);
      },
    );

    it('PUT item mutation on a list that does not exist returns 404 and changes nothing', async () => {
      // Given
      seedBothHouseholds();
      const before = snapshot();

      // When
      const res = await mutate({ name: 'oat milk' }, { list: listId(0xff) });

      // Then
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
      expect(snapshot()).toEqual(before);
    });

    it('PUT item mutation on an unknown item of the own list returns 404 and changes nothing', async () => {
      // Given
      seedBothHouseholds();
      const before = snapshot();

      // When
      const res = await mutate({ name: 'oat milk' }, { id: itemId(0x99) });

      // Then
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
      expect(snapshot()).toEqual(before);
    });

    it('PATCH suggestion for a name key that only exists in another household returns 404 and changes nothing', async () => {
      // Given
      seedItem(K_MILK, K_LIST, 'Milk', { householdId: h2 });
      seedSaved('Milk', 7, STORED, h2);
      const before = snapshot();

      // When
      const res = await rename('oat milk');

      // Then
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
      expect(snapshot()).toEqual(before);
    });

    it('PATCH suggestion with another household in the header returns 403 and changes nothing', async () => {
      // Given
      seedBothHouseholds();
      const before = snapshot();

      // When
      const res = await rename('oat milk', { household: h2 });

      // Then
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
      expect(snapshot()).toEqual(before);
    });
  });
});
