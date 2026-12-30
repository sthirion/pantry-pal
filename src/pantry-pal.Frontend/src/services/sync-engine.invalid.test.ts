import 'fake-indexeddb/auto';
import { renderHook } from '@testing-library/react';
import { liveQuery } from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { documentedAck } from '../test/acks';
import { acceptedTransfer, itemRow, listRow } from '../test/transfers';
import { ApiError } from './apiClient';
import { reportServerReachable } from './connectivity';
import { clearAllStores, db, getMeta, markResync, setMeta } from './db';
import { InvalidResponseError } from './invalidResponse';
import { enqueue } from './outbox';
import type { QueuedMutation } from './outbox.types';
import { SyncEngine } from './sync-engine';
import {
  reportSourceFailure,
  resetNotices,
  useSyncNotices,
} from './syncNotices';

const AT = '2026-01-01T00:00:00.000Z';
const CODE = '4006381333931';
const MARKER = 'SECRET-MARKER';

type Init = { method?: string; body?: unknown };
type Handler = (path: string, init?: Init) => unknown;

/** Stands for a `204`, which the request resolves as `undefined`. */
const NO_CONTENT = Symbol('204');

/** `undefined` from the handler stands for the documented success. */
function makeEngine(handler: Handler, sleep = async () => undefined) {
  const request = vi.fn(async (path: string, init?: Init) => {
    const result = await handler(path, init);
    if (result instanceof Error) throw result;
    if (result === NO_CONTENT) return undefined;
    return result === undefined ? documentedAck(path, init) : result;
  });
  const onError = vi.fn();
  const onAuthRequired = vi.fn();
  // A change that never settles must fail the test, not loop until the worker runs out of memory.
  const sleeping = vi.fn(async (): Promise<undefined> => {
    if (sleeping.mock.calls.length > 5) engine.stop();
    return sleep();
  });
  const engine = new SyncEngine({
    request: request as never,
    sleep: sleeping,
    onError,
    onAuthRequired,
  });
  return { engine, request, sleep: sleeping, onError, onAuthRequired };
}

const notices = () => renderHook(() => useSyncNotices()).result.current;
const never = () => new Promise<undefined>(() => undefined);

const snapshot = (over: object = {}) => ({
  version: 9,
  full: false,
  lists: [],
  items: [],
  barcodes: [],
  ...over,
});

/** Everything a response could write or re-key. */
async function dump() {
  return Promise.all(
    [
      db.lists,
      db.items,
      db.barcodes,
      db.outbox,
      db.meta,
      db.listConflicts,
      db.itemConflicts,
      db.preservedNames,
      db.suggestions,
    ].map((table) => table.toCollection().toArray()),
  );
}

beforeEach(async () => {
  reportServerReachable(true);
  await clearAllStores();
  resetNotices();
  await setMeta('cursor', 3);
  await db.lists.bulkPut([listRow('a', 'Market'), listRow('b', 'Pantry')]);
  await db.items.bulkPut([itemRow('milk', 'a', 'Milk')]);
});

