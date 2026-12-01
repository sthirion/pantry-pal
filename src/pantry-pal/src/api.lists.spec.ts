import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIST_COLORS, nameKey } from '@pantry-pal/shared';
import type { ListColor } from '@pantry-pal/shared';
import { createHousehold, createUser } from './admin-commands.js';
import { ORIGIN, useHarness } from './api.harness.js';
import {
  changeCounter,
  householdMember,
  listChange,
  listItem,
  listMutationReceipt,
  shoppingList,
} from './db/schema.js';
import { HouseholdEventHub } from './realtime/household-event-hub.js';
import { MaintenanceService } from './services/maintenance-service.js';

const PASSWORD = 'correct horse';
const FORBIDDEN = '{"error":{"code":"forbidden","message":"Forbidden."}}';
const UNAUTHENTICATED =
  '{"error":{"code":"unauthenticated","message":"Authentication required."}}';
const NAME_TAKEN =
  '{"error":{"code":"name_taken","message":"Name is already in use."}}';
const INTERNAL =
  '{"error":{"code":"internal_error","message":"An unexpected error occurred."}}';
const NOT_FOUND = '{"error":{"code":"not_found","message":"Not found."}}';
const NAME_LENGTH = 'Must be 1 to 100 characters.';

// Server clock fixed at 2026-11-13T12:00:00.000Z; every timestamp below is relative to it.
const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const minutes = (n: number) => NOW + n * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const STORED = minutes(-60);
const NEWER = iso(minutes(-30));
const OLDER = iso(minutes(-120));
const FUTURE = iso(minutes(60));

