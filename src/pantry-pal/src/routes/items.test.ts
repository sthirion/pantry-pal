import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Auth } from '../auth.js';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import {
  household,
  householdMember,
  itemTransferReceipt,
  listItem,
  shoppingList,
  user,
} from '../db/schema.js';
import { handleError, notFoundResponse } from '../errors.js';
import { originCheck } from '../origin-check.js';
import { HouseholdEventHub } from '../realtime/household-event-hub.js';
import { ItemService } from '../services/item-service.js';
import type { ItemChangeBatch } from '../services/notification-events.js';
import { registerItemRoutes } from './items.js';

const ORIGIN = 'https://pantry.thirion.org';
const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const id = (n: number) =>
  `0192f0c2-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const SOURCE_LIST = id(0xa1);
const DEST_LIST = id(0xa2);
const OTHER_LIST = id(0xb1);
const MILK = id(0x01);
const DEST_MILK = id(0x02);
const NEW_ID = id(0x03);
const MISSING = id(0xff);
const TRANSFER = id(0x10);

// The fake session is chosen by the x-user header; no header means no session.
const fakeAuth = {
  api: {
    getSession: ({ headers }: { headers: Headers }) => {
      const userId = headers.get('x-user');
      return Promise.resolve({
        response: userId
          ? {
              user: {
                id: userId,
                name: userId,
                email: `${userId}@example.com`,
              },
            }
          : null,
        headers: new Headers(),
      });
    },
  },
} as unknown as Auth;

let db: AppDatabase;
let app: Hono;
let service: ItemService;
let published: Array<{ householdId: string; version: number }>;
let batches: ItemChangeBatch[];

const member = { 'x-user': 'u1', Origin: ORIGIN };
const json = { ...member, 'Content-Type': 'application/json' };

const url = (listId = SOURCE_LIST, itemId = MILK) =>
  `/api/lists/${listId}/items/${itemId}/transfer`;

const transferBody = (o: Record<string, unknown> = {}) => ({
  transferId: TRANSFER,
  action: 'copy',
  destinationListId: DEST_LIST,
  destinationItemId: NEW_ID,
  sourceItemRevision: 1,
  destinationMatch: null,
  ...o,
});

function post(
  payload: unknown,
  headers: HeadersInit = json,
  path = url(),
): Response | Promise<Response> {
  return app.request(path, {
    method: 'POST',
    headers,
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

const snapshot = () => ({
  items: db.select().from(listItem).all(),
  receipts: db.select().from(itemTransferReceipt).all(),
  counter: db.$client.prepare('SELECT value FROM change_counter').get(),
});

const row = (itemId: string) =>
  db.select().from(listItem).where(eq(listItem.id, itemId)).get();

function addList(listId: string, householdId: string) {
  db.insert(shoppingList)
    .values({
      id: listId,
      householdId,
      name: listId,
      nameKey: listId,
      version: 1,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
}

beforeEach(() => {
  db = createDatabase(openSqlite(':memory:'));
  runMigrations(db);
  const stamp = new Date(NOW);
  for (const userId of ['u1', 'u2', 'u3']) {
    db.insert(user)
      .values({
        id: userId,
        name: userId,
        email: `${userId}@example.com`,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .run();
  }
  db.insert(household)
    .values([
      { id: 'h1', name: 'One', createdAt: NOW },
      { id: 'h2', name: 'Two', createdAt: NOW },
    ])
    .run();
  db.insert(householdMember)
    .values([
      { householdId: 'h1', userId: 'u1', role: 'owner', createdAt: NOW },
      { householdId: 'h2', userId: 'u2', role: 'member', createdAt: NOW },
    ])
    .run();
  addList(SOURCE_LIST, 'h1');
  addList(DEST_LIST, 'h1');
  addList(OTHER_LIST, 'h2');

  const hub = new HouseholdEventHub();
  published = [];
  batches = [];
  hub.subscribe('h1', (version) =>
    published.push({ householdId: 'h1', version }),
  );
  service = new ItemService(
    db,
    hub,
    () => NOW,
    (batch) => batches.push(batch),
  );
  service.put('h1', SOURCE_LIST, MILK, {
    name: 'Milk',
    crossedOff: false,
    changedAt: '2026-11-13T11:00:00.000Z',
  });
  published.length = 0;
  batches.length = 0;

  app = new Hono();
  app.use(originCheck(ORIGIN));
  app.notFound(notFoundResponse);
  app.onError(handleError);
  registerItemRoutes(app, { auth: fakeAuth, db, items: service });
});

describe('POST /api/lists/:listId/items/:itemId/transfer', () => {
  it('Copy_NewDestination_Returns200WithTheDocumentedBody', async () => {
    const res = await post(transferBody());

    expect([res.status, await res.json()]).toEqual([
      200,
      {
        transferId: TRANSFER,
        action: 'copy',
        source: expect.objectContaining({ id: MILK, deletedAt: null }),
        destination: expect.objectContaining({
          id: NEW_ID,
          listId: DEST_LIST,
          name: 'Milk',
          favorite: false,
          crossedOffAt: null,
        }),
        destinationOutcome: 'created',
        version: expect.any(Number),
        replayed: false,
      },
    ]);
  });

  it('Copy_NewDestination_PublishesTheVersionAndNotifiesTheSessionUser', async () => {
    await post(transferBody());

    expect([published.length, batches.map((b) => b.actorId)]).toEqual([
      1,
      ['u1'],
    ]);
  });

  it('Move_NewDestination_RemovesTheSourceAndReturnsItDeleted', async () => {
    const res = await post(transferBody({ action: 'move' }));

    expect([
      res.status,
      ((await res.json()) as { source: { deletedAt: string } }).source
        .deletedAt,
      row(MILK)?.deletedAt,
    ]).toEqual([200, new Date(NOW).toISOString(), NOW]);
  });

  it('Copy_RetriedAfterALostResponse_ReplaysWithoutASecondEffect', async () => {
    await post(transferBody());
    const after = snapshot();
    published.length = 0;
    batches.length = 0;

    const retry = await post(transferBody());

    expect([
      retry.status,
      ((await retry.json()) as { replayed: boolean }).replayed,
      snapshot(),
      published,
      batches,
    ]).toEqual([200, true, after, [], []]);
  });

  it('Copy_TransferIdReusedForAnotherAction_Returns409TransferIdReused', async () => {
    await post(transferBody());
    const after = snapshot();

    const res = await post(transferBody({ action: 'move' }));

    expect([res.status, await res.json(), snapshot()]).toEqual([
      409,
      {
        error: {
          code: 'transfer_id_reused',
          message: 'The transfer id was already used for another transfer.',
        },
      },
      after,
    ]);
  });

  it('Copy_SourceChangedSincePreview_Returns409TransferConflictAndChangesNothing', async () => {
    const before = snapshot();

    const res = await post(transferBody({ sourceItemRevision: 7 }));

    expect([res.status, await res.json(), snapshot(), published]).toEqual([
      409,
      {
        error: {
          code: 'transfer_conflict',
          message:
            'The source or destination changed since the transfer was shown.',
        },
      },
      before,
      [],
    ]);
  });

  it('Move_MatchAppearedSincePreview_Returns409AndKeepsTheSource', async () => {
    service.put('h1', DEST_LIST, DEST_MILK, {
      name: 'milk',
      crossedOff: false,
      changedAt: '2026-11-13T11:00:00.000Z',
    });
    const before = snapshot();

    const res = await post(transferBody({ action: 'move' }));

    expect([res.status, snapshot(), row(MILK)?.deletedAt]).toEqual([
      409,
      before,
      null,
    ]);
  });

  it('Copy_UnknownSourceItem_Returns404', async () => {
    const before = snapshot();

    const res = await post(transferBody(), json, url(SOURCE_LIST, MISSING));

    expect([res.status, snapshot()]).toEqual([404, before]);
  });

  it('Copy_UnknownDestinationList_Returns404', async () => {
    const before = snapshot();

    const res = await post(transferBody({ destinationListId: MISSING }));

    expect([res.status, snapshot()]).toEqual([404, before]);
  });

  it('Copy_NoSession_Returns401AndChangesNothing', async () => {
    const before = snapshot();

    const res = await post(transferBody(), {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
    });

    expect([res.status, snapshot()]).toEqual([401, before]);
  });

  it('Copy_UserWithoutAHousehold_Returns403', async () => {
    const before = snapshot();

    const res = await post(transferBody(), { ...json, 'x-user': 'u3' });

    expect([res.status, snapshot()]).toEqual([403, before]);
  });

  it('Copy_DestinationListOfAnotherHousehold_Returns403AndChangesNeitherHousehold', async () => {
    const before = snapshot();

    const res = await post(transferBody({ destinationListId: OTHER_LIST }));

    expect([res.status, snapshot(), published]).toEqual([403, before, []]);
  });

  it('Copy_AnotherHouseholdTargetsTheCallersList_Returns403AndChangesNothing', async () => {
    const before = snapshot();

    const res = await post(transferBody(), { ...json, 'x-user': 'u2' });

    expect([res.status, snapshot()]).toEqual([403, before]);
  });

  it.each([
    ['the same id', SOURCE_LIST],
    ['the same id in upper case', SOURCE_LIST.toUpperCase()],
  ])(
    'Copy_DestinationListIs%s_Returns400BeforeAnyChange',
    async (_label, destinationListId) => {
      const before = snapshot();

      const res = await post(transferBody({ destinationListId }));

      expect([res.status, await res.json(), snapshot()]).toEqual([
        400,
        {
          error: {
            code: 'validation_failed',
            message: 'Request is invalid.',
            details: [
              {
                path: 'destinationListId',
                message: 'Must be a different list than the source.',
              },
            ],
          },
        },
        before,
      ]);
    },
  );

  it.each([
    ['an unknown action', { action: 'swap' }],
    ['a non-UUID transfer id', { transferId: 'abc' }],
    ['a non-UUID destination item id', { destinationItemId: 'abc' }],
    ['a zero source revision', { sourceItemRevision: 0 }],
    ['a fractional source revision', { sourceItemRevision: 1.5 }],
    ['a missing destination match', { destinationMatch: undefined }],
    ['a match without a revision', { destinationMatch: { itemId: DEST_MILK } }],
    ['a client-supplied household', { householdId: 'h2' }],
  ])(
    'Copy_Body_With%s_Returns400AndChangesNothing',
    async (_label, override) => {
      const before = snapshot();

      const res = await post(transferBody(override));

      expect([res.status, snapshot()]).toEqual([400, before]);
    },
  );

  it.each([
    ['invalid JSON', '{nope'],
    ['an empty body', ''],
    ['an array', '[]'],
  ])('Copy_%s_Returns400', async (_label, raw) => {
    const res = await post(raw);

    expect(res.status).toBe(400);
  });

  it('Copy_NonUuidPathIds_Returns400', async () => {
    const res = await post(transferBody(), json, url('not-a-uuid', MILK));

    expect(res.status).toBe(400);
  });
});
