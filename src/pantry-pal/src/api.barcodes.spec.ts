import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createHousehold, createUser } from './admin-commands.js';
import { ORIGIN, useHarness } from './api.harness.js';
import { barcodePairing, householdMember, syncState } from './db/schema.js';
import { HouseholdEventHub } from './realtime/household-event-hub.js';

const PASSWORD = 'correct horse';
const NOW = Date.parse('2026-12-03T21:10:00.000Z');

const UNAUTHENTICATED =
  '{"error":{"code":"unauthenticated","message":"Authentication required."}}';
const FORBIDDEN = '{"error":{"code":"forbidden","message":"Forbidden."}}';
const NOT_FOUND = '{"error":{"code":"not_found","message":"Not found."}}';

const EAN13 = '4006381333931';
const UPC_A = '036000291452';
const UPC_A_AS_EAN13 = '0036000291452';
const EAN8 = '96385074';
const UPC_E = '01234565';

let ipCounter = 0;
const nextIp = () => `198.51.100.${(ipCounter += 1) % 250}`;

class RecordingHub extends HouseholdEventHub {
  readonly published: Array<{ householdId: string; version: number }> = [];

  override publish(householdId: string, version: number): void {
    this.published.push({ householdId, version });
    super.publish(householdId, version);
  }
}

interface Pairing {
  barcode: string;
  name: string;
  version: number;
  updatedAt: string;
  deletedAt: string | null;
}

interface SyncBody {
  version: number;
  full: boolean;
  barcodes: Pairing[];
}

interface ErrorBody {
  error: {
    code: string;
    details?: Array<{ path: string; message: string }>;
  };
}

type Who = 'owner' | 'member' | 'other' | 'nobody';

