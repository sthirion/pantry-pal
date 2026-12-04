import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import { createHousehold, createUser } from './admin-commands.js';
import { ORIGIN, useHarness } from './api.harness.js';
import {
  changeCounter,
  householdMember,
  itemTransferReceipt,
  listItem,
  shoppingList,
} from './db/schema.js';
import {
  MaintenanceService,
  TOMBSTONE_RETENTION_MS,
} from './services/maintenance-service.js';
import { HouseholdEventHub } from './realtime/household-event-hub.js';

const PASSWORD = 'correct horse';
const FORBIDDEN = '{"error":{"code":"forbidden","message":"Forbidden."}}';
const UNAUTHENTICATED =
  '{"error":{"code":"unauthenticated","message":"Authentication required."}}';
const TRANSFER_CONFLICT =
  '{"error":{"code":"transfer_conflict","message":"The source or destination changed since the transfer was shown."}}';
const INTERNAL =
  '{"error":{"code":"internal_error","message":"An unexpected error occurred."}}';

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const STORED = NOW - 3_600_000;
const id = (prefix: string, n: number) =>
  `${prefix}-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const LIST_SOURCE = id('0192f0c2', 1);
const LIST_DEST = id('0192f0c2', 2);
const LIST_THEIRS = id('0192f0c2', 3);
const MILK = id('0192f0c3', 1);
const DEST_MILK = id('0192f0c3', 2);
const THEIR_ITEM = id('0192f0c3', 3);
const NEW_ID = id('0192f0c3', 0x20);
const TRANSFER = id('0192f0c4', 1);

type Who = 'a1' | 'a2' | 'b1';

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

const body = (o: Record<string, unknown> = {}) => ({
  transferId: TRANSFER,
  action: 'copy',
  destinationListId: LIST_DEST,
  destinationItemId: NEW_ID,
  sourceItemRevision: 1,
  destinationMatch: null,
  ...o,
});

describe('Item transfer API', () => {
  const ctx = useHarness({ eventHub: hub, now: () => NOW });

  let h1: string;
  let h2: string;
  const cookies = new Map<Who, string>();

  afterEach(() => {
    unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
  });

  async function cookieFor(who: Who): Promise<string> {
    const cached = cookies.get(who);
    if (cached) return cached;
    const email = `${who}@test.com`;
    await createUser(
      ctx.h.db,
      {
        email,
        name: who,
        household: who === 'b1' ? h2 : h1,
      },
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
    cookies.set(who, cookie);
    return cookie;
  }

  async function transfer(
    payload: unknown,
    o: { as?: Who; cookie?: string | null; list?: string; item?: string } = {},
  ) {
    const headers: Record<string, string> = {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
    };
    const cookie =
      o.cookie === undefined ? await cookieFor(o.as ?? 'a1') : o.cookie;
    if (cookie) headers.Cookie = cookie;
    return ctx.get(
      `/api/lists/${o.list ?? LIST_SOURCE}/items/${o.item ?? MILK}/transfer`,
      { method: 'POST', headers, body: JSON.stringify(payload) },
    );
  }

  const counter = () =>
    ctx.h.db.select().from(changeCounter).where(eq(changeCounter.id, 1)).get()!
      .value;

  const row = (itemId: string) =>
    ctx.h.db.select().from(listItem).where(eq(listItem.id, itemId)).get();

  const snapshot = () => ({
    items: ctx.h.db
      .select()
      .from(listItem)
      .all()
      .sort((a, b) => a.id.localeCompare(b.id)),
    receipts: ctx.h.db.select().from(itemTransferReceipt).all(),
    counter: counter(),
  });

  function seedList(listId: string, householdId: string) {
    const version = counter() + 1;
    ctx.h.db
      .insert(shoppingList)
      .values({
        id: listId,
        householdId,
        name: listId,
        nameKey: nameKey(listId),
        version,
        createdAt: STORED,
        updatedAt: STORED,
      })
      .run();
    ctx.h.db
      .update(changeCounter)
      .set({ value: version })
      .where(eq(changeCounter.id, 1))
      .run();
  }

  function seedItem(o: {
    id: string;
    listId: string;
    householdId: string;
    name: string;
    crossedOffAt?: number | null;
    favorite?: boolean;
    position?: string;
  }) {
    const version = counter() + 1;
    ctx.h.db
      .insert(listItem)
      .values({
        id: o.id,
        householdId: o.householdId,
        listId: o.listId,
        name: o.name,
        nameKey: nameKey(o.name),
        crossedOffAt: o.crossedOffAt ?? null,
        favorite: o.favorite ?? false,
        position: o.position ?? 'V',
        version,
        createdAt: STORED,
        updatedAt: STORED,
      })
      .run();
    ctx.h.db
      .update(changeCounter)
      .set({ value: version })
      .where(eq(changeCounter.id, 1))
      .run();
  }

  beforeEach(() => {
    cookies.clear();
    h1 = createHousehold(ctx.h.db, { name: 'Household One' });
    h2 = createHousehold(ctx.h.db, { name: 'Household Two' });
    seedList(LIST_SOURCE, h1);
    seedList(LIST_DEST, h1);
    seedList(LIST_THEIRS, h2);
    seedItem({ id: MILK, listId: LIST_SOURCE, householdId: h1, name: 'Milk' });
    seedItem({
      id: THEIR_ITEM,
      listId: LIST_THEIRS,
      householdId: h2,
      name: 'Rice',
    });
  });

  it('Copy_AuthorizedMember_CreatesTheDestinationItemAndPublishesOneVersion', async () => {
    const events = watch(h1);

    const res = await transfer(body());

    expect([
      res.status,
      row(NEW_ID)?.listId,
      row(MILK)?.deletedAt,
      events,
    ]).toEqual([200, LIST_DEST, null, [counter()]]);
  });

  it('Move_AuthorizedMember_RemovesTheSourceInTheSameCommit', async () => {
    const res = await transfer(body({ action: 'move' }));

    expect([res.status, row(NEW_ID)?.version, row(MILK)?.version]).toEqual([
      200,
      counter(),
      counter(),
    ]);
  });

  it('Copy_FavouriteSource_CreatesANonFavouriteDestinationItem', async () => {
    ctx.h.db
      .update(listItem)
      .set({ favorite: true, favoriteIntentAt: STORED })
      .where(eq(listItem.id, MILK))
      .run();

    const res = await transfer(body());

    expect([res.status, row(NEW_ID)?.favorite, row(MILK)?.favorite]).toEqual([
      200,
      false,
      true,
    ]);
  });

  it('Move_SecondMemberOfTheHousehold_IsAllowed', async () => {
    const res = await transfer(body({ action: 'move' }), { as: 'a2' });

    expect(res.status).toBe(200);
  });

  it('Move_AMatchedCrossedOffDestination_IsActivatedAndTheSourceRemoved', async () => {
    seedItem({
      id: DEST_MILK,
      listId: LIST_DEST,
      householdId: h1,
      name: 'milk',
      crossedOffAt: STORED,
      favorite: true,
    });

    const res = await transfer(
      body({
        action: 'move',
        destinationMatch: { itemId: DEST_MILK, itemRevision: 1 },
      }),
    );

    expect([
      res.status,
      row(DEST_MILK)?.crossedOffAt,
      row(DEST_MILK)?.favorite,
      row(MILK)?.deletedAt,
      row(NEW_ID),
    ]).toEqual([200, null, true, NOW, undefined]);
  });

  it('Copy_RetriedAfterARestart_ReplaysTheSameOutcomeWithoutADuplicate', async () => {
    const first = await transfer(body());
    expect(first.status).toBe(200);
    const after = snapshot();
    await ctx.restart();
    const events = watch(h1);

    const retry = await transfer(body());

    expect([
      retry.status,
      ((await retry.json()) as { replayed: boolean }).replayed,
      snapshot(),
      events,
    ]).toEqual([200, true, after, []]);
  });

  it('Copy_RetriedAfterDestinationPurge_ReplaysTheAcceptedSnapshot', async () => {
    const first = await transfer(body());
    expect(first.status).toBe(200);
    ctx.h.db
      .update(listItem)
      .set({ deletedAt: NOW - TOMBSTONE_RETENTION_MS - 1 })
      .where(eq(listItem.id, NEW_ID))
      .run();
    const maintenance = new MaintenanceService(ctx.h.db, () => NOW);

    expect(maintenance.purgeTombstones()).toEqual({
      lists: 0,
      items: 1,
      barcodes: 0,
    });

    const retry = await transfer(body());

    expect([retry.status, row(NEW_ID)]).toEqual([200, undefined]);
    expect(await retry.json()).toMatchObject({
      transferId: TRANSFER,
      replayed: true,
      destination: { id: NEW_ID, name: 'Milk' },
    });
  });

  it('Move_SourceChangedSincePreview_Returns409AndChangesNothing', async () => {
    const before = snapshot();
    const events = watch(h1);

    const res = await transfer(body({ action: 'move', sourceItemRevision: 4 }));

    expect([res.status, await res.text(), snapshot(), events]).toEqual([
      409,
      TRANSFER_CONFLICT,
      before,
      [],
    ]);
  });

  it('Move_MatchStateDiffersFromPreview_Returns409AndKeepsTheSource', async () => {
    seedItem({
      id: DEST_MILK,
      listId: LIST_DEST,
      householdId: h1,
      name: 'Milk',
      crossedOffAt: STORED,
    });
    const before = snapshot();

    const res = await transfer(body({ action: 'move' }));

    expect([res.status, snapshot()]).toEqual([409, before]);
  });

  it('Move_DestinationWriteFailsMidTransaction_CommitsNeitherSide', async () => {
    const before = snapshot();
    ctx.h.sqlite.exec(
      `CREATE TRIGGER fail_removal BEFORE UPDATE OF deleted_at ON list_item
       WHEN NEW.id = '${MILK}' AND NEW.deleted_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'removal failed'); END`,
    );
    const events = watch(h1);

    const res = await transfer(body({ action: 'move' }));

    expect([res.status, await res.text(), snapshot(), events]).toEqual([
      500,
      INTERNAL,
      before,
      [],
    ]);
  });

  it('Copy_MissingSourceItem_Returns404AndChangesNothing', async () => {
    const before = snapshot();

    const res = await transfer(body(), { item: id('0192f0c3', 0x99) });

    expect([res.status, snapshot()]).toEqual([404, before]);
  });

  it.each([
    ['no cookie', null],
    ['a garbage session cookie', 'better-auth.session_token=garbage'],
  ])('Copy_With%s_Returns401AndChangesNothing', async (_label, cookie) => {
    const before = snapshot();

    const res = await transfer(body(), { cookie });

    expect([res.status, await res.text(), snapshot()]).toEqual([
      401,
      UNAUTHENTICATED,
      before,
    ]);
  });

  it('Copy_DestinationListOfAnotherHousehold_Returns403AndChangesNeitherHousehold', async () => {
    const before = snapshot();
    const theirEvents = watch(h2);

    const res = await transfer(body({ destinationListId: LIST_THEIRS }));

    expect([res.status, await res.text(), snapshot(), theirEvents]).toEqual([
      403,
      FORBIDDEN,
      before,
      [],
    ]);
  });

  it('Move_MemberOfAnotherHouseholdTargetingOurItem_Returns403AndChangesNothing', async () => {
    const before = snapshot();

    const res = await transfer(body({ action: 'move' }), { as: 'b1' });

    expect([res.status, await res.text(), snapshot()]).toEqual([
      403,
      FORBIDDEN,
      before,
    ]);
  });

  it('Copy_SameListAsDestination_Returns400AndChangesNothing', async () => {
    const before = snapshot();

    const res = await transfer(body({ destinationListId: LIST_SOURCE }));

    expect([res.status, snapshot()]).toEqual([400, before]);
  });

  it('Copy_MemberRowRemoved_Returns403', async () => {
    const cookie = await cookieFor('a2');
    ctx.h.db
      .delete(householdMember)
      .where(eq(householdMember.householdId, h1))
      .run();

    const res = await transfer(body(), { cookie });

    expect(res.status).toBe(403);
  });
});