const putList: QueuedMutation = {
  id: 'm',
  kind: 'putList',
  listId: 'a',
  body: { name: 'Market', changedAt: AT },
};
const putItem: QueuedMutation = {
  id: 'm',
  kind: 'putItem',
  listId: 'a',
  itemId: 'milk',
  body: { name: 'Milk', crossedOff: false, changedAt: AT },
};
const deleteItem: QueuedMutation = {
  id: 'm',
  kind: 'deleteItem',
  listId: 'a',
  itemId: 'milk',
  changedAt: AT,
};
const deleteList: QueuedMutation = {
  id: 'm',
  kind: 'deleteList',
  listId: 'a',
  changedAt: AT,
};
const moveList: QueuedMutation = {
  id: 'm',
  kind: 'moveList',
  listId: 'a',
  baseListRevision: 1,
  position: 'a5',
  movedAt: AT,
};
const updateItem: QueuedMutation = {
  id: 'm',
  kind: 'updateItem',
  listId: 'a',
  itemId: 'milk',
  baseItemRevision: 1,
  changes: { name: 'Oat Milk' },
};
const updateList: QueuedMutation = {
  id: 'm',
  kind: 'updateList',
  listId: 'a',
  baseListRevision: 1,
  changes: { name: 'Renamed' },
};
const transferItem: QueuedMutation = {
  id: 'm',
  kind: 'transferItem',
  listId: 'a',
  itemId: 'milk',
  localEffect: {
    sourceBefore: itemRow('milk', 'a', 'Milk'),
    destinationBefore: null,
    destinationAfter: itemRow('copy', 'b', 'Milk'),
  },
  body: {
    transferId: 'm',
    action: 'copy',
    destinationListId: 'b',
    destinationItemId: 'copy',
    sourceItemRevision: 1,
    destinationMatch: null,
  },
};
const putBarcode: QueuedMutation = {
  id: 'm',
  kind: 'putBarcode',
  barcode: CODE,
  name: 'Milk',
  householdId: 'h1',
};

const listOutcome = {
  mutationId: 'm',
  list: listRow('a', 'Renamed', { listRevision: 2 }),
  listRevision: 2,
  version: 9,
  appliedFields: ['name'],
  conflicts: [],
  replayed: false,
};
const itemOutcome = {
  mutationId: 'm',
  item: itemRow('milk', 'a', 'Oat Milk', { itemRevision: 2 }),
  itemRevision: 2,
  version: 9,
  appliedFields: ['name'],
  conflicts: [],
  replayed: false,
};
const transferOutcome = acceptedTransfer(
  transferItem.body as never,
  itemRow('milk', 'a', 'Milk'),
  itemRow('copy', 'b', 'Milk'),
  'created',
);

interface Case {
  name: string;
  mutation: QueuedMutation;
  invalid: unknown;
  valid?: unknown;
}

const cases: Case[] = [
  { name: 'putList: an HTML page', mutation: putList, invalid: '<html>' },
  {
    name: 'putList: another id',
    mutation: putList,
    invalid: { list: listRow('z', 'Market'), applied: true },
  },
  {
    name: 'putList: a mergedFromId that was not requested',
    mutation: putList,
    invalid: {
      list: listRow('a', 'Market'),
      applied: true,
      mergedFromId: 'z',
    },
  },
  {
    name: 'putItem: an empty success',
    mutation: putItem,
    invalid: NO_CONTENT,
  },
  {
    name: 'putItem: a body that is not JSON',
    mutation: putItem,
    invalid: new InvalidResponseError(),
  },
  {
    name: 'putItem: another list',
    mutation: putItem,
    invalid: { item: itemRow('milk', 'b', 'Milk'), applied: true },
  },
  {
    name: 'deleteItem: an item without an id',
    mutation: deleteItem,
    invalid: {
      item: { ...itemRow('milk', 'a', 'Milk'), id: undefined },
      applied: false,
    },
    valid: { item: itemRow('milk', 'a', 'Milk'), applied: false },
  },
  {
    name: 'deleteList: a stale body that claims it applied',
    mutation: deleteList,
    invalid: { list: listRow('a', 'Market'), applied: true },
  },
  {
    name: 'deleteItems: a body',
    mutation: {
      id: 'm',
      kind: 'deleteItems',
      listId: 'a',
      body: { itemIds: ['milk'], changedAt: AT },
    },
    invalid: {},
  },
  {
    name: 'moveList: another moveRevision',
    mutation: moveList,
    invalid: {
      moveRevision: 'other',
      list: listRow('a', 'Market'),
      listRevision: 1,
      version: 9,
      applied: true,
      appliedFields: ['position'],
      conflicts: [],
      replayed: false,
    },
  },
  {
    name: 'moveItem: no item',
    mutation: {
      id: 'm',
      kind: 'moveItem',
      listId: 'a',
      itemId: 'milk',
      baseItemRevision: 1,
      position: 'a5',
      movedAt: AT,
    },
    invalid: { moveRevision: 'm' },
  },
  {
    name: 'updateItem: a wrong type',
    mutation: updateItem,
    invalid: { ...itemOutcome, version: '9' },
    valid: itemOutcome,
  },
  {
    name: 'updateList: a missing field',
    mutation: updateList,
    invalid: { ...listOutcome, list: undefined },
    valid: listOutcome,
  },
  {
    name: 'transferItem: a bad nested row',
    mutation: transferItem,
    invalid: { ...transferOutcome, destination: { id: 'copy' } },
    valid: transferOutcome,
  },
  {
    name: 'putBarcode: a pairing without a name',
    mutation: putBarcode,
    invalid: {
      pairing: { barcode: CODE, version: 1, updatedAt: AT, deletedAt: null },
      version: 1,
    },
  },
];

