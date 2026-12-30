import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { SyncResponse } from '@pantry-pal/shared';
import { documentedAck } from '../test/acks';
import { ApiError } from './apiClient';
import { clearAllStores, db, getMeta, markResync, setMeta } from './db';
import { enqueue } from './outbox';
import type { QueuedMutation } from './outbox.types';
import { SyncEngine } from './sync-engine';
import { resetNotices, useSyncNotices } from './syncNotices';
import { queueTransfer } from './transfers';
import { acceptedTransfer, itemRow, listRow } from '../test/transfers';

const AT = '2026-02-01T00:00:00.000Z';

type Init = { method?: string; body?: unknown };
type Handler = (path: string, init?: Init) => unknown;

function makeEngine(handler: Handler) {
  const request = vi.fn(async (path: string, init?: Init) => {
    const result = await handler(path, init);
    if (result instanceof Error) throw result;
    return result === undefined ? documentedAck(path, init) : result;
  });
  const engine = new SyncEngine({
    request: request as never,
    sleep: async () => undefined,
  });
  return { engine, request };
}

const snapshot = (over: Partial<SyncResponse> = {}): SyncResponse => ({
  version: 7,
  full: false,
  lists: [],
  items: [],
  barcodes: [],
  ...over,
});

/** Makes a named write reject, as a failing IndexedDB request would; `when` narrows it to some calls. */
function failWrite(
  table: object,
  method: string,
  when: (argument: unknown) => boolean = () => true,
) {
  const target = table as Record<string, (...args: unknown[]) => unknown>;
  const original = target[method]!.bind(target);
  return vi
    .spyOn(target, method)
    .mockImplementation((...args: unknown[]) =>
      when(args[0]) ? Promise.reject(new Error('boom')) : original(...args),
    );
}

const isMarker = (row: unknown) => (row as { key: string }).key === 'resync';

const enqueueAll = async (...mutations: QueuedMutation[]) => {
  for (const mutation of mutations) await enqueue(mutation);
};

/** Every store a settlement or an undo can write. */
async function dump() {
  const tables = [
    db.lists,
    db.items,
    db.outbox,
    db.meta,
    db.listConflicts,
    db.preservedNames,
    db.moveReviews,
    db.barcodes,
  ];
  return Promise.all(tables.map((table) => table.toCollection().toArray()));
}

const alerted = () =>
  renderHook(() => useSyncNotices()).result.current.syncError;

const unrelated: QueuedMutation = {
  id: 'other',
  kind: 'putList',
  listId: 'other-list',
  body: { name: 'Other', changedAt: AT },
};

beforeEach(async () => {
  await clearAllStores();
  resetNotices();
  await setMeta('cursor', 3);
  await db.lists.bulkPut([listRow('a', 'Market'), listRow('b', 'Pantry')]);
  await db.items.bulkPut([
    itemRow('milk', 'a', 'Milk'),
    itemRow('eggs', 'a', 'Eggs'),
  ]);
});

afterEach(() => vi.restoreAllMocks());