describe('Barcode pairings API (/api/barcodes/:barcode)', () => {
  const hub = new RecordingHub();
  const ctx = useHarness({ eventHub: hub, now: () => NOW });
  const cookies = new Map<Who, Promise<string>>();
  let hA: string;
  let hB: string;

  beforeEach(() => {
    cookies.clear();
    hub.published.length = 0;
    hA = createHousehold(ctx.h.db, { name: 'Household A' });
    hB = createHousehold(ctx.h.db, { name: 'Household B' });
  });

  // Cache the in-flight promise, not the finished cookie, so concurrent calls
  // for the same persona share one user creation.
  function cookieFor(who: Who): Promise<string> {
    let cached = cookies.get(who);
    if (!cached) {
      cached = signIn(who);
      cookies.set(who, cached);
    }
    return cached;
  }

  async function signIn(who: Who): Promise<string> {
    const email = `${who}@test.com`;
    const userId = await createUser(
      ctx.h.db,
      { email, name: who, household: who === 'other' ? hB : hA },
      () => Promise.resolve(PASSWORD),
    );
    if (who === 'nobody') {
      ctx.h.db
        .delete(householdMember)
        .where(eq(householdMember.userId, userId))
        .run();
    }
    if (who === 'owner') {
      ctx.h.db
        .update(householdMember)
        .set({ role: 'owner' })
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
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    return cookie;
  }

  const ownHousehold = (who: Who): string | null =>
    who === 'other' ? hB : who === 'nobody' ? null : hA;

  interface CallOptions {
    who?: Who | null;
    /** Header value; `undefined` means the caller's own household, `null` omits the header. */
    household?: string | null;
    body?: string;
    contentType?: string | null;
    query?: string;
  }

  async function call(method: string, segment: string, o: CallOptions = {}) {
    const who = o.who === undefined ? 'owner' : o.who;
    const headers: Record<string, string> = { Origin: ORIGIN };
    if (who) headers.Cookie = await cookieFor(who);
    const household =
      o.household === undefined
        ? who
          ? ownHousehold(who)
          : null
        : o.household;
    if (household) headers['X-Pantry-Household'] = household;
    const contentType =
      o.contentType === undefined ? 'application/json' : o.contentType;
    if (o.body !== undefined && contentType) {
      headers['Content-Type'] = contentType;
    }
    return ctx.get(`/api/barcodes/${segment}${o.query ?? ''}`, {
      method,
      headers,
      body: o.body,
    });
  }

  const get = (segment: string, o?: CallOptions) => call('GET', segment, o);
  const del = (segment: string, o?: CallOptions) => call('DELETE', segment, o);
  const put = (segment: string, name: string, o: CallOptions = {}) =>
    call('PUT', segment, { ...o, body: o.body ?? JSON.stringify({ name }) });

  async function save(
    segment: string,
    name: string,
    who: Who = 'owner',
  ): Promise<{ pairing: Pairing; version: number }> {
    const res = await put(segment, name, { who });
    expect(res.status).toBeLessThan(300);
    return (await res.json()) as { pairing: Pairing; version: number };
  }

  async function sync(since: number, who: Who = 'owner') {
    const res = await ctx.get(`/api/sync?since=${since}`, {
      headers: { Origin: ORIGIN, Cookie: await cookieFor(who) },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as SyncBody;
  }

  const rowsFor = (householdId: string, barcode: string) =>
    ctx.h.db
      .select()
      .from(barcodePairing)
      .where(eq(barcodePairing.householdId, householdId))
      .all()
      .filter((r) => r.barcode === barcode);

  async function expectBarcodeError(res: Response) {
    expect(res.status).toBe(400);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('validation_failed');
    return body;
  }

  describe('barcode path validation', () => {
    const invalid: Array<[string, string]> = [
      ['length 7', '1234567'],
      ['length 11', '03600029145'],
      ['length 14', '40063813339310'],
      ['non-digit', '4006381A33931'],
      ['non-ASCII digits', encodeURIComponent('٩٦٣٨٥٠٧٤')],
      ['surrounding space', '%2096385074'],
      ['bad EAN-13 check digit', '4006381333932'],
      ['bad UPC-A check digit', '036000291453'],
      ['bad EAN-8 check digit', '96385075'],
      ['8 digits failing EAN-8 and UPC-E', '01234567'],
    ];

    describe.each([
      ['GET', (s: string) => get(s)],
      ['PUT', (s: string) => put(s, 'Milk')],
      ['DELETE', (s: string) => del(s)],
    ] as const)('%s', (method, run) => {
      it.each(invalid)(
        `${method} /api/barcodes/:barcode with %s returns 400 with a barcode detail`,
        async (_label, segment) => {
          // Given
          const before = ctx.h.db.select().from(barcodePairing).all().length;

          // When
          const res = await run(segment);

          // Then
          const body = await expectBarcodeError(res);
          expect(body.error.details?.map((d) => d.path)).toContain('barcode');
          expect(ctx.h.db.select().from(barcodePairing).all()).toHaveLength(
            before,
          );
        },
      );
    });
  });

  describe('PUT /api/barcodes/:barcode', () => {
    it('with a new EAN-13 returns 201 with the pairing and household version', async () => {
      // Given
      const segment = EAN13;

      // When
      const res = await put(segment, 'Tomato Sauce');
      const body = (await res.json()) as { pairing: Pairing; version: number };

      // Then
      expect(res.status).toBe(201);
      expect(body.pairing).toEqual({
        barcode: EAN13,
        name: 'Tomato Sauce',
        version: body.version,
        updatedAt: new Date(NOW).toISOString(),
        deletedAt: null,
      });
      expect(body.version).toBeGreaterThan(0);
    });

    it('with a UPC-A and untrimmed name stores the EAN-13 form and normalised name', async () => {
      // Given
      const name = '  Tomato   sauce ';

      // When
      const res = await put(UPC_A, name);
      const body = (await res.json()) as { pairing: Pairing };

      // Then
      expect(res.status).toBe(201);
      expect(body.pairing.barcode).toBe(UPC_A_AS_EAN13);
      expect(body.pairing.name).toBe('Tomato Sauce');
    });

    it('with a UPC-A after an EAN-13 save of the same code replaces the single row', async () => {
      // Given
      await save(UPC_A_AS_EAN13, 'Tomato Sauce');

      // When
      const res = await put(UPC_A, 'Passata');

      // Then
      expect(res.status).toBe(200);
      expect(rowsFor(hA, UPC_A_AS_EAN13)).toHaveLength(1);
      expect(rowsFor(hA, UPC_A)).toHaveLength(0);
    });

    it('with an 8-digit EAN-8 and UPC-E code keeps the 8 digits', async () => {
      // Given
      const codes = [EAN8, UPC_E];

      // When
      const saved = await Promise.all(codes.map((c) => save(c, 'Milk')));

      // Then
      expect(saved.map((s) => s.pairing.barcode)).toEqual(codes);
    });

    it('with a different name replaces it and returns 200 with a higher version', async () => {
      // Given
      const first = await save(EAN8, 'Tomato Sauce');

      // When
      const res = await put(EAN8, 'Passata', { who: 'member' });
      const body = (await res.json()) as { pairing: Pairing; version: number };

      // Then
      expect(res.status).toBe(200);
      expect(body.pairing.name).toBe('Passata');
      expect(body.pairing.version).toBeGreaterThan(first.pairing.version);
      expect(body.version).toBe(body.pairing.version);
    });

    it('with a different name keeps exactly one row for the household and barcode', async () => {
      // Given
      await save(EAN8, 'Tomato Sauce');

      // When
      await save(EAN8, 'Passata', 'member');

      // Then
      expect(rowsFor(hA, EAN8)).toHaveLength(1);
    });

    it('with the same name returns 200 unchanged and the current household cursor', async () => {
      // Given
      const first = await save(EAN8, 'Passata');
      const later = await save(EAN13, 'Ketchup');

      // When
      const res = await put(EAN8, 'Passata');
      const body = (await res.json()) as { pairing: Pairing; version: number };

      // Then
      expect(res.status).toBe(200);
      expect(body.pairing.version).toBe(first.pairing.version);
      expect(body.version).toBe(later.version);
      expect(body.version).toBeGreaterThan(body.pairing.version);
    });

    it('with the same name after whitespace normalisation changes nothing', async () => {
      // Given
      const first = await save(EAN8, 'Tomato Sauce');

      // When
      const res = await put(EAN8, '  Tomato    sauce  ');
      const body = (await res.json()) as { pairing: Pairing };

      // Then
      expect(res.status).toBe(200);
      expect(body.pairing.version).toBe(first.pairing.version);
    });

    it('with a case-only rename replaces the name and increases the version', async () => {
      // Given
      const first = await save(EAN8, 'Passata');

      // When
      const res = await put(EAN8, 'PASSATA');
      const body = (await res.json()) as { pairing: Pairing };

      // Then
      expect(res.status).toBe(200);
      expect(body.pairing.name).toBe('PASSATA');
      expect(body.pairing.version).toBeGreaterThan(first.pairing.version);
    });

    it('after the pairing was removed returns 201 and the pairing is live again', async () => {
      // Given
      await save(EAN8, 'Passata');
      expect((await del(EAN8)).status).toBe(204);

      // When
      const res = await put(EAN8, 'Passata', { who: 'member' });
      const lookup = await get(EAN8, { who: 'owner' });

      // Then
      expect(res.status).toBe(201);
      expect(((await lookup.json()) as { pairing: Pairing }).pairing.name).toBe(
        'Passata',
      );
    });

    describe('body validation', () => {
      const bodies: Array<[string, string]> = [
        ['a missing name', '{}'],
        ['a non-string name', '{"name":42}'],
        ['an empty name', '{"name":""}'],
        ['a whitespace-only name', '{"name":"   "}'],
        [
          'a name over 200 characters',
          JSON.stringify({ name: 'x'.repeat(201) }),
        ],
        ['an extra key', '{"name":"Milk","extra":true}'],
        ['a body that is not JSON', 'not json'],
      ];

      it.each(bodies)(
        'PUT /api/barcodes/:barcode with %s returns 400 and creates nothing',
        async (_label, body) => {
          // Given
          const request = { body };

          // When
          const res = await put(EAN8, '', request);

          // Then
          await expectBarcodeError(res);
          expect(rowsFor(hA, EAN8)).toHaveLength(0);
        },
      );

      it('PUT /api/barcodes/:barcode with a 200-character name returns 201', async () => {
        // Given
        const name = 'x'.repeat(200);

        // When
        const res = await put(EAN8, name);

        // Then
        expect(res.status).toBe(201);
      });

      it('PUT /api/barcodes/:barcode with a non-JSON content type returns 400 and creates nothing', async () => {
        // Given
        const options = { contentType: 'text/plain' };

        // When
        const res = await put(EAN8, 'Milk', options);

        // Then
        await expectBarcodeError(res);
        expect(rowsFor(hA, EAN8)).toHaveLength(0);
      });

      it('PUT /api/barcodes/:barcode with an invalid body leaves an existing pairing unchanged', async () => {
        // Given
        await save(EAN8, 'Passata');

        // When
        const res = await put(EAN8, '', { body: '{"name":42}' });

        // Then
        expect(res.status).toBe(400);
        expect(rowsFor(hA, EAN8)[0].name).toBe('Passata');
      });
    });
  });

  describe('query parameters', () => {
    it.each(['GET', 'PUT', 'DELETE'])(
      '%s /api/barcodes/:barcode with a query parameter returns 400',
      async (method) => {
        // Given
        const options = { query: '?x=1', body: '{"name":"Milk"}' };

        // When
        const res = await call(
          method,
          EAN8,
          method === 'PUT' ? options : { query: options.query },
        );

        // Then
        await expectBarcodeError(res);
        expect(rowsFor(hA, EAN8)).toHaveLength(0);
      },
    );
  });

  describe('GET /api/barcodes/:barcode', () => {
    it('with a paired barcode returns 200 for any member and any equivalent form', async () => {
      // Given
      await save(UPC_A, 'Tomato Sauce', 'owner');

      // When
      const asUpc = await get(UPC_A, { who: 'member' });
      const asEan = await get(UPC_A_AS_EAN13, { who: 'member' });

      // Then
      expect(asUpc.status).toBe(200);
      expect(asEan.status).toBe(200);
      const body = (await asEan.json()) as { pairing: Pairing };
      expect(body.pairing.name).toBe('Tomato Sauce');
      expect(body.pairing.barcode).toBe(UPC_A_AS_EAN13);
      expect(body.pairing.deletedAt).toBeNull();
    });

    it('with an unpaired barcode returns 404 not_found', async () => {
      // Given
      const segment = EAN8;

      // When
      const res = await get(segment, { who: 'member' });

      // Then
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
    });
  });

  describe('DELETE /api/barcodes/:barcode', () => {
    it('with a paired barcode returns 204 with no body and a later GET returns 404', async () => {
      // Given
      await save(EAN8, 'Passata');

      // When
      const res = await del(EAN8, { who: 'member' });
      const lookup = await get(EAN8);

      // Then
      expect(res.status).toBe(204);
      expect(await res.text()).toBe('');
      expect(lookup.status).toBe(404);
    });

    it('with an unpaired barcode returns 404 and uses no version', async () => {
      // Given
      const before = await sync(0);

      // When
      const res = await del(UPC_E);
      const after = await sync(0);

      // Then
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
      expect(after.version).toBe(before.version);
    });

    it('with an already removed pairing returns 404 and uses no version', async () => {
      // Given
      await save(EAN8, 'Passata');
      await del(EAN8);
      const before = await sync(0);

      // When
      const res = await del(EAN8);
      const after = await sync(0);

      // Then
      expect(res.status).toBe(404);
      expect(after.version).toBe(before.version);
    });
  });

  describe('household isolation', () => {
    it('GET from another household returns a 404 identical to an unpaired barcode', async () => {
      // Given
      await save(EAN8, 'Tomato Sauce');

      // When
      const crossHousehold = await get(EAN8, { who: 'other' });
      const neverPaired = await get(UPC_E, { who: 'other' });

      // Then
      expect(crossHousehold.status).toBe(404);
      expect(await crossHousehold.text()).toBe(await neverPaired.text());
    });

    it('DELETE from another household returns 404 and leaves the pairing intact', async () => {
      // Given
      await save(EAN8, 'Tomato Sauce');

      // When
      const res = await del(EAN8, { who: 'other' });
      const lookup = await get(EAN8, { who: 'member' });

      // Then
      expect(res.status).toBe(404);
      expect(((await lookup.json()) as { pairing: Pairing }).pairing.name).toBe(
        'Tomato Sauce',
      );
    });

    it('PUT from another household creates its own pairing and leaves the first one intact', async () => {
      // Given
      await save(EAN8, 'Tomato Sauce');

      // When
      const res = await put(EAN8, 'Ketchup', { who: 'other' });
      const own = await get(EAN8, { who: 'other' });
      const first = await get(EAN8, { who: 'member' });

      // Then
      expect(res.status).toBe(201);
      expect(((await own.json()) as { pairing: Pairing }).pairing.name).toBe(
        'Ketchup',
      );
      expect(((await first.json()) as { pairing: Pairing }).pairing.name).toBe(
        'Tomato Sauce',
      );
    });

    it.each(['GET', 'PUT', 'DELETE'])(
      '%s with another household id in the header returns 403 and changes nothing',
      async (method) => {
        // Given
        await save(EAN8, 'Tomato Sauce');
        const options = { who: 'other' as const, household: hA };

        // When
        const res = await call(
          method,
          EAN8,
          method === 'PUT'
            ? { ...options, body: '{"name":"Ketchup"}' }
            : options,
        );

        // Then
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect(rowsFor(hA, EAN8)[0]).toMatchObject({
          name: 'Tomato Sauce',
          deletedAt: null,
        });
        expect(rowsFor(hB, EAN8)).toHaveLength(0);
      },
    );
  });

  describe('authorization', () => {
    it.each(['GET', 'PUT', 'DELETE'])(
      '%s without a session returns 401',
      async (method) => {
        // Given
        const options = {
          who: null,
          household: hA,
          ...(method === 'PUT' && { body: '{"name":"Milk"}' }),
        };

        // When
        const res = await call(method, EAN8, options);

        // Then
        expect(res.status).toBe(401);
        expect(await res.text()).toBe(UNAUTHENTICATED);
      },
    );

    it('GET without a session returns 401 even for an invalid barcode', async () => {
      // Given
      const options = { who: null, household: hA };

      // When
      const res = await get('not-a-code', options);

      // Then
      expect(res.status).toBe(401);
    });

    it.each(['GET', 'PUT', 'DELETE'])(
      '%s with a session but no household membership returns 403',
      async (method) => {
        // Given
        const options = {
          who: 'nobody' as const,
          household: hA,
          ...(method === 'PUT' && { body: '{"name":"Milk"}' }),
        };

        // When
        const res = await call(method, EAN8, options);

        // Then
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
      },
    );

    it('PUT by a non-member with an invalid barcode returns 403 before 400', async () => {
      // Given
      const options = { who: 'nobody' as const, body: '{"name":"Milk"}' };

      // When
      const res = await call('PUT', 'not-a-code', options);

      // Then
      expect(res.status).toBe(403);
    });

    it.each(['GET', 'PUT', 'DELETE'])(
      '%s with a missing household header returns 403',
      async (method) => {
        // Given
        await save(EAN8, 'Passata');
        const options = {
          household: null,
          ...(method === 'PUT' && { body: '{"name":"Milk"}' }),
        };

        // When
        const res = await call(method, EAN8, options);

        // Then
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect(rowsFor(hA, EAN8)[0].name).toBe('Passata');
      },
    );

    it('GET with a mismatched household header and an invalid barcode returns 403 before 400', async () => {
      // Given
      const options = { household: hB };

      // When
      const res = await get('not-a-code', options);

      // Then
      expect(res.status).toBe(403);
    });

    it.each(['owner', 'member'] as const)(
      'the %s role is allowed to save, look up and remove',
      async (who) => {
        // Given
        const barcode = who === 'owner' ? EAN8 : EAN13;

        // When
        const saved = await put(barcode, 'Milk', { who });
        const found = await get(barcode, { who });
        const removed = await del(barcode, { who });

        // Then
        expect([saved.status, found.status, removed.status]).toEqual([
          201, 200, 204,
        ]);
      },
    );
  });

  describe('GET /api/sync with pairings', () => {
    it('with since before a save returns the pairing and a cursor of at least its version', async () => {
      // Given
      const saved = await save(UPC_A, 'Tomato Sauce');

      // When
      const body = await sync(0, 'member');

      // Then
      expect(body.full).toBe(false);
      expect(body.barcodes).toEqual([saved.pairing]);
      expect(body.version).toBeGreaterThanOrEqual(saved.pairing.version);
    });

    it('with since after a rename returns the renamed pairing', async () => {
      // Given
      const first = await save(EAN8, 'Tomato Sauce');
      await save(EAN8, 'Passata', 'member');

      // When
      const body = await sync(first.pairing.version, 'owner');

      // Then
      expect(body.barcodes.map((b) => b.name)).toEqual(['Passata']);
    });

    it('with since at the current cursor returns no pairings', async () => {
      // Given
      const saved = await save(EAN8, 'Passata');

      // When
      const body = await sync(saved.version);

      // Then
      expect(body.barcodes).toEqual([]);
    });

    it('after a removal returns a tombstone with a non-null deletedAt', async () => {
      // Given
      const saved = await save(EAN8, 'Passata');
      await del(EAN8);

      // When
      const body = await sync(saved.pairing.version);

      // Then
      expect(body.barcodes).toHaveLength(1);
      expect(body.barcodes[0].barcode).toBe(EAN8);
      expect(body.barcodes[0].deletedAt).toBe(new Date(NOW).toISOString());
      expect(body.barcodes[0].version).toBeGreaterThan(saved.pairing.version);
    });

    it('with a cursor that includes the removal version returns that version as the sync cursor', async () => {
      // Given
      await save(EAN8, 'Passata');
      await del(EAN8);

      // When
      const body = await sync(0);

      // Then
      expect(body.version).toBe(body.barcodes[0].version);
    });

    it('as a full snapshot contains only live pairings', async () => {
      // Given
      await save(EAN8, 'Passata');
      await save(EAN13, 'Ketchup');
      await del(EAN8);
      ctx.h.db
        .insert(syncState)
        .values({ householdId: hA, purgedThroughVersion: 1_000_000 })
        .run();

      // When
      const body = await sync(0);

      // Then
      expect(body.full).toBe(true);
      expect(body.barcodes.map((b) => b.barcode)).toEqual([EAN13]);
    });

    it('never contains another household pairing, in a delta or a full snapshot', async () => {
      // Given
      await save(EAN8, 'Tomato Sauce');
      ctx.h.db
        .insert(syncState)
        .values({ householdId: hB, purgedThroughVersion: 1_000_000 })
        .run();

      // When
      const full = await sync(0, 'other');
      ctx.h.db.delete(syncState).where(eq(syncState.householdId, hB)).run();
      const delta = await sync(0, 'other');

      // Then
      expect(full.full).toBe(true);
      expect(full.barcodes).toEqual([]);
      expect(delta.barcodes).toEqual([]);
    });
  });

  describe('realtime version events', () => {
    it('publishes the new version to the household on create, rename and remove', async () => {
      // Given
      const created = await save(EAN8, 'Tomato Sauce');

      // When
      const renamed = await save(EAN8, 'Passata');
      await del(EAN8);

      // Then
      const published = hub.published.map((p) => p.version);
      expect(published).toHaveLength(3);
      expect(published[0]).toBe(created.pairing.version);
      expect(published[1]).toBe(renamed.pairing.version);
      expect(published[2]).toBeGreaterThan(published[1]);
      expect(new Set(hub.published.map((p) => p.householdId))).toEqual(
        new Set([hA]),
      );
    });

    it('does not publish on an unchanged save', async () => {
      // Given
      await save(EAN8, 'Passata');
      hub.published.length = 0;

      // When
      const res = await put(EAN8, 'Passata');

      // Then
      expect(res.status).toBe(200);
      expect(hub.published).toEqual([]);
    });

    it('does not publish on a 404 delete or a rejected request', async () => {
      // Given
      const requests = [del(UPC_E), put(EAN8, '', { body: '{}' })];

      // When
      await Promise.all(requests);

      // Then
      expect(hub.published).toEqual([]);
    });

    it('delivers a pairing change to subscribers of its own household only', async () => {
      // Given
      const seenByA: number[] = [];
      const seenByB: number[] = [];
      const offA = hub.subscribe(hA, (v) => seenByA.push(v));
      const offB = hub.subscribe(hB, (v) => seenByB.push(v));

      // When
      const saved = await save(EAN8, 'Tomato Sauce');
      offA();
      offB();

      // Then
      expect(seenByA).toEqual([saved.pairing.version]);
      expect(seenByB).toEqual([]);
    });
  });
});
