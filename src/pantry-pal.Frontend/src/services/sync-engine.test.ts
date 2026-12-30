import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type {
  ItemMutationResponse,
  ListItem,
  ListMutationResponse,
  ShoppingList,
  SyncResponse,
} from '@pantry-pal/shared';
import { documentedAck } from '../test/acks';
import { ApiError } from './apiClient';
import { isOnline, reportServerReachable } from './connectivity';
import {
  clearAllStores,
  clearUserStores,
  db,
  getMeta,
  markResync,
  PantryDb,
  setMeta,
} from './db';
import {
  clearCrossedOff,
  removeItem,
  removeList,
  saveFavorite,
  saveItem,
  saveList,
  saveListFields,
} from './mutations';
import type { UpdateItemMutation } from './outbox.types';
import { cancelPreservation } from './preservedNames';
import { SyncEngine } from './sync-engine';
import * as suggestions from './suggestions';
import { resetNotices, useSyncNotices } from './syncNotices';

beforeEach(async () => {
  reportServerReachable(true);
  await clearAllStores();
  resetNotices();
});

const list = (id: string, name = id, version = 1): ShoppingList => ({
  id,
  name,
  favorite: false,
  color: null,
  version,
  listRevision: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
});
const item = (id: string, listId: string, version = 1): ListItem => ({
  id,
  listId,
  name: id,
  crossedOffAt: null,
  favorite: false,
  version,
  itemRevision: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
});
const snapshot = (over: Partial<SyncResponse> = {}): SyncResponse => ({
  version: 5,
  full: false,
  lists: [],
  items: [],
  barcodes: [],
  ...over,
});

function makeEngine(
  handler: (
    path: string,
    init?: { method?: string; body?: unknown },
  ) => unknown,
) {
  const request = vi.fn(
    async (path: string, init?: { method?: string; body?: unknown }) => {
      const result = handler(path, init);
      if (result instanceof Error) throw result;
      if (typeof result === 'function') return result(init);
      // `undefined` stands for the documented success of that request.
      return result === undefined ? documentedAck(path, init) : result;
    },
  );
  const sleep = vi.fn(async () => undefined);
  const onError = vi.fn();
  const onAuthRequired = vi.fn();
  const engine = new SyncEngine({
    request: request as never,
    sleep,
    onError,
    onAuthRequired,
  });
  return { engine, request, sleep, onError, onAuthRequired };
}

const writes = (request: ReturnType<typeof vi.fn>) =>
  request.mock.calls.filter(([p]) => !String(p).startsWith('/api/sync'));