describe('an invalid acknowledgement', () => {
  it.each(cases)(
    'keeps the change and settles it once on a valid answer: $name',
    async ({ mutation, invalid, valid }) => {
      await enqueue(mutation);
      await enqueue({
        id: 'n',
        kind: 'putList',
        listId: 'b',
        body: { name: 'Pantry', changedAt: AT },
      });
      const before = await dump();
      let held: unknown;
      let alerted = false;
      let answers = 0;
      const { engine, request, sleep } = makeEngine(
        (path) => {
          if (path.startsWith('/api/sync')) return snapshot();
          if (path === '/api/lists/b') return undefined;
          return ++answers === 1 ? invalid : valid;
        },
        async () => {
          held = await dump();
          alerted = notices().unreadable;
          return undefined;
        },
      );

      await engine.flush();

      expect(held).toEqual(before);
      expect(alerted).toBe(true);
      expect(sleep).toHaveBeenCalledExactlyOnceWith(1000);
      const writes = request.mock.calls.filter(
        ([path]) => !path.startsWith('/api/sync'),
      );
      expect(writes[1]).toEqual(writes[0]);
      expect(writes.map(([path]) => path)).toEqual([
        writes[0]![0],
        writes[0]![0],
        '/api/lists/b',
      ]);
      expect(await db.outbox.count()).toBe(0);
      expect(notices().unreadable).toBe(false);
    },
  );

  it('accepts a 204 without raising the alert', async () => {
    await enqueue(deleteList);
    const { engine, sleep } = makeEngine(() => NO_CONTENT);

    await engine.flush();

    expect(sleep).not.toHaveBeenCalled();
    expect(await db.outbox.count()).toBe(0);
  });

  it('accepts a merged answer without raising the alert', async () => {
    await enqueue(putItem);
    const { engine, sleep } = makeEngine(() => ({
      item: itemRow('server', 'a', 'Milk'),
      applied: true,
      mergedFromId: 'milk',
    }));

    await engine.flush();

    expect(sleep).not.toHaveBeenCalled();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.get('server')).toBeDefined();
  });

  it.each([
    ['a 5xx', new ApiError(500)],
    ['a network failure', new TypeError('offline')],
    ['a 401', new ApiError(401)],
  ])('keeps its alert when the retry gets %s', async (_case, failure) => {
    await enqueue(putItem);
    let answers = 0;
    let waits = 0;
    const { engine, request } = makeEngine(
      () => (++answers === 1 ? {} : failure),
      () => (++waits === 1 ? Promise.resolve(undefined) : never()),
    );

    void engine.flush();
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(2);
      expect(engine.isPaused || waits === 2).toBe(true);
    });

    expect(notices().unreadable).toBe(true);
    engine.stop();
  });

  it.each([
    ['an unreadable answer', new InvalidResponseError()],
    ['a 401', new ApiError(401)],
  ])(
    'raises nothing when a write of an ended session gets %s',
    async (_case, failure) => {
      await enqueue(putItem);
      let release: () => void = () => undefined;
      const { engine, request, onAuthRequired } = makeEngine(
        () =>
          new Promise((resolve) => {
            release = () => resolve(failure);
          }),
      );
      const flush = engine.flush();
      await vi.waitFor(() => expect(request).toHaveBeenCalled());

      engine.stop();
      release();
      await flush;

      expect(onAuthRequired).not.toHaveBeenCalled();
      expect(engine.isPaused).toBe(false);
      expect(notices().unreadable).toBe(false);
    },
  );

  it('stores a missing favorite as false', async () => {
    await enqueue(putItem);
    const { favorite, ...item } = itemRow('milk', 'a', 'Milk', { version: 4 });
    expect(favorite).toBe(false);
    const { engine } = makeEngine(() => ({ item, applied: true }));

    await engine.flush();

    expect((await db.items.get('milk'))?.favorite).toBe(false);
  });

  it('is replaced by the dropped notice when the retry is answered 400', async () => {
    await enqueue(deleteItem);
    let answers = 0;
    const { engine, onError } = makeEngine((path) => {
      if (path.startsWith('/api/sync')) return snapshot();
      return ++answers === 1 ? {} : new ApiError(400);
    });

    await engine.flush();

    expect(onError).toHaveBeenCalledExactlyOnceWith(400);
    expect(notices().unreadable).toBe(false);
  });

  it.each([
    ['the entry is removed on this device', () => db.outbox.clear()],
    [
      'the entry is blocked',
      () =>
        db.outbox
          .toCollection()
          .modify({ blocked: { reason: 'rejected', status: 403 } }),
    ],
  ])('clears its alert when %s', async (_case, change) => {
    await enqueue(putItem);
    const { engine } = makeEngine(() => ({}), never);
    void engine.flush();
    await vi.waitFor(() => expect(notices().unreadable).toBe(true));

    await change();

    await vi.waitFor(() => expect(notices().unreadable).toBe(false));
  });

  it('is resent at once by retry, without a second copy while in flight', async () => {
    await enqueue(putItem);
    let release: (value: unknown) => void = () => undefined;
    let answers = 0;
    const { engine, request } = makeEngine((path) => {
      if (path.startsWith('/api/sync')) return snapshot();
      answers += 1;
      if (answers === 1) return {};
      return new Promise((resolve) => {
        release = resolve;
      });
    }, never);
    const writes = () =>
      request.mock.calls.filter(([path]) => !path.startsWith('/api/sync'));
    const flush = engine.flush();
    await vi.waitFor(() => expect(notices().unreadable).toBe(true));
    expect(writes()).toHaveLength(1);

    await engine.retry();
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    await engine.retry();
    expect(writes()).toHaveLength(2);
    release({ item: itemRow('milk', 'a', 'Milk'), applied: true });
    await flush;

    expect(await db.outbox.count()).toBe(0);
    expect(notices().unreadable).toBe(false);
  });

  it('clears its alert when the engine stops', async () => {
    await enqueue(putItem);
    const { engine } = makeEngine(() => ({}), never);
    void engine.flush();
    await vi.waitFor(() => expect(notices().unreadable).toBe(true));

    engine.stop();
    expect(notices().unreadable).toBe(false);
  });

  it.each([
    ['a network failure', new TypeError('offline')],
    ['a 5xx', new ApiError(500)],
    ['a 401', new ApiError(401)],
    ['a 403', new ApiError(403)],
  ])('is not raised by %s', async (_case, failure) => {
    await enqueue(putItem);
    let answers = 0;
    let alerted = false;
    const { engine } = makeEngine(
      () => (++answers === 1 ? failure : undefined),
      async () => {
        alerted = notices().unreadable;
        return undefined;
      },
    );

    await engine.flush();

    expect(alerted).toBe(false);
    expect(notices().unreadable).toBe(false);
  });
});

