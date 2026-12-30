import 'fake-indexeddb/auto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ItemMoveResponse,
  ListMoveResponse,
  SyncResponse,
} from '@pantry-pal/shared';
import { apiRequest } from '../../pantry-pal.Frontend/src/services/apiClient.js';
import { authService } from '../../pantry-pal.Frontend/src/services/authService.js';
import {
  removePairing,
  savePairing,
} from '../../pantry-pal.Frontend/src/services/barcodePairings.js';
import {
  clearAllStores,
  db,
  getMeta,
  setMeta,
} from '../../pantry-pal.Frontend/src/services/db.js';
import { deleteSavedName } from '../../pantry-pal.Frontend/src/services/nameDeletion.js';
import { renameSavedName } from '../../pantry-pal.Frontend/src/services/nameRename.js';
import { notificationService } from '../../pantry-pal.Frontend/src/services/notificationService.js';
import {
  enqueue,
  pendingCount,
} from '../../pantry-pal.Frontend/src/services/outbox.js';
import type { QueuedMutation } from '../../pantry-pal.Frontend/src/services/outbox.types.js';
import { parseSyncResponse } from '../../pantry-pal.Frontend/src/services/responses.js';
import { refreshSuggestions } from '../../pantry-pal.Frontend/src/services/suggestions.js';
import { SyncEngine } from '../../pantry-pal.Frontend/src/services/sync-engine.js';
import { createHousehold, createUser } from './admin-commands.js';
import { ORIGIN, useHarness } from './api.harness.js';
import { householdMember, syncState } from './db/schema.js';
import { vapidEnv } from './vapid-keys.harness.js';

/**
 * Contract guard (story 56): the success bodies of the real server must pass the frontend's runtime
 * validators. The real frontend code runs over HTTP; only `fetch` is redirected to the booted app.
 */
const PASSWORD = 'correct horse';
const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const ENDPOINT = 'https://push.example.com/send/device-one';
const BARCODE = '4006381333931';