describe('flush', () => {
  it('sends queued changes one at a time in the order they were made', async () => {
    const a = await saveList('A');
    const b = await saveList('B');
    const i = await saveItem(a, { name: 'milk', crossedOff: false });
    let inFlight = 0;
    let maxInFlight = 0;
    const { engine, request } = makeEngine(() => undefined);
    request.mockImplementation(async (path, init) => {
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return documentedAck(path, init);
    });
    await engine.flush();
    expect(request.mock.calls.map(([p]) => p)).toEqual([
      `/api/lists/${a}`,
      `/api/lists/${b}`,
      `/api/lists/${a}/items/${i}`,
    ]);
    expect(maxInFlight).toBe(1);
    expect(await db.outbox.count()).toBe(0);
  });

  it('uses the right verb, path, and body for every mutation kind', async () => {
    const { removeItem, removeList, clearCrossedOff } = await import(
      './mutations'
    );
    await setMeta('householdId', 'h1');
    const l = await saveList('L');
    const i = await saveItem(l, { name: 'a', crossedOff: true });
    await removeItem(l, i);
    const j = await saveItem(l, { name: 'b', crossedOff: true });
    await clearCrossedOff(l);
    await removeList(l);
    const { engine, request } = makeEngine(() => undefined);
    await engine.flush();
    const calls = writes(request).map(([p, init]) => [init?.method, p]);
    expect(calls.map(([m]) => m)).toEqual([
      'PUT',
      'PUT',
      'DELETE',
      'PUT',
      'POST',
      'DELETE',
    ]);
    expect(String(calls[2]![1])).toMatch(
      new RegExp(`^/api/lists/${l}/items/${i}\\?changedAt=`),
    );
    expect(calls[4]![1]).toBe(`/api/lists/${l}/items/delete-batch`);
    expect(request.mock.calls[4]![1]).toMatchObject({ body: { itemIds: [j] } });
    expect(String(calls[5]![1])).toMatch(
      new RegExp(`^/api/lists/${l}\\?changedAt=`),
    );
  });

  it('retries a 5xx, 408, 429, and network error with 1 s, 2 s, 4 s backoff, then continues', async () => {
    await saveList('A');
    const failures = [
      new ApiError(503),
      new TypeError('offline'),
      new ApiError(429),
      new ApiError(408),
    ];
    const { engine, request, sleep } = makeEngine(
      () => failures.shift() ?? undefined,
    );
    await engine.flush();
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([
      1000, 2000, 4000, 8000,
    ]);
    expect(request).toHaveBeenCalledTimes(5);
    expect(await db.outbox.count()).toBe(0);
  });

  it('resets the backoff after a success', async () => {
    await saveList('A');
    await saveList('B');
    const results = [
      new ApiError(500),
      undefined,
      new ApiError(500),
      undefined,
    ];
    const { engine, sleep } = makeEngine(() => results.shift());
    await engine.flush();
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 1000]);
  });

  it('keeps a retried entry at the head of the queue so order is preserved', async () => {
    const a = await saveList('A');
    const b = await saveList('B');
    const order: string[] = [];
    let first = true;
    const { engine } = makeEngine((path) => {
      order.push(path);
      if (first) {
        first = false;
        return new ApiError(500);
      }
      return undefined;
    });
    await engine.flush();
    expect(order).toEqual([
      `/api/lists/${a}`,
      `/api/lists/${a}`,
      `/api/lists/${b}`,
    ]);
  });

  it('stops retrying once the engine has been stopped', async () => {
    await saveList('A');
    const { engine, request, sleep } = makeEngine(() => new ApiError(500));
    sleep.mockImplementation(async () => engine.stop());
    await engine.flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(await db.outbox.count()).toBe(1);
  });

  it('pauses on 401, keeps the entry, and reports that sign-in is needed', async () => {
    await saveList('A');
    await saveList('B');
    const { engine, request, onAuthRequired } = makeEngine(
      () => new ApiError(401),
    );
    await engine.flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(onAuthRequired).toHaveBeenCalledTimes(1);
    expect(engine.isPaused).toBe(true);
    expect(await db.outbox.count()).toBe(2);
    await engine.flush(); // still paused
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps a list edit rejected with 409 in review and restores the server list with a full pull', async () => {
    await db.lists.put(list('l1', 'Original'));
    await saveList('Renamed', 'l1'); // optimistic local rename
    const { engine, onError, request } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ lists: [list('l1', 'Original')] })
        : new ApiError(409),
    );
    await engine.flush();
    expect(onError).not.toHaveBeenCalled();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.listConflicts.toArray()).toMatchObject([
      {
        key: 'l1:name',
        listId: 'l1',
        field: 'name',
        kind: 'blocked',
        attemptedValue: 'Renamed',
        reason: 'rejected',
        status: 409,
      },
    ]);
    expect(request).toHaveBeenCalledWith('/api/sync?since=0');
    expect((await db.lists.get('l1'))?.name).toBe('Original');
  });

  it('drops a non-list entry on another 4xx, reports it, and restores state with a full pull', async () => {
    const l = await saveList('A');
    await db.outbox.clear();
    await saveItem(l, { name: 'milk', crossedOff: false });
    const { engine, onError, request } = makeEngine((path) =>
      path.startsWith('/api/sync') ? snapshot() : new ApiError(409),
    );
    await engine.flush();
    expect(onError).toHaveBeenCalledWith(409);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.listConflicts.count()).toBe(0);
    expect(request).toHaveBeenCalledWith('/api/sync?since=0');
  });

  it('runs only one flush at a time', async () => {
    await saveList('A');
    const { engine, request } = makeEngine(() => undefined);
    await Promise.all([engine.flush(), engine.flush()]);
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('merge remap', () => {
  it('replaces a merged list id locally, in its items, and in queued changes', async () => {
    const mine = await saveList('Groceries');
    const child = await saveItem(mine, { name: 'milk', crossedOff: false });
    const { engine } = makeEngine((path) =>
      path === `/api/lists/${mine}`
        ? {
            list: list('server-id', 'Groceries'),
            applied: true,
            mergedFromId: mine,
          }
        : undefined,
    );
    await engine.flush();
    expect(await db.lists.get(mine)).toBeUndefined();
    expect(await db.lists.get('server-id')).toBeDefined();
    expect((await db.items.get(child))?.listId).toBe('server-id');
  });

  it('sends later queued changes with the returned id', async () => {
    const mine = await saveList('Groceries');
    const child = await saveItem(mine, { name: 'milk', crossedOff: false });
    const { engine, request } = makeEngine((path) =>
      path === `/api/lists/${mine}`
        ? { list: list('server-id'), applied: true, mergedFromId: mine }
        : undefined,
    );
    await engine.flush();
    expect(request.mock.calls[1]![0]).toBe(
      `/api/lists/server-id/items/${child}`,
    );
  });

  it('replaces a merged item id locally and in queued changes', async () => {
    const mine = await saveItem('l', { name: 'milk', crossedOff: false });
    await saveItem('l', { name: 'milk', crossedOff: true }, mine);
    const { engine, request } = makeEngine((path) =>
      path === `/api/lists/l/items/${mine}` && request.mock.calls.length === 1
        ? { item: item('srv', 'l'), applied: true, mergedFromId: mine }
        : undefined,
    );
    await engine.flush();
    expect(request.mock.calls[1]![0]).toBe('/api/lists/l/items/srv');
    expect(await db.items.get(mine)).toBeUndefined();
    // The pending cross-off is kept on the re-keyed row.
    expect((await db.items.get('srv'))?.crossedOffAt).not.toBeNull();
  });

  it('takes the server row from an applied:false response when nothing else is queued', async () => {
    const id = await saveList('Mine', 'l1');
    const { engine } = makeEngine(() => ({
      list: list('l1', 'Newer on server', 9),
      applied: false,
    }));
    await engine.flush();
    expect(await db.lists.get(id)).toMatchObject({
      name: 'Newer on server',
      version: 9,
    });
  });

  it('keeps the optimistic row when a newer change for it is still queued', async () => {
    await saveList('First', 'l1');
    await saveList('Second', 'l1');
    let calls = 0;
    const { engine } = makeEngine(() =>
      ++calls === 2
        ? undefined
        : { list: list('l1', 'First', 3), applied: true },
    );
    await engine.flush();
    expect(calls).toBe(2);
    // The first response must not overwrite the newer, still-queued rename.
    expect((await db.lists.get('l1'))?.name).toBe('Second');
  });
});

describe('pull', () => {
  it('applies a delta from the stored cursor and advances the cursor', async () => {
    await setMeta('cursor', 3);
    await db.lists.put(list('keep'));
    const { engine, request } = makeEngine(() =>
      snapshot({ version: 8, lists: [list('new')], items: [item('i', 'new')] }),
    );
    await engine.pull();
    expect(request).toHaveBeenCalledWith('/api/sync?since=3');
    expect(await db.lists.get('keep')).toBeDefined();
    expect(await db.lists.get('new')).toBeDefined();
    expect(await db.items.get('i')).toBeDefined();
    expect(await getMeta('cursor')).toBe(8);
  });

  it('starts from cursor 0 when none is stored', async () => {
    const { engine, request } = makeEngine(() => snapshot());
    await engine.pull();
    expect(request).toHaveBeenCalledWith('/api/sync?since=0');
  });

  it('never moves the cursor backwards on a delta', async () => {
    await setMeta('cursor', 10);
    const { engine } = makeEngine(() => snapshot({ version: 4 }));
    await engine.pull();
    expect(await getMeta('cursor')).toBe(10);
  });

  it('on full:true replaces lists and items but keeps the outbox', async () => {
    await db.lists.put(list('stale'));
    await db.items.put(item('staleItem', 'stale'));
    const id = await saveList('Pending');
    const { engine } = makeEngine(() =>
      snapshot({ full: true, version: 2, lists: [list('fresh')] }),
    );
    await setMeta('cursor', 50);
    await engine.pull();
    expect(await db.lists.get('stale')).toBeUndefined();
    expect(await db.items.get('staleItem')).toBeUndefined();
    expect(await db.lists.get('fresh')).toBeDefined();
    expect(await db.lists.get(id)).toBeDefined(); // pending local row survives
    expect(await db.outbox.count()).toBe(1);
    expect(await getMeta('cursor')).toBe(2);
  });

  it('stores live pairings from a delta and removes tombstoned ones', async () => {
    const pairing = (
      barcode: string,
      name: string,
      deletedAt: string | null = null,
    ) => ({
      barcode,
      name,
      version: 2,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt,
    });
    await db.barcodes.bulkPut([
      pairing('96385074', 'Old'),
      pairing('0036000291452', 'Keep'),
    ]);
    const { engine } = makeEngine(() =>
      snapshot({
        barcodes: [
          pairing('4006381333931', 'New'),
          pairing('96385074', 'Old', '2026-01-02T00:00:00.000Z'),
        ],
      }),
    );
    await engine.pull();
    const names = (await db.barcodes.orderBy('barcode').toArray()).map(
      (row) => row.name,
    );
    expect(names).toEqual(['Keep', 'New']);
  });

  it('clears local pairings before storing a full snapshot', async () => {
    await db.barcodes.put({
      barcode: '96385074',
      name: 'Stale',
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    });
    const { engine } = makeEngine(() =>
      snapshot({
        full: true,
        barcodes: [
          {
            barcode: '4006381333931',
            name: 'Fresh',
            version: 4,
            updatedAt: '2026-01-01T00:00:00.000Z',
            deletedAt: null,
          },
        ],
      }),
    );
    await engine.pull();
    expect((await db.barcodes.toArray()).map((row) => row.name)).toEqual([
      'Fresh',
    ]);
  });

  it('clears local pairings on a replace pull', async () => {
    await db.barcodes.put({
      barcode: '96385074',
      name: 'Stale',
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    });
    const { engine } = makeEngine(() => snapshot());
    await markResync();
    await engine.pull();
    expect(await db.barcodes.count()).toBe(0);
  });

  it('does not overwrite a row that has queued local changes', async () => {
    await saveList('Local name', 'l1');
    const { engine } = makeEngine(() =>
      snapshot({ lists: [list('l1', 'Server name')] }),
    );
    await engine.pull();
    expect((await db.lists.get('l1'))?.name).toBe('Local name');
  });

  it('does not overwrite an item that has queued local changes', async () => {
    await saveItem('l1', { name: 'Local', crossedOff: true }, 'i1');
    const { engine } = makeEngine(() =>
      snapshot({ items: [{ ...item('i1', 'l1'), name: 'Server' }] }),
    );
    await engine.pull();
    expect((await db.items.get('i1'))?.name).toBe('Local');
  });

  it('pauses and asks for sign-in on 401', async () => {
    const { engine, onAuthRequired } = makeEngine(() => new ApiError(401));
    await engine.pull();
    expect(onAuthRequired).toHaveBeenCalledTimes(1);
    expect(engine.isPaused).toBe(true);
  });

  it('ignores other failures without changing local data', async () => {
    await db.lists.put(list('a'));
    const { engine, onAuthRequired } = makeEngine(
      () => new TypeError('offline'),
    );
    await expect(engine.pull()).resolves.toBeUndefined();
    expect(onAuthRequired).not.toHaveBeenCalled();
    expect(await db.lists.count()).toBe(1);
  });

  it('repeats once when a pull is requested during a pull', async () => {
    const { engine, request } = makeEngine(() => snapshot());
    await Promise.all([engine.pull(), engine.pull(), engine.pull()]);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('resume after sign-in', () => {
  it('the same user resumes the paused queue', async () => {
    await setMeta('userId', 'u1');
    await saveList('A');
    let status = 401;
    const { engine, request } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot()
        : status === 401
          ? new ApiError(401)
          : undefined,
    );
    await engine.flush();
    expect(engine.isPaused).toBe(true);
    status = 200;
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    expect(engine.isPaused).toBe(false);
    expect(await db.outbox.count()).toBe(0);
    expect(
      request.mock.calls.some(([p]) => String(p).startsWith('/api/sync')),
    ).toBe(true);
    expect(await getMeta('householdId')).toBe('h1');
  });

  it('a different user clears all local data, including the queue', async () => {
    await setMeta('userId', 'u1');
    await db.lists.put(list('old'));
    await saveList('A');
    const { engine, request } = makeEngine(() =>
      snapshot({ lists: [list('theirs')] }),
    );
    await engine.resume({ userId: 'u2', householdId: 'h2' });
    expect(await db.lists.get('old')).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.lists.get('theirs')).toBeDefined();
    expect(await getMeta('userId')).toBe('u2');
    expect(writes(request)).toHaveLength(0);
  });

  it('a first sign-in keeps data created before the user was known', async () => {
    await saveList('A');
    const { engine } = makeEngine(() => undefined);
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    expect(await getMeta('userId')).toBe('u1');
    expect(await db.lists.count()).toBe(1);
  });

  it('requests persistent storage', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('navigator', {
      ...navigator,
      onLine: true,
      storage: { persist },
    });
    const { engine } = makeEngine(() => snapshot());
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    vi.unstubAllGlobals();
    expect(persist).toHaveBeenCalled();
  });
});

describe('preserving item names', () => {
  it('sends independent household-bound batches of at most 100 names', async () => {
    const sent: { id: string; name: string }[][] = [];
    const { engine, request } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      const { names } = init!.body as { names: { id: string; name: string }[] };
      sent.push(names);
      return { results: names.map(({ id }) => ({ id, status: 'added' })) };
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.preservedNames.bulkAdd(
      Array.from({ length: 101 }, (_, index) => ({
        id: `name-${index}`,
        householdId: 'h1',
        name: `item-${index}`,
        source: 'deleted-list' as const,
        state: 'pending' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
      })),
    );
    await engine.flush();
    expect(sent.map((batch) => batch.length)).toEqual([100, 1]);
    expect(
      request.mock.calls.filter(
        ([path]) => path === '/api/suggestions/preserve-batch',
      ),
    ).toEqual(
      expect.arrayContaining([
        [
          expect.any(String),
          expect.objectContaining({ headers: { 'X-Pantry-Household': 'h1' } }),
        ],
      ]),
    );
    expect(await db.preservedNames.count()).toBe(0);
  });

  it('keeps the latest name and one not-added notice when an offline create receives 404', async () => {
    const { engine, request } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      if (path === '/api/suggestions/preserve-batch') {
        const { names } = init!.body as {
          names: { id: string; name: string }[];
        };
        return { results: names.map(({ id }) => ({ id, status: 'added' })) };
      }
      return new ApiError(404);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.lists.put(list('l'));
    const itemId = await saveItem('l', { name: 'milk', crossedOff: false });
    await saveItem('l', { name: 'oat milk', crossedOff: false }, itemId);
    await engine.flush();
    expect(await db.preservedNames.toArray()).toMatchObject([
      {
        householdId: 'h1',
        name: 'oat milk',
        source: 'item-not-added',
        state: 'saved',
      },
    ]);
    expect(
      (await db.outbox.toArray()).filter(
        ({ mutation }) => mutation.kind === 'putItem',
      ),
    ).toHaveLength(0);
    expect(
      request.mock.calls.filter(
        ([path]) => path === '/api/suggestions/preserve-batch',
      ),
    ).toHaveLength(1);
  });

  it('preserves a rejected create after a remote deletion even if the next pull fails', async () => {
    let pullFails = false;
    const { engine } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync'))
        return pullFails ? new ApiError(503) : snapshot();
      if (path === '/api/suggestions/preserve-batch') {
        const { names } = init!.body as {
          names: { id: string; name: string }[];
        };
        return { results: names.map(({ id }) => ({ id, status: 'added' })) };
      }
      return new ApiError(404);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.lists.put(list('l'));
    const itemId = await saveItem('l', { name: 'milk', crossedOff: false });
    await db.lists.update('l', { deletedAt: '2026-01-02T00:00:00.000Z' });
    pullFails = true;

    await engine.flush();

    expect(await db.preservedNames.toArray()).toMatchObject([
      {
        householdId: 'h1',
        name: 'milk',
        source: 'item-not-added',
        state: 'saved',
      },
    ]);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.get(itemId)).toBeUndefined();
  });

  it('does not preserve an offline item that was deleted locally before its create failed', async () => {
    const { engine } = makeEngine((path) =>
      path.startsWith('/api/sync') ? snapshot() : new ApiError(404),
    );
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.lists.put(list('l'));
    const itemId = await saveItem('l', { name: 'milk', crossedOff: false });
    await removeItem('l', itemId);

    await engine.flush();

    expect(await db.preservedNames.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('keeps a rejected create queued if there is no household session', async () => {
    const { engine } = makeEngine((path) =>
      path.startsWith('/api/sync') ? snapshot() : new ApiError(404),
    );
    const itemId = await saveItem('l', { name: 'milk', crossedOff: false });
    const queued = await db.outbox.toArray();

    await engine.flush();

    expect(await db.preservedNames.count()).toBe(0);
    expect(await db.outbox.toArray()).toEqual(queued);
    expect(await db.items.get(itemId)).toMatchObject({ name: 'milk' });
  });

  it('rejects a deferred create with no original mutation without restoring it', async () => {
    await db.preservedNames.add({
      id: 'one',
      householdId: 'h1',
      name: 'milk',
      source: 'unsynced-item',
      state: 'awaiting-create',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const { engine } = makeEngine(() => snapshot());

    await expect(
      engine.resume({ userId: 'u1', householdId: 'h1' }),
    ).rejects.toThrow('missing its original mutation');

    expect(await db.outbox.count()).toBe(0);
    expect(await db.preservedNames.get('one')).toMatchObject({
      state: 'awaiting-create',
    });
    expect(await getMeta('householdId')).toBeUndefined();
  });

  it('preserves the latest unsent name after sign-out and a create 404', async () => {
    await setMeta('householdId', 'h1');
    await setMeta('userId', 'u1');
    await db.lists.put(list('l'));
    const itemId = await saveItem('l', { name: 'milk', crossedOff: false });
    await saveItem('l', { name: 'oat milk', crossedOff: false }, itemId);
    await clearUserStores();
    const { engine } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      if (path === '/api/suggestions/preserve-batch') {
        const { names } = init!.body as {
          names: { id: string; name: string }[];
        };
        return { results: names.map(({ id }) => ({ id, status: 'added' })) };
      }
      return new ApiError(404);
    });

    await engine.resume({ userId: 'u1', householdId: 'h1' });
    expect(await db.preservedNames.toArray()).toMatchObject([
      {
        householdId: 'h1',
        name: 'oat milk',
        source: 'item-not-added',
        state: 'saved',
      },
    ]);
  });

  it('retains the original create and reports a persistence failure before retrying', async () => {
    const { engine } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      if (path === '/api/suggestions/preserve-batch') {
        const { names } = init!.body as {
          names: { id: string; name: string }[];
        };
        return { results: names.map(({ id }) => ({ id, status: 'added' })) };
      }
      return new ApiError(404);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.lists.put(list('l'));
    await saveItem('l', { name: 'milk', crossedOff: false });
    const [original] = await db.outbox.toArray();
    const notice = renderHook(() => useSyncNotices());
    const spy = vi
      .spyOn(db.preservedNames, 'put')
      .mockRejectedValueOnce(new Error('storage failed'));
    await expect(engine.flush()).rejects.toThrow('storage failed');
    expect(await db.outbox.get(original!.seq)).toMatchObject({
      mutation: original!.mutation,
    });
    expect(notice.result.current.syncError).toBe(true);
    spy.mockRestore();
    await engine.flush();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.preservedNames.get(original!.mutation.id)).toMatchObject({
      name: 'milk',
      source: 'item-not-added',
      state: 'saved',
    });
    expect(notice.result.current.syncError).toBe(false);
  });

  it('reports a preservation acknowledgement storage failure and retries safely', async () => {
    let attempts = 0;
    const { engine, sleep } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      const { names } = init!.body as { names: { id: string; name: string }[] };
      attempts += 1;
      return {
        results: names.map(({ id }) => ({
          id,
          status: attempts === 1 ? 'added' : 'existing',
        })),
      };
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.preservedNames.add({
      id: 'name-1',
      householdId: 'h1',
      name: 'milk',
      source: 'deleted-list',
      state: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const notice = renderHook(() => useSyncNotices());
    const spy = vi
      .spyOn(db.preservedNames, 'delete')
      .mockRejectedValueOnce(new Error('storage failed'));

    await expect(engine.flush()).rejects.toThrow('storage failed');
    expect(await db.preservedNames.get('name-1')).toMatchObject({
      name: 'milk',
      state: 'pending',
    });
    expect(notice.result.current.syncError).toBe(true);
    expect(sleep).not.toHaveBeenCalled();

    spy.mockRestore();
    await engine.flush();
    expect(attempts).toBe(2);
    expect(await db.preservedNames.count()).toBe(0);
    expect(notice.result.current.syncError).toBe(false);
  });

  it('keeps a create rejected with 403 available for an explicit retry', async () => {
    let forbidden = true;
    const { engine, request } = makeEngine((path) => {
      if (path.startsWith('/api/sync')) return snapshot();
      return forbidden ? new ApiError(403) : undefined;
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.lists.put(list('l'));
    const itemId = await saveItem('l', { name: 'milk', crossedOff: false });
    const [original] = await db.outbox.toArray();
    await engine.flush();
    expect(await db.outbox.get(original!.seq)).toMatchObject({
      mutation: original!.mutation,
      blocked: { status: 403 },
    });
    expect(await db.preservedNames.count()).toBe(0);
    forbidden = false;
    await db.outbox.update(original!.seq, { blocked: undefined });
    await engine.flush();
    expect(await db.outbox.count()).toBe(0);
    expect(
      request.mock.calls.filter(
        ([path]) => path === `/api/lists/l/items/${itemId}`,
      ),
    ).toHaveLength(2);
  });

  it('still sends captured names and the deletion when an earlier item create receives 404', async () => {
    const { engine, request } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      if (path === '/api/suggestions/preserve-batch') {
        const { names } = init!.body as {
          names: { id: string; name: string }[];
        };
        return { results: names.map(({ id }) => ({ id, status: 'added' })) };
      }
      if (path.includes('/items/')) return new ApiError(404);
      return undefined;
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.lists.put(list('l'));
    await saveItem('l', { name: 'milk', crossedOff: false });
    await removeList('l');
    await engine.flush();
    expect(await db.preservedNames.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(
      request.mock.calls.some(([path]) =>
        String(path).startsWith('/api/lists/l?changedAt='),
      ),
    ).toBe(true);
    expect(
      request.mock.calls.some(
        ([path]) => path === '/api/suggestions/preserve-batch',
      ),
    ).toBe(true);
  });

  it('retains a rejected batch for review and retries network errors with the same identities', async () => {
    let response: 'invalid' | 'retry' | 'success' = 'invalid';
    const sent: string[][] = [];
    const { engine } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      const { names } = init!.body as { names: { id: string; name: string }[] };
      sent.push(names.map(({ id }) => id));
      if (response === 'invalid') return new ApiError(400);
      if (response === 'retry') {
        response = 'success';
        return new ApiError(503);
      }
      return { results: names.map(({ id }) => ({ id, status: 'existing' })) };
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.preservedNames.add({
      id: 'name-1',
      householdId: 'h1',
      name: 'milk',
      source: 'deleted-list',
      state: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await engine.flush();
    expect(await db.preservedNames.get('name-1')).toMatchObject({
      state: 'review',
      errorStatus: 400,
    });
    await db.preservedNames.update('name-1', {
      state: 'pending',
      errorStatus: undefined,
    });
    response = 'retry';
    await engine.flush();
    expect(sent).toEqual([['name-1'], ['name-1'], ['name-1']]);
    expect(await db.preservedNames.count()).toBe(0);
  });

  it('keeps an in-flight create for its household if sign-out happens before a 401 arrives', async () => {
    let rejectRequest!: (error: Error) => void;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const { engine, onAuthRequired } = makeEngine((path) => {
      if (path.startsWith('/api/sync')) return snapshot();
      signalStarted();
      return new Promise((_resolve, reject) => {
        rejectRequest = reject;
      });
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.lists.put(list('l'));
    await saveItem('l', { name: 'milk', crossedOff: false });
    const flushing = engine.flush();
    await started;
    engine.stop();
    await clearUserStores();
    rejectRequest(new ApiError(401));
    await flushing;
    expect(onAuthRequired).not.toHaveBeenCalled();
    expect(await db.preservedNames.toArray()).toMatchObject([
      { householdId: 'h1', name: 'milk', state: 'awaiting-create' },
    ]);
  });

  it('does not erase a cancellation when an in-flight batch succeeds', async () => {
    let resolveRequest!: (value: unknown) => void;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const { engine } = makeEngine((path) => {
      if (path.startsWith('/api/sync')) return snapshot();
      signalStarted();
      return new Promise((resolve) => {
        resolveRequest = resolve;
      });
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await db.preservedNames.add({
      id: 'name-1',
      householdId: 'h1',
      name: 'milk',
      source: 'deleted-list',
      state: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const flushing = engine.flush();
    await started;
    await cancelPreservation('name-1');
    resolveRequest({ results: [{ id: 'name-1', status: 'added' }] });
    await flushing;
    expect(await db.preservedNames.get('name-1')).toMatchObject({
      name: 'milk',
      state: 'local-only',
    });
  });
});

describe('preserved name batch resilience', () => {
  type Names = { id: string; name: string }[];
  type Call = { household: unknown; names: Names };
  const householdOf = (init: unknown) =>
    (init as { headers?: Record<string, string> }).headers?.[
      'X-Pantry-Household'
    ];
  const addName = (
    id: string,
    name: string,
    householdId = 'h1',
    state: 'pending' | 'awaiting-create' = 'pending',
  ) =>
    db.preservedNames.add({
      id,
      householdId,
      name,
      source: 'deleted-list',
      state,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
  const accepted = (names: Names) => ({
    results: names.map(({ id }) => ({ id, status: 'added' })),
  });
  const batchOf = (...pairs: [string, string][]): Names =>
    pairs.map(([id, name]) => ({ id, name }));

  it('pauses a batch on 401, keeps every name pending, and sends it again after sign-in', async () => {
    let signedIn = false;
    const sent: Names[] = [];
    const { engine, onAuthRequired, sleep } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      const { names } = init!.body as { names: Names };
      sent.push(names);
      return signedIn ? accepted(names) : new ApiError(401);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await addName('name-1', 'milk');
    await addName('name-2', 'eggs');

    await engine.flush();

    expect(onAuthRequired).toHaveBeenCalledTimes(1);
    expect(engine.isPaused).toBe(true);
    expect(sleep).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    const records = await db.preservedNames.orderBy('id').toArray();
    expect(records).toMatchObject([
      { id: 'name-1', name: 'milk', state: 'pending' },
      { id: 'name-2', name: 'eggs', state: 'pending' },
    ]);
    expect(records.every(({ errorStatus }) => errorStatus === undefined)).toBe(
      true,
    );

    await engine.flush();
    expect(sent).toHaveLength(1);

    signedIn = true;
    await engine.resume({ userId: 'u1', householdId: 'h1' });

    expect(engine.isPaused).toBe(false);
    expect(sent).toEqual([sent[0], sent[0]]);
    expect(await db.preservedNames.count()).toBe(0);
  });

  it('moves a batch rejected with 403 to review and does not resend it', async () => {
    const sent: Names[] = [];
    const { engine, sleep, onAuthRequired } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      sent.push((init!.body as { names: Names }).names);
      return new ApiError(403);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await addName('name-1', 'milk');
    await addName('name-2', 'eggs');

    await engine.flush();
    await engine.flush();

    expect(sent).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(onAuthRequired).not.toHaveBeenCalled();
    expect(await db.preservedNames.orderBy('id').toArray()).toMatchObject([
      { id: 'name-1', name: 'milk', state: 'review', errorStatus: 403 },
      { id: 'name-2', name: 'eggs', state: 'review', errorStatus: 403 },
    ]);
  });

  it.each<[string, () => Error]>([
    ['408', () => new ApiError(408)],
    ['429', () => new ApiError(429)],
    ['a network error', () => new TypeError('Failed to fetch')],
  ])(
    'keeps a batch pending on %s and retries it with the same ids',
    async (_label, failure) => {
      const sent: Names[] = [];
      let observed: Awaited<ReturnType<typeof db.preservedNames.toArray>> = [];
      const { engine, sleep } = makeEngine((path, init) => {
        if (path.startsWith('/api/sync')) return snapshot();
        const { names } = init!.body as { names: Names };
        sent.push(names);
        if (sent.length === 1) return failure();
        return async () => {
          observed = await db.preservedNames.orderBy('id').toArray();
          return accepted(names);
        };
      });
      await engine.resume({ userId: 'u1', householdId: 'h1' });
      await addName('name-1', 'milk');
      await addName('name-2', 'eggs');

      await engine.flush();

      const expected = batchOf(['name-1', 'milk'], ['name-2', 'eggs']);
      expect(sent).toEqual([expected, expected]);
      expect(sleep).toHaveBeenCalledTimes(1);
      expect(sleep).toHaveBeenCalledWith(1000);
      expect(observed).toMatchObject([
        { id: 'name-1', state: 'pending' },
        { id: 'name-2', state: 'pending' },
      ]);
      expect(
        observed.every(({ errorStatus }) => errorStatus === undefined),
      ).toBe(true);
      expect(await db.preservedNames.count()).toBe(0);
    },
  );

  it.each<[string, (names: Names) => unknown]>([
    ['a body that is JSON null', () => null],
    ['a body without results', () => ({})],
    ['results that are not a list', () => ({ results: 'added' })],
    ['an empty result list', () => ({ results: [] })],
    ['a partial result list', ([first]) => accepted([first!])],
    [
      'a duplicate id that hides a missing one',
      ([first]) => accepted([first!, first!]),
    ],
    [
      'an unknown id in place of a sent one',
      ([first]) => accepted([first!, { id: 'unknown', name: 'x' }]),
    ],
    [
      'an extra unknown id',
      (names) => accepted([...names, { id: 'unknown', name: 'x' }]),
    ],
    [
      'an unknown status',
      ([first, second]) => ({
        results: [
          { id: first!.id, status: 'added' },
          { id: second!.id, status: 'rejected' },
        ],
      }),
    ],
    [
      'a null result entry',
      ([first]) => ({ results: [{ id: first!.id, status: 'added' }, null] }),
    ],
  ])(
    'keeps every name pending and retries the same batch after %s',
    async (_label, malformed) => {
      const sent: Names[] = [];
      let observed: Awaited<ReturnType<typeof db.preservedNames.toArray>> = [];
      const { engine, sleep, onAuthRequired } = makeEngine((path, init) => {
        if (path.startsWith('/api/sync')) return snapshot();
        const { names } = init!.body as { names: Names };
        sent.push(names);
        if (sent.length === 1) return malformed(names);
        return async () => {
          observed = await db.preservedNames.orderBy('id').toArray();
          return accepted(names);
        };
      });
      await engine.resume({ userId: 'u1', householdId: 'h1' });
      await addName('name-1', 'milk');
      await addName('name-2', 'eggs');

      await engine.flush();

      const expected = batchOf(['name-1', 'milk'], ['name-2', 'eggs']);
      expect(sent).toEqual([expected, expected]);
      expect(sleep).toHaveBeenCalledTimes(1);
      expect(onAuthRequired).not.toHaveBeenCalled();
      expect(observed).toMatchObject([
        { id: 'name-1', name: 'milk', state: 'pending' },
        { id: 'name-2', name: 'eggs', state: 'pending' },
      ]);
      expect(await db.preservedNames.count()).toBe(0);
    },
  );

  it('never sends pending names of another household in a session', async () => {
    const sent: Call[] = [];
    const { engine } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      const { names } = init!.body as { names: Names };
      sent.push({ household: householdOf(init), names });
      return accepted(names);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await addName('h1-name', 'milk', 'h1');
    await addName('h2-name', 'eggs', 'h2');
    await addName('h2-deferred', 'bread', 'h2', 'awaiting-create');

    await engine.flush();
    await engine.sync();

    expect(sent).toEqual([
      { household: 'h1', names: batchOf(['h1-name', 'milk']) },
    ]);
    expect(await db.preservedNames.orderBy('id').toArray()).toMatchObject([
      { id: 'h2-deferred', householdId: 'h2', state: 'awaiting-create' },
      { id: 'h2-name', householdId: 'h2', name: 'eggs', state: 'pending' },
    ]);
  });

  it('sends no names before a household session exists', async () => {
    const { engine, request } = makeEngine(() => snapshot());
    await addName('h2-name', 'eggs', 'h2');

    await engine.flush();

    expect(
      request.mock.calls.some(
        ([path]) => path === '/api/suggestions/preserve-batch',
      ),
    ).toBe(false);
    expect(await db.preservedNames.get('h2-name')).toMatchObject({
      state: 'pending',
    });
  });

  it('keeps an in-flight batch pending when the household changes and then sends only the new household names', async () => {
    const calls: Call[] = [];
    let resolveFirst!: (value: unknown) => void;
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const { engine } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      const { names } = init!.body as { names: Names };
      calls.push({ household: householdOf(init), names });
      if (calls.length === 1) {
        signalStarted();
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return accepted(names);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await addName('h1-name', 'milk', 'h1');
    await addName('h2-name', 'eggs', 'h2');
    const flushing = engine.flush();
    await started;

    await engine.resume({ userId: 'u1', householdId: 'h2' });
    resolveFirst(accepted(batchOf(['h1-name', 'milk'])));
    await flushing;

    expect(calls).toEqual([
      { household: 'h1', names: batchOf(['h1-name', 'milk']) },
      { household: 'h2', names: batchOf(['h2-name', 'eggs']) },
    ]);
    expect(await db.preservedNames.toArray()).toMatchObject([
      { id: 'h1-name', householdId: 'h1', name: 'milk', state: 'pending' },
    ]);
  });
});

describe('triggers', () => {
  function makeSource() {
    const listeners: Record<string, (e: MessageEvent<string>) => void> = {};
    const source = {
      onopen: null as null | (() => void),
      onerror: null as null | (() => void),
      addEventListener: (
        type: string,
        fn: (e: MessageEvent<string>) => void,
      ) => {
        listeners[type] = fn;
      },
      close: vi.fn(),
    };
    return { source, listeners };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));

  function start(
    handler: (path: string) => unknown = (path) =>
      path.startsWith('/api/sync') ? snapshot() : undefined,
  ) {
    const { source, listeners } = makeSource();
    const ctx = makeEngine(handler);
    const engine = new SyncEngine({
      request: ctx.request as never,
      sleep: ctx.sleep,
      createEventSource: () => source as unknown as EventSource,
    });
    engine.start();
    return { engine, source, listeners, request: ctx.request };
  }

  it('pulls on start, online, and focus', async () => {
    const { engine, request } = start();
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    await settle();
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(request).toHaveBeenCalledTimes(3);
    engine.stop();
  });

  it('flushes queued changes on start', async () => {
    await saveList('A');
    const { engine, request } = start();
    await settle();
    expect(writes(request)).toHaveLength(1);
    engine.stop();
  });

  it('pulls on an SSE changed event with a higher version only', async () => {
    await setMeta('cursor', 5);
    const { engine, listeners, request } = start(() =>
      snapshot({ version: 5 }),
    );
    await settle();
    request.mockClear();
    listeners.changed!({ data: '5' } as MessageEvent<string>);
    await settle();
    expect(request).not.toHaveBeenCalled();
    listeners.changed!({ data: '6' } as MessageEvent<string>);
    await settle();
    expect(request).toHaveBeenCalledWith('/api/sync?since=5');
    engine.stop();
  });

  it('pulls on a bare numeric SSE payload as the server sends it', async () => {
    await setMeta('cursor', 5);
    const { engine, listeners, request } = start(() =>
      snapshot({ version: 5 }),
    );
    await settle();
    request.mockClear();
    listeners.changed!({ data: '42' } as MessageEvent<string>);
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('/api/sync?since=5');
    engine.stop();
  });

  it('ignores malformed SSE payloads', async () => {
    await setMeta('cursor', 5);
    const { engine, listeners, request } = start(() =>
      snapshot({ version: 5 }),
    );
    await settle();
    request.mockClear();
    listeners.changed!({ data: 'nope' } as MessageEvent<string>);
    listeners.changed!({ data: '' } as MessageEvent<string>);
    listeners.changed!({ data: '{"version":6}' } as MessageEvent<string>);
    // Number(' 6 ') coerces to 6 (> cursor 5), so only the digits-only guard blocks it.
    listeners.changed!({ data: ' 6 ' } as MessageEvent<string>);
    await settle();
    expect(request).not.toHaveBeenCalled();
    engine.stop();
  });

  it('reports a disconnected stream as offline and its reopening as recovery', async () => {
    const { engine, source, request } = start();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    source.onerror!();
    expect(isOnline()).toBe(false);
    source.onopen!();

    expect(isOnline()).toBe(true);
    engine.stop();
    expect(source.onerror).toBeNull();
    expect(source.onopen).toBeNull();
  });

  it('pulls when the event stream (re)opens', async () => {
    const { engine, source, request } = start();
    await settle();
    request.mockClear();
    source.onopen!();
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    engine.stop();
  });

  it('stop closes the stream and removes the window listeners', async () => {
    const { engine, source, request } = start();
    await settle();
    request.mockClear();
    engine.stop();
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(source.close).toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('start is idempotent', async () => {
    const { engine, request } = start();
    engine.start();
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    engine.stop();
  });
});

describe('item updates', () => {
  const rowOf = (id: string, over: Partial<ListItem> = {}): ListItem => ({
    ...item(id, 'l1'),
    itemRevision: 14,
    ...over,
  });
  const response = (
    mutationId: string,
    row: ListItem,
    over: Partial<ItemMutationResponse> = {},
  ): ItemMutationResponse => ({
    mutationId,
    item: row,
    itemRevision: row.itemRevision,
    version: 40,
    appliedFields: [],
    conflicts: [],
    replayed: false,
    ...over,
  });
  // Answers with the id of the mutation actually sent, as the server does.
  const accepted =
    (row: ListItem, over: Partial<ItemMutationResponse> = {}) =>
    (init?: { body?: unknown }) =>
      response((init?.body as { mutationId: string }).mutationId, row, over);
  const rejected = (code: string, row: ListItem, status = 409): ApiError =>
    new ApiError(status, {
      error: { code, message: 'x' },
      item: row,
      itemRevision: row.itemRevision,
      version: 40,
    });
  const CROSSED_AT = '2026-01-02T00:00:00.000Z';
  // The server's answer to a cross-off applied on top of base revision 14.
  const crossedRow = (id: string, over: Partial<ListItem> = {}) =>
    rowOf(id, { crossedOffAt: CROSSED_AT, itemRevision: 15, ...over });
  const crossOff = (id: string) =>
    saveItem('l1', { name: id, crossedOff: true }, id);
  const rename = (id: string, name: string) =>
    saveItem('l1', { name, crossedOff: true }, id);
  const queued = async () => await db.outbox.toArray();
  const bodies = (request: ReturnType<typeof vi.fn>) =>
    writes(request).map(([, init]) => init.body);

  it('sends the persisted patch with its item, base revision, and mutation id', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const [entry] = await queued();
    const { engine, request } = makeEngine(() =>
      accepted(crossedRow('i1'), { appliedFields: ['crossedOff'] }),
    );
    await engine.flush();
    expect(request).toHaveBeenCalledWith('/api/lists/l1/items/i1', {
      method: 'PUT',
      body: {
        mutationId: entry!.mutation.id,
        baseItemRevision: 14,
        changes: { crossedOff: true },
      },
    });
  });

  it('takes the accepted item and its revision but leaves the household cursor alone', async () => {
    await setMeta('cursor', 3);
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const server = rowOf('i1', {
      crossedOffAt: '2026-01-02T00:00:00.000Z',
      itemRevision: 15,
      version: 40,
    });
    const { engine } = makeEngine(() =>
      accepted(server, { appliedFields: ['crossedOff'] }),
    );
    await engine.flush();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.get('i1')).toEqual(server);
    expect(await getMeta('cursor')).toBe(3);
  });

  it('settles a fresh response that applies nothing when the item already holds the attempted value', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const server = rowOf('i1', { crossedOffAt: '2026-01-02T00:00:00.000Z' });
    const { engine, request } = makeEngine(() => accepted(server));
    await engine.flush();
    expect(writes(request)).toHaveLength(1);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.get('i1')).toEqual(server);
  });

  it('settles an accepted rename even when refreshing the saved names fails', async () => {
    const refresh = vi
      .spyOn(suggestions, 'refreshSuggestions')
      .mockRejectedValue(new Error('offline'));
    await db.items.put(rowOf('i1'));
    await rename('i1', 'Renamed');
    const server = crossedRow('i1', { name: 'Renamed', itemRevision: 15 });
    const { engine } = makeEngine(() =>
      accepted(server, { appliedFields: ['name'] }),
    );
    await expect(engine.flush()).resolves.toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.get('i1')).toEqual(server);
    refresh.mockRestore();
  });

  it('sends the next edit of an item only after the first is accepted, based on the returned revision', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    await rename('i1', 'Renamed');
    const { engine, request } = makeEngine(() =>
      writes(request).length === 1
        ? accepted(crossedRow('i1'), { appliedFields: ['crossedOff'] })
        : accepted(crossedRow('i1', { name: 'Renamed', itemRevision: 16 }), {
            appliedFields: ['name'],
          }),
    );
    await engine.flush();
    expect(bodies(request)).toMatchObject([
      { baseItemRevision: 14, changes: { crossedOff: true } },
      { baseItemRevision: 15, changes: { name: 'Renamed' } },
    ]);
  });

  it('retries after a failure with the same mutation id and identical payload', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const results = [
      new ApiError(503),
      new TypeError('offline'),
      accepted(crossedRow('i1'), { appliedFields: ['crossedOff'] }),
    ];
    const { engine, request } = makeEngine(() => results.shift());
    await engine.flush();
    const sent = bodies(request);
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]).toEqual(sent[0]);
  });

  it('keeps the same payload across a reload of the queue', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const reopened = new PantryDb();
    const [stored] = await reopened.outbox.toArray();
    reopened.close();
    const { engine, request } = makeEngine(() =>
      accepted(crossedRow('i1'), { appliedFields: ['crossedOff'] }),
    );
    await engine.flush();
    expect(bodies(request)[0]).toEqual({
      mutationId: stored!.mutation.id,
      baseItemRevision: 14,
      changes: { crossedOff: true },
    });
  });

  it('keeps the attempted value of an accepted conflict, shows the server value, and does not retry', async () => {
    await db.items.put(rowOf('i1'));
    await rename('i1', 'Offline name');
    const [entry] = await queued();
    const server = rowOf('i1', {
      name: 'Online name',
      crossedOffAt: '2026-01-02T00:00:00.000Z',
      itemRevision: 16,
    });
    const conflicts: ItemMutationResponse['conflicts'] = [
      {
        field: 'name',
        attemptedValue: 'Offline name',
        serverValue: 'Online name',
      },
    ];
    const { engine, request } = makeEngine(() =>
      accepted(server, { conflicts, appliedFields: ['crossedOff'] }),
    );
    await engine.flush();
    await engine.flush();
    expect(writes(request)).toHaveLength(1);
    expect(await db.outbox.count()).toBe(0);
    expect((await db.items.get('i1'))?.name).toBe('Online name');
    const reopened = new PantryDb();
    const records = await reopened.itemConflicts.toArray();
    reopened.close();
    expect(records).toMatchObject([
      { mutationId: entry!.mutation.id, itemId: 'i1', listId: 'l1', conflicts },
    ]);
  });

  it.each([
    ['BASE_VERSION_EXPIRED'],
    ['BASE_VERSION_AHEAD'],
    ['MUTATION_ID_REUSED'],
  ])(
    'blocks the edit on %s, keeps its whole patch, and refreshes the item',
    async (code) => {
      await db.items.put(rowOf('i1'));
      await crossOff('i1');
      const [entry] = await queued();
      const server = rowOf('i1', { name: 'Server name', itemRevision: 20 });
      const { engine, request, onError } = makeEngine(() =>
        rejected(code, server),
      );
      await engine.flush();
      await engine.flush();
      expect(writes(request)).toHaveLength(1);
      expect(onError).not.toHaveBeenCalled();
      expect(await queued()).toEqual([
        {
          seq: entry!.seq,
          mutation: entry!.mutation,
          blocked: { reason: code, status: 409, serverItemRevision: 20 },
        },
      ]);
      expect(await db.items.get('i1')).toEqual(server);
    },
  );

  it('blocks later edits of the same item but still sends other items', async () => {
    await db.items.put(rowOf('i1'));
    await db.items.put(rowOf('i2'));
    await crossOff('i1');
    await rename('i1', 'Renamed');
    await crossOff('i2');
    const { engine, request } = makeEngine((path) =>
      path.endsWith('/i1')
        ? rejected('BASE_VERSION_EXPIRED', rowOf('i1', { itemRevision: 20 }))
        : accepted(crossedRow('i2'), { appliedFields: ['crossedOff'] }),
    );
    await engine.flush();
    expect(writes(request).map(([path]) => path)).toEqual([
      '/api/lists/l1/items/i1',
      '/api/lists/l1/items/i2',
    ]);
    expect((await queued()).map((e) => e.mutation.kind)).toEqual([
      'updateItem',
      'updateItem',
    ]);
    expect(await db.items.get('i2')).toMatchObject({ itemRevision: 15 });
  });

  it('keeps the patch blocked after another status and refreshes everything with a full pull', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const server = rowOf('i1', { name: 'Server name', itemRevision: 16 });
    const { engine, request, onError } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ items: [server] })
        : new ApiError(404),
    );
    await engine.flush();
    expect(request).toHaveBeenCalledWith('/api/sync?since=0');
    expect(onError).not.toHaveBeenCalled();
    expect(await queued()).toMatchObject([
      {
        mutation: { kind: 'updateItem', changes: { crossedOff: true } },
        blocked: { reason: 'rejected', status: 404 },
      },
    ]);
    expect(await db.items.get('i1')).toEqual(server);
  });

  it('keeps the validation details of a 400 with the patch across a reload', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const details = [
      { path: 'changes.name', message: 'Must be 1 to 200 characters.' },
    ];
    const { engine } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ items: [rowOf('i1')] })
        : new ApiError(400, {
            error: { code: 'validation_failed', message: 'x', details },
          }),
    );
    await engine.flush();
    const reopened = new PantryDb();
    const stored = await reopened.outbox.toArray();
    reopened.close();
    expect(stored).toMatchObject([
      {
        mutation: { kind: 'updateItem', changes: { crossedOff: true } },
        blocked: { reason: 'rejected', status: 400, details },
      },
    ]);
  });

  it('keeps the patch queued and blocked on 403', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const { engine, onError } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ items: [rowOf('i1')] })
        : new ApiError(403),
    );
    await engine.flush();
    expect(onError).not.toHaveBeenCalled();
    expect(await queued()).toMatchObject([
      {
        mutation: { changes: { crossedOff: true } },
        blocked: { reason: 'rejected', status: 403 },
      },
    ]);
  });

  it('lets a pull refresh an item whose edit is blocked', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const { engine } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({
            items: [rowOf('i1', { name: 'Newer', itemRevision: 30 })],
          })
        : rejected('BASE_VERSION_EXPIRED', rowOf('i1', { itemRevision: 20 })),
    );
    await engine.flush();
    await engine.pull();
    expect(await db.items.get('i1')).toMatchObject({
      name: 'Newer',
      itemRevision: 30,
    });
  });

  // Each case turns the one valid answer to the first edit (`crossedOff: true` on base 14) into a bad 2xx body.
  const omit = (key: keyof ItemMutationResponse) => (v: ItemMutationResponse) =>
    Object.fromEntries(Object.entries(v).filter(([k]) => k !== key));
  const withItem =
    (over: Partial<ListItem>, top: Partial<ItemMutationResponse> = {}) =>
    (v: ItemMutationResponse) => ({
      ...v,
      ...top,
      item: { ...v.item, ...over },
    });
  const withTop =
    (over: Record<string, unknown>) => (v: ItemMutationResponse) => ({
      ...v,
      ...over,
    });
  // Server value kept for crossedOff: nothing applied, item still uncrossed.
  const conflicted = (conflicts: unknown) =>
    withItem(
      { crossedOffAt: null },
      {
        appliedFields: [],
        conflicts: conflicts as ItemMutationResponse['conflicts'],
      },
    );
  const crossedConflict = {
    field: 'crossedOff',
    attemptedValue: true,
    serverValue: false,
  };
  const invalidBodies: Array<[string, (v: ItemMutationResponse) => unknown]> = [
    ['empty', () => undefined],
    ['non-object', () => 'ok'],
    ['without an item', omit('item')],
    ['without conflicts', omit('conflicts')],
    ['without a mutation id', omit('mutationId')],
    ['without an item revision', omit('itemRevision')],
    ['without a household version', omit('version')],
    ['without applied fields', omit('appliedFields')],
    ['without replayed', omit('replayed')],
    ['another mutation id', withTop({ mutationId: 'someone-else' })],
    ['another item id', withItem({ id: 'i2' })],
    ['another list id', withItem({ listId: 'l2' })],
    ['a deleted item', withItem({ deletedAt: '2026-01-03T00:00:00.000Z' })],
    ['a revision that disagrees with the item', withTop({ itemRevision: 16 })],
    ['a zero revision', withItem({ itemRevision: 0 }, { itemRevision: 0 })],
    [
      'a fractional revision',
      withItem({ itemRevision: 15.5 }, { itemRevision: 15.5 }),
    ],
    [
      'an unsafe revision',
      withItem(
        { itemRevision: Number.MAX_SAFE_INTEGER + 1 },
        { itemRevision: Number.MAX_SAFE_INTEGER + 1 },
      ),
    ],
    [
      'a revision below the submitted base',
      withItem({ itemRevision: 13 }, { itemRevision: 13 }),
    ],
    [
      'applied fields without a revision advance',
      withItem({ itemRevision: 14 }, { itemRevision: 14 }),
    ],
    ['a negative household version', withTop({ version: -1 })],
    ['a fractional household version', withTop({ version: 40.5 })],
    ['a string household version', withTop({ version: '40' })],
    [
      'an unsafe household version',
      withTop({ version: Number.MAX_SAFE_INTEGER + 1 }),
    ],
    ['a version below the item version', withItem({ version: 41 })],
    ['applied fields that are not an array', withTop({ appliedFields: 'x' })],
    ['an unknown applied field', withTop({ appliedFields: ['version'] })],
    [
      'an applied field that was not patched',
      withTop({ appliedFields: ['name'] }),
    ],
    [
      'a duplicated applied field',
      withTop({ appliedFields: ['crossedOff', 'crossedOff'] }),
    ],
    [
      'an applied value the item does not have',
      withItem({ crossedOffAt: null }),
    ],
    ['a non-boolean replayed', withTop({ replayed: 'false' })],
    ['conflicts that are not an array', withTop({ conflicts: {} })],
    ['a null conflict', conflicted([null])],
    [
      'an unknown conflict field',
      conflicted([{ ...crossedConflict, field: 'id' }]),
    ],
    [
      'a conflict with a mistyped attempted value',
      conflicted([{ ...crossedConflict, attemptedValue: 'true' }]),
    ],
    [
      'a conflict with a mistyped server value',
      conflicted([{ ...crossedConflict, serverValue: 'false' }]),
    ],
    [
      'a conflict for a field that was not patched',
      conflicted([{ field: 'name', attemptedValue: 'x', serverValue: 'i1' }]),
    ],
    [
      'a conflict whose attempted value was not submitted',
      conflicted([{ ...crossedConflict, attemptedValue: false }]),
    ],
    [
      'a conflict whose server value is not the item value',
      conflicted([{ ...crossedConflict, serverValue: true }]),
    ],
    ['a duplicated conflict', conflicted([crossedConflict, crossedConflict])],
    [
      'a conflict on an applied field',
      withTop({ conflicts: [{ ...crossedConflict, serverValue: true }] }),
    ],
    [
      'a submitted field that is neither applied nor conflicted and still differs, on an unchanged revision',
      withItem(
        { crossedOffAt: null, itemRevision: 14 },
        { appliedFields: [], conflicts: [], itemRevision: 14 },
      ),
    ],
    [
      'a submitted field that is neither applied nor conflicted and still differs, on an advanced revision',
      withItem({ crossedOffAt: null }, { appliedFields: [], conflicts: [] }),
    ],
  ];

  it.each(invalidBodies)(
    'keeps the edit queued, unchanged, and unsent dependents held on a 2xx with %s, then settles on a valid one',
    async (_name, makeInvalid) => {
      await db.items.put(rowOf('i1'));
      await crossOff('i1');
      await rename('i1', 'Renamed');
      const [first] = await queued();
      const before = await db.items.get('i1');
      const valid = response(
        first!.mutation.id,
        rowOf('i1', {
          crossedOffAt: '2026-01-02T00:00:00.000Z',
          itemRevision: 15,
        }),
        { appliedFields: ['crossedOff'] },
      );
      const invalid = makeInvalid(valid);
      const results: unknown[] = [
        invalid,
        invalid,
        valid,
        accepted(rowOf('i1', { name: 'Renamed', itemRevision: 16 }), {
          appliedFields: ['name'],
        }),
      ];
      let attempts = 0;
      const { engine, request, sleep } = makeEngine(() => results.shift());
      sleep.mockImplementation(async () => {
        attempts += 1;
        // Inspect the queue while the invalid responses are being retried.
        if (attempts <= 2) {
          const entries = await queued();
          expect(entries).toHaveLength(2);
          expect(entries[0]).toEqual({
            seq: first!.seq,
            mutation: first!.mutation,
          });
          expect(entries[1]!.mutation).toMatchObject({
            baseItemRevision: 14,
            changes: { name: 'Renamed' },
          });
          expect(writes(request)).toHaveLength(attempts);
          expect(await db.items.get('i1')).toEqual(before);
          expect(await db.itemConflicts.count()).toBe(0);
        }
      });
      await engine.flush();
      const sent = bodies(request) as Array<{ mutationId: string }>;
      expect(sent).toHaveLength(4);
      expect(sent[1]).toEqual(sent[0]);
      expect(sent[2]).toEqual(sent[0]);
      expect(sent[0]!.mutationId).toBe(first!.mutation.id);
      expect(sent[3]).toMatchObject({
        baseItemRevision: 15,
        changes: { name: 'Renamed' },
      });
      expect(await db.outbox.count()).toBe(0);
    },
  );

  it('keeps an unconfirmed update unblocked and unsettled when the engine stops retrying', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const { engine, onError, sleep } = makeEngine(() => undefined);
    sleep.mockImplementation(async () => engine.stop());
    await engine.flush();
    expect(onError).not.toHaveBeenCalled();
    expect(await queued()).toMatchObject([
      { mutation: { kind: 'updateItem', changes: { crossedOff: true } } },
    ]);
    expect((await queued())[0]!.blocked).toBeUndefined();
    expect(await db.itemConflicts.count()).toBe(0);
    expect(await db.items.get('i1')).toMatchObject({ itemRevision: 14 });
  });

  it('pauses on 401 without blocking the edit', async () => {
    await db.items.put(rowOf('i1'));
    await crossOff('i1');
    const { engine, onAuthRequired } = makeEngine(() => new ApiError(401));
    await engine.flush();
    expect(onAuthRequired).toHaveBeenCalledTimes(1);
    expect((await queued())[0]!.blocked).toBeUndefined();
  });
});