describe('settling an accepted write', () => {
  const putItem: QueuedMutation = {
    id: 'm1',
    kind: 'putItem',
    listId: 'a',
    itemId: 'milk',
    body: { name: 'Milk', crossedOff: false, changedAt: AT },
  };
  const laterDelete: QueuedMutation = {
    id: 'm2',
    kind: 'deleteItem',
    listId: 'a',
    itemId: 'milk',
    changedAt: AT,
  };
  const serverItem = itemRow('server-milk', 'a', 'Milk', { version: 9 });
  const merged = { item: serverItem, applied: true, mergedFromId: 'milk' };

  it('keeps the entry, rows and later changes when a later change cannot be remapped, then resends it', async () => {
    await enqueueAll(putItem, laterDelete);
    const before = await dump();
    const spy = failWrite(db.outbox, 'put');
    const { engine, request } = makeEngine((path, init) =>
      init?.method === 'PUT' ? merged : undefined,
    );

    await expect(engine.flush()).rejects.toThrow('boom');

    expect(await dump()).toEqual(before);
    expect(alerted()).toBe(true);
    spy.mockRestore();
    await engine.flush();
    expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
    expect((await db.items.toArray()).map((row) => row.id).sort()).toEqual([
      'eggs',
      'server-milk',
    ]);
    expect(await db.outbox.count()).toBe(0);
    expect(alerted()).toBe(false);
  });

  it('rolls back the id remap of a merged list and its reviews', async () => {
    await enqueueAll(
      {
        id: 'm1',
        kind: 'putList',
        listId: 'a',
        body: { name: 'Market', changedAt: AT },
      },
      unrelated,
    );
    await db.listConflicts.put({
      key: 'a:color',
      listId: 'a',
      field: 'color',
      kind: 'conflict',
      attemptedValue: 'red',
      serverValue: null,
      recordedAt: AT,
    });
    const before = await dump();
    failWrite(
      db.lists,
      'put',
      (row) => (row as { version: number }).version === 9,
    );
    const { engine } = makeEngine(() => ({
      list: listRow('server-a', 'Market', { version: 9 }),
      applied: true,
      mergedFromId: 'a',
    }));

    await expect(engine.flush()).rejects.toThrow('boom');

    expect(await dump()).toEqual(before);
  });

  const moved = { position: 'a5', movedAt: AT };
  const listResponse = {
    list: listRow('a', 'Market', { version: 9 }),
    applied: true,
  };
  const itemResponse = {
    item: itemRow('milk', 'a', 'Milk', { version: 9 }),
    applied: true,
  };
  const moveOutcome = {
    moveRevision: 'm',
    version: 9,
    applied: true,
    appliedFields: ['position'],
    conflicts: [],
    replayed: false,
  };
  const listMoveResponse = { ...listResponse, ...moveOutcome, listRevision: 1 };
  const itemMoveResponse = { ...itemResponse, ...moveOutcome, itemRevision: 1 };

  /** A write after the queue removal: the server row, or (with no row) the removal itself. */
  const laterWrite = (response: object) => {
    const isNewRow = (row: unknown) =>
      (row as { version: number }).version === 9;
    if ('list' in response) return failWrite(db.lists, 'put', isNewRow);
    if ('item' in response) return failWrite(db.items, 'put', isNewRow);
    return failWrite(db.outbox, 'delete');
  };

  it.each<[QueuedMutation, object]>([
    [
      {
        id: 'm',
        kind: 'putList',
        listId: 'a',
        body: { name: 'Market', changedAt: AT },
      },
      listResponse,
    ],
    [
      { id: 'm', kind: 'deleteList', listId: 'a', changedAt: AT },
      { ...listResponse, applied: false },
    ],
    [putItem, itemResponse],
    [laterDelete, { ...itemResponse, applied: false }],
    [
      {
        id: 'm',
        kind: 'deleteItems',
        listId: 'a',
        body: { itemIds: ['milk'], changedAt: AT },
      },
      {},
    ],
    [
      {
        id: 'm',
        kind: 'moveList',
        listId: 'a',
        baseListRevision: 1,
        ...moved,
      },
      listMoveResponse,
    ],
    [
      {
        id: 'm',
        kind: 'moveItem',
        listId: 'a',
        itemId: 'milk',
        baseItemRevision: 1,
        ...moved,
      },
      itemMoveResponse,
    ],
  ])('commits and rolls back %o as a whole', async (mutation, response) => {
    await enqueueAll(mutation, unrelated);
    const before = await dump();
    const spy = laterWrite(response);
    const { engine } = makeEngine((path) =>
      path === '/api/lists/other-list'
        ? new ApiError(401)
        : 'list' in response || 'item' in response
          ? response
          : undefined,
    );

    await expect(engine.flush()).rejects.toThrow('boom');
    expect(await dump()).toEqual(before);

    spy.mockRestore();
    await engine.flush();
    expect((await db.outbox.toArray()).map((e) => e.mutation)).toEqual([
      unrelated,
    ]);
    const stored = [
      ...(await db.lists.toArray()),
      ...(await db.items.toArray()),
    ];
    expect(stored.filter((row) => row.version === 9)).toHaveLength(
      'list' in response || 'item' in response ? 1 : 0,
    );
  });

  const move: QueuedMutation = {
    id: 'm',
    kind: 'moveList',
    listId: 'a',
    baseListRevision: 1,
    ...moved,
  };
  const winner = {
    list: listRow('a', 'Market', { version: 9, position: 'c0' }),
    moveRevision: 'm',
    listRevision: 1,
    version: 9,
    applied: false,
    appliedFields: [],
    conflicts: [{ field: 'position', attemptedValue: 'a5', serverValue: 'c0' }],
    replayed: false,
  };

  it('stores the winning row of a lost list move that was pulled while the move was queued', async () => {
    await db.lists.update('a', { position: 'a5' });
    await enqueueAll(move);
    const { engine } = makeEngine((path) =>
      path.startsWith('/api/sync')
        ? snapshot({ lists: [winner.list] })
        : winner,
    );
    await engine.pull();
    expect((await db.lists.get('a'))?.position).toBe('a5');

    await engine.flush();

    expect((await db.lists.get('a'))?.position).toBe('c0');
  });

  it('keeps the position of a later queued move when an earlier one settles', async () => {
    await db.lists.update('a', { position: 'b5' });
    await enqueueAll(move, { ...move, id: 'm2', position: 'b5' });
    const { engine } = makeEngine((_path, init) =>
      (init?.body as { moveRevision: string }).moveRevision === 'm2'
        ? new ApiError(401)
        : {
            ...winner,
            applied: true,
            appliedFields: ['position'],
            conflicts: [],
          },
    );

    await engine.flush();

    expect(await db.lists.get('a')).toMatchObject({
      position: 'b5',
      version: 9,
    });
  });

  it('reports a dropped change only once its removal is committed', async () => {
    await enqueueAll(laterDelete);
    const onError = vi.fn();
    const engine = new SyncEngine({
      request: (async () => {
        throw new ApiError(400);
      }) as never,
      onError,
    });
    const spy = failWrite(db.meta, 'put', isMarker);

    await expect(engine.flush()).rejects.toThrow('boom');
    expect(onError).not.toHaveBeenCalled();

    spy.mockRestore();
    await engine.flush();
    expect(onError).toHaveBeenCalledExactlyOnceWith(400);
  });

  it('does not overwrite a row that has another queued change', async () => {
    await enqueueAll(putItem, {
      id: 'm2',
      kind: 'moveItem',
      listId: 'a',
      itemId: 'milk',
      baseItemRevision: 1,
      position: 'a5',
      movedAt: AT,
    });
    const { engine } = makeEngine((path, init) =>
      (init?.body as { position?: string })?.position
        ? new ApiError(401)
        : itemResponse,
    );

    await engine.flush();

    expect((await db.items.get('milk'))?.version).toBe(1);
    expect(await db.outbox.count()).toBe(1);
  });
});