const uid = (kind: number, n: number) =>
  `0192f0c${kind}-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const listId = (n: number) => uid(2, n);
const itemId = (n: number) => uid(3, n);
const mid = (n: number) => uid(4, n);
/** A device action time `seconds` after one minute before the server clock. */
const at = (seconds: number) =>
  new Date(NOW - 60_000 + seconds * 1000).toISOString();

interface Exchange {
  method: string;
  path: string;
  status: number;
  body: unknown;
}

let ipCounter = 0;
const nextIp = () => `192.0.2.${(ipCounter += 1) % 250}`;

beforeEach(clearAllStores);

describe('Response validators against real server bodies', () => {
  const ctx = useHarness({ now: () => NOW, env: vapidEnv() });

  let householdId: string;
  let email: string;
  let cookie = '';
  let exchanges: Exchange[] = [];
  let seq = 0;

  async function signIn(address: string): Promise<string> {
    const res = await ctx.get('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': nextIp(),
      },
      body: JSON.stringify({ email: address, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    return res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  }

  async function addUser(address: string, household: string): Promise<string> {
    return createUser(
      ctx.h.db,
      { email: address, name: 'Shopper', household },
      () => Promise.resolve(PASSWORD),
    );
  }

  /** Sends the app's relative requests to the booted server with the session cookie, and records them. */
  function routeAppRequests(): void {
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      async (input: string | URL | Request, init: RequestInit = {}) => {
        if (typeof input !== 'string' || !input.startsWith('/')) {
          return realFetch(input, init);
        }
        const response = await realFetch(ctx.h.baseUrl + input, {
          ...init,
          headers: {
            ...(init.headers as Record<string, string>),
            Origin: ORIGIN,
            'X-Forwarded-For': nextIp(),
            ...(cookie && { Cookie: cookie }),
          },
        });
        const text = await response.clone().text();
        exchanges.push({
          method: init.method ?? 'GET',
          path: input,
          status: response.status,
          body: text ? JSON.parse(text) : undefined,
        });
        return response;
      },
    );
  }

  beforeEach(async () => {
    seq += 1;
    cookie = '';
    exchanges = [];
    householdId = createHousehold(ctx.h.db, { name: `Household ${seq}` });
    email = `contract${seq}@example.com`;
    await addUser(email, householdId);
    cookie = await signIn(email);
    await setMeta('householdId', householdId);
    routeAppRequests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** An engine that fails the test instead of retrying when it holds a change back. */
  function makeEngine(): SyncEngine {
    return new SyncEngine({
      sleep: () => Promise.reject(new Error('The engine held a change back.')),
      onError: (status) => {
        throw new Error(`The engine dropped a change with ${status}.`);
      },
      createEventSource: () => null,
    });
  }

  const last = (method: string, pathStart = '/api/'): Exchange => {
    const found = exchanges.findLast(
      (e) => e.method === method && e.path.startsWith(pathStart),
    );
    if (!found) throw new Error(`No ${method} ${pathStart} request was sent.`);
    return found;
  };

  /** Queues one change, flushes it through the real validator and settlement, and returns its exchange. */
  async function send(mutation: QueuedMutation): Promise<Exchange> {
    await enqueue(mutation);
    const sentBefore = exchanges.length;
    await makeEngine().flush();
    expect(await pendingCount()).toBe(0);
    const own = exchanges.slice(sentBefore).find((e) => e.method !== 'GET');
    if (!own) throw new Error('The change was not sent.');
    return own;
  }

  const putList = (
    n: number,
    name: string,
    o: { seconds?: number; mutation?: number } = {},
  ) =>
    send({
      id: mid(o.mutation ?? n),
      kind: 'putList',
      listId: listId(n),
      body: { name, changedAt: at(o.seconds ?? 10) },
    });

  const putItem = (
    n: number,
    name: string,
    o: {
      list?: number;
      seconds?: number;
      mutation?: number;
      favorite?: boolean;
      crossedOff?: boolean;
    } = {},
  ) =>
    send({
      id: mid(o.mutation ?? 100 + n),
      kind: 'putItem',
      listId: listId(o.list ?? 1),
      itemId: itemId(n),
      body: {
        name,
        crossedOff: o.crossedOff ?? false,
        ...(o.favorite !== undefined && { favorite: o.favorite }),
        changedAt: at(o.seconds ?? 10),
      },
    });

  describe('GET /api/sync', () => {
    async function seed(): Promise<void> {
      await putList(1, 'Weekly shop');
      await putList(2, 'Party');
      await putItem(1, 'Milk', { favorite: true });
      await putItem(2, 'Eggs', { crossedOff: true });
      await savePairing(BARCODE, 'Milk');
    }

    const pullBody = async (since: number): Promise<SyncResponse> =>
      parseSyncResponse(await apiRequest(`/api/sync?since=${since}`));

    it('GET /api/sync?since=0 with lists, items and pairings passes validation and is applied', async () => {
      // Given
      await seed();
      await clearAllStores();

      // When
      await makeEngine().pull();
      const body = await pullBody(0);

      // Then
      expect(body.full).toBe(false);
      expect(
        [body.lists, body.items, body.barcodes].map((r) => r.length),
      ).toEqual([2, 2, 1]);
      expect(await db.lists.count()).toBe(2);
      expect(await db.items.count()).toBe(2);
      expect(await db.barcodes.count()).toBe(1);
      expect(await getMeta<number>('cursor')).toBe(body.version);
    });

    it('GET /api/sync behind the purge horizon answers a full snapshot that passes validation and replaces', async () => {
      // Given
      await seed();
      await clearAllStores();
      ctx.h.db
        .insert(syncState)
        .values({ householdId, purgedThroughVersion: 1 })
        .run();

      // When
      await makeEngine().pull();
      const body = await pullBody(0);

      // Then
      expect(body.full).toBe(true);
      expect(await db.lists.count()).toBe(2);
      expect(await db.items.count()).toBe(2);
      expect(await db.barcodes.count()).toBe(1);
    });

    it('GET /api/sync since a cursor with tombstoned list, item and pairing passes validation and is applied', async () => {
      // Given
      await seed();
      await makeEngine().pull();
      const cursor = (await getMeta<number>('cursor'))!;
      const liveLists = await db.lists.toArray();
      const liveItems = await db.items.toArray();
      const livePairings = await db.barcodes.toArray();
      await send({
        id: mid(200),
        kind: 'deleteItem',
        listId: listId(1),
        itemId: itemId(1),
        changedAt: at(30),
      });
      await send({
        id: mid(201),
        kind: 'deleteList',
        listId: listId(2),
        changedAt: at(30),
      });
      await removePairing(BARCODE);
      // Back to a device that has not seen the deletions, so only the pull can apply them.
      await db.lists.bulkPut(liveLists);
      await db.items.bulkPut(liveItems);
      await db.barcodes.bulkPut(livePairings);
      await setMeta('cursor', cursor);

      // When
      const body = await pullBody(cursor);
      await makeEngine().pull();

      // Then
      expect(body.full).toBe(false);
      expect(body.lists.map((l) => l.deletedAt)).toContainEqual(
        expect.any(String),
      );
      expect(body.items.map((i) => i.deletedAt)).toContainEqual(
        expect.any(String),
      );
      expect(body.barcodes[0]?.deletedAt).toEqual(expect.any(String));
      expect((await db.items.get(itemId(1)))?.deletedAt).toEqual(
        expect.any(String),
      );
      expect((await db.lists.get(listId(2)))?.deletedAt).toEqual(
        expect.any(String),
      );
      expect(await db.barcodes.get(BARCODE)).toBeUndefined();
      expect(await getMeta<number>('cursor')).toBe(body.version);
    });

    it('GET /api/sync of an empty household passes validation', async () => {
      // Given a household without any rows

      // When
      const body = await pullBody(0);

      // Then
      expect([body.lists, body.items, body.barcodes]).toEqual([[], [], []]);
    });
  });

  describe('PUT list and item', () => {
    it('PUT list create answers 201 and repeat answers 200, both settle', async () => {
      // Given
      const created = await putList(1, 'Weekly shop');

      // When
      const repeated = await putList(1, 'Weekly shop', { mutation: 50 });

      // Then
      expect([created.status, repeated.status]).toEqual([201, 200]);
    });

    it('PUT list with the name of another list answers a merge, and so does its replay', async () => {
      // Given
      await putList(1, 'Weekly shop');

      // When
      const merged = await putList(2, 'Weekly shop', { seconds: 20 });
      const replayed = await putList(2, 'Weekly shop', {
        seconds: 20,
        mutation: 50,
      });

      // Then
      for (const { body } of [merged, replayed]) {
        expect(body).toMatchObject({
          mergedFromId: listId(2),
          list: { id: listId(1) },
        });
      }
      expect((await db.lists.toArray()).map((l) => l.id)).toEqual([listId(1)]);
    });

    it('PUT item create answers 201 and settles', async () => {
      // Given
      await putList(1, 'Weekly shop');

      // When
      const created = await putItem(1, 'Milk');

      // Then
      expect(created.status).toBe(201);
    });

    it('PUT item with the name of another item answers a merge, and so does its replay', async () => {
      // Given
      await putList(1, 'Weekly shop');
      await putItem(1, 'Milk');

      // When
      const merged = await putItem(2, 'Milk', { seconds: 20 });
      const replayed = await putItem(2, 'Milk', { seconds: 20, mutation: 50 });

      // Then
      for (const { body } of [merged, replayed]) {
        expect(body).toMatchObject({
          mergedFromId: itemId(2),
          item: { id: itemId(1) },
        });
      }
      expect((await db.items.toArray()).map((i) => i.id)).toEqual([itemId(1)]);
    });

    it('PUT item with a stale write that only changes the favourite passes validation', async () => {
      // Given
      await putList(1, 'Weekly shop');
      await putItem(1, 'Milk', { seconds: 20 });

      // When
      const stale = await putItem(1, 'Milk', {
        seconds: 0,
        mutation: 50,
        favorite: true,
        crossedOff: true,
      });

      // Then
      expect(stale.body).toMatchObject({
        applied: true,
        item: { favorite: true, crossedOffAt: null },
      });
    });
  });

  describe('DELETE and delete-batch', () => {
    async function seed(): Promise<void> {
      await putList(1, 'Weekly shop', { seconds: 20 });
      await putItem(1, 'Milk', { seconds: 20 });
    }

    const deleteItem = (seconds: number) =>
      send({
        id: mid(200),
        kind: 'deleteItem',
        listId: listId(1),
        itemId: itemId(1),
        changedAt: at(seconds),
      });

    const deleteList = (seconds: number) =>
      send({
        id: mid(201),
        kind: 'deleteList',
        listId: listId(1),
        changedAt: at(seconds),
      });

    it('DELETE item fresh answers an empty 204 that settles', async () => {
      // Given
      await seed();

      // When
      const result = await deleteItem(30);

      // Then
      expect(result).toMatchObject({ status: 204, body: undefined });
    });

    it('DELETE item stale answers 200 with the live item that settles', async () => {
      // Given
      await seed();

      // When
      const result = await deleteItem(0);

      // Then
      expect(result).toMatchObject({
        status: 200,
        body: { applied: false, item: { id: itemId(1) } },
      });
    });

    it('DELETE list fresh answers an empty 204 that settles', async () => {
      // Given
      await seed();

      // When
      const result = await deleteList(30);

      // Then
      expect(result).toMatchObject({ status: 204, body: undefined });
    });

    it('DELETE list stale answers 200 with the live list that settles', async () => {
      // Given
      await seed();

      // When
      const result = await deleteList(0);

      // Then
      expect(result).toMatchObject({
        status: 200,
        body: { applied: false, list: { id: listId(1) } },
      });
    });

    it('POST delete-batch answers an empty 204 that settles', async () => {
      // Given
      await seed();

      // When
      const result = await send({
        id: mid(202),
        kind: 'deleteItems',
        listId: listId(1),
        body: { itemIds: [itemId(1)], changedAt: at(30) },
      });

      // Then
      expect(result).toMatchObject({ status: 204, body: undefined });
    });
  });

  describe('Moves', () => {
    const moveList = (mutation: number, position: string, seconds: number) =>
      send({
        id: mid(mutation),
        kind: 'moveList',
        listId: listId(1),
        baseListRevision: 1,
        position,
        movedAt: at(seconds),
      });

    const moveItem = (mutation: number, position: string, seconds: number) =>
      send({
        id: mid(mutation),
        kind: 'moveItem',
        listId: listId(1),
        itemId: itemId(1),
        baseItemRevision: 1,
        position,
        movedAt: at(seconds),
      });

    it('PUT list move passes validation fresh, replayed and with the position lost', async () => {
      // Given
      await putList(1, 'Weekly shop');

      // When
      const fresh = await moveList(300, 'k', 30);
      const replayed = await moveList(300, 'k', 30);
      const lost = await moveList(301, 'c', 20);

      // Then
      expect(
        [fresh, replayed, lost].map((e) => {
          const { applied, replayed: again } = e.body as ListMoveResponse;
          return { applied, replayed: again };
        }),
      ).toEqual([
        { applied: true, replayed: false },
        { applied: true, replayed: true },
        { applied: false, replayed: false },
      ]);
    });

    it('PUT item move passes validation fresh, replayed and with the position lost', async () => {
      // Given
      await putList(1, 'Weekly shop');
      await putItem(1, 'Milk');

      // When
      const fresh = await moveItem(300, 'k', 30);
      const replayed = await moveItem(300, 'k', 30);
      const lost = await moveItem(301, 'c', 20);

      // Then
      expect(
        [fresh, replayed, lost].map((e) => {
          const { applied, replayed: again } = e.body as ItemMoveResponse;
          return { applied, replayed: again };
        }),
      ).toEqual([
        { applied: true, replayed: false },
        { applied: true, replayed: true },
        { applied: false, replayed: false },
      ]);
    });
  });

  describe('Changed-field edits and transfer', () => {
    it('PUT list mutation passes validation and settles', async () => {
      // Given
      await putList(1, 'Weekly shop');

      // When
      const result = await send({
        id: mid(400),
        kind: 'updateList',
        listId: listId(1),
        baseListRevision: 1,
        changes: { name: 'Monthly shop' },
      });

      // Then
      expect(result.status).toBe(200);
      expect((await db.lists.get(listId(1)))?.name).toBe('Monthly shop');
    });

    it('PUT item mutation passes validation and settles', async () => {
      // Given
      await putList(1, 'Weekly shop');
      await putItem(1, 'Milk');

      // When
      const result = await send({
        id: mid(401),
        kind: 'updateItem',
        listId: listId(1),
        itemId: itemId(1),
        baseItemRevision: 1,
        changes: { crossedOff: true },
      });

      // Then
      expect(result.status).toBe(200);
      expect((await db.items.get(itemId(1)))?.crossedOffAt).not.toBeNull();
    });

    it('POST transfer passes validation and settles', async () => {
      // Given
      await putList(1, 'Weekly shop');
      await putList(2, 'Party');
      await putItem(1, 'Milk');
      const source = (await db.items.get(itemId(1)))!;

      // When
      const result = await send({
        id: mid(402),
        kind: 'transferItem',
        listId: listId(1),
        itemId: itemId(1),
        body: {
          transferId: mid(402),
          action: 'copy',
          destinationListId: listId(2),
          destinationItemId: itemId(9),
          sourceItemRevision: 1,
          destinationMatch: null,
        },
        localEffect: {
          sourceBefore: source,
          destinationBefore: null,
          destinationAfter: { ...source, id: itemId(9), listId: listId(2) },
        },
      });

      // Then
      expect(result.status).toBe(200);
      expect((await db.items.get(itemId(9)))?.listId).toBe(listId(2));
    });
  });

  describe('Saved names', () => {
    async function seed(): Promise<void> {
      await putList(1, 'Weekly shop');
      await putItem(1, 'Milk');
    }

    async function removeItemFromList(): Promise<void> {
      await send({
        id: mid(200),
        kind: 'deleteItem',
        listId: listId(1),
        itemId: itemId(1),
        changedAt: at(30),
      });
    }

    const cachedNames = async () =>
      (await db.suggestions.toArray()).map((s) => s.name).sort();

    it('GET /api/suggestions passes validation and fills the cache', async () => {
      // Given
      await seed();

      // When
      await refreshSuggestions();

      // Then
      expect(await cachedNames()).toEqual(['Milk']);
    });

    it('POST preserve-batch with added and existing names passes validation and clears the batch', async () => {
      // Given
      await seed();
      for (const [n, name] of [
        [500, 'Milk'],
        [501, 'Bread'],
      ] as const) {
        await db.preservedNames.put({
          id: mid(n),
          householdId,
          name,
          source: 'unsynced-item',
          state: 'pending',
          createdAt: at(0),
        });
      }
      const user = (await apiRequest<{ user: { id: string } }>('/api/me')).user;

      // When
      await makeEngine().resume({ userId: user.id, householdId });

      // Then
      expect(last('POST').body).toEqual({
        results: expect.arrayContaining([
          { id: mid(500), status: 'existing' },
          { id: mid(501), status: 'added' },
        ]),
      });
      expect(await db.preservedNames.count()).toBe(0);
    });

    it('PATCH /api/suggestions/:nameKey passes validation and renames the cached name', async () => {
      // Given
      await seed();
      await refreshSuggestions();

      // When
      const outcome = await renameSavedName('Milk', 'Oat Milk');

      // Then
      expect(outcome).toEqual({ kind: 'renamed' });
      expect(await cachedNames()).toEqual(['Oat Milk']);
    });

    it('PATCH 409 name_on_list body passes validation and names the lists', async () => {
      // Given
      await seed();
      await putItem(2, 'Bread');

      // When
      const outcome = await renameSavedName('Milk', 'Bread');

      // Then
      expect(last('PATCH').status).toBe(409);
      expect(outcome).toEqual({
        kind: 'onList',
        lists: [{ id: listId(1), name: 'Weekly shop' }],
      });
    });

    it('DELETE 409 name_in_use body passes validation and names the lists', async () => {
      // Given
      await seed();

      // When
      const outcome = await deleteSavedName('Milk');

      // Then
      expect(last('DELETE').status).toBe(409);
      expect(outcome).toEqual({
        kind: 'inUse',
        lists: [{ id: listId(1), name: 'Weekly shop' }],
      });
    });

    it('DELETE /api/suggestions/:nameKey answers an empty 204 that removes the cached name', async () => {
      // Given
      await seed();
      await refreshSuggestions();
      await removeItemFromList();

      // When
      const outcome = await deleteSavedName('Milk');

      // Then
      expect(last('DELETE', '/api/suggestions').status).toBe(204);
      expect(outcome).toEqual({ kind: 'deleted' });
      expect(await cachedNames()).toEqual([]);
    });
  });

  describe('Barcode pairings', () => {
    it('PUT /api/barcodes/:barcode passes validation on 201 and 200', async () => {
      // Given
      await savePairing(BARCODE, 'Milk');
      const created = last('PUT').status;

      // When
      await savePairing(BARCODE, 'Oat Milk');

      // Then
      expect([created, last('PUT').status]).toEqual([201, 200]);
      expect((await db.barcodes.get(BARCODE))?.name).toBe('Oat Milk');
    });

    it('PUT /api/barcodes/:barcode from the queue passes validation and settles', async () => {
      // Given a queued scan

      // When
      const result = await send({
        id: mid(600),
        kind: 'putBarcode',
        householdId,
        barcode: BARCODE,
        name: 'Milk',
        previous: null,
      });

      // Then
      expect(result.status).toBe(201);
      expect((await db.barcodes.get(BARCODE))?.name).toBe('Milk');
    });

    it('DELETE /api/barcodes/:barcode answers an empty 204 that removes the pairing', async () => {
      // Given
      await savePairing(BARCODE, 'Milk');

      // When
      await removePairing(BARCODE);

      // Then
      expect(last('DELETE').status).toBe(204);
      expect(await db.barcodes.count()).toBe(0);
    });
  });

  describe('Session', () => {
    it('GET /api/me passes validation and caches the session', async () => {
      // Given a signed-in member

      // When
      const me = await authService.getVerifiedMe();

      // Then
      expect(me.household.id).toBe(householdId);
      expect((await db.sessions.get('current'))?.me).toEqual(me);
    });

    it('POST sign-in ignores its body and succeeds', async () => {
      // Given
      cookie = '';

      // When
      const result = await authService.signIn({ email, password: PASSWORD });

      // Then
      expect(result).toBeUndefined();
      expect(last('POST').status).toBe(200);
    });

    it('POST sign-out passes validation and ends the session, which clears the cached one', async () => {
      // Given
      await authService.getVerifiedMe();

      // When
      const signOut = authService.signOut();

      // Then
      await expect(signOut).resolves.toBeUndefined();
      await expect(authService.getVerifiedMe()).rejects.toMatchObject({
        status: 401,
      });
      expect(await db.sessions.get('current')).toBeUndefined();
    });
  });

  describe('Notifications', () => {
    const subscribe = async () => {
      const { applicationServerKeyId } =
        await notificationService.getPublicKey();
      return notificationService.saveSubscription({
        subscription: {
          endpoint: ENDPOINT,
          keys: { p256dh: 'BPk_test-key', auth: 'auth_secret' },
        },
        applicationServerKeyId,
      });
    };

    it('GET vapid-public-key passes validation', async () => {
      // Given a server with push configured

      // When
      const key = await notificationService.getPublicKey();

      // Then
      expect(key.publicKey).not.toBe('');
    });

    it('POST subscriptions passes validation on 201 and 200', async () => {
      // Given
      const first = await subscribe();
      const created = last('POST').status;

      // When
      const second = await subscribe();

      // Then
      expect([created, last('POST').status]).toEqual([201, 200]);
      expect(second).toEqual(first);
    });

    it('GET settings passes validation with and without a subscription', async () => {
      // Given
      const none = await notificationService.getSettings(ENDPOINT);
      const saved = await subscribe();

      // When
      const settings = await notificationService.getSettings(ENDPOINT);

      // Then
      expect(none.enabled).toBe(false);
      expect(settings).toMatchObject({
        enabled: true,
        subscriptionId: saved.subscriptionId,
      });
    });

    it('DELETE subscriptions answers an empty 204 that passes validation', async () => {
      // Given
      await subscribe();

      // When
      await notificationService.removeSubscription(ENDPOINT);

      // Then
      expect(last('DELETE').status).toBe(204);
    });

    it('GET settings for the endpoint of another household reports not subscribed', async () => {
      // Given
      await subscribe();
      const other = createHousehold(ctx.h.db, { name: `Other ${seq}` });
      await addUser(`other${seq}@example.com`, other);
      cookie = await signIn(`other${seq}@example.com`);

      // When
      const settings = await notificationService.getSettings(ENDPOINT);

      // Then
      expect(settings).toMatchObject({ enabled: false, subscriptionId: null });
    });

    const calls = [
      ['GET vapid-public-key', () => notificationService.getPublicKey()],
      [
        'POST subscriptions',
        () =>
          notificationService.saveSubscription({
            subscription: {
              endpoint: ENDPOINT,
              keys: { p256dh: 'BPk_test-key', auth: 'auth_secret' },
            },
            applicationServerKeyId: 'key',
          }),
      ],
      ['GET settings', () => notificationService.getSettings(ENDPOINT)],
      [
        'DELETE subscriptions',
        () => notificationService.removeSubscription(ENDPOINT),
      ],
    ] as const;

    it.each(calls)('%s without a session returns 401', async (_name, call) => {
      // Given
      cookie = '';

      // When
      const request = call();

      // Then
      await expect(request).rejects.toMatchObject({ status: 401 });
    });

    it.each(calls)(
      '%s without a household returns 403',
      async (_name, call) => {
        // Given
        ctx.h.db
          .delete(householdMember)
          .where(eq(householdMember.householdId, householdId))
          .run();

        // When
        const request = call();

        // Then
        await expect(request).rejects.toMatchObject({ status: 403 });
      },
    );
  });
});
