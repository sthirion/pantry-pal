import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemMutationResponse } from '@pantry-pal/shared';
import { documentedAck } from '../test/acks';
import { ApiError } from './apiClient';
import { clearAllStores, db } from './db';
import { enqueue } from './outbox';
import type { TransferItemMutation } from './outbox.types';
import { SyncEngine } from './sync-engine';
import { queueTransfer } from './transfers';
import { resetNotices } from './syncNotices';
import { acceptedTransfer, itemRow, listRow } from '../test/transfers';

type Handler = (
  path: string,
  init?: { method?: string; body?: unknown },
) => unknown;

function makeEngine(handler: Handler) {
  const request = vi.fn(
    async (path: string, init?: { method?: string; body?: unknown }) => {
      const result = handler(path, init);
      if (result instanceof Error) throw result;
      return result === undefined ? documentedAck(path, init) : result;
    },
  );
  const sleep = vi.fn(async () => undefined);
  const onAuthRequired = vi.fn();
  const engine = new SyncEngine({
    request: request as never,
    sleep,
    onError: vi.fn(),
    onAuthRequired,
  });
  return { engine, request, sleep, onAuthRequired };
}

const SOURCE_PATH = '/api/lists/a/items/milk/transfer';
const SNAPSHOT = async () => ({
  version: 9,
  full: true,
  lists: await db.lists.toArray(),
  items: await db.items.toArray(),
  barcodes: [],
});

const transfers = (request: ReturnType<typeof vi.fn>) =>
  request.mock.calls.filter(([path]) => path === SOURCE_PATH);
const entry = async () => (await db.outbox.orderBy('seq').toArray())[0];
const mutationOf = async (): Promise<TransferItemMutation> => {
  const { mutation } = (await entry())!;
  if (mutation.kind !== 'transferItem') throw new Error('not a transfer');
  return mutation;
};

beforeEach(async () => {
  await clearAllStores();
  resetNotices();
  await db.lists.bulkPut([listRow('a', 'Market'), listRow('b', 'Pantry')]);
  await db.items.bulkPut([
    itemRow('milk', 'a', 'Milk', { favorite: true, itemRevision: 3 }),
  ]);
});

describe('a copy', () => {
  it('posts the transfer, adds the new destination item, and leaves the source', async () => {
    await queueTransfer('milk', 'copy', 'b');
    const { body } = await mutationOf();
    const destination = itemRow(body.destinationItemId, 'b', 'Milk', {
      favorite: false,
      version: 9,
    });
    const { engine, request } = makeEngine((path, init) =>
      path === SOURCE_PATH
        ? acceptedTransfer(
            init!.body as typeof body,
            itemRow('milk', 'a', 'Milk', { favorite: true, itemRevision: 3 }),
            destination,
            'created',
          )
        : SNAPSHOT(),
    );

    await engine.flush();

    expect(transfers(request)).toEqual([
      [SOURCE_PATH, { method: 'POST', body }],
    ]);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.get(body.destinationItemId)).toMatchObject({
      listId: 'b',
      name: 'Milk',
      favorite: false,
      crossedOffAt: null,
    });
    expect((await db.items.get('milk'))?.deletedAt).toBeNull();
  });

  it('puts a crossed-off match back as the active item the server returned', async () => {
    const crossed = itemRow('milk-b', 'b', 'milk', {
      crossedOffAt: '2026-01-02T00:00:00.000Z',
    });
    await db.items.put(crossed);
    await queueTransfer('milk', 'copy', 'b');
    const { engine } = makeEngine((path, init) =>
      path === SOURCE_PATH
        ? acceptedTransfer(
            init!.body as TransferItemMutation['body'],
            itemRow('milk', 'a', 'Milk', { favorite: true, itemRevision: 3 }),
            { ...crossed, crossedOffAt: null, itemRevision: 2, version: 9 },
            'restored',
          )
        : SNAPSHOT(),
    );

    await engine.flush();

    expect(await db.items.get('milk-b')).toMatchObject({
      crossedOffAt: null,
      itemRevision: 2,
    });
  });
});