interface Rejection {
  name: string;
  arrange: () => Promise<unknown>;
  respond: Handler;
}

const updateList: QueuedMutation = {
  id: 'm',
  kind: 'updateList',
  listId: 'a',
  baseListRevision: 1,
  changes: { name: 'Renamed' },
};

const replayed: Handler = (_path, init) =>
  acceptedTransfer(
    init!.body as Parameters<typeof acceptedTransfer>[0],
    itemRow('milk', 'a', 'Milk'),
    itemRow(
      (init!.body as { destinationItemId: string }).destinationItemId,
      'b',
      'Milk',
    ),
    'created',
    true,
  );

const rejections: Rejection[] = [
  {
    name: 'a dropped change',
    arrange: () =>
      enqueueAll({
        id: 'm',
        kind: 'deleteItem',
        listId: 'a',
        itemId: 'milk',
        changedAt: AT,
      }),
    respond: () => new ApiError(400),
  },
  {
    name: 'a dropped clear batch with a sibling batch',
    arrange: async () => {
      await db.items.where('listId').equals('a').modify({ deletedAt: AT });
      for (const [id, itemId] of [
        ['m', 'milk'],
        ['m2', 'eggs'],
      ] as const) {
        await enqueue({
          id,
          kind: 'deleteItems',
          listId: 'a',
          body: { itemIds: [itemId], changedAt: AT },
        });
      }
    },
    respond: () => new ApiError(400),
  },
  {
    name: 'a list that is gone',
    arrange: () => enqueueAll(updateList),
    respond: () => new ApiError(404),
  },
  {
    name: 'a blocked list edit without a server row',
    arrange: () => enqueueAll(updateList),
    respond: () => new ApiError(409),
  },
  {
    name: 'a blocked item edit without a server row',
    arrange: () =>
      enqueueAll({
        id: 'm',
        kind: 'updateItem',
        listId: 'a',
        itemId: 'milk',
        baseItemRevision: 1,
        changes: { name: 'Oat milk' },
      }),
    respond: () => new ApiError(409),
  },
  {
    name: 'a blocked transfer',
    arrange: () => queueTransfer('milk', 'move', 'b'),
    respond: () => new ApiError(409),
  },
  {
    name: 'a create whose list is missing',
    arrange: async () => {
      await setMeta('householdId', 'h1');
      await enqueue({
        id: 'm',
        kind: 'putItem',
        listId: 'a',
        itemId: 'milk',
        body: { name: 'Milk', crossedOff: false, changedAt: AT },
      });
    },
    respond: () => new ApiError(404),
  },
  {
    name: 'a replayed transfer',
    arrange: () => queueTransfer('milk', 'move', 'b'),
    respond: replayed,
  },
];