describe('an invalid preservation answer', () => {
  const addName = (id: string) =>
    db.preservedNames.put({
      id,
      householdId: 'h1',
      name: id,
      source: 'deleted-list',
      state: 'pending',
      createdAt: AT,
    });

  async function stuck() {
    const context = makeEngine((path) => {
      if (path.startsWith('/api/sync')) return snapshot();
      return { results: [{ id: 'eggs', status: 'added' }] };
    }, never);
    await context.engine.resume({ userId: 'u1', householdId: 'h1' });
    await addName('eggs');
    await addName('jam');
    void context.engine.flush();
    await vi.waitFor(() => expect(notices().unreadable).toBe(true));
    return context;
  }

  it('keeps both names pending and clears once neither is pending', async () => {
    await stuck();
    expect((await db.preservedNames.toArray()).map((row) => row.state)).toEqual(
      ['pending', 'pending'],
    );

    await db.preservedNames.update('eggs', { state: 'review' });
    await db.preservedNames.update('jam', { state: 'review' });

    await vi.waitFor(() => expect(notices().unreadable).toBe(false));
  });

  it('keeps the alert while one of the names is still pending', async () => {
    await stuck();
    // Subscribed after the alert's own store watcher, so it sees each removal after the alert did.
    let remaining = 2;
    const observer = liveQuery(() =>
      Promise.all([db.outbox.toArray(), db.preservedNames.toArray()]),
    ).subscribe({
      next: ([, names]) => {
        remaining = names.length;
      },
    });

    await db.preservedNames.delete('eggs');
    await vi.waitFor(() => expect(remaining).toBe(1));
    expect(notices().unreadable).toBe(true);
    await db.preservedNames.delete('jam');

    await vi.waitFor(() => expect(notices().unreadable).toBe(false));
    observer.unsubscribe();
  });

  it('is resent at once by retry', async () => {
    const { engine, request } = await stuck();
    const sends = () =>
      request.mock.calls.filter(([path]) => path.endsWith('preserve-batch'));
    expect(sends()).toHaveLength(1);

    await engine.retry();

    await vi.waitFor(() => expect(sends()).toHaveLength(2));
    engine.stop();
  });

  it('keeps the name pending for a 204', async () => {
    const { engine } = makeEngine(
      (path) => (path.startsWith('/api/sync') ? snapshot() : NO_CONTENT),
      never,
    );
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await addName('eggs');

    void engine.flush();

    await vi.waitFor(() => expect(notices().unreadable).toBe(true));
    expect((await db.preservedNames.get('eggs'))?.state).toBe('pending');
    engine.stop();
  });

  it.each([
    ['a 5xx', new ApiError(500)],
    ['a network failure', new TypeError('offline')],
  ])('is not raised by %s', async (_case, failure) => {
    let answers = 0;
    let alerted: boolean | undefined;
    const { engine } = makeEngine(
      (path) => {
        if (path.startsWith('/api/sync')) return snapshot();
        return ++answers === 1 ? failure : undefined;
      },
      async () => {
        alerted = notices().unreadable;
        return undefined;
      },
    );
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await addName('eggs');

    await engine.flush();

    expect(alerted).toBe(false);
  });
});