const LIST_ID = '0192f0c2-0000-7000-8000-00000000000a';
const OTHER_ID = '0192f0c2-0000-7000-8000-00000000000b';
const THIRD_ID = '0192f0c2-0000-7000-8000-00000000000c';
const MISSING_ID = '0192f0c2-0000-7000-8000-0000000000ff';
const ITEM_1 = '0192f0c2-0000-7000-8000-000000000101';
const ITEM_2 = '0192f0c2-0000-7000-8000-000000000102';
const mid = (n: number) =>
  `0192f0c4-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const prompt = (pw: string) => () => Promise.resolve(pw);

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

function shoppingListJson(
  id: string,
  name: string,
  version: number,
  updatedAt: string,
  deletedAt: string | null = null,
  listRevision = 1,
  fields: {
    favorite?: boolean;
    color?: string | null;
    position?: string | null;
  } = {},
) {
  return {
    id,
    name,
    favorite: fields.favorite ?? false,
    color: fields.color ?? null,
    position: fields.position ?? null,
    version,
    listRevision,
    updatedAt,
    deletedAt,
  };
}

const mutationBody = (o: Record<string, unknown> = {}) => ({
  mutationId: mid(1),
  baseListRevision: 1,
  changes: { favorite: true },
  ...o,
});

const mutationBodyWithout = (key: string) =>
  Object.fromEntries(Object.entries(mutationBody()).filter(([k]) => k !== key));

function accepted(o: {
  mutationId: string;
  list: ReturnType<typeof shoppingListJson>;
  version: number;
  appliedFields: string[];
  conflicts?: unknown[];
  replayed?: boolean;
}) {
  return {
    mutationId: o.mutationId,
    list: o.list,
    listRevision: o.list.listRevision,
    version: o.version,
    appliedFields: o.appliedFields,
    conflicts: o.conflicts ?? [],
    replayed: o.replayed ?? false,
  };
}

function projection(r: typeof shoppingList.$inferSelect) {
  return shoppingListJson(
    r.id,
    r.name,
    r.version,
    iso(r.updatedAt),
    r.deletedAt === null ? null : iso(r.deletedAt),
    r.listRevision,
    { favorite: r.favorite, color: r.color, position: r.position },
  );
}

function validation(...details: Array<{ path: string; message?: string }>) {
  return {
    error: {
      code: 'validation_failed',
      message: 'Request is invalid.',
      details: details.map((d) => ({
        path: d.path,
        message: d.message ?? expect.any(String),
      })),
    },
  };
}

interface Send {
  cookie?: string;
  /** `null` omits the header. */
  origin?: string | null;
  site?: string;
  body?: unknown;
  raw?: string;
  contentType?: string;
}

describe('Lists API', () => {
  const ctx = useHarness({ eventHub: hub, now: () => NOW });

  let h1: string;
  let h2: string;
  let userA: string;
  let cookieA: string;
  let cookieB: string;

  afterEach(() => {
    unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
  });

  function call(method: string, path: string, o: Send = {}) {
    const headers: Record<string, string> = {};
    if (o.cookie) headers.Cookie = o.cookie;
    if (o.origin !== null) headers.Origin = o.origin ?? ORIGIN;
    if (o.site) headers['Sec-Fetch-Site'] = o.site;
    let body: string | undefined;
    if (o.raw !== undefined) body = o.raw;
    else if (o.body !== undefined) body = JSON.stringify(o.body);
    if (body !== undefined) {
      headers['Content-Type'] = o.contentType ?? 'application/json';
    }
    return ctx.get(path, { method, headers, body });
  }

  const put = (id: string, o: Send) => call('PUT', `/api/lists/${id}`, o);

  function del(id: string, changedAt: string | undefined, o: Send = {}) {
    const query =
      changedAt === undefined
        ? ''
        : `?changedAt=${encodeURIComponent(changedAt)}`;
    return call('DELETE', `/api/lists/${id}${query}`, o);
  }

  async function seedMember(
    email: string,
    householdId: string,
    role: 'owner' | 'member',
  ) {
    const userId = await createUser(
      ctx.h.db,
      { email, name: email.split('@')[0], household: householdId },
      prompt(PASSWORD),
    );
    if (role === 'owner') {
      ctx.h.db
        .update(householdMember)
        .set({ role })
        .where(eq(householdMember.userId, userId))
        .run();
    }
    const membership = ctx.h.db
      .select()
      .from(householdMember)
      .where(eq(householdMember.userId, userId))
      .get();
    expect(membership).toMatchObject({ householdId, userId, role });
    return userId;
  }

  async function signIn(email: string, householdId: string) {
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
    const me = await ctx.get('/api/me', { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    expect((await me.json()).household.id).toBe(householdId);
    return cookie;
  }

  beforeEach(async () => {
    h1 = createHousehold(ctx.h.db, { name: 'Household One' });
    h2 = createHousehold(ctx.h.db, { name: 'Household Two' });
    userA = await seedMember('a1@test.com', h1, 'owner');
    await seedMember('b1@test.com', h2, 'member');
    cookieA = await signIn('a1@test.com', h1);
    cookieB = await signIn('b1@test.com', h2);
  });

  const counter = () =>
    ctx.h.db.select().from(changeCounter).where(eq(changeCounter.id, 1)).get()!
      .value;

  const row = (id: string) =>
    ctx.h.db.select().from(shoppingList).where(eq(shoppingList.id, id)).get();

  const itemRow = (id: string) =>
    ctx.h.db.select().from(listItem).where(eq(listItem.id, id)).get();

  function snapshot() {
    const byId = <T extends { id: string }>(a: T, b: T) =>
      a.id.localeCompare(b.id);
    return {
      lists: ctx.h.db.select().from(shoppingList).all().sort(byId),
      items: ctx.h.db.select().from(listItem).all().sort(byId),
      counter: counter(),
    };
  }

  function seedList(o: {
    id?: string;
    householdId?: string;
    name?: string;
    updatedAt?: number;
    deletedAt?: number | null;
    favorite?: boolean;
    color?: ListColor | null;
    listRevision?: number;
    prunedThrough?: number;
  }) {
    const id = o.id ?? LIST_ID;
    const name = o.name ?? 'Groceries';
    const version = counter() + 1;
    ctx.h.db
      .insert(shoppingList)
      .values({
        id,
        householdId: o.householdId ?? h1,
        name,
        nameKey: nameKey(name),
        version,
        createdAt: STORED,
        updatedAt: o.updatedAt ?? STORED,
        deletedAt: o.deletedAt ?? null,
        favorite: o.favorite ?? false,
        color: o.color ?? null,
        listRevision: o.listRevision ?? 1,
        prunedThroughListRevision: o.prunedThrough ?? 0,
      })
      .run();
    ctx.h.db
      .update(changeCounter)
      .set({ value: version })
      .where(eq(changeCounter.id, 1))
      .run();
    return id;
  }

  function seedItem(
    id: string,
    listId: string,
    householdId: string,
    deletedAt: number | null = null,
  ) {
    ctx.h.db
      .insert(listItem)
      .values({
        id,
        householdId,
        listId,
        name: `Item ${id.slice(-3)}`,
        nameKey: `item ${id.slice(-3)}`,
        crossedOffAt: null,
        version: 1,
        createdAt: STORED,
        updatedAt: STORED,
        deletedAt,
      })
      .run();
  }

  describe('PUT /api/lists/:listId create', () => {
    it('with a valid body returns 201 with the list contract and publishes the version', async () => {
      // Given a member of household one and a subscriber on it
      const events = watch(h1);

      // When they create a list with an unnormalized name and an offset changedAt
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: {
          name: '  Weekly   Shop ',
          changedAt: '2026-11-13T13:00:00+02:00',
        },
      });

      // Then the response follows the ShoppingList envelope with millisecond UTC timestamps
      expect(res.status).toBe(201);
      expect(res.headers.get('content-type')).toContain('application/json');
      const body = await res.json();
      expect(body).toEqual({
        list: shoppingListJson(
          LIST_ID,
          'Weekly Shop',
          1,
          '2026-11-13T11:00:00.000Z',
          null,
          1,
          { position: 'V' },
        ),
        applied: true,
      });
      expect(body).not.toHaveProperty('mergedFromId');
      expect(row(LIST_ID)).toMatchObject({
        householdId: h1,
        nameKey: 'weekly shop',
        updatedAt: STORED,
        deletedAt: null,
      });
      expect(counter()).toBe(1);
      expect(events).toEqual([1]);
    });

    it('with an identical replay returns 200 applied false without a new version or event', async () => {
      // Given a created list
      const events = watch(h1);
      const body = { name: 'Weekly Shop', changedAt: iso(STORED) };
      const first = await put(LIST_ID, { cookie: cookieA, body });
      expect(first.status).toBe(201);
      const before = snapshot();

      // When the identical request is replayed
      const res = await put(LIST_ID, { cookie: cookieA, body });

      // Then the stored projection is returned and nothing changes
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(
          LIST_ID,
          'Weekly Shop',
          1,
          iso(STORED),
          null,
          1,
          {
            position: 'V',
          },
        ),
        applied: false,
      });
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([1]);
    });

    it('with a newer identical-name replay returns 200 applied false without a new version', async () => {
      // Given a created list
      const events = watch(h1);
      await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Weekly Shop', changedAt: iso(STORED) },
      });
      const before = snapshot();

      // When the same name is sent with a newer changedAt
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Weekly Shop', changedAt: NEWER },
      });

      // Then it is still an idempotent replay
      expect(res.status).toBe(200);
      expect((await res.json()).applied).toBe(false);
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([1]);
    });

    it('as an owner and as a member creates a list in their own household', async () => {
      // Given an owner in household one and a member in household two
      expect(
        ctx.h.db
          .select()
          .from(householdMember)
          .where(eq(householdMember.userId, userA))
          .get()?.role,
      ).toBe('owner');

      // When each creates a list
      const owner = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Owner List', changedAt: iso(STORED) },
      });
      const member = await put(OTHER_ID, {
        cookie: cookieB,
        body: { name: 'Member List', changedAt: iso(STORED) },
      });

      // Then both succeed and each list belongs to its caller's household
      expect(owner.status).toBe(201);
      expect(member.status).toBe(201);
      expect(row(LIST_ID)?.householdId).toBe(h1);
      expect(row(OTHER_ID)?.householdId).toBe(h2);
    });

    it('ignores a client-supplied household id and uses the session household', async () => {
      // Given a member of household one
      // When they attempt to name another household in headers, query and body
      const res = await call('PUT', `/api/lists/${LIST_ID}?householdId=${h2}`, {
        cookie: cookieA,
        body: { name: 'Mine', changedAt: iso(STORED), householdId: h2 },
      });

      // Then the list is stored under the caller's household
      expect(res.status).toBe(201);
      expect(row(LIST_ID)?.householdId).toBe(h1);
    });

    it('with name text that looks like SQL stores it as data', async () => {
      // Given a name containing SQL
      const name = "x'); DROP TABLE shopping_list;--";

      // When the list is created
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name, changedAt: iso(STORED) },
      });

      // Then the name is stored verbatim and the table still works
      expect(res.status).toBe(201);
      expect(row(LIST_ID)?.name).toBe(name);
    });
  });

  describe('PUT /api/lists/:listId validation', () => {
    it.each([
      ['1 character', 'a'],
      ['100 characters', 'a'.repeat(100)],
      ['100 characters after whitespace collapse', ` ${'a'.repeat(98)}    b `],
    ])('with a name of %s returns 201', async (_label, name) => {
      // Given a boundary-length name
      // When the list is created
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name, changedAt: iso(STORED) },
      });

      // Then it is accepted with the normalized name
      expect(res.status).toBe(201);
      const stored = (await res.json()).list.name as string;
      expect(stored).toBe(name.replace(/\s+/g, ' ').trim());
      expect(stored.length).toBeGreaterThanOrEqual(1);
      expect(stored.length).toBeLessThanOrEqual(100);
    });

    it.each([
      ['an empty name', ''],
      ['a whitespace-only name', ' \t  '],
      ['a 101-character name', 'a'.repeat(101)],
      ['a name that is 101 after normalization', `${'a'.repeat(99)}   b`],
    ])('with %s returns 400 and creates nothing', async (_label, name) => {
      // Given an out-of-range name
      const events = watch(h1);

      // When the list is created
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name, changedAt: iso(STORED) },
      });

      // Then validation fails on the name and nothing is written
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(
        validation({ path: 'name', message: NAME_LENGTH }),
      );
      expect(snapshot()).toEqual({ lists: [], items: [], counter: 0 });
      expect(events).toEqual([]);
    });

    it.each([
      ['a missing name', { changedAt: iso(STORED) }],
      ['a numeric name', { name: 5, changedAt: iso(STORED) }],
      ['a null name', { name: null, changedAt: iso(STORED) }],
    ])('with %s returns 400 for name', async (_label, body) => {
      // Given a body without a usable name
      // When the list is created
      const res = await put(LIST_ID, { cookie: cookieA, body });

      // Then the name path is reported
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(validation({ path: 'name' }));
      expect(snapshot().lists).toEqual([]);
    });

    it.each([
      ['missing', undefined],
      ['free text', 'yesterday'],
      ['a date without time', '2026-11-13'],
      ['a time without offset', '2026-11-13T11:00:00'],
      ['an impossible date', '2026-13-45T11:00:00Z'],
      ['a number', 1763031600000],
      ['null', null],
    ])('with changedAt %s returns 400 for changedAt', async (_label, value) => {
      // Given a malformed changedAt
      const body: Record<string, unknown> = { name: 'Groceries' };
      if (value !== undefined) body.changedAt = value;

      // When the list is created
      const res = await put(LIST_ID, { cookie: cookieA, body });

      // Then the changedAt path is reported and nothing is written
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(validation({ path: 'changedAt' }));
      expect(snapshot()).toEqual({ lists: [], items: [], counter: 0 });
    });

    it.each(['not-a-uuid', '123', `${LIST_ID}0`])(
      'with path id %s returns 400 for listId',
      async (id) => {
        // Given a malformed path id
        // When the list is created
        const res = await put(id, {
          cookie: cookieA,
          body: { name: 'Groceries', changedAt: iso(STORED) },
        });

        // Then the listId path is reported and nothing is written
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual(validation({ path: 'listId' }));
        expect(snapshot()).toEqual({ lists: [], items: [], counter: 0 });
      },
    );

    it('with several invalid inputs reports every failing path', async () => {
      // Given an invalid id, name and changedAt
      // When the list is created
      const res = await put('not-a-uuid', {
        cookie: cookieA,
        body: { name: '', changedAt: 'nope' },
      });

      // Then each input has its own detail
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(
        validation(
          { path: 'listId' },
          { path: 'name', message: NAME_LENGTH },
          { path: 'changedAt' },
        ),
      );
    });

    it.each([
      ['invalid JSON', { raw: '{not json' }],
      ['a non-JSON content type', { raw: '{}', contentType: 'text/plain' }],
      ['a JSON value that is not an object', { raw: '[]' }],
    ])('with %s returns 400 with a root-path detail', async (_label, extra) => {
      // Given a body that is not a JSON object
      // When the list is created
      const res = await put(LIST_ID, { cookie: cookieA, ...extra });

      // Then validation fails and nothing is written
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error.code).toBe('validation_failed');
      expect(body.error.details.length).toBeGreaterThanOrEqual(1);
      expect(snapshot().lists).toEqual([]);
    });

    it('with invalid JSON reports a root path', async () => {
      // Given malformed JSON
      // When the list is created
      const res = await put(LIST_ID, { cookie: cookieA, raw: '{not json' });

      // Then the detail path is the document root
      expect(await res.json()).toEqual(validation({ path: '' }));
    });

    it('with validation errors does not leak internals', async () => {
      // Given an invalid request
      // When it is sent
      const res = await put('not-a-uuid', {
        cookie: cookieA,
        raw: '{not json',
      });

      // Then the body carries no stack, SQL or file paths
      const text = await res.text();
      expect(text).not.toMatch(
        /stack|sqlite|select |insert |\.ts|node_modules/i,
      );
    });
  });

  describe('PUT /api/lists/:listId rename and last-write-wins', () => {
    it('with a newer changedAt renames, increments the version and publishes it', async () => {
      // Given a stored list and a subscriber
      seedList({});
      const events = watch(h1);

      // When it is renamed with a newer changedAt
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Renamed', changedAt: NEWER },
      });

      // Then the rename is applied with the next shared version
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(LIST_ID, 'Renamed', 2, NEWER, null, 2),
        applied: true,
      });
      expect(counter()).toBe(2);
      expect(events).toEqual([2]);
    });

    it('with a changedAt equal to the stored instant applies the rename', async () => {
      // Given a stored list
      seedList({});
      const events = watch(h1);

      // When a different name arrives with the stored instant
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Renamed', changedAt: iso(STORED) },
      });

      // Then equality is applied
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(LIST_ID, 'Renamed', 2, iso(STORED), null, 2),
        applied: true,
      });
      expect(events).toEqual([2]);
    });

    it('with an equivalent instant in another offset applies the rename', async () => {
      // Given a list stored at 11:00Z
      seedList({});

      // When changedAt is 13:00+02:00, the same instant
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Renamed', changedAt: '2026-11-13T13:00:00.000+02:00' },
      });

      // Then offsets compare as instants and it is applied
      expect(res.status).toBe(200);
      expect((await res.json()).applied).toBe(true);
    });

    it('with an older changedAt returns 200 applied false and leaves everything unchanged', async () => {
      // Given a stored list and a subscriber
      seedList({});
      const events = watch(h1);
      const before = snapshot();

      // When an older rename arrives
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Stale name', changedAt: OLDER },
      });

      // Then the stored projection is returned and nothing changes
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(LIST_ID, 'Groceries', 1, iso(STORED)),
        applied: false,
      });
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it('with an older instant expressed in another offset is stale', async () => {
      // Given a list stored at 11:00Z
      seedList({});
      const before = snapshot();

      // When changedAt is 12:59+02:00, which is 10:59Z
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Stale name', changedAt: '2026-11-13T12:59:00+02:00' },
      });

      // Then the earlier instant is not applied
      expect((await res.json()).applied).toBe(false);
      expect(snapshot()).toEqual(before);
    });

    it('with only a case change applies the rename and keeps the key', async () => {
      // Given a list named groceries
      seedList({ name: 'groceries' });

      // When it is renamed to Groceries
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Groceries', changedAt: NEWER },
      });

      // Then the display name changes without a self-conflict
      expect(res.status).toBe(200);
      expect((await res.json()).list.name).toBe('Groceries');
      expect(row(LIST_ID)?.nameKey).toBe('groceries');
    });

    it.each(['Market', ' market ', 'MARKET'])(
      'to a name %j used by another live list returns 409 and changes nothing',
      async (name) => {
        // Given two live lists in one household and a subscriber
        seedList({});
        seedList({ id: OTHER_ID, name: 'Market' });
        const events = watch(h1);
        const before = snapshot();

        // When the first is renamed to the second's name
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: { name, changedAt: NEWER },
        });

        // Then name_taken is returned and neither the row nor the counter moved
        expect(res.status).toBe(409);
        expect(await res.text()).toBe(NAME_TAKEN);
        expect(snapshot()).toEqual(before);
        expect(events).toEqual([]);
      },
    );

    it('to the name of a soft-deleted list in the household is applied', async () => {
      // Given a soft-deleted list named Market
      seedList({});
      seedList({ id: OTHER_ID, name: 'Market', deletedAt: STORED });

      // When the live list is renamed to Market
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Market', changedAt: NEWER },
      });

      // Then deleted lists do not conflict
      expect(res.status).toBe(200);
      expect((await res.json()).applied).toBe(true);
    });

    it('to the name of a list in another household is applied', async () => {
      // Given household two owns a live list named Market
      seedList({});
      seedList({ id: OTHER_ID, name: 'Market', householdId: h2 });

      // When household one renames its list to Market
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Market', changedAt: NEWER },
      });

      // Then names are scoped per household
      expect(res.status).toBe(200);
      expect((await res.json()).applied).toBe(true);
    });

    it('for a soft-deleted list with a newer changedAt restores it', async () => {
      // Given a soft-deleted list and a subscriber
      seedList({ deletedAt: STORED });
      const events = watch(h1);

      // When the same id is put with a newer changedAt
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Groceries', changedAt: NEWER },
      });

      // Then it is restored with a new version
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(LIST_ID, 'Groceries', 2, NEWER, null, 1, {
          position: 'V',
        }),
        applied: true,
      });
      expect(row(LIST_ID)?.deletedAt).toBeNull();
      expect(events).toEqual([2]);
    });

    it('for a soft-deleted list with an equal changedAt restores it', async () => {
      // Given a soft-deleted list
      seedList({ deletedAt: STORED });

      // When the same id is put with the stored instant
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Groceries', changedAt: iso(STORED) },
      });

      // Then equality restores it
      expect((await res.json()).applied).toBe(true);
      expect(row(LIST_ID)?.deletedAt).toBeNull();
    });

    it('for a soft-deleted list with an older changedAt returns the unchanged projection', async () => {
      // Given a soft-deleted list and a subscriber
      seedList({ deletedAt: STORED });
      const events = watch(h1);
      const before = snapshot();

      // When an older put arrives
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Groceries', changedAt: OLDER },
      });

      // Then it stays deleted and nothing is published
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(
          LIST_ID,
          'Groceries',
          1,
          iso(STORED),
          iso(STORED),
        ),
        applied: false,
      });
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });
  });

  describe('PUT /api/lists/:listId server-time clamp', () => {
    it('with a future changedAt on create stores server time', async () => {
      // Given a future client timestamp
      // When a list is created
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Groceries', changedAt: FUTURE },
      });

      // Then updatedAt is the server clock
      expect(res.status).toBe(201);
      expect((await res.json()).list.updatedAt).toBe(iso(NOW));
      expect(row(LIST_ID)?.updatedAt).toBe(NOW);
    });

    it('with a future changedAt on rename stores server time', async () => {
      // Given a stored list
      seedList({});

      // When it is renamed with a future changedAt
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Renamed', changedAt: FUTURE },
      });

      // Then the write applies at server time
      const body = await res.json();
      expect(body.applied).toBe(true);
      expect(body.list.updatedAt).toBe(iso(NOW));
    });

    it('with a changedAt equal to server time is accepted unclamped', async () => {
      // Given a stored list older than now
      seedList({});

      // When a write arrives exactly at server time
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Renamed', changedAt: iso(NOW) },
      });

      // Then it applies and updatedAt is that instant
      const body = await res.json();
      expect(body.applied).toBe(true);
      expect(body.list.updatedAt).toBe(iso(NOW));
    });

    it('with a changedAt one millisecond after server time is clamped to server time', async () => {
      // Given a stored list
      seedList({});

      // When a write is one millisecond in the future
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Renamed', changedAt: iso(NOW + 1) },
      });

      // Then updatedAt is server time
      expect((await res.json()).list.updatedAt).toBe(iso(NOW));
    });
  });

  describe('PUT /api/lists/:listId same-name merge', () => {
    it('with an equal changedAt merges into the existing list, keeps its casing and publishes', async () => {
      // Given a live list named Market and a subscriber
      seedList({ name: 'Market' });
      const events = watch(h1);

      // When another id is created as " market " at the stored instant
      const res = await put(OTHER_ID, {
        cookie: cookieA,
        body: { name: ' market ', changedAt: iso(STORED) },
      });

      // Then the existing row is returned and applied with a new version
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(LIST_ID, 'Market', 2, iso(STORED)),
        applied: true,
        mergedFromId: OTHER_ID,
      });
      expect(row(OTHER_ID)).toBeUndefined();
      expect(row(LIST_ID)).toMatchObject({ name: 'Market', nameKey: 'market' });
      expect(counter()).toBe(2);
      expect(events).toEqual([2]);
    });

    it('with a newer changedAt merges and advances updatedAt and version', async () => {
      // Given a live list named Market and a subscriber
      seedList({ name: 'Market' });
      const events = watch(h1);

      // When a newer same-name create arrives
      const res = await put(OTHER_ID, {
        cookie: cookieA,
        body: { name: 'market', changedAt: NEWER },
      });

      // Then the existing list is updated in place
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(LIST_ID, 'Market', 2, NEWER),
        applied: true,
        mergedFromId: OTHER_ID,
      });
      expect(row(OTHER_ID)).toBeUndefined();
      expect(events).toEqual([2]);
    });

    it('with an older changedAt returns applied false with no version, mutation or event', async () => {
      // Given a live list named Market and a subscriber
      seedList({ name: 'Market' });
      const events = watch(h1);
      const before = snapshot();

      // When an older same-name create arrives
      const res = await put(OTHER_ID, {
        cookie: cookieA,
        body: { name: ' market ', changedAt: OLDER },
      });

      // Then the unchanged row is returned and nothing moves
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(LIST_ID, 'Market', 1, iso(STORED)),
        applied: false,
        mergedFromId: OTHER_ID,
      });
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it('with a future changedAt compares the clamped time and applies', async () => {
      // Given a live list stored before server time
      seedList({ name: 'Market' });

      // When a same-name create carries a future changedAt
      const res = await put(OTHER_ID, {
        cookie: cookieA,
        body: { name: 'market', changedAt: FUTURE },
      });

      // Then the clamped server time is newer than the stored row and applies
      const body = await res.json();
      expect(body.applied).toBe(true);
      expect(body.list.updatedAt).toBe(iso(NOW));
    });

    it('with a future changedAt still stale after clamping returns applied false', async () => {
      // Given a live list stored after server time
      seedList({ name: 'Market', updatedAt: minutes(30) });
      const events = watch(h1);
      const before = snapshot();

      // When a future same-name create clamps to a time before the stored one
      const res = await put(OTHER_ID, {
        cookie: cookieA,
        body: { name: 'market', changedAt: FUTURE },
      });

      // Then it is ignored without a version or event
      expect((await res.json()).applied).toBe(false);
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it('with a live same-name list only in another household creates a new list', async () => {
      // Given only household two has a live list named Market
      seedList({ id: OTHER_ID, name: 'Market', householdId: h2 });
      const other = row(OTHER_ID);

      // When household one creates market
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'market', changedAt: NEWER },
      });

      // Then it gets its own list and the other household's row is untouched
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.list.id).toBe(LIST_ID);
      expect(body.list.name).toBe('market');
      expect(body).not.toHaveProperty('mergedFromId');
      expect(row(OTHER_ID)).toEqual(other);
    });

    it('with a soft-deleted same-name list only creates a new list and leaves the deleted one', async () => {
      // Given a soft-deleted list named Market
      seedList({ id: OTHER_ID, name: 'Market', deletedAt: STORED });
      const deleted = row(OTHER_ID);

      // When a different id is created as market
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'market', changedAt: NEWER },
      });

      // Then a new live list is created and the deleted one is not returned or modified
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.list.id).toBe(LIST_ID);
      expect(body).not.toHaveProperty('mergedFromId');
      expect(row(OTHER_ID)).toEqual(deleted);
    });
  });

  describe('household isolation', () => {
    it('PUT /api/lists/:listId for another household list returns 403 and changes nothing', async () => {
      // Given a list owned by household two and a subscriber on each household
      seedList({ householdId: h2 });
      const events1 = watch(h1);
      const events2 = watch(h2);
      const before = snapshot();

      // When household one puts that id
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Hijacked', changedAt: NEWER },
      });

      // Then it is forbidden, not merged, and no data is disclosed
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
      expect(snapshot()).toEqual(before);
      expect(events1).toEqual([]);
      expect(events2).toEqual([]);
    });

    it('PUT /api/lists/:listId for a soft-deleted other-household list returns 403', async () => {
      // Given household two's soft-deleted list
      seedList({ householdId: h2, deletedAt: STORED });
      const before = snapshot();

      // When household one puts that id
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Hijacked', changedAt: NEWER },
      });

      // Then it is forbidden and unchanged
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
      expect(snapshot()).toEqual(before);
    });

    it('DELETE /api/lists/:listId for another household list returns 403 and changes nothing', async () => {
      // Given household two's list with an item
      seedList({ householdId: h2 });
      seedItem(ITEM_1, LIST_ID, h2);
      const events = watch(h2);
      const before = snapshot();

      // When household one deletes it
      const res = await del(LIST_ID, NEWER, { cookie: cookieA });

      // Then it is forbidden rather than a 204 and nothing changes
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it('DELETE /api/lists/:listId for a soft-deleted other-household list returns 403', async () => {
      // Given household two's soft-deleted list
      seedList({ householdId: h2, deletedAt: STORED });
      const before = snapshot();

      // When household one deletes it
      const res = await del(LIST_ID, NEWER, { cookie: cookieA });

      // Then it is forbidden, not idempotent success
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
      expect(snapshot()).toEqual(before);
    });

    it('PUT /api/lists/:listId for a user without a household returns 403', async () => {
      // Given a valid session whose membership was removed
      ctx.h.db
        .delete(householdMember)
        .where(eq(householdMember.userId, userA))
        .run();

      // When the user writes a list
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Groceries', changedAt: iso(STORED) },
      });

      // Then it is forbidden and nothing is created
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
      expect(snapshot().lists).toEqual([]);
    });

    it('DELETE /api/lists/:listId for a user without a household returns 403', async () => {
      // Given a list and a session whose membership was removed
      seedList({});
      ctx.h.db
        .delete(householdMember)
        .where(eq(householdMember.userId, userA))
        .run();
      const before = snapshot();

      // When the user deletes it
      const res = await del(LIST_ID, NEWER, { cookie: cookieA });

      // Then it is forbidden and unchanged
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
      expect(snapshot()).toEqual(before);
    });
  });

  describe('DELETE /api/lists/:listId', () => {
    it('with a valid id soft-deletes the list and its live items in one transaction and returns 204', async () => {
      // Given a list with a live item, an already-deleted item and a subscriber
      seedList({});
      seedItem(ITEM_1, LIST_ID, h1);
      seedItem(ITEM_2, LIST_ID, h1, minutes(-90));
      const deletedItem = itemRow(ITEM_2);
      const events = watch(h1);

      // When it is deleted with a newer changedAt
      const res = await del(LIST_ID, NEWER, { cookie: cookieA });

      // Then 204 with no body, one new version stamped on the list and live items
      expect(res.status).toBe(204);
      expect(await res.text()).toBe('');
      const changedAt = Date.parse(NEWER);
      expect(row(LIST_ID)).toMatchObject({
        deletedAt: changedAt,
        updatedAt: changedAt,
        version: 2,
      });
      expect(itemRow(ITEM_1)).toMatchObject({
        deletedAt: changedAt,
        updatedAt: changedAt,
        version: 2,
      });
      expect(itemRow(ITEM_2)).toEqual(deletedItem);
      expect(counter()).toBe(2);
      expect(events).toEqual([2]);
    });

    it('with a changedAt equal to the stored instant deletes the list', async () => {
      // Given a stored list
      seedList({});

      // When it is deleted at the stored instant
      const res = await del(LIST_ID, iso(STORED), { cookie: cookieA });

      // Then equality is applied
      expect(res.status).toBe(204);
      expect(row(LIST_ID)?.deletedAt).toBe(STORED);
    });

    it('with a future changedAt stores server time', async () => {
      // Given a stored list
      seedList({});

      // When it is deleted with a future changedAt
      const res = await del(LIST_ID, FUTURE, { cookie: cookieA });

      // Then the deletion is stamped with server time
      expect(res.status).toBe(204);
      expect(row(LIST_ID)).toMatchObject({ deletedAt: NOW, updatedAt: NOW });
    });

    it('repeated returns 204 without a new version, change or event', async () => {
      // Given a deleted list and a subscriber
      seedList({});
      await del(LIST_ID, NEWER, { cookie: cookieA });
      const events = watch(h1);
      const before = snapshot();

      // When the delete is repeated, also with a later changedAt
      const first = await del(LIST_ID, NEWER, { cookie: cookieA });
      const later = await del(LIST_ID, iso(NOW), { cookie: cookieA });

      // Then both return 204 and nothing moves
      expect(first.status).toBe(204);
      expect(later.status).toBe(204);
      expect(await later.text()).toBe('');
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it('for an already soft-deleted household list returns 204 and changes nothing', async () => {
      // Given a list soft-deleted before the request
      seedList({ deletedAt: STORED });
      const events = watch(h1);
      const before = snapshot();

      // When it is deleted
      const res = await del(LIST_ID, NEWER, { cookie: cookieA });

      // Then 204 and unchanged
      expect(res.status).toBe(204);
      expect(await res.text()).toBe('');
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it('for an id missing everywhere returns 204 and creates nothing', async () => {
      // Given no list with that id in any household
      const events = watch(h1);

      // When a valid unknown id is deleted
      const res = await del(MISSING_ID, NEWER, { cookie: cookieA });

      // Then it is idempotent success with no side effects
      expect(res.status).toBe(204);
      expect(await res.text()).toBe('');
      expect(snapshot()).toEqual({ lists: [], items: [], counter: 0 });
      expect(events).toEqual([]);
    });

    it('with an older changedAt returns 200 applied false and leaves list and items unchanged', async () => {
      // Given a list with a live item and a subscriber
      seedList({});
      seedItem(ITEM_1, LIST_ID, h1);
      const events = watch(h1);
      const before = snapshot();

      // When an older delete arrives
      const res = await del(LIST_ID, OLDER, { cookie: cookieA });

      // Then the current list is returned and nothing changes
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        list: shoppingListJson(LIST_ID, 'Groceries', 1, iso(STORED)),
        applied: false,
      });
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });

    it.each(['not-a-uuid', '123', `${LIST_ID}0`])(
      'with path id %s returns 400 for listId and changes nothing',
      async (id) => {
        // Given a stored list
        seedList({});
        const before = snapshot();

        // When a malformed id is deleted
        const res = await del(id, NEWER, { cookie: cookieA });

        // Then only listId is reported
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual(validation({ path: 'listId' }));
        expect(snapshot()).toEqual(before);
      },
    );

    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['free text', 'yesterday'],
      ['a date without time', '2026-11-13'],
      ['a time without offset', '2026-11-13T11:00:00'],
    ])('with changedAt %s returns 400 for changedAt', async (_label, value) => {
      // Given a stored list and item
      seedList({});
      seedItem(ITEM_1, LIST_ID, h1);
      const before = snapshot();

      // When it is deleted with a bad changedAt
      const res = await del(LIST_ID, value, { cookie: cookieA });

      // Then changedAt is reported and nothing is deleted
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(validation({ path: 'changedAt' }));
      expect(snapshot()).toEqual(before);
    });

    it('with an invalid id and changedAt reports both paths', async () => {
      // Given neither input is valid
      // When the delete is sent
      const res = await del('not-a-uuid', undefined, { cookie: cookieA });

      // Then both details are returned
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(
        validation({ path: 'listId' }, { path: 'changedAt' }),
      );
    });

    it('rolls back the list update, version and event when the item update fails', async () => {
      // Given a list with a live item and a failing item-update trigger
      seedList({});
      seedItem(ITEM_1, LIST_ID, h1);
      ctx.h.sqlite.exec(
        `CREATE TRIGGER fail_item_update BEFORE UPDATE ON list_item
         BEGIN SELECT RAISE(ABORT, 'secret-trigger-detail'); END;`,
      );
      const events = watch(h1);
      const before = snapshot();

      // When the list is deleted
      const res = await del(LIST_ID, NEWER, { cookie: cookieA });

      // Then the request fails with a generic 500 and the whole transaction is rolled back
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).toBe(INTERNAL);
      expect(text).not.toContain('secret-trigger-detail');
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });
  });

  describe('PUT /api/lists/:listId rollback', () => {
    it('rolls back the version when the rename write fails', async () => {
      // Given a list and a failing list-update trigger
      seedList({});
      ctx.h.sqlite.exec(
        `CREATE TRIGGER fail_list_update BEFORE UPDATE ON shopping_list
         BEGIN SELECT RAISE(ABORT, 'secret-trigger-detail'); END;`,
      );
      const events = watch(h1);
      const before = snapshot();

      // When the list is renamed
      const res = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Renamed', changedAt: NEWER },
      });

      // Then a generic 500 is returned and the consumed version is rolled back
      expect(res.status).toBe(500);
      expect(await res.text()).toBe(INTERNAL);
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
    });
  });

  describe('missing session', () => {
    it.each([
      ['a missing cookie', undefined],
      ['a garbage session cookie', 'better-auth.session_token=garbage'],
    ])(
      'PUT /api/lists/:listId with %s returns 401 with the full body',
      async (_label, cookie) => {
        // Given no valid session
        seedList({});
        const before = snapshot();

        // When a valid put is sent
        const res = await put(OTHER_ID, {
          cookie,
          body: { name: 'Groceries2', changedAt: NEWER },
        });

        // Then 401 with the exact unauthenticated body and no mutation
        expect(res.status).toBe(401);
        expect(res.headers.get('content-type')).toContain('application/json');
        expect(await res.text()).toBe(UNAUTHENTICATED);
        expect(snapshot()).toEqual(before);
      },
    );

    it('PUT /api/lists/:listId with an invalid body and no session returns 401 not 400', async () => {
      // Given no session
      // When an invalid body is sent
      const res = await put('not-a-uuid', { raw: '{not json' });

      // Then authentication is checked before validation
      expect(res.status).toBe(401);
      expect(await res.text()).toBe(UNAUTHENTICATED);
    });

    it.each([
      ['a missing cookie', undefined],
      ['a garbage session cookie', 'better-auth.session_token=garbage'],
    ])(
      'DELETE /api/lists/:listId with %s returns 401 with the full body',
      async (_label, cookie) => {
        // Given no valid session and a stored list
        seedList({});
        const events = watch(h1);
        const before = snapshot();

        // When a valid delete is sent
        const res = await del(LIST_ID, NEWER, { cookie });

        // Then 401 with the exact body and the list is untouched
        expect(res.status).toBe(401);
        expect(await res.text()).toBe(UNAUTHENTICATED);
        expect(snapshot()).toEqual(before);
        expect(events).toEqual([]);
      },
    );

    it('DELETE /api/lists/:listId with an invalid id and no session returns 401 not 400', async () => {
      // Given no session
      // When an invalid delete is sent
      const res = await del('not-a-uuid', undefined);

      // Then authentication is checked before validation
      expect(res.status).toBe(401);
      expect(await res.text()).toBe(UNAUTHENTICATED);
    });
  });

  describe('origin checks', () => {
    const rejected: Array<[string, Send]> = [
      ['a foreign Origin', { origin: 'https://evil.example' }],
      ['an Origin of null', { origin: 'null' }],
      ['an http Origin', { origin: 'http://pantry.thirion.org' }],
      [
        'no Origin and Sec-Fetch-Site cross-site',
        { origin: null, site: 'cross-site' },
      ],
    ];

    it.each(rejected)(
      'PUT /api/lists/:listId with %s returns 403 before body parsing or mutation',
      async (_label, extra) => {
        // Given a stored list and a subscriber
        seedList({});
        const events = watch(h1);
        const before = snapshot();

        // When a valid rename and an unparsable body are each sent
        const valid = await put(LIST_ID, {
          cookie: cookieA,
          body: { name: 'Renamed', changedAt: NEWER },
          ...extra,
        });
        const broken = await put(LIST_ID, {
          cookie: cookieA,
          raw: '{not json',
          ...extra,
        });

        // Then both get the exact forbidden body and nothing changes
        expect(valid.status).toBe(403);
        expect(await valid.text()).toBe(FORBIDDEN);
        expect(broken.status).toBe(403);
        expect(await broken.text()).toBe(FORBIDDEN);
        expect(snapshot()).toEqual(before);
        expect(events).toEqual([]);
      },
    );

    it.each(rejected)(
      'DELETE /api/lists/:listId with %s returns 403 before validation or mutation',
      async (_label, extra) => {
        // Given a stored list with an item and a subscriber
        seedList({});
        seedItem(ITEM_1, LIST_ID, h1);
        const events = watch(h1);
        const before = snapshot();

        // When a valid delete and an invalid one are each sent
        const valid = await del(LIST_ID, NEWER, { cookie: cookieA, ...extra });
        const invalid = await del('not-a-uuid', undefined, {
          cookie: cookieA,
          ...extra,
        });

        // Then both are forbidden and the list and item are intact
        expect(valid.status).toBe(403);
        expect(await valid.text()).toBe(FORBIDDEN);
        expect(invalid.status).toBe(403);
        expect(await invalid.text()).toBe(FORBIDDEN);
        expect(snapshot()).toEqual(before);
        expect(events).toEqual([]);
      },
    );

    it('PUT /api/lists/:listId with a foreign Origin and no session returns 403 not 401', async () => {
      // Given no session
      // When a cross-origin put is sent
      const res = await put(LIST_ID, {
        origin: 'https://evil.example',
        body: { name: 'Groceries', changedAt: NEWER },
      });

      // Then the origin check runs first
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
    });

    it.each([
      ['no Origin and no Sec-Fetch-Site', { origin: null }],
      [
        'no Origin and Sec-Fetch-Site same-origin',
        { origin: null, site: 'same-origin' },
      ],
      [
        'the configured Origin and Sec-Fetch-Site cross-site',
        { site: 'cross-site' },
      ],
    ] as Array<[string, Send]>)(
      'PUT /api/lists/:listId with %s is accepted',
      async (_label, extra) => {
        // Given a request that satisfies the origin rule
        // When a list is created
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: { name: 'Groceries', changedAt: iso(STORED) },
          ...extra,
        });

        // Then it reaches the handler
        expect(res.status).toBe(201);
      },
    );
  });

  describe('event hub publication', () => {
    it('delivers each applied write version to every household subscriber only', async () => {
      // Given two subscribers on household one and one on household two
      const first = watch(h1);
      const second = watch(h1);
      const other = watch(h2);

      // When a list is created, renamed and deleted
      const created = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Groceries', changedAt: iso(STORED) },
      });
      const renamed = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Renamed', changedAt: NEWER },
      });
      const deleted = await del(LIST_ID, iso(NOW), { cookie: cookieA });

      // Then both subscribers receive versions 1, 2 and 3 and household two none
      expect((await created.json()).list.version).toBe(1);
      expect((await renamed.json()).list.version).toBe(2);
      expect(deleted.status).toBe(204);
      expect(first).toEqual([1, 2, 3]);
      expect(second).toEqual([1, 2, 3]);
      expect(other).toEqual([]);
      expect(counter()).toBe(3);
    });

    it('publishes nothing for replay, stale, conflict, validation and forbidden requests', async () => {
      // Given two lists and subscribers on both households
      seedList({});
      seedList({ id: OTHER_ID, name: 'Market' });
      seedList({ id: THIRD_ID, name: 'Theirs', householdId: h2 });
      const events1 = watch(h1);
      const events2 = watch(h2);
      const before = snapshot();

      // When unapplied requests are sent
      const replay = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Groceries', changedAt: NEWER },
      });
      const stale = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Other', changedAt: OLDER },
      });
      const staleMerge = await put(MISSING_ID, {
        cookie: cookieA,
        body: { name: 'market', changedAt: OLDER },
      });
      const conflict = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: 'Market', changedAt: NEWER },
      });
      const invalid = await put(LIST_ID, {
        cookie: cookieA,
        body: { name: '', changedAt: NEWER },
      });
      const forbidden = await del(THIRD_ID, NEWER, { cookie: cookieA });
      const staleDelete = await del(LIST_ID, OLDER, { cookie: cookieA });

      // Then no version is assigned or published
      expect(
        [
          replay,
          stale,
          staleMerge,
          conflict,
          invalid,
          forbidden,
          staleDelete,
        ].map((r) => r.status),
      ).toEqual([200, 200, 200, 409, 400, 403, 200]);
      expect(snapshot()).toEqual(before);
      expect(events1).toEqual([]);
      expect(events2).toEqual([]);
    });
  });

  describe('favourite and colour', () => {
    type Patch = { name?: string; favorite?: boolean; color?: string | null };
    type Row = [string, Patch, Patch];

    const mutate = (body: unknown, o: Send = {}, id = LIST_ID) =>
      put(id, { cookie: cookieA, ...o, body });

    const cursor = (householdId: string) => {
      const { lists, items } = snapshot();
      return Math.max(
        0,
        ...lists
          .filter((l) => l.householdId === householdId)
          .map((l) => l.version),
        ...items
          .filter((i) => i.householdId === householdId)
          .map((i) => i.version),
      );
    };

    const journalOf = (id: string) =>
      ctx.h.db
        .select()
        .from(listChange)
        .where(eq(listChange.listId, id))
        .all()
        .sort((a, b) => a.listRevision - b.listRevision);

    const receipts = () =>
      ctx.h.db
        .select()
        .from(listMutationReceipt)
        .all()
        .sort((a, b) =>
          `${a.householdId}|${a.mutationId}`.localeCompare(
            `${b.householdId}|${b.mutationId}`,
          ),
        );

    /** Everything a mutation may touch: rows, counter, journal and receipts. */
    const mutationState = () => ({
      ...snapshot(),
      journal: ctx.h.db
        .select()
        .from(listChange)
        .all()
        .sort((a, b) =>
          `${a.listId}|${String(a.listRevision).padStart(9, '0')}`.localeCompare(
            `${b.listId}|${String(b.listRevision).padStart(9, '0')}`,
          ),
        ),
      receipts: receipts(),
    });

    function seedJournal(
      id: string,
      listRevision: number,
      fields: string[],
      createdAt = STORED,
    ) {
      ctx.h.db
        .insert(listChange)
        .values({
          listId: id,
          householdId: h1,
          listRevision,
          mutationId: mid(0x100 + listRevision),
          fields: JSON.stringify(fields),
          createdAt,
        })
        .run();
    }

    const journalRow = (
      id: string,
      listRevision: number,
      fields: string[],
      mutationId: unknown = expect.any(String),
      createdAt = NOW,
    ) => ({
      listId: id,
      householdId: h1,
      listRevision,
      mutationId,
      fields: JSON.stringify(fields),
      createdAt,
    });

    function rejection(code: string, id: string) {
      const stored = row(id)!;
      return {
        error: { code, message: expect.any(String) },
        list: projection(stored),
        listRevision: stored.listRevision,
        version: cursor(stored.householdId),
      };
    }

    const bothOrders = (rows: Row[]): Row[] =>
      rows.flatMap(([label, first, second]): Row[] => [
        [`${label}, the first change arriving first`, first, second],
        [`${label}, the second change arriving first`, second, first],
      ]);

    describe('create and legacy upsert', () => {
      it('PUT with favorite and color creates the list with both values at revision 1', async () => {
        // Given a member of household one and a subscriber
        const events = watch(h1);

        // When they create a favourite list with a colour
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: {
            name: 'Groceries',
            changedAt: iso(STORED),
            favorite: true,
            color: 'teal',
          },
        });

        // Then both values are returned and stored, and no journal entry exists for the create
        expect(res.status).toBe(201);
        expect(await res.json()).toEqual({
          list: shoppingListJson(
            LIST_ID,
            'Groceries',
            1,
            iso(STORED),
            null,
            1,
            { favorite: true, color: 'teal', position: 'V' },
          ),
          applied: true,
        });
        expect(row(LIST_ID)).toMatchObject({
          favorite: true,
          color: 'teal',
          listRevision: 1,
          prunedThroughListRevision: 0,
        });
        expect(journalOf(LIST_ID)).toEqual([]);
        expect(events).toEqual([1]);
      });

      it('PUT without favorite and color creates a list that is not a favourite and has no colour', async () => {
        // Given a member of household one
        // When they create a list without the new fields
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: { name: 'Groceries', changedAt: iso(STORED) },
        });

        // Then the defaults are returned and stored
        expect(res.status).toBe(201);
        expect((await res.json()).list).toMatchObject({
          favorite: false,
          color: null,
          listRevision: 1,
        });
        expect(row(LIST_ID)).toMatchObject({
          favorite: false,
          color: null,
          listRevision: 1,
          prunedThroughListRevision: 0,
        });
      });

      it.each([...LIST_COLORS])(
        'PUT with color %s creates the list with that colour',
        async (color) => {
          // Given a member of household one
          // When they create a list with a palette colour
          const res = await put(LIST_ID, {
            cookie: cookieA,
            body: { name: 'Groceries', changedAt: iso(STORED), color },
          });

          // Then the colour is returned and stored
          expect(res.status).toBe(201);
          expect((await res.json()).list.color).toBe(color);
          expect(row(LIST_ID)?.color).toBe(color);
        },
      );

      it('PUT renaming without favorite and color keeps both values and journals the name', async () => {
        // Given a favourite red list
        seedList({ favorite: true, color: 'red' });
        const events = watch(h1);
        const v = counter();

        // When a legacy rename omits favorite and color
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: { name: 'Renamed', changedAt: NEWER },
        });

        // Then the omitted fields are unchanged and the name journal entry bumps the revision
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          list: shoppingListJson(LIST_ID, 'Renamed', v + 1, NEWER, null, 2, {
            favorite: true,
            color: 'red',
          }),
          applied: true,
        });
        expect(journalOf(LIST_ID)).toEqual([journalRow(LIST_ID, 2, ['name'])]);
        expect(events).toEqual([v + 1]);
      });

      it('PUT with explicit favorite false and color null clears both and keeps updatedAt', async () => {
        // Given a favourite red list
        seedList({ favorite: true, color: 'red' });
        const v = counter();

        // When a legacy upsert sends the explicit defaults
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: {
            name: 'Groceries',
            changedAt: NEWER,
            favorite: false,
            color: null,
          },
        });

        // Then both are cleared, the revision advances and updatedAt stays at the last rename
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          list: shoppingListJson(
            LIST_ID,
            'Groceries',
            v + 1,
            iso(STORED),
            null,
            2,
            { position: 'V' },
          ),
          applied: true,
        });
        expect(journalOf(LIST_ID)).toEqual([
          journalRow(LIST_ID, 2, ['favorite', 'color']),
        ]);
      });

      it('PUT with explicit values equal to the stored ones returns applied false without a new version', async () => {
        // Given a favourite red list and a subscriber
        seedList({ favorite: true, color: 'red' });
        const events = watch(h1);
        const before = mutationState();

        // When the same values are sent with a newer changedAt
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: {
            name: 'Groceries',
            changedAt: NEWER,
            favorite: true,
            color: 'red',
          },
        });

        // Then it is an idempotent no-op
        expect(res.status).toBe(200);
        expect((await res.json()).applied).toBe(false);
        expect(mutationState()).toEqual(before);
        expect(events).toEqual([]);
      });

      it('PUT changing only favorite applies it, advances version and revision, and keeps updatedAt', async () => {
        // Given a plain list
        seedList({});
        const v = counter();

        // When a legacy upsert with the same name favourites it
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: { name: 'Groceries', changedAt: NEWER, favorite: true },
        });

        // Then only the favourite flag changes
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          list: shoppingListJson(
            LIST_ID,
            'Groceries',
            v + 1,
            iso(STORED),
            null,
            2,
            { favorite: true, position: 'V' },
          ),
          applied: true,
        });
        expect(journalOf(LIST_ID)).toEqual([
          journalRow(LIST_ID, 2, ['favorite']),
        ]);
      });

      it('PUT with an older changedAt ignores favorite and color', async () => {
        // Given a plain list and a subscriber
        seedList({});
        const events = watch(h1);
        const before = mutationState();

        // When a stale legacy upsert carries favorite and color
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: {
            name: 'Groceries',
            changedAt: OLDER,
            favorite: true,
            color: 'blue',
          },
        });

        // Then nothing is applied
        expect(res.status).toBe(200);
        expect((await res.json()).applied).toBe(false);
        expect(mutationState()).toEqual(before);
        expect(events).toEqual([]);
      });

      it('PUT on a soft-deleted list restores it and applies favorite and color', async () => {
        // Given a soft-deleted list
        seedList({ deletedAt: STORED });
        const v = counter();

        // When a legacy upsert with a newer changedAt carries favorite and color
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: {
            name: 'Groceries',
            changedAt: NEWER,
            favorite: true,
            color: 'green',
          },
        });

        // Then it is restored with both values
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          list: shoppingListJson(LIST_ID, 'Groceries', v + 1, NEWER, null, 2, {
            favorite: true,
            color: 'green',
            position: 'V',
          }),
          applied: true,
        });
      });

      it('PUT for an unknown id stays a legacy create and never enters mutation dispatch', async () => {
        // Given no list with the id
        // When a legacy upsert is sent
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: { name: 'Groceries', changedAt: iso(STORED) },
        });

        // Then it is created without a receipt or journal entry
        expect(res.status).toBe(201);
        expect(receipts()).toEqual([]);
        expect(journalOf(LIST_ID)).toEqual([]);
      });
    });

    describe('validation', () => {
      it.each([
        ['an uppercase key', 'Red'],
        ['a name outside the palette', 'pink'],
        ['an empty string', ''],
        ['a number', 5],
        ['a boolean', true],
        ['an object', {}],
      ])(
        'PUT with color as %s returns 400 for color and creates nothing',
        async (_label, color) => {
          // Given an invalid colour
          const events = watch(h1);

          // When the list is created
          const res = await put(LIST_ID, {
            cookie: cookieA,
            body: { name: 'Groceries', changedAt: iso(STORED), color },
          });

          // Then the colour path is reported
          expect(res.status).toBe(400);
          expect(await res.json()).toEqual(validation({ path: 'color' }));
          expect(snapshot()).toEqual({ lists: [], items: [], counter: 0 });
          expect(events).toEqual([]);
        },
      );

      it.each([
        ['a string', 'true'],
        ['a number', 1],
        ['null', null],
        ['an object', {}],
      ])(
        'PUT with favorite as %s returns 400 for favorite and creates nothing',
        async (_label, favorite) => {
          // Given an invalid favourite flag
          // When the list is created
          const res = await put(LIST_ID, {
            cookie: cookieA,
            body: { name: 'Groceries', changedAt: iso(STORED), favorite },
          });

          // Then the favorite path is reported
          expect(res.status).toBe(400);
          expect(await res.json()).toEqual(validation({ path: 'favorite' }));
          expect(snapshot()).toEqual({ lists: [], items: [], counter: 0 });
        },
      );

      it('PUT with an invalid favorite and color on an existing list reports both and changes nothing', async () => {
        // Given a favourite red list
        seedList({ favorite: true, color: 'red' });
        const before = mutationState();

        // When an update carries an invalid flag and colour
        const res = await put(LIST_ID, {
          cookie: cookieA,
          body: {
            name: 'Groceries',
            changedAt: NEWER,
            favorite: 'no',
            color: 'pink',
          },
        });

        // Then both paths are reported and the list is untouched
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual(
          validation({ path: 'favorite' }, { path: 'color' }),
        );
        expect(mutationState()).toEqual(before);
      });

      const rows: Array<
        [string, unknown, Array<{ path: string; message?: string }>]
      > = [
        [
          'an empty changes object',
          mutationBody({ changes: {} }),
          [{ path: 'changes' }],
        ],
        [
          'an unknown changes field',
          mutationBody({ changes: { favorite: true, pinned: true } }),
          [{ path: 'changes' }],
        ],
        [
          'a householdId changes field',
          mutationBody({
            changes: {
              favorite: true,
              householdId: 'ffffffff-ffff-7fff-8fff-ffffffffffff',
            },
          }),
          [{ path: 'changes' }],
        ],
        [
          'a null favorite',
          mutationBody({ changes: { favorite: null } }),
          [{ path: 'changes.favorite' }],
        ],
        [
          'a string favorite',
          mutationBody({ changes: { favorite: 'true' } }),
          [{ path: 'changes.favorite' }],
        ],
        [
          'a numeric favorite',
          mutationBody({ changes: { favorite: 1 } }),
          [{ path: 'changes.favorite' }],
        ],
        [
          'an uppercase color',
          mutationBody({ changes: { color: 'Red' } }),
          [{ path: 'changes.color' }],
        ],
        [
          'a color outside the palette',
          mutationBody({ changes: { color: 'pink' } }),
          [{ path: 'changes.color' }],
        ],
        [
          'an empty color',
          mutationBody({ changes: { color: '' } }),
          [{ path: 'changes.color' }],
        ],
        [
          'a numeric color',
          mutationBody({ changes: { color: 5 } }),
          [{ path: 'changes.color' }],
        ],
        [
          'a boolean color',
          mutationBody({ changes: { color: false } }),
          [{ path: 'changes.color' }],
        ],
        [
          'an invalid favorite and color',
          mutationBody({ changes: { favorite: 'no', color: 'pink' } }),
          [{ path: 'changes.favorite' }, { path: 'changes.color' }],
        ],
        [
          'an empty name',
          mutationBody({ changes: { name: '' } }),
          [{ path: 'changes.name', message: NAME_LENGTH }],
        ],
        [
          'a 101-character name',
          mutationBody({ changes: { name: 'a'.repeat(101) } }),
          [{ path: 'changes.name', message: NAME_LENGTH }],
        ],
        [
          'a missing mutationId',
          mutationBodyWithout('mutationId'),
          [{ path: 'mutationId' }],
        ],
        [
          'a non-UUID mutationId',
          mutationBody({ mutationId: 'abc' }),
          [{ path: 'mutationId' }],
        ],
        [
          'a missing baseListRevision',
          mutationBodyWithout('baseListRevision'),
          [{ path: 'baseListRevision' }],
        ],
        ...([0, -1, 1.5, '1', null, 2 ** 53] as unknown[]).map(
          (value): [string, unknown, Array<{ path: string }>] => [
            `baseListRevision ${String(value)}`,
            mutationBody({ baseListRevision: value }),
            [{ path: 'baseListRevision' }],
          ],
        ),
        [
          'a missing changes',
          mutationBodyWithout('changes'),
          [{ path: 'changes' }],
        ],
        [
          'an extra householdId field',
          mutationBody({ householdId: 'ffffffff-ffff-7fff-8fff-ffffffffffff' }),
          [{ path: '' }],
        ],
        [
          'legacy fields next to a mutationId',
          { name: 'Groceries', changedAt: NEWER, mutationId: mid(1) },
          [{ path: 'baseListRevision' }, { path: 'changes' }, { path: '' }],
        ],
        [
          'only changes',
          { changes: { favorite: true } },
          [{ path: 'mutationId' }, { path: 'baseListRevision' }],
        ],
        [
          'only a mutationId',
          { mutationId: mid(1) },
          [{ path: 'baseListRevision' }, { path: 'changes' }],
        ],
      ];

      it.each(rows)(
        'PUT mutation with %s returns 400 and writes nothing',
        async (_label, body, details) => {
          // Given a list and a subscriber
          seedList({});
          const events = watch(h1);
          const before = mutationState();

          // When the invalid mutation is sent
          const res = await mutate(body);

          // Then the failing paths are reported and nothing is stored
          expect(res.status).toBe(400);
          expect(await res.json()).toEqual(validation(...details));
          expect(mutationState()).toEqual(before);
          expect(events).toEqual([]);
        },
      );

      it.each([...LIST_COLORS])(
        'PUT mutation setting color %s is applied',
        async (color) => {
          // Given a plain list
          seedList({});

          // When a palette colour is set
          const res = await mutate(mutationBody({ changes: { color } }));

          // Then it is applied and stored
          expect(res.status).toBe(200);
          const body = await res.json();
          expect(body.appliedFields).toEqual(['color']);
          expect(body.list.color).toBe(color);
          expect(row(LIST_ID)?.color).toBe(color);
        },
      );

      it('PUT mutation with color null restores the default colour', async () => {
        // Given a red list
        seedList({ color: 'red' });

        // When the colour is cleared
        const res = await mutate(mutationBody({ changes: { color: null } }));

        // Then it is applied as a change to the colour field
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.appliedFields).toEqual(['color']);
        expect(body.list.color).toBeNull();
        expect(row(LIST_ID)?.color).toBeNull();
      });

      it.each([
        ['a 1-character name', 'a', 'a'],
        [
          'a 100-character name after collapsing whitespace',
          `${'a'.repeat(49)} \t  ${'b'.repeat(50)}`,
          `${'a'.repeat(49)} ${'b'.repeat(50)}`,
        ],
      ])(
        'PUT mutation renaming to %s is applied with the normalized name',
        async (_label, sent, stored) => {
          // Given a plain list
          seedList({});

          // When the boundary name is submitted
          const res = await mutate(mutationBody({ changes: { name: sent } }));

          // Then it is stored in its normalized form with its key
          expect(res.status).toBe(200);
          expect(row(LIST_ID)).toMatchObject({
            name: stored,
            nameKey: nameKey(stored),
          });
        },
      );
    });

    describe('field merge', () => {
      const DISJOINT: Row[] = [
        [
          'renaming and favouriting',
          { name: 'Weekly shop' },
          { favorite: true },
        ],
        ['renaming and colouring', { name: 'Weekly shop' }, { color: 'teal' }],
        ['favouriting and colouring', { favorite: true }, { color: 'blue' }],
      ];

      it.each(bothOrders(DISJOINT))(
        'PUT mutation %s keeps both changes of two devices based on the same revision',
        async (_label, early, late) => {
          // Given two devices holding list revision 1 and a subscriber
          seedList({});
          const events = watch(h1);
          const events2 = watch(h2);
          const v = counter();
          const merged = {
            name: 'Groceries',
            favorite: false,
            color: null,
            ...early,
            ...late,
          };

          // When the two changes arrive one after the other, both based on revision 1
          const first = await mutate(
            mutationBody({ mutationId: mid(1), changes: early }),
          );
          const second = await mutate(
            mutationBody({ mutationId: mid(2), changes: late }),
          );

          // Then both apply on top of each other without a conflict
          expect(first.status).toBe(200);
          expect(second.status).toBe(200);
          expect(await second.json()).toEqual(
            accepted({
              mutationId: mid(2),
              list: shoppingListJson(
                LIST_ID,
                merged.name,
                v + 2,
                iso(merged.name === 'Groceries' ? STORED : NOW),
                null,
                3,
                {
                  favorite: merged.favorite,
                  color: merged.color,
                  position: merged.favorite ? 'V' : null,
                },
              ),
              version: v + 2,
              appliedFields: Object.keys(late),
            }),
          );
          expect(row(LIST_ID)).toMatchObject({
            ...merged,
            nameKey: nameKey(merged.name),
            listRevision: 3,
            version: v + 2,
          });
          expect(journalOf(LIST_ID)).toEqual([
            journalRow(LIST_ID, 2, Object.keys(early), mid(1)),
            journalRow(LIST_ID, 3, Object.keys(late), mid(2)),
          ]);
          expect(events).toEqual([v + 1, v + 2]);
          expect(events2).toEqual([]);
        },
      );

      it('PUT mutation changing name, favorite and color together applies all three as one revision', async () => {
        // Given a plain list and a subscriber
        seedList({});
        const events = watch(h1);
        const v = counter();

        // When every field is changed in one mutation
        const res = await mutate(
          mutationBody({
            changes: {
              name: ' Weekly   shop ',
              favorite: true,
              color: 'purple',
            },
          }),
        );

        // Then all three apply atomically with one journal entry and one receipt
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(
          accepted({
            mutationId: mid(1),
            list: shoppingListJson(
              LIST_ID,
              'Weekly shop',
              v + 1,
              iso(NOW),
              null,
              2,
              { favorite: true, color: 'purple', position: 'V' },
            ),
            version: v + 1,
            appliedFields: ['name', 'favorite', 'color'],
          }),
        );
        expect(row(LIST_ID)).toMatchObject({
          nameKey: nameKey('Weekly shop'),
          updatedAt: NOW,
        });
        expect(journalOf(LIST_ID)).toEqual([
          journalRow(LIST_ID, 2, ['name', 'favorite', 'color'], mid(1)),
        ]);
        expect(receipts()).toEqual([
          {
            householdId: h1,
            mutationId: mid(1),
            listId: LIST_ID,
            baseListRevision: 1,
            changes: JSON.stringify({
              name: 'Weekly shop',
              favorite: true,
              color: 'purple',
            }),
            appliedFields: '["name","favorite","color"]',
            conflicts: '[]',
            createdAt: NOW,
          },
        ]);
        expect(events).toEqual([v + 1]);
      });

      it.each([
        ['favorite', { favorite: true }],
        ['color', { color: 'teal' }],
      ] as Array<[string, Patch]>)(
        'PUT mutation changing only %s keeps updatedAt and advances version and revision',
        async (_label, changes) => {
          // Given a list last renamed at the stored instant
          seedList({});
          const v = counter();

          // When only that field changes
          const res = await mutate(mutationBody({ changes }));

          // Then updatedAt still means the last rename, create or delete
          expect(res.status).toBe(200);
          expect((await res.json()).list).toMatchObject({
            version: v + 1,
            listRevision: 2,
            updatedAt: iso(STORED),
          });
        },
      );

      it('PUT mutation chained on the returned listRevision applies in order', async () => {
        // Given a first accepted mutation
        seedList({});
        const first = await (await mutate(mutationBody())).json();

        // When the next one is based on the returned listRevision
        const res = await mutate(
          mutationBody({
            mutationId: mid(2),
            baseListRevision: first.listRevision,
            changes: { color: 'red' },
          }),
        );

        // Then it applies without a conflict as revision 3
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.listRevision).toBe(3);
        expect(body.conflicts).toEqual([]);
        expect(body.list).toMatchObject({ favorite: true, color: 'red' });
      });

      it('PUT mutation renaming to a name another live list uses returns 409 name_taken and persists nothing', async () => {
        // Given two lists and a subscriber
        seedList({});
        seedList({ id: OTHER_ID, name: 'Market' });
        const events = watch(h1);
        const before = mutationState();

        // When a rename that also favourites collides with the other list's name
        const res = await mutate(
          mutationBody({ changes: { name: 'market', favorite: true } }),
        );

        // Then the whole mutation is rejected, so the favourite is not applied either
        expect(res.status).toBe(409);
        expect(await res.text()).toBe(NAME_TAKEN);
        expect(mutationState()).toEqual(before);
        expect(events).toEqual([]);
      });

      it.each([
        ['the rejected rename first', 'rename', 'favorite'],
        ['the favourite first', 'favorite', 'rename'],
      ])(
        'PUT mutation with %s leaves an independently queued favourite applied',
        async (_label, firstKind, secondKind) => {
          // Given two lists and one queued mutation per field
          seedList({});
          seedList({ id: OTHER_ID, name: 'Market' });
          const queued: Record<string, Record<string, unknown>> = {
            rename: mutationBody({
              mutationId: mid(1),
              changes: { name: 'market' },
            }),
            favorite: mutationBody({
              mutationId: mid(2),
              changes: { favorite: true },
            }),
          };

          // When both are sent in either order
          const first = await mutate(queued[firstKind]);
          const second = await mutate(queued[secondKind]);

          // Then the rename is rejected and the favourite is applied
          const statuses = {
            [firstKind]: first.status,
            [secondKind]: second.status,
          };
          expect(statuses).toEqual({ rename: 409, favorite: 200 });
          expect(row(LIST_ID)).toMatchObject({
            name: 'Groceries',
            favorite: true,
            listRevision: 2,
          });
        },
      );
    });

    describe('same-field conflicts', () => {
      const SAME_FIELD: Row[] = [
        ['renaming twice', { name: 'Weekly shop' }, { name: 'Big shop' }],
        ['colouring twice', { color: 'teal' }, { color: 'blue' }],
      ];

      it.each(bothOrders(SAME_FIELD))(
        'PUT mutation %s keeps the arrived value and reports the other as a conflict',
        async (_label, early, late) => {
          // Given two devices holding list revision 1 and a subscriber
          seedList({});
          const events = watch(h1);
          const v = counter();
          const field = Object.keys(early)[0] as keyof Patch;

          // When the same field is changed by both, one after the other
          const first = await mutate(
            mutationBody({ mutationId: mid(1), changes: early }),
          );
          const second = await mutate(
            mutationBody({ mutationId: mid(2), changes: late }),
          );

          // Then the later arrival keeps the server value and returns its own value as a conflict
          expect(first.status).toBe(200);
          expect(second.status).toBe(200);
          expect(await second.json()).toEqual(
            accepted({
              mutationId: mid(2),
              list: projection(row(LIST_ID)!),
              version: v + 1,
              appliedFields: [],
              conflicts: [
                {
                  field,
                  attemptedValue: late[field],
                  serverValue: early[field],
                },
              ],
            }),
          );
          expect(row(LIST_ID)).toMatchObject({
            [field]: early[field],
            listRevision: 2,
          });
          expect(journalOf(LIST_ID)).toEqual([
            journalRow(LIST_ID, 2, [field], mid(1)),
          ]);
          expect(receipts()).toHaveLength(2);
          expect(events).toEqual([v + 1]);
        },
      );

      const RESET: Row[] = [
        [
          'favouriting and unfavouriting',
          { favorite: true },
          { favorite: false },
        ],
        [
          'colouring and clearing the colour',
          { color: 'teal' },
          { color: null },
        ],
      ];

      it.each(RESET)(
        'PUT mutation %s with the set arriving first reports the reset as a conflict',
        async (_label, set, reset) => {
          // Given two devices holding list revision 1
          seedList({});
          const v = counter();
          const field = Object.keys(set)[0] as keyof Patch;

          // When the set arrives and then the reset based on revision 1
          await mutate(mutationBody({ mutationId: mid(1), changes: set }));
          const res = await mutate(
            mutationBody({ mutationId: mid(2), changes: reset }),
          );

          // Then the server value is kept and the reset is reported
          expect(res.status).toBe(200);
          expect(await res.json()).toEqual(
            accepted({
              mutationId: mid(2),
              list: projection(row(LIST_ID)!),
              version: v + 1,
              appliedFields: [],
              conflicts: [
                {
                  field,
                  attemptedValue: reset[field],
                  serverValue: set[field],
                },
              ],
            }),
          );
          expect(row(LIST_ID)).toMatchObject({ [field]: set[field] });
        },
      );

      it.each(RESET)(
        'PUT mutation %s with the reset arriving first is a no-op and the set then applies',
        async (_label, set, reset) => {
          // Given two devices holding list revision 1 and a subscriber
          seedList({});
          const events = watch(h1);
          const v = counter();
          const field = Object.keys(set)[0] as keyof Patch;

          // When the reset arrives first and then the set, both based on revision 1
          const first = await mutate(
            mutationBody({ mutationId: mid(1), changes: reset }),
          );
          const second = await mutate(
            mutationBody({ mutationId: mid(2), changes: set }),
          );

          // Then the reset changes nothing and the set applies without a conflict
          expect(first.status).toBe(200);
          expect(await first.json()).toMatchObject({
            appliedFields: [],
            conflicts: [],
            listRevision: 1,
            version: v,
            replayed: false,
          });
          expect(second.status).toBe(200);
          expect(await second.json()).toMatchObject({
            appliedFields: [field],
            conflicts: [],
            listRevision: 2,
          });
          expect(row(LIST_ID)).toMatchObject({ [field]: set[field] });
          expect(events).toEqual([v + 1]);
        },
      );

      it('PUT mutation renaming and favouriting after another device renamed applies the favourite and reports the name', async () => {
        // Given a list another device renamed from revision 1
        seedList({});
        await mutate(
          mutationBody({
            mutationId: mid(1),
            changes: { name: 'Weekly shop' },
          }),
        );

        // When an offline device sends a rename and a favourite based on revision 1
        const res = await mutate(
          mutationBody({
            mutationId: mid(2),
            changes: { name: 'Big shop', favorite: true },
          }),
        );

        // Then the favourite applies and the name is reported with the server value kept
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.appliedFields).toEqual(['favorite']);
        expect(body.conflicts).toEqual([
          {
            field: 'name',
            attemptedValue: 'Big shop',
            serverValue: 'Weekly shop',
          },
        ]);
        expect(row(LIST_ID)).toMatchObject({
          name: 'Weekly shop',
          favorite: true,
          listRevision: 3,
        });
      });

      it('PUT mutation changing both fields after both changed reports both conflicts and advances nothing', async () => {
        // Given a list whose name and favourite another device changed from revision 1
        seedList({});
        await mutate(
          mutationBody({
            mutationId: mid(1),
            changes: { name: 'Weekly shop', favorite: true },
          }),
        );
        const events = watch(h1);
        const before = mutationState();

        // When an offline device renames and unfavourites based on revision 1
        const res = await mutate(
          mutationBody({
            mutationId: mid(2),
            changes: { name: 'Big shop', favorite: false },
          }),
        );

        // Then both conflict, nothing is applied and no version is published
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.appliedFields).toEqual([]);
        expect(body.conflicts.map((c: { field: string }) => c.field)).toEqual([
          'name',
          'favorite',
        ]);
        expect(row(LIST_ID)).toMatchObject({
          name: 'Weekly shop',
          favorite: true,
          listRevision: 2,
        });
        expect(journalOf(LIST_ID)).toEqual(
          before.journal.filter((j) => j.listId === LIST_ID),
        );
        expect(events).toEqual([]);
      });

      it('PUT mutation after a legacy rename reports the name conflict and applies the favourite', async () => {
        // Given a legacy rename that advanced the list to revision 2
        seedList({});
        const legacy = await put(LIST_ID, {
          cookie: cookieA,
          body: { name: 'Renamed', changedAt: NEWER },
        });
        expect(legacy.status).toBe(200);

        // When a mutation based on revision 1 renames and favourites
        const res = await mutate(
          mutationBody({
            changes: { name: 'Offline name', favorite: true },
          }),
        );

        // Then the legacy rename is part of the journal the merge checks
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.appliedFields).toEqual(['favorite']);
        expect(body.conflicts).toEqual([
          {
            field: 'name',
            attemptedValue: 'Offline name',
            serverValue: 'Renamed',
          },
        ]);
      });

      it('PUT mutation after a legacy favourite reports the favourite conflict', async () => {
        // Given a legacy upsert that favourited the list
        seedList({});
        const legacy = await put(LIST_ID, {
          cookie: cookieA,
          body: { name: 'Groceries', changedAt: NEWER, favorite: true },
        });
        expect(legacy.status).toBe(200);

        // When a mutation based on revision 1 unfavourites it
        const res = await mutate(
          mutationBody({ changes: { favorite: false } }),
        );

        // Then the server value is kept and the attempt is reported
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.appliedFields).toEqual([]);
        expect(body.conflicts).toEqual([
          { field: 'favorite', attemptedValue: false, serverValue: true },
        ]);
        expect(row(LIST_ID)?.favorite).toBe(true);
      });
    });

    describe('idempotency', () => {
      const accept = async () => {
        seedList({ listRevision: 14 });
        const res = await mutate(mutationBody({ baseListRevision: 14 }));
        expect(res.status).toBe(200);
        return res.json();
      };

      it('PUT mutation retried twice is applied once and reports the recorded outcome with replayed true', async () => {
        // Given an accepted mutation
        const first = await accept();
        const before = mutationState();
        const events = watch(h1);

        // When the identical mutation is retried twice
        const second = await mutate(mutationBody({ baseListRevision: 14 }));
        const third = await mutate(mutationBody({ baseListRevision: 14 }));

        // Then both replay the outcome and nothing changes
        for (const res of [second, third]) {
          expect(res.status).toBe(200);
          expect(await res.json()).toEqual({ ...first, replayed: true });
        }
        expect(first.replayed).toBe(false);
        expect(mutationState()).toEqual(before);
        expect(events).toEqual([]);
      });

      it('PUT mutation retried with an equivalent normalized name is a replay', async () => {
        // Given an accepted rename sent with extra whitespace
        seedList({});
        const first = await mutate(
          mutationBody({ changes: { name: ' Weekly   shop ' } }),
        );
        expect(first.status).toBe(200);
        const before = mutationState();

        // When the same rename is retried with the normalized spelling
        const res = await mutate(
          mutationBody({ changes: { name: 'Weekly shop' } }),
        );

        // Then it is the same mutation
        expect(res.status).toBe(200);
        expect((await res.json()).replayed).toBe(true);
        expect(mutationState()).toEqual(before);
      });

      it('PUT mutation retried after another change reports the recorded fields with the current list', async () => {
        // Given an accepted favourite mutation and a later colour change
        const first = await accept();
        const later = await mutate(
          mutationBody({
            mutationId: mid(2),
            baseListRevision: first.listRevision,
            changes: { color: 'red' },
          }),
        );
        expect(later.status).toBe(200);
        const before = mutationState();

        // When the first mutation is retried
        const res = await mutate(mutationBody({ baseListRevision: 14 }));

        // Then the recorded outcome is paired with the current list, revision and cursor
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(
          accepted({
            mutationId: mid(1),
            list: projection(row(LIST_ID)!),
            version: cursor(h1),
            appliedFields: ['favorite'],
            replayed: true,
          }),
        );
        expect(row(LIST_ID)?.listRevision).toBe(16);
        expect(mutationState()).toEqual(before);
      });

      it('PUT mutation retried after a conflict returns the recorded conflict with replayed true', async () => {
        // Given a colour conflict recorded for the second device
        seedList({});
        await mutate(
          mutationBody({ mutationId: mid(1), changes: { color: 'teal' } }),
        );
        const second = await mutate(
          mutationBody({ mutationId: mid(2), changes: { color: 'blue' } }),
        );
        const recorded = await second.json();
        expect(recorded.conflicts).toHaveLength(1);
        const before = mutationState();

        // When the second device retries
        const res = await mutate(
          mutationBody({ mutationId: mid(2), changes: { color: 'blue' } }),
        );

        // Then the conflict is reported again without a new evaluation
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ...recorded, replayed: true });
        expect(mutationState()).toEqual(before);
      });

      it('PUT mutation retried after a no-op returns replayed true and advances nothing', async () => {
        // Given an accepted no-op: the list is already not a favourite
        seedList({});
        const first = await mutate(
          mutationBody({ changes: { favorite: false } }),
        );
        expect((await first.json()).appliedFields).toEqual([]);
        const before = mutationState();
        const events = watch(h1);

        // When it is retried
        const res = await mutate(
          mutationBody({ changes: { favorite: false } }),
        );

        // Then it is a replay and nothing changes
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
          appliedFields: [],
          listRevision: 1,
          replayed: true,
        });
        expect(mutationState()).toEqual(before);
        expect(events).toEqual([]);
      });

      it('PUT mutation retried after journal pruning is still a replay', async () => {
        // Given an accepted mutation whose journal history was pruned past its base
        const first = await accept();
        ctx.h.db.delete(listChange).where(eq(listChange.listId, LIST_ID)).run();
        ctx.h.db
          .update(shoppingList)
          .set({ prunedThroughListRevision: first.listRevision })
          .where(eq(shoppingList.id, LIST_ID))
          .run();
        const before = mutationState();

        // When the mutation is retried
        const res = await mutate(mutationBody({ baseListRevision: 14 }));

        // Then the receipt answers it instead of BASE_VERSION_EXPIRED
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ...first, replayed: true });
        expect(mutationState()).toEqual(before);
      });

      it.each([
        ['different changes', { changes: { favorite: false } }, LIST_ID],
        ['a different base', { baseListRevision: 2 }, LIST_ID],
        ['a different list', {}, OTHER_ID],
      ] as Array<[string, Record<string, unknown>, string]>)(
        'PUT mutation reusing a mutation id with %s returns 409 MUTATION_ID_REUSED and changes nothing',
        async (_label, override, target) => {
          // Given an accepted mutation on one list and a second list
          seedList({});
          seedList({ id: OTHER_ID, name: 'Market' });
          expect((await mutate(mutationBody())).status).toBe(200);
          const events = watch(h1);
          const before = mutationState();
          const expected = rejection('MUTATION_ID_REUSED', target);

          // When the same mutation id is submitted with different content
          const res = await mutate(mutationBody(override), {}, target);

          // Then it is rejected with the current state of the addressed list and nothing changes
          expect(res.status).toBe(409);
          expect(await res.json()).toEqual(expected);
          expect(mutationState()).toEqual(before);
          expect(events).toEqual([]);
        },
      );

      it('PUT mutation using a mutation id held by household two is independent and applied', async () => {
        // Given household two accepted a mutation with the same id
        seedList({});
        seedList({ id: THIRD_ID, name: 'Theirs', householdId: h2 });
        const theirs = await mutate(
          mutationBody(),
          { cookie: cookieB },
          THIRD_ID,
        );
        expect(theirs.status).toBe(200);

        // When household one submits the same mutation id for its own list
        const res = await mutate(mutationBody());

        // Then it is applied, not replayed, and both receipts coexist
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
          mutationId: mid(1),
          list: { id: LIST_ID },
          listRevision: 2,
          appliedFields: ['favorite'],
          replayed: false,
        });
        expect(
          receipts()
            .map((r) => `${r.householdId}:${r.listId}`)
            .sort(),
        ).toEqual([`${h1}:${LIST_ID}`, `${h2}:${THIRD_ID}`].sort());
      });
    });

    describe('base revision', () => {
      it('PUT mutation with a base older than the pruned watermark returns 409 BASE_VERSION_EXPIRED and applies nothing', async () => {
        // Given a list at revision 20 pruned through 10 and a subscriber
        seedList({ listRevision: 20, prunedThrough: 10 });
        const events = watch(h1);
        const before = mutationState();
        const expected = rejection('BASE_VERSION_EXPIRED', LIST_ID);

        // When a mutation based on 9 is submitted
        const res = await mutate(mutationBody({ baseListRevision: 9 }));

        // Then the current list, revision and cursor are returned and nothing is stored
        expect(res.status).toBe(409);
        expect(res.headers.get('content-type')).toContain('application/json');
        expect(await res.json()).toEqual(expected);
        expect(mutationState()).toEqual(before);
        expect(events).toEqual([]);
      });

      it('PUT mutation with a base equal to the pruned watermark is applied', async () => {
        // Given a list at revision 20 pruned through 10
        seedList({ listRevision: 20, prunedThrough: 10 });

        // When a mutation based on exactly 10 is submitted
        const res = await mutate(mutationBody({ baseListRevision: 10 }));

        // Then the retained history is complete and the change is applied
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.appliedFields).toEqual(['favorite']);
        expect(body.listRevision).toBe(21);
      });

      it.each([
        ['one above the list', 6],
        ['the largest safe integer', Number.MAX_SAFE_INTEGER],
      ])(
        'PUT mutation with a base %s returns 409 BASE_VERSION_AHEAD and applies nothing',
        async (_label, baseListRevision) => {
          // Given a list at revision 5 and a subscriber
          seedList({ listRevision: 5 });
          const events = watch(h1);
          const before = mutationState();
          const expected = rejection('BASE_VERSION_AHEAD', LIST_ID);

          // When a mutation based on a future revision is submitted
          const res = await mutate(mutationBody({ baseListRevision }));

          // Then the current revision and cursor are returned and nothing is stored
          expect(res.status).toBe(409);
          expect(await res.json()).toEqual(expected);
          expect(mutationState()).toEqual(before);
          expect(events).toEqual([]);
        },
      );

      it('PUT mutation with a base equal to the current listRevision is applied', async () => {
        // Given a list at revision 5
        seedList({ listRevision: 5 });

        // When a mutation based on 5 is submitted
        const res = await mutate(mutationBody({ baseListRevision: 5 }));

        // Then it is applied as revision 6
        expect(res.status).toBe(200);
        expect((await res.json()).listRevision).toBe(6);
      });

      describe('journal pruning', () => {
        const HOUR = 60 * 60_000;

        const seedAgedJournal = () => {
          seedList({ listRevision: 4 });
          const aged: Array<[number, number]> = [
            [2, NOW - 26 * HOUR],
            [3, NOW - 25 * HOUR],
            [4, NOW - 25 * HOUR + 1],
          ];
          for (const [revision, createdAt] of aged) {
            seedJournal(LIST_ID, revision, ['name'], createdAt);
          }
        };

        const prune = () =>
          new MaintenanceService(ctx.h.db, () => NOW).pruneListJournal();

        it('PUT mutation with a base below the watermark raised by the pruning task returns 409 BASE_VERSION_EXPIRED', async () => {
          // Given entries 26 and 25 hours old were pruned and one 25 hours minus 1 ms old was kept
          seedAgedJournal();
          expect(prune()).toBe(2);
          const before = mutationState();
          const expected = rejection('BASE_VERSION_EXPIRED', LIST_ID);

          // When a mutation based on 2 is submitted
          const res = await mutate(mutationBody({ baseListRevision: 2 }));

          // Then it is expired, the newer entry survives and nothing is stored
          expect(res.status).toBe(409);
          expect(await res.json()).toEqual(expected);
          expect(row(LIST_ID)?.prunedThroughListRevision).toBe(3);
          expect(journalOf(LIST_ID).map((j) => j.listRevision)).toEqual([4]);
          expect(mutationState()).toEqual(before);
        });

        it('PUT mutation based on the watermark after pruning still detects a conflict in the retained entry', async () => {
          // Given entries up to revision 3 were pruned and revision 4 changed the name
          seedAgedJournal();
          prune();

          // When a name and favourite change based on 3 is submitted
          const res = await mutate(
            mutationBody({
              baseListRevision: 3,
              changes: { name: 'Offline name', favorite: true },
            }),
          );

          // Then the retained history is complete, so the name conflicts and the favourite applies
          expect(res.status).toBe(200);
          const body = await res.json();
          expect(body.appliedFields).toEqual(['favorite']);
          expect(body.conflicts).toEqual([
            {
              field: 'name',
              attemptedValue: 'Offline name',
              serverValue: 'Groceries',
            },
          ]);
        });
      });
    });

    describe('delete races', () => {
      it('PUT mutation for a soft-deleted list returns 404 and does not revive it', async () => {
        // Given a soft-deleted list and a subscriber
        seedList({ deletedAt: STORED });
        const events = watch(h1);
        const before = mutationState();

        // When a favourite, a colour and a rename mutation arrive after the delete
        const results = [
          await mutate(mutationBody({ mutationId: mid(1) })),
          await mutate(
            mutationBody({ mutationId: mid(2), changes: { color: 'red' } }),
          ),
          await mutate(
            mutationBody({ mutationId: mid(3), changes: { name: 'Revived' } }),
          ),
        ];

        // Then each is not found and no tombstone, journal entry or receipt changes
        for (const res of results) {
          expect(res.status).toBe(404);
          expect(await res.text()).toBe(NOT_FOUND);
        }
        expect(mutationState()).toEqual(before);
        expect(events).toEqual([]);
      });

      it('PUT mutation for an unknown list returns 404 and creates nothing', async () => {
        // Given no list with the id and a subscriber
        const events = watch(h1);

        // When a mutation is sent for it
        const res = await mutate(mutationBody(), {}, MISSING_ID);

        // Then it is not found and nothing is created
        expect(res.status).toBe(404);
        expect(await res.text()).toBe(NOT_FOUND);
        expect(mutationState()).toEqual({
          lists: [],
          items: [],
          counter: 0,
          journal: [],
          receipts: [],
        });
        expect(events).toEqual([]);
      });

      it('PUT mutation replayed after the list was deleted returns 404', async () => {
        // Given an accepted mutation and then a delete
        seedList({});
        expect((await mutate(mutationBody())).status).toBe(200);
        expect((await del(LIST_ID, NEWER, { cookie: cookieA })).status).toBe(
          204,
        );

        // When the mutation is retried
        const res = await mutate(mutationBody());

        // Then the delete wins and the receipt does not answer
        expect(res.status).toBe(404);
        expect(await res.text()).toBe(NOT_FOUND);
      });

      it.each([
        ['favourite', { favorite: true }],
        ['colour', { color: 'teal' }],
      ] as Array<[string, Patch]>)(
        'DELETE after a %s change with a changedAt before that change soft-deletes the list and keeps the value',
        async (_label, changes) => {
          // Given a list and a subscriber
          seedList({});
          const events = watch(h1);
          const v = counter();

          // When the value changes at server time and a delete follows with an earlier changedAt
          const changed = await mutate(mutationBody({ changes }));
          const res = await del(LIST_ID, NEWER, { cookie: cookieA });

          // Then updatedAt was untouched, so the delete is not stale and the tombstone keeps the value
          expect(changed.status).toBe(200);
          expect(res.status).toBe(204);
          expect(row(LIST_ID)).toMatchObject({
            deletedAt: Date.parse(NEWER),
            updatedAt: Date.parse(NEWER),
            listRevision: 2,
            ...changes,
          });
          expect(events).toEqual([v + 1, v + 2]);
        },
      );

      it('DELETE with a changedAt before a rename mutation returns 200 applied false and keeps the list', async () => {
        // Given a list renamed at server time
        seedList({});
        expect(
          (await mutate(mutationBody({ changes: { name: 'Weekly shop' } })))
            .status,
        ).toBe(200);
        const renamed = projection(row(LIST_ID)!);
        const before = mutationState();

        // When a delete with an earlier changedAt arrives
        const res = await del(LIST_ID, NEWER, { cookie: cookieA });

        // Then the rename moved updatedAt, so the delete is stale
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ list: renamed, applied: false });
        expect(mutationState()).toEqual(before);
      });
    });

    describe('session and household isolation', () => {
      it.each([
        ['a missing cookie', undefined],
        ['a garbage session cookie', 'better-auth.session_token=garbage'],
      ])(
        'PUT mutation with %s returns 401 and looks up nothing',
        async (_label, cookie) => {
          // Given a list and a subscriber
          seedList({});
          const events = watch(h1);
          const before = mutationState();

          // When a valid mutation, and an invalid one, are sent without a session
          const valid = await mutate(mutationBody(), { cookie });
          const invalid = await mutate(mutationBody({ changes: {} }), {
            cookie,
          });

          // Then both are 401 with the exact body and nothing changes
          for (const res of [valid, invalid]) {
            expect(res.status).toBe(401);
            expect(await res.text()).toBe(UNAUTHENTICATED);
          }
          expect(mutationState()).toEqual(before);
          expect(events).toEqual([]);
        },
      );

      it('PUT mutation as a user without a household returns 403', async () => {
        // Given a list and a session whose membership was removed
        seedList({});
        ctx.h.db
          .delete(householdMember)
          .where(eq(householdMember.userId, userA))
          .run();
        const before = mutationState();

        // When the user submits a mutation
        const res = await mutate(mutationBody());

        // Then it is forbidden and nothing changes
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect(mutationState()).toEqual(before);
      });

      it.each([
        ['a live list of household two', null, {}],
        ['a soft-deleted list of household two', STORED, {}],
        [
          'a base revision ahead of the foreign list',
          null,
          { baseListRevision: 99 },
        ],
      ] as Array<[string, number | null, Record<string, unknown>]>)(
        'PUT mutation for %s returns 403 and discloses and changes nothing',
        async (_label, deletedAt, override) => {
          // Given a list of household two and subscribers on both households
          seedList({ householdId: h2, deletedAt });
          const events1 = watch(h1);
          const events2 = watch(h2);
          const before = mutationState();

          // When household one mutates it
          const res = await mutate(mutationBody(override));

          // Then it is forbidden, no receipt is stored and nothing is published
          expect(res.status).toBe(403);
          expect(await res.text()).toBe(FORBIDDEN);
          expect(mutationState()).toEqual(before);
          expect(events1).toEqual([]);
          expect(events2).toEqual([]);
        },
      );

      it('PUT mutation for a foreign list with a mutation id household two used returns 403, not a replay', async () => {
        // Given household two accepted a mutation on its list
        seedList({ householdId: h2 });
        expect((await mutate(mutationBody(), { cookie: cookieB })).status).toBe(
          200,
        );
        const before = mutationState();

        // When household one sends the same mutation id for that list
        const res = await mutate(mutationBody());

        // Then it is forbidden and the recorded outcome is not disclosed
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect(mutationState()).toEqual(before);
      });

      it('PUT mutation ignores a household id in the query and uses the session household', async () => {
        // Given a list of each household
        seedList({});
        seedList({ id: OTHER_ID, name: 'Theirs', householdId: h2 });

        // When household one names household two in the query for its own list and for theirs
        const own = await call(
          'PUT',
          `/api/lists/${LIST_ID}?householdId=${h2}`,
          { cookie: cookieA, body: mutationBody() },
        );
        const foreign = await call(
          'PUT',
          `/api/lists/${OTHER_ID}?householdId=${h1}`,
          { cookie: cookieA, body: mutationBody({ mutationId: mid(2) }) },
        );

        // Then its own list is changed and household two's list is forbidden
        expect(own.status).toBe(200);
        expect(foreign.status).toBe(403);
        expect(row(LIST_ID)?.favorite).toBe(true);
        expect(row(OTHER_ID)?.favorite).toBe(false);
      });
    });

    describe('atomicity', () => {
      it('PUT mutation rolls back the version, journal entry and receipt when the list update fails', async () => {
        // Given a list, a failing list-update trigger and a subscriber
        seedList({});
        ctx.h.sqlite.exec(
          `CREATE TRIGGER fail_list_update BEFORE UPDATE ON shopping_list
           BEGIN SELECT RAISE(ABORT, 'secret-trigger-detail'); END;`,
        );
        const events = watch(h1);
        const before = mutationState();

        // When a mutation is sent
        const res = await mutate(mutationBody());

        // Then a generic 500 is returned and everything is rolled back
        expect(res.status).toBe(500);
        const text = await res.text();
        expect(text).toBe(INTERNAL);
        expect(text).not.toContain('secret-trigger-detail');
        expect(mutationState()).toEqual(before);
        expect(events).toEqual([]);
      });
    });
  });

  describe('unknown API routes', () => {
    it('GET /api/lists with a session returns 404 with the shared not_found body', async () => {
      // Given an authenticated caller
      // When an unregistered list route is requested
      const res = await call('GET', '/api/lists', { cookie: cookieA });

      // Then the shared not-found error is returned
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
    });
  });
});