/** A signed-in session, which a missing create needs, without the sync that `resume` would start. */
const signIn = (engine: SyncEngine) =>
  Object.assign(engine, { sessionHouseholdId: 'h1' });

describe.each(rejections)('undoing $name', ({ arrange, respond }) => {
  const offlinePull: Handler = (path, init) =>
    path.startsWith('/api/sync') ? new ApiError(503) : respond(path, init);

  it('commits the undo with the resync marker, which survives the failed pull', async () => {
    await arrange();
    const before = (await db.outbox.toArray()).filter((e) => !e.blocked);
    const { engine, request } = makeEngine(offlinePull);
    signIn(engine);

    await engine.flush();

    expect(before).not.toHaveLength(0);
    expect((await db.outbox.toArray()).filter((e) => !e.blocked)).toEqual([]);
    expect(await getMeta('resync')).toEqual(expect.any(String));
    expect(request).toHaveBeenLastCalledWith('/api/sync?since=0');
  });

  it('changes nothing and alerts when the marker cannot be stored', async () => {
    await arrange();
    const before = await dump();
    const spy = failWrite(db.meta, 'put', isMarker);
    const { engine } = makeEngine(offlinePull);
    signIn(engine);

    await expect(engine.flush()).rejects.toThrow('boom');

    expect(await dump()).toEqual(before);
    expect(alerted()).toBe(true);
    spy.mockRestore();
    await engine.flush();
    expect((await db.outbox.toArray()).filter((e) => !e.blocked)).toEqual([]);
    expect(await getMeta('resync')).toEqual(expect.any(String));
  });
});

describe('a rejected edit that returns the server row', () => {
  it('stores the row without setting the marker', async () => {
    await enqueueAll(updateList);
    const { engine } = makeEngine(
      () =>
        new ApiError(409, {
          list: listRow('a', 'Theirs', { listRevision: 2, version: 9 }),
        }),
    );

    await engine.flush();

    expect((await db.lists.get('a'))?.name).toBe('Theirs');
    expect(await getMeta('resync')).toBeUndefined();
  });

  it('stores the item row of a blocked item edit without setting the marker', async () => {
    await enqueueAll({
      id: 'm',
      kind: 'updateItem',
      listId: 'a',
      itemId: 'milk',
      baseItemRevision: 1,
      changes: { name: 'Oat milk' },
    });
    const { engine } = makeEngine(
      () =>
        new ApiError(409, {
          item: itemRow('milk', 'a', 'Theirs', { version: 9 }),
        }),
    );

    await engine.flush();

    expect((await db.items.get('milk'))?.name).toBe('Theirs');
    expect(await getMeta('resync')).toBeUndefined();
  });
});