describe('a move', () => {
  it('hides the source locally before the server accepts the transfer', async () => {
    await queueTransfer('milk', 'move', 'b');
    const { body } = await mutationOf();
    let sourceDuringRequest: boolean | undefined;
    const { engine } = makeEngine((path, init) => {
      if (path !== SOURCE_PATH) return SNAPSHOT();
      sourceDuringRequest = undefined;
      return db.items.get('milk').then((row) => {
        sourceDuringRequest = row?.deletedAt !== null;
        return acceptedTransfer(
          init!.body as typeof body,
          itemRow('milk', 'a', 'Milk', { favorite: true, itemRevision: 3 }),
          itemRow(body.destinationItemId, 'b', 'Milk', { favorite: true }),
          'created',
        );
      });
    });

    await engine.flush();

    expect(sourceDuringRequest).toBe(true);
    expect((await db.items.get('milk'))?.deletedAt).not.toBeNull();
    expect((await db.items.get(body.destinationItemId))?.listId).toBe('b');
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('retry policy', () => {
  it('does not restore a purged destination from a replayed receipt', async () => {
    await queueTransfer('milk', 'copy', 'b');
    const body = (await mutationOf()).body;
    let attempts = 0;
    const { engine } = makeEngine((path) => {
      if (path === SOURCE_PATH) {
        attempts += 1;
        return attempts === 1
          ? new ApiError(503)
          : acceptedTransfer(
              body,
              itemRow('milk', 'a', 'Milk', { favorite: true }),
              itemRow(body.destinationItemId, 'b', 'Milk', {
                favorite: true,
                deletedAt: '2026-01-02T00:00:00.000Z',
              }),
              'created',
              true,
            );
      }
      return {
        version: 10,
        full: true,
        lists: [listRow('a', 'Market'), listRow('b', 'Pantry')],
        items: [itemRow('milk', 'a', 'Milk', { favorite: true })],
        barcodes: [],
      };
    });

    await engine.flush();

    expect(await db.items.get(body.destinationItemId)).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
  });

  it('resends the same transfer id and body after a server error, so the server can replay it', async () => {
    await queueTransfer('milk', 'move', 'b');
    const { body } = await mutationOf();
    const failures = [new ApiError(503), new TypeError('offline')];
    const { engine, request, sleep } = makeEngine((path, init) => {
      if (path !== SOURCE_PATH) return SNAPSHOT();
      const failure = failures.shift();
      if (failure) return failure;
      return acceptedTransfer(
        init!.body as typeof body,
        itemRow('milk', 'a', 'Milk', { favorite: true, itemRevision: 3 }),
        itemRow(body.destinationItemId, 'b', 'Milk', { favorite: true }),
        'created',
        true,
      );
    });

    await engine.flush();

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000]);
    expect(transfers(request).map(([, init]) => init.body)).toEqual([
      body,
      body,
      body,
    ]);
    expect(await db.outbox.count()).toBe(0);
  });

  it('pauses on 401 and keeps the transfer queued and locked for the next sign-in', async () => {
    await queueTransfer('milk', 'copy', 'b');
    const { engine, request, onAuthRequired } = makeEngine(
      () => new ApiError(401),
    );

    await engine.flush();

    expect(onAuthRequired).toHaveBeenCalledTimes(1);
    expect(engine.isPaused).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect((await entry())?.blocked).toBeUndefined();
    expect(await db.outbox.count()).toBe(1);
  });

  it('retries an answer that does not confirm the transfer', async () => {
    await queueTransfer('milk', 'copy', 'b');
    const answers: unknown[] = [{ transferId: 'other' }, undefined];
    const { engine, sleep } = makeEngine((path, init) => {
      if (path !== SOURCE_PATH) return SNAPSHOT();
      const answer = answers.shift();
      if (answer !== undefined || answers.length === 1) return answer;
      const body = init!.body as TransferItemMutation['body'];
      return acceptedTransfer(
        body,
        itemRow('milk', 'a', 'Milk', { itemRevision: 3 }),
        itemRow(body.destinationItemId, 'b', 'Milk'),
        'created',
      );
    });

    await engine.flush();

    expect(sleep.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejects an answer naming the wrong destination item for a new item', async () => {
    await queueTransfer('milk', 'copy', 'b');
    let calls = 0;
    const { engine, sleep } = makeEngine((path, init) => {
      if (path !== SOURCE_PATH) return SNAPSHOT();
      calls += 1;
      const body = init!.body as TransferItemMutation['body'];
      return acceptedTransfer(
        body,
        itemRow('milk', 'a', 'Milk', { itemRevision: 3 }),
        itemRow(
          calls === 1 ? 'someone-else' : body.destinationItemId,
          'b',
          'Milk',
        ),
        'created',
      );
    });

    await engine.flush();

    expect(calls).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(await db.items.get('someone-else')).toBeUndefined();
  });
});

describe('a rejected transfer', () => {
  it.each([
    [409, 'transfer_conflict', 'transfer_conflict'],
    [409, 'transfer_id_reused', 'transfer_id_reused'],
    [404, 'not_found', 'rejected'],
    [403, 'forbidden', 'rejected'],
    [400, 'validation_failed', 'rejected'],
  ])(
    'waits for review after %i %s, applies nothing, and is not sent again',
    async (status, code, reason) => {
      await queueTransfer('milk', 'move', 'b');
      const { engine, request } = makeEngine((path) =>
        path === SOURCE_PATH
          ? new ApiError(status, { error: { code, message: 'no' } })
          : SNAPSHOT(),
      );

      await engine.flush();
      await engine.flush();

      expect(transfers(request)).toHaveLength(1);
      expect((await entry())?.blocked).toEqual({ reason, status });
      expect(request.mock.calls.map(([path]) => path)).toContain(
        '/api/sync?since=0',
      );
      expect((await db.items.get('milk'))?.deletedAt).toBeNull();
      expect(await db.items.count()).toBe(1);
    },
  );

  it('does not hold up later changes to other items', async () => {
    await queueTransfer('milk', 'copy', 'b');
    await enqueue({
      id: 'list-edit',
      kind: 'updateList',
      listId: 'b',
      baseListRevision: 1,
      changes: { name: 'Larder' },
    });
    const { engine, request } = makeEngine((path) => {
      if (path === SOURCE_PATH) {
        return new ApiError(409, { error: { code: 'transfer_conflict' } });
      }
      return path === '/api/lists/b'
        ? {
            list: listRow('b', 'Larder', { listRevision: 2 }),
            mutationId: 'list-edit',
            listRevision: 2,
            version: 10,
            appliedFields: ['name'],
            conflicts: [],
            replayed: false,
          }
        : SNAPSHOT();
    });

    await engine.flush();

    expect(request.mock.calls.map(([path]) => path)).toContain('/api/lists/b');
    expect(await db.outbox.count()).toBe(1);
    expect((await db.outbox.toArray())[0]?.mutation.kind).toBe('transferItem');
    expect((await db.lists.get('b'))?.name).toBe('Larder');
  });
});

describe('edits made before a transfer', () => {
  it('are sent first and the transfer follows with the revision they produced', async () => {
    await enqueue({
      id: 'rename',
      kind: 'updateItem',
      listId: 'a',
      itemId: 'milk',
      baseItemRevision: 3,
      changes: { name: 'Oat milk' },
    });
    await db.items.update('milk', { name: 'Oat milk' });
    await queueTransfer('milk', 'copy', 'b');
    const { engine, request } = makeEngine((path, init) => {
      if (path === '/api/lists/a/items/milk') {
        const response: ItemMutationResponse = {
          mutationId: 'rename',
          item: itemRow('milk', 'a', 'Oat milk', {
            favorite: true,
            itemRevision: 4,
            version: 8,
          }),
          itemRevision: 4,
          version: 8,
          appliedFields: ['name'],
          conflicts: [],
          replayed: false,
        };
        return response;
      }
      if (path === SOURCE_PATH) {
        const body = init!.body as TransferItemMutation['body'];
        return acceptedTransfer(
          body,
          itemRow('milk', 'a', 'Oat milk', { itemRevision: 4 }),
          itemRow(body.destinationItemId, 'b', 'Oat milk'),
          'created',
        );
      }
      return SNAPSHOT();
    });

    await engine.flush();

    const sent = request.mock.calls
      .filter(([path]) => !String(path).startsWith('/api/sync'))
      .map(([path]) => path);
    expect(sent).toEqual(['/api/lists/a/items/milk', SOURCE_PATH]);
    expect(transfers(request)[0]![1].body).toMatchObject({
      sourceItemRevision: 4,
    });
  });
});