describe('list updates', () => {
  const rowOf = (
    id: string,
    over: Partial<ShoppingList> = {},
  ): ShoppingList => ({
    ...list(id, 'Market'),
    favorite: false,
    color: null,
    listRevision: 4,
    ...over,
  });
  const response = (
    mutationId: string,
    row: ShoppingList,
    over: Partial<ListMutationResponse> = {},
  ): ListMutationResponse => ({
    mutationId,
    list: row,
    listRevision: row.listRevision,
    version: row.version,
    appliedFields: [],
    conflicts: [],
    replayed: false,
    ...over,
  });
  // Answers with the id of the mutation actually sent, as the server does.
  const accepted =
    (row: ShoppingList, over: Partial<ListMutationResponse> = {}) =>
    (init?: { body?: unknown }) =>
      response((init?.body as { mutationId: string }).mutationId, row, over);
  const rejected = (code: string, row?: ShoppingList, status = 409): ApiError =>
    new ApiError(status, {
      error: { code, message: 'x' },
      ...(row && { list: row }),
    });
  const server = (over: Partial<ShoppingList> = {}) =>
    rowOf('l1', { version: 40, listRevision: 5, ...over });
  const queued = async () => await db.outbox.toArray();
  const bodies = (request: ReturnType<typeof vi.fn>) =>
    writes(request).map(([, init]) => init.body);
  const changedField = (init?: { body?: unknown }) =>
    (init?.body as { changes?: Record<string, unknown> } | undefined)?.changes;

  beforeEach(async () => {
    await db.lists.put(rowOf('l1'));
  });

  it('sends the persisted patch with its list, base revision, and mutation id', async () => {
    await saveListFields('l1', { color: 'red' });
    const [entry] = await queued();
    const { engine, request } = makeEngine(() =>
      accepted(server({ color: 'red' }), { appliedFields: ['color'] }),
    );

    await engine.flush();

    expect(request).toHaveBeenCalledWith('/api/lists/l1', {
      method: 'PUT',
      body: {
        mutationId: entry!.mutation.id,
        baseListRevision: 4,
        changes: { color: 'red' },
      },
    });
  });

  it('takes the accepted list and its revision but leaves the household cursor alone', async () => {
    await setMeta('cursor', 3);
    await saveListFields('l1', { favorite: true });
    const row = server({ favorite: true });
    const { engine } = makeEngine(() =>
      accepted(row, { appliedFields: ['favorite'] }),
    );

    await engine.flush();

    expect(await db.outbox.count()).toBe(0);
    expect(await db.lists.get('l1')).toEqual(row);
    expect(await getMeta('cursor')).toBe(3);
  });

  it('sends each field of one edit as its own request', async () => {
    await saveListFields('l1', { favorite: true, color: 'teal' });
    const { engine, request } = makeEngine((_path, init) =>
      changedField(init)?.favorite !== undefined
        ? accepted(server({ favorite: true }), { appliedFields: ['favorite'] })
        : accepted(server({ favorite: true, color: 'teal', listRevision: 6 }), {
            appliedFields: ['color'],
          }),
    );

    await engine.flush();

    expect(bodies(request)).toMatchObject([
      { baseListRevision: 4, changes: { favorite: true } },
      { baseListRevision: 4, changes: { color: 'teal' } },
    ]);
  });

  it('bases the next edit of an applied field on the returned revision and leaves other fields on their base', async () => {
    await saveListFields('l1', { color: 'red' });
    await saveList('Bulk', 'l1');
    await saveListFields('l1', { color: 'blue' });
    const { engine, request } = makeEngine((_path, init) => {
      const changes = changedField(init);
      if (changes?.color === 'red') {
        return accepted(server({ color: 'red' }), { appliedFields: ['color'] });
      }
      if (changes?.name) {
        return accepted(server({ name: 'Bulk', listRevision: 6 }), {
          appliedFields: ['name'],
        });
      }
      return accepted(server({ color: 'blue', listRevision: 7 }), {
        appliedFields: ['color'],
      });
    });

    await engine.flush();

    expect(bodies(request)).toMatchObject([
      { baseListRevision: 4, changes: { color: 'red' } },
      { baseListRevision: 4, changes: { name: 'Bulk' } },
      { baseListRevision: 5, changes: { color: 'blue' } },
    ]);
  });

  it('retries after a failure with the same mutation id and identical payload', async () => {
    await saveListFields('l1', { color: 'red' });
    const results = [
      new ApiError(503),
      new TypeError('offline'),
      accepted(server({ color: 'red' }), { appliedFields: ['color'] }),
    ];
    const { engine, request } = makeEngine(() => results.shift());

    await engine.flush();

    const sent = bodies(request);
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]).toEqual(sent[0]);
    expect(await db.outbox.count()).toBe(0);
  });

  it('keeps the same payload across a reload of the queue', async () => {
    await saveListFields('l1', { color: 'red' });
    const reopened = new PantryDb();
    const [stored] = await reopened.outbox.toArray();
    reopened.close();
    const { engine, request } = makeEngine(() =>
      accepted(server({ color: 'red' }), { appliedFields: ['color'] }),
    );

    await engine.flush();

    expect(bodies(request)[0]).toEqual({
      mutationId: stored!.mutation.id,
      baseListRevision: 4,
      changes: { color: 'red' },
    });
  });

  it('retries the same mutation when a 2xx body cannot confirm the edit', async () => {
    await saveListFields('l1', { color: 'red' });
    const results = [
      undefined,
      { mutationId: 'someone-else' },
      accepted(server({ color: 'red' }), { appliedFields: ['color'] }),
    ];
    const { engine, request, onError, sleep } = makeEngine(() =>
      results.shift(),
    );

    await engine.flush();

    const sent = bodies(request);
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual(sent[0]);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
    expect(await db.lists.get('l1')).toMatchObject({ color: 'red' });
  });

  it('keeps an unconfirmed edit queued and shown while a bad 2xx is retried', async () => {
    await saveListFields('l1', { color: 'red' });
    const { engine, sleep } = makeEngine(() => undefined);
    sleep.mockImplementation(async () => engine.stop());

    await engine.flush();

    expect(await queued()).toMatchObject([
      { mutation: { kind: 'updateList', changes: { color: 'red' } } },
    ]);
    expect(await db.listConflicts.count()).toBe(0);
    expect(await db.lists.get('l1')).toMatchObject({
      color: 'red',
      listRevision: 4,
    });
  });

  it('settles a replayed outcome although the list has moved on since', async () => {
    await saveListFields('l1', { color: 'red' });
    const moved = server({ color: 'green', listRevision: 9, version: 50 });
    const { engine } = makeEngine(() =>
      accepted(moved, { appliedFields: ['color'], replayed: true }),
    );

    await engine.flush();

    expect(await db.outbox.count()).toBe(0);
    expect(await db.lists.get('l1')).toEqual(moved);
    expect(await db.listConflicts.count()).toBe(0);
  });

  it('keeps the attempted value of a lost field for review, shows the server value, and does not retry', async () => {
    await saveList('Offline name', 'l1');
    const { engine, request } = makeEngine(() =>
      accepted(server({ name: 'Online name' }), {
        conflicts: [
          {
            field: 'name',
            attemptedValue: 'Offline name',
            serverValue: 'Online name',
          },
        ],
      }),
    );

    await engine.flush();
    await engine.flush();

    expect(writes(request)).toHaveLength(1);
    expect(await db.outbox.count()).toBe(0);
    expect((await db.lists.get('l1'))?.name).toBe('Online name');
    expect(await db.listConflicts.toArray()).toMatchObject([
      {
        key: 'l1:name',
        kind: 'conflict',
        attemptedValue: 'Offline name',
        serverValue: 'Online name',
      },
    ]);
  });

  it.each(['BASE_VERSION_EXPIRED', 'BASE_VERSION_AHEAD', 'MUTATION_ID_REUSED'])(
    'takes a list edit rejected with %s out of the queue into review and refreshes the list',
    async (code) => {
      await saveListFields('l1', { color: 'red' });
      const { engine, request, onError } = makeEngine(() =>
        rejected(code, server({ color: 'blue', listRevision: 9 })),
      );

      await engine.flush();
      await engine.flush();

      expect(writes(request)).toHaveLength(1);
      expect(request).not.toHaveBeenCalledWith('/api/sync?since=0');
      expect(onError).not.toHaveBeenCalled();
      expect(await db.outbox.count()).toBe(0);
      expect(await db.listConflicts.toArray()).toMatchObject([
        {
          key: 'l1:color',
          kind: 'blocked',
          attemptedValue: 'red',
          reason: code,
          status: 409,
          serverListRevision: 9,
        },
      ]);
      expect(await db.lists.get('l1')).toMatchObject({
        color: 'blue',
        listRevision: 9,
      });
    },
  );

  it('holds later edits of a rejected field but still sends another field of the same list', async () => {
    await saveListFields('l1', { color: 'red' });
    await saveListFields('l1', { color: 'blue' });
    await saveListFields('l1', { favorite: true });
    const { engine, request } = makeEngine((_path, init) =>
      changedField(init)?.color !== undefined
        ? rejected('BASE_VERSION_EXPIRED', server({ listRevision: 9 }))
        : accepted(server({ favorite: true, listRevision: 10 }), {
            appliedFields: ['favorite'],
          }),
    );

    await engine.flush();

    expect(bodies(request)).toMatchObject([
      { changes: { color: 'red' } },
      { changes: { favorite: true } },
    ]);
    expect(await queued()).toMatchObject([
      { mutation: { changes: { color: 'blue' }, baseListRevision: 4 } },
    ]);
    expect(await db.lists.get('l1')).toMatchObject({
      color: null,
      favorite: true,
      listRevision: 10,
    });
  });

  it('keeps the validation details of a 400 with the review entry', async () => {
    await saveList('Bulk', 'l1');
    const details = [
      { path: 'changes.name', message: 'Must be 1 to 100 characters.' },
    ];
    const { engine } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ lists: [server()] })
        : new ApiError(400, {
            error: { code: 'validation_failed', message: 'x', details },
          }),
    );

    await engine.flush();

    expect(await db.outbox.count()).toBe(0);
    expect(await db.listConflicts.toArray()).toMatchObject([
      {
        key: 'l1:name',
        kind: 'blocked',
        attemptedValue: 'Bulk',
        reason: 'rejected',
        status: 400,
        details,
      },
    ]);
  });

  it('refreshes everything with a full pull when the rejection carries no list', async () => {
    await saveListFields('l1', { color: 'red' });
    const fresh = server({ color: 'blue', listRevision: 8 });
    const { engine, request } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ lists: [fresh] })
        : rejected('BASE_VERSION_AHEAD'),
    );

    await engine.flush();

    expect(request).toHaveBeenCalledWith('/api/sync?since=0');
    expect(await db.listConflicts.toArray()).toMatchObject([
      { key: 'l1:color', reason: 'BASE_VERSION_AHEAD' },
    ]);
    expect((await db.listConflicts.toArray())[0]).not.toHaveProperty(
      'serverListRevision',
    );
    expect(await db.lists.get('l1')).toEqual(fresh);
  });

  it('lets deletion win on 404: drops the edit without a review entry and pulls', async () => {
    await saveListFields('l1', { color: 'red' });
    const { engine, request, onError } = makeEngine((path) =>
      path.startsWith('/api/sync') ? snapshot() : new ApiError(404),
    );

    await engine.flush();

    expect(request).toHaveBeenCalledWith('/api/sync?since=0');
    expect(onError).not.toHaveBeenCalled();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.listConflicts.count()).toBe(0);
    expect(await db.lists.get('l1')).toBeUndefined();
  });

  it('pauses on 401 and keeps the edit queued without a review entry', async () => {
    await saveListFields('l1', { color: 'red' });
    const { engine, onAuthRequired } = makeEngine(() => new ApiError(401));

    await engine.flush();

    expect(onAuthRequired).toHaveBeenCalledTimes(1);
    expect(await db.outbox.count()).toBe(1);
    expect(await db.listConflicts.count()).toBe(0);
  });

  it('sends favourite and colour set on a not-yet-synced list inside its create', async () => {
    const id = await saveList('Fresh');
    await saveListFields(id, { favorite: true, color: 'teal' });
    const { engine, request } = makeEngine(() => undefined);

    await engine.flush();

    expect(writes(request).map(([path]) => path)).toEqual([
      `/api/lists/${id}`,
      `/api/lists/${id}`,
    ]);
    const [, upsert] = bodies(request) as Array<Record<string, unknown>>;
    expect(upsert).toMatchObject({
      name: 'Fresh',
      favorite: true,
      color: 'teal',
    });
    expect(upsert).not.toHaveProperty('changes');
    expect(await db.outbox.count()).toBe(0);
  });

  it('keeps a field with a queued edit when a pull brings the server row', async () => {
    await saveListFields('l1', { color: 'red' });
    const { engine } = makeEngine(() =>
      snapshot({
        lists: [
          server({
            name: 'Server',
            color: 'blue',
            favorite: true,
            listRevision: 6,
          }),
        ],
      }),
    );

    await engine.pull();

    expect(await db.lists.get('l1')).toMatchObject({
      name: 'Server',
      color: 'red',
      favorite: true,
      listRevision: 6,
    });
  });

  it('lets a pull refresh a field whose edit waits for review', async () => {
    await saveListFields('l1', { color: 'red' });
    const { engine } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ lists: [server({ color: 'green', listRevision: 12 })] })
        : rejected('BASE_VERSION_EXPIRED', server({ listRevision: 9 })),
    );

    await engine.flush();
    await engine.pull();

    expect(await db.lists.get('l1')).toMatchObject({
      color: 'green',
      listRevision: 12,
    });
  });

  it('stores a pulled row that lacks the new fields with the defaults', async () => {
    const { engine } = makeEngine(() =>
      snapshot({ lists: [list('old', 'Old', 3)] }),
    );

    await engine.pull();

    expect(await db.lists.get('old')).toMatchObject({
      favorite: false,
      color: null,
      listRevision: 1,
    });
  });
});