describe('the resync marker', () => {
  it('makes a new engine replace local data, and is cleared by that pull', async () => {
    await markResync();
    const { engine, request } = makeEngine(() => snapshot());

    await engine.pull();

    expect(request).toHaveBeenCalledWith('/api/sync?since=0');
    expect(await db.items.count()).toBe(0);
    expect(await getMeta('resync')).toBeUndefined();
  });

  it('keeps a marker set while the replace pull was in flight', async () => {
    await markResync();
    const first = makeEngine(async () => {
      await markResync();
      return snapshot();
    });

    await first.engine.pull();
    const restarted = makeEngine(() => new ApiError(503));
    await restarted.engine.pull();
    await restarted.engine.pull();

    expect(restarted.request.mock.calls).toEqual([
      ['/api/sync?since=0'],
      ['/api/sync?since=0'],
    ]);
  });
});

describe('applying a pull', () => {
  const response = snapshot({
    version: 20,
    lists: [listRow('a', 'Pulled')],
    items: [itemRow('milk', 'a', 'Pulled')],
    barcodes: [
      {
        barcode: '96385074',
        name: 'Milk',
        version: 1,
        updatedAt: AT,
        deletedAt: null,
      },
    ],
  });

  it.each([
    ['lists', () => failWrite(db.lists, 'bulkPut')],
    ['items', () => failWrite(db.items, 'bulkPut')],
    ['barcodes', () => failWrite(db.barcodes, 'bulkPut')],
    [
      'the cursor',
      () =>
        failWrite(
          db.meta,
          'put',
          (row) => (row as { key: string }).key === 'cursor',
        ),
    ],
    ['the marker', () => failWrite(db.meta, 'delete')],
  ])(
    'stores nothing and alerts when writing %s fails, and a retry applies it all',
    async (_name, fail) => {
      await markResync();
      await enqueueAll(unrelated);
      const before = await dump();
      const spy = fail();
      const { engine } = makeEngine(() => response);

      await engine.pull();

      expect(await dump()).toEqual(before);
      expect(alerted()).toBe(true);
      spy.mockRestore();
      await engine.pull();
      expect((await db.items.get('milk'))?.name).toBe('Pulled');
      expect(await getMeta('cursor')).toBe(20);
      expect(alerted()).toBe(false);
    },
  );

  it('stores nothing and alerts when removing the reviews of a deleted list fails', async () => {
    await db.listConflicts.put({
      key: 'a:color',
      listId: 'a',
      field: 'color',
      kind: 'conflict',
      attemptedValue: 'red',
      serverValue: null,
      recordedAt: AT,
    });
    const before = await dump();
    const fail = () => {
      throw new Error('boom');
    };
    db.listConflicts.hook('deleting', fail);
    const { engine } = makeEngine(() =>
      snapshot({
        version: 20,
        lists: [listRow('a', 'Market', { deletedAt: AT })],
      }),
    );

    await engine.pull();

    expect(await dump()).toEqual(before);
    expect(alerted()).toBe(true);
    db.listConflicts.hook('deleting').unsubscribe(fail);
    await engine.pull();
    expect(await db.listConflicts.count()).toBe(0);
    expect(await getMeta('cursor')).toBe(20);
    expect(alerted()).toBe(false);
  });

  it('keeps the alert through a successful flush and a failed pull', async () => {
    failWrite(db.lists, 'bulkPut');
    let online = true;
    const { engine } = makeEngine(() =>
      online ? response : new ApiError(503),
    );
    await engine.pull();

    await engine.flush();
    online = false;
    await engine.pull();

    expect(alerted()).toBe(true);
  });

  it.each([new TypeError('offline'), new ApiError(503)])(
    'raises no alert when the request fails with %s',
    async (error) => {
      const { engine } = makeEngine(() => error);

      await engine.pull();

      expect(alerted()).toBe(false);
    },
  );
});