describe('an invalid pull', () => {
  const badPulls: [string, unknown][] = [
    ['text', 'portal'],
    ['a negative version', snapshot({ version: -1 })],
    ['a non-integer version', snapshot({ version: 9.5 })],
    ['a wrong full flag', snapshot({ full: 'no' })],
    ['a missing array', snapshot({ barcodes: undefined })],
    [
      'one item with a numeric name',
      snapshot({
        lists: [listRow('new', 'New')],
        items: [{ ...itemRow('i', 'new', 'x'), name: 1 }],
      }),
    ],
    [
      'a list without a revision',
      snapshot({ lists: [{ id: 'new', name: MARKER }] }),
    ],
    [
      'a pairing without a version',
      snapshot({ barcodes: [{ barcode: CODE, name: MARKER }] }),
    ],
  ];

  it.each(badPulls)('changes nothing for %s', async (_case, body) => {
    await enqueue(putItem);
    const before = await dump();
    const { engine } = makeEngine(() => body);

    await engine.pull();

    expect(await dump()).toEqual(before);
    expect(notices().unreadable).toBe(true);
  });

  it('keeps the resync marker, so the next pull asks for everything again', async () => {
    await markResync();
    const marker = await getMeta('resync');
    const { engine, request } = makeEngine(() => ({ full: true }));

    await engine.pull();
    await engine.pull();

    expect(await getMeta('resync')).toBe(marker);
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/sync?since=0',
      '/api/sync?since=0',
    ]);
  });

  it('survives a successful flush and clears once a pull is applied', async () => {
    let body: unknown = {};
    const { engine } = makeEngine((path) =>
      path.startsWith('/api/sync') ? body : undefined,
    );
    reportSourceFailure('pull');
    await engine.pull();
    await enqueue(putItem);

    await engine.flush();
    expect(notices().unreadable).toBe(true);
    body = snapshot();
    await engine.pull();

    expect(notices()).toMatchObject({ unreadable: false, syncError: false });
  });

  it('stores a missing favorite as false and accepts unknown fields', async () => {
    const { favorite, ...item } = itemRow('jam', 'a', 'Jam');
    expect(favorite).toBe(false);
    const { engine } = makeEngine(() =>
      snapshot({ items: [{ ...item, extra: 1 }], extra: true }),
    );

    await engine.pull();

    expect((await db.items.get('jam'))?.favorite).toBe(false);
    expect(notices().unreadable).toBe(false);
  });

  it('raises nothing when the session ended while it was in flight', async () => {
    let release: () => void = () => undefined;
    const { engine, request } = makeEngine(
      () =>
        new Promise((resolve) => {
          release = () => resolve({});
        }),
    );
    const pull = engine.pull();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    engine.stop();
    release();
    await pull;

    expect(notices().unreadable).toBe(false);
  });

  it.each([
    ['an unreadable answer', new InvalidResponseError()],
    ['a 401', new ApiError(401)],
  ])(
    'raises nothing when a request of an ended session is rejected with %s',
    async (_case, failure) => {
      let release: () => void = () => undefined;
      const { engine, request, onAuthRequired } = makeEngine(
        () =>
          new Promise((resolve) => {
            release = () => resolve(failure);
          }),
      );
      const pull = engine.pull();
      await vi.waitFor(() => expect(request).toHaveBeenCalled());

      engine.stop();
      release();
      await pull;

      expect(onAuthRequired).not.toHaveBeenCalled();
      expect(notices().unreadable).toBe(false);
    },
  );

  it('is cleared when another user signs in', async () => {
    await setMeta('userId', 'u1');
    let body: unknown = {};
    const { engine } = makeEngine(() => body);
    await engine.pull();
    expect(notices().unreadable).toBe(true);
    body = new TypeError('offline');

    await engine.resume({ userId: 'u2', householdId: 'h2' });

    expect(notices().unreadable).toBe(false);
  });

  it('keeps the response out of the console, storage and requests', async () => {
    const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map(
      (level) => vi.spyOn(console, level),
    );
    const { engine, request } = makeEngine(() =>
      snapshot({ lists: [{ id: 'x', name: MARKER }] }),
    );

    await engine.pull();
    await engine.pull();

    expect(JSON.stringify(logs.flatMap((log) => log.mock.calls))).not.toContain(
      MARKER,
    );
    expect(JSON.stringify(await dump())).not.toContain(MARKER);
    expect(JSON.stringify(request.mock.calls)).not.toContain(MARKER);
    expect(JSON.stringify({ ...localStorage })).not.toContain(MARKER);
    logs.forEach((log) => log.mockRestore());
  });
});