describe('favourite changes', () => {
  const rowOf = (id: string, over: Partial<ListItem> = {}): ListItem => ({
    ...item(id, 'l1'),
    itemRevision: 14,
    ...over,
  });
  const accepted =
    (row: ListItem, over: Partial<ItemMutationResponse> = {}) =>
    (init?: { body?: unknown }): ItemMutationResponse => ({
      mutationId: (init?.body as { mutationId: string }).mutationId,
      item: row,
      itemRevision: row.itemRevision,
      version: 40,
      appliedFields: [],
      conflicts: [],
      replayed: false,
      ...over,
    });
  const refused = (status: number, code: string, row?: ListItem) =>
    new ApiError(status, {
      error: { code, message: 'x' },
      ...(row && { item: row, itemRevision: row.itemRevision, version: 40 }),
    });
  const queuedMutation = async (): Promise<UpdateItemMutation> =>
    (await db.outbox.toArray())[0]!.mutation as UpdateItemMutation;

  it('sends the favourite with the action time captured when it was tapped', async () => {
    await db.items.put(rowOf('i1'));
    await saveFavorite('i1', true);
    const queued = await queuedMutation();
    const server = rowOf('i1', { favorite: true, itemRevision: 15 });
    const { engine, request } = makeEngine(() =>
      accepted(server, { appliedFields: ['favorite'] }),
    );
    await engine.flush();
    expect(request).toHaveBeenCalledWith('/api/lists/l1/items/i1', {
      method: 'PUT',
      body: {
        mutationId: queued.id,
        baseItemRevision: 14,
        changes: { favorite: true },
        favoriteChangedAt: queued.favoriteChangedAt,
      },
    });
    expect(queued.favoriteChangedAt).toEqual(expect.any(String));
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.get('i1')).toEqual(server);
  });

  it('refreshes the cached saved names once a queued rename is accepted, so the old name is gone', async () => {
    await db.items.put(rowOf('i1', { name: 'Milk' }));
    await db.suggestions.put({
      name: 'Milk',
      nameKey: 'milk',
      useCount: 3,
      lastUsedAt: '2026-01-01T00:00:00.000Z',
    });
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            suggestions: [
              {
                name: 'Oat Milk',
                useCount: 3,
                lastUsedAt: '2026-01-02T00:00:00.000Z',
              },
            ],
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetchSpy);
    await db.outbox.add({
      mutation: {
        id: 'm1',
        kind: 'updateItem',
        listId: 'l1',
        itemId: 'i1',
        baseItemRevision: 14,
        changes: { name: 'Oat Milk' },
      } satisfies UpdateItemMutation,
    } as never);
    const { engine } = makeEngine(() =>
      accepted(rowOf('i1', { name: 'Oat Milk', itemRevision: 15 })),
    );

    await engine.flush();

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/suggestions',
      expect.anything(),
    );
    expect((await db.suggestions.toArray()).map((s) => s.name)).toEqual([
      'Oat Milk',
    ]);
    vi.unstubAllGlobals();
  });

  it('refreshes the saved names exactly once for two accepted renames in one flush', async () => {
    await db.items.bulkPut([rowOf('i1'), rowOf('i2')]);
    const refresh = vi
      .spyOn(suggestions, 'refreshSuggestions')
      .mockResolvedValue(undefined as never);
    for (const [id, name] of [
      ['i1', 'Oat Milk'],
      ['i2', 'Soy Milk'],
    ] as const) {
      await db.outbox.add({
        mutation: {
          id: `m-${id}`,
          kind: 'updateItem',
          listId: 'l1',
          itemId: id,
          baseItemRevision: 14,
          changes: { name },
        } satisfies UpdateItemMutation,
      } as never);
    }
    const { engine } = makeEngine((path) =>
      accepted(
        rowOf(path.endsWith('i1') ? 'i1' : 'i2', {
          name: path.endsWith('i1') ? 'Oat Milk' : 'Soy Milk',
          itemRevision: 15,
        }),
      ),
    );

    await engine.flush();

    expect(await db.outbox.count()).toBe(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    refresh.mockRestore();
  });

  it('does not refresh the saved names after an edit that leaves the name alone', async () => {
    await db.items.put(rowOf('i1'));
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await saveFavorite('i1', true);
    const { engine } = makeEngine(() =>
      accepted(rowOf('i1', { favorite: true, itemRevision: 15 })),
    );

    await engine.flush();

    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('sends an explicit unfavourite as false with its own action time', async () => {
    await db.items.put(rowOf('i1', { favorite: true }));
    await saveFavorite('i1', false);
    const queued = await queuedMutation();
    const { engine, request } = makeEngine(() =>
      accepted(rowOf('i1', { itemRevision: 15 }), {
        appliedFields: ['favorite'],
      }),
    );
    await engine.flush();
    expect(writes(request)[0]![1].body).toEqual({
      mutationId: queued.id,
      baseItemRevision: 14,
      changes: { favorite: false },
      favoriteChangedAt: queued.favoriteChangedAt,
    });
  });

  it('replays the same mutation id and action time after a failed attempt', async () => {
    await db.items.put(rowOf('i1'));
    await saveFavorite('i1', true);
    let calls = 0;
    const server = rowOf('i1', { favorite: true, itemRevision: 15 });
    const { engine, request } = makeEngine(() =>
      ++calls === 1
        ? new Error('offline')
        : accepted(server, { appliedFields: ['favorite'] }),
    );
    await engine.flush();
    const [first, second] = writes(request).map(([, init]) => init.body);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ favoriteChangedAt: expect.any(String) });
  });

  it('sends no favourite intent for a rename of a favourite', async () => {
    await db.items.put(rowOf('i1', { favorite: true }));
    await saveItem('l1', { name: 'Renamed', crossedOff: false }, 'i1');
    const queued = await queuedMutation();
    const { engine, request } = makeEngine(() =>
      accepted(
        rowOf('i1', { name: 'Renamed', favorite: true, itemRevision: 15 }),
        {
          appliedFields: ['name'],
        },
      ),
    );
    await engine.flush();
    const body = writes(request)[0]![1].body;
    expect(body).toEqual({
      mutationId: queued.id,
      baseItemRevision: 14,
      changes: { name: 'Renamed' },
    });
    expect(body).not.toHaveProperty('favoriteChangedAt');
  });

  it('confirms a superseded favourite as a normal settlement, shows the server value, and records nothing for review', async () => {
    await db.items.put(rowOf('i1'));
    await saveFavorite('i1', true);
    const server = rowOf('i1', { favorite: false });
    const { engine, request, sleep } = makeEngine(() => accepted(server));
    await engine.flush();
    expect(writes(request)).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.itemConflicts.count()).toBe(0);
    expect(await db.items.get('i1')).toEqual(server);
  });

  it('confirms an applied rename and a superseded favourite one after the other without a review entry', async () => {
    await db.items.put(rowOf('i1'));
    await saveItem('l1', { name: 'Renamed', crossedOff: false }, 'i1');
    await saveFavorite('i1', true);
    const renamed = rowOf('i1', { name: 'Renamed', itemRevision: 15 });
    const results = [
      accepted(renamed, { appliedFields: ['name'] }),
      accepted(renamed),
    ];
    const { engine, request } = makeEngine(() => results.shift());
    await engine.flush();
    expect(writes(request)).toHaveLength(2);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.itemConflicts.count()).toBe(0);
    expect(await db.items.get('i1')).toEqual(renamed);
  });

  it('never settles or reviews a response that reports a favourite conflict, and retries the same mutation until a valid answer', async () => {
    await db.items.put(rowOf('i1'));
    await saveFavorite('i1', true);
    const queued = await queuedMutation();
    const server = rowOf('i1', { favorite: false });
    const staleAnswer = accepted(server, {
      conflicts: [
        { field: 'favorite', attemptedValue: true, serverValue: false },
      ],
    });
    const results = [staleAnswer, accepted(server)];
    const { engine, request, sleep } = makeEngine(() => results.shift());
    sleep.mockImplementation(async () => {
      // While the stale answer is being retried, nothing is blocked, recorded or changed.
      expect(await db.itemConflicts.count()).toBe(0);
      expect(await db.outbox.toArray()).toMatchObject([{ mutation: queued }]);
      expect((await db.outbox.toArray())[0]!.blocked).toBeUndefined();
      expect((await db.items.get('i1'))?.favorite).toBe(true);
    });
    await engine.flush();
    const [first, second] = writes(request).map(([, init]) => init.body);
    expect(second).toEqual(first);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.itemConflicts.count()).toBe(0);
    expect(await db.items.get('i1')).toEqual(server);
  });

  it('still records a real name conflict for review when the same edit also lost on favourite', async () => {
    await db.items.put(rowOf('i1'));
    const mutation: UpdateItemMutation = {
      id: 'm1',
      kind: 'updateItem',
      listId: 'l1',
      itemId: 'i1',
      baseItemRevision: 14,
      changes: { name: 'Offline name', favorite: true },
      favoriteChangedAt: '2026-11-13T10:01:30.123Z',
    };
    await db.outbox.add({ mutation } as never);
    const conflicts: ItemMutationResponse['conflicts'] = [
      {
        field: 'name',
        attemptedValue: 'Offline name',
        serverValue: 'Online name',
      },
    ];
    const server = rowOf('i1', { name: 'Online name', favorite: false });
    const { engine } = makeEngine(() => accepted(server, { conflicts }));
    await engine.flush();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.itemConflicts.toArray()).toMatchObject([
      { mutationId: 'm1', itemId: 'i1', conflicts },
    ]);
  });

  it('blocks a favourite on BASE_VERSION_EXPIRED for review, keeping the change and its time', async () => {
    await db.items.put(rowOf('i1'));
    await saveFavorite('i1', true);
    const queued = await queuedMutation();
    const { engine, request, onError } = makeEngine(() =>
      refused(409, 'BASE_VERSION_EXPIRED', rowOf('i1', { itemRevision: 20 })),
    );
    await engine.flush();
    expect(writes(request)).toHaveLength(1);
    expect(await db.outbox.toArray()).toMatchObject([
      {
        mutation: queued,
        blocked: {
          reason: 'BASE_VERSION_EXPIRED',
          status: 409,
          serverItemRevision: 20,
        },
      },
    ]);
    // The row is not shown as a confirmed favourite change.
    expect(await db.items.get('i1')).toMatchObject({
      favorite: false,
      itemRevision: 20,
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('blocks a late favourite of a deleted item for review instead of dropping it', async () => {
    await db.items.put(rowOf('i1'));
    await saveFavorite('i1', true);
    const queued = await queuedMutation();
    const tombstone = rowOf('i1', {
      favorite: false,
      deletedAt: '2026-01-05T00:00:00.000Z',
    });
    const { engine, request, onError } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ full: true, items: [tombstone] })
        : refused(404, 'not_found'),
    );
    await engine.flush();
    expect(writes(request)).toHaveLength(1);
    expect(await db.outbox.toArray()).toMatchObject([
      { mutation: queued, blocked: { reason: 'rejected', status: 404 } },
    ]);
    expect(await db.items.get('i1')).toEqual(tombstone);
    expect(onError).not.toHaveBeenCalled();
  });

  it.each([
    ['without its action time', undefined],
    ['with an unreadable action time', 'not a date'],
  ])(
    'blocks a favourite change %s instead of sending or dropping it',
    async (_case, favoriteChangedAt) => {
      await db.items.put(rowOf('i1'));
      const mutation: UpdateItemMutation = {
        id: 'm1',
        kind: 'updateItem',
        listId: 'l1',
        itemId: 'i1',
        baseItemRevision: 14,
        changes: { favorite: true },
        ...(favoriteChangedAt !== undefined && { favoriteChangedAt }),
      };
      await db.outbox.add({ mutation } as never);
      const { engine, request, onError } = makeEngine(() =>
        snapshot({ full: true, items: [rowOf('i1')] }),
      );
      await engine.flush();
      expect(writes(request)).toEqual([]);
      expect(await db.outbox.toArray()).toMatchObject([
        {
          mutation,
          blocked: { reason: 'missingFavoriteTime', status: 400 },
        },
      ]);
      expect(onError).not.toHaveBeenCalled();
      expect((await db.items.get('i1'))?.favorite).toBe(false);
    },
  );

  it('applies the favourite of pulled items and reports a tombstone as not favourite', async () => {
    await db.items.put(rowOf('gone', { favorite: true }));
    const deletedAt = '2026-01-05T00:00:00.000Z';
    const { engine } = makeEngine(() =>
      snapshot({
        items: [
          { ...item('fav', 'l1'), favorite: true },
          { ...item('plain', 'l1'), favorite: false },
          { ...item('gone', 'l1'), favorite: false, deletedAt },
        ],
      }),
    );
    await engine.pull();
    expect((await db.items.get('fav'))?.favorite).toBe(true);
    expect((await db.items.get('plain'))?.favorite).toBe(false);
    expect(await db.items.get('gone')).toMatchObject({
      favorite: false,
      deletedAt,
    });
  });

  it('keeps a queued favourite on screen while a pull brings the older value', async () => {
    await db.items.put(rowOf('i1'));
    await saveFavorite('i1', true);
    const { engine } = makeEngine(() =>
      snapshot({ items: [rowOf('i1', { favorite: false })] }),
    );
    await engine.pull();
    expect((await db.items.get('i1'))?.favorite).toBe(true);
  });

  it('sends the favourite of an item created offline with the server id after the create is merged', async () => {
    const id = await saveItem('l1', { name: 'milk', crossedOff: false });
    await saveFavorite(id, true);
    const queued = (await db.outbox.toArray())[1]!
      .mutation as UpdateItemMutation;
    const server = rowOf('srv', { favorite: true, itemRevision: 15 });
    const { engine, request } = makeEngine((path) =>
      path === `/api/lists/l1/items/${id}`
        ? { item: item('srv', 'l1'), applied: true, mergedFromId: id }
        : accepted(server, { appliedFields: ['favorite'] }),
    );
    await engine.flush();
    expect(request.mock.calls[1]).toEqual([
      '/api/lists/l1/items/srv',
      {
        method: 'PUT',
        body: {
          mutationId: queued.id,
          baseItemRevision: 1,
          changes: { favorite: true },
          favoriteChangedAt: queued.favoriteChangedAt,
        },
      },
    ]);
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('clearing crossed-off items in batches', () => {
  const crossedRow = (n: number): ListItem => ({
    ...item(`c${String(n).padStart(5, '0')}`, 'l1'),
    crossedOffAt: '2026-01-01T00:00:00.000Z',
    favorite: n % 7 === 0,
  });
  const seed = (count: number) =>
    db.items.bulkPut(Array.from({ length: count }, (_, n) => crossedRow(n)));
  const batchCalls = (request: ReturnType<typeof vi.fn>) =>
    writes(request).filter(([path]) => String(path).endsWith('/delete-batch'));
  const refused = (status: number, code: string) =>
    new ApiError(status, { error: { code, message: 'x' } });
  const idsOf = (calls: unknown[][]) =>
    calls.map(
      ([, init]) => (init as { body: { itemIds: string[] } }).body.itemIds,
    );

  it('sends every crossed-off item, favourites included, in requests of at most 500', async () => {
    await seed(1200);
    await clearCrossedOff('l1');
    const { engine, request } = makeEngine(() => undefined);
    await engine.flush();
    const sent = idsOf(batchCalls(request));
    expect(sent.map((ids) => ids.length)).toEqual([500, 500, 200]);
    expect(new Set(sent.flat()).size).toBe(1200);
    expect(await db.outbox.count()).toBe(0);
  });

  it('sends nothing when no item is crossed off', async () => {
    await clearCrossedOff('l1');
    const { engine, request } = makeEngine(() => undefined);
    await engine.flush();
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps confirmed batches deleted and shows the items of a rejected batch and of the unsent ones again', async () => {
    await seed(1200);
    await clearCrossedOff('l1');
    const firstBatch = new Set(
      (
        (await db.outbox.toArray())[0]!.mutation as {
          body: { itemIds: string[] };
        }
      ).body.itemIds,
    );
    let failSecond = true;
    let calls = 0;
    const serverRows = () =>
      Array.from({ length: 1200 }, (_, n) => crossedRow(n)).map((row) =>
        firstBatch.has(row.id)
          ? { ...row, favorite: false, deletedAt: '2026-01-05T00:00:00.000Z' }
          : row,
      );
    const { engine, request, onError } = makeEngine((path) => {
      if (path.startsWith('/api/sync'))
        return snapshot({ items: serverRows() });
      calls += 1;
      return failSecond && calls === 2
        ? refused(400, 'validation_failed')
        : undefined;
    });

    await engine.flush();

    expect(batchCalls(request)).toHaveLength(2); // the third batch was never sent
    expect(onError).toHaveBeenCalledWith(400);
    expect(await db.outbox.count()).toBe(0);
    const stored = await db.items.toArray();
    expect(stored.filter((row) => row.deletedAt === null)).toHaveLength(700);
    expect(
      stored
        .filter((row) => firstBatch.has(row.id))
        .every((row) => row.deletedAt),
    ).toBe(true);

    // The remaining items can be cleared again.
    failSecond = false;
    request.mockClear();
    await clearCrossedOff('l1');
    await engine.flush();
    const sent = idsOf(batchCalls(request));
    expect(sent.map((ids) => ids.length)).toEqual([500, 200]);
    expect(sent.flat().some((id) => firstBatch.has(id))).toBe(false);
    expect(
      (await db.items.toArray()).filter((row) => row.deletedAt === null),
    ).toEqual([]);
  });
});
