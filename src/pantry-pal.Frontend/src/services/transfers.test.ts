import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearAllStores, db, PantryDb } from './db';
import { clearCrossedOff, removeList } from './mutations';
import { enqueue, rebaseNextUnsentEdit, remapPendingIds } from './outbox';
import type { TransferItemMutation } from './outbox.types';
import { blockTransfer } from './transferRecovery';
import {
  discardTransfer,
  findDestinationMatch,
  previewOutcome,
  queueTransfer,
  retryTransfer,
  TransferUnavailableError,
  transferLocks,
} from './transfers';
import { itemRow, listRow } from '../test/transfers';

async function seed() {
  await db.lists.bulkPut([listRow('a', 'Market'), listRow('b', 'Pantry')]);
  await db.items.bulkPut([
    itemRow('milk', 'a', 'Milk', { favorite: true, itemRevision: 3 }),
    itemRow('eggs', 'a', 'Eggs'),
  ]);
}

const queued = async (): Promise<TransferItemMutation[]> =>
  (await db.outbox.orderBy('seq').toArray()).flatMap(({ mutation }) =>
    mutation.kind === 'transferItem' ? [mutation] : [],
  );

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) =>
      error instanceof TransferUnavailableError ? error.reason : error,
  );

beforeEach(async () => {
  await clearAllStores();
  await seed();
});

describe('destination preview', () => {
  const source = itemRow('milk', 'a', 'Milk');

  it('finds a destination match by name, ignoring case and spacing, and previews its outcome', () => {
    const active = itemRow('m1', 'b', '  milk ');
    const crossed = itemRow('m2', 'b', 'MILK', { crossedOffAt: '2026-01-02' });
    const deleted = itemRow('m3', 'b', 'Milk', { deletedAt: '2026-01-02' });
    expect(findDestinationMatch(source, [active])).toBe(active);
    expect(findDestinationMatch(source, [deleted])).toBeUndefined();
    expect(previewOutcome(undefined)).toBe('created');
    expect(previewOutcome(active)).toBe('unchanged');
    expect(previewOutcome(crossed)).toBe('restored');
  });
});

describe('queueTransfer', () => {
  it.each(['copy', 'move'] as const)(
    'queues one %s with its own id, a fresh destination id and the previewed source revision',
    async (action) => {
      const id = await queueTransfer('milk', action, 'b');
      const [mutation] = await queued();
      expect(await queued()).toHaveLength(1);
      expect(mutation).toMatchObject({
        id,
        kind: 'transferItem',
        listId: 'a',
        itemId: 'milk',
        body: {
          transferId: id,
          action,
          destinationListId: 'b',
          sourceItemRevision: 3,
          destinationMatch: null,
        },
      });
      expect(mutation!.body.destinationItemId).toMatch(/^[0-9a-f-]{36}$/);
      expect(mutation!.body.destinationItemId).not.toBe(id);
    },
  );

  it.each(['copy', 'move'] as const)(
    'applies a local %s effect and records the rows needed for recovery',
    async (action) => {
      await queueTransfer('milk', action, 'b');
      const mutation = (await queued())[0]!;
      const destination = await db.items.get(mutation.body.destinationItemId);

      expect(destination).toMatchObject({
        listId: 'b',
        name: 'Milk',
        crossedOffAt: null,
        favorite: false,
        deletedAt: null,
      });
      expect(await db.items.get('milk')).toMatchObject({
        deletedAt: action === 'move' ? expect.any(String) : null,
      });
      expect(mutation.localEffect).toMatchObject({
        sourceBefore: { id: 'milk', listId: 'a', deletedAt: null },
        destinationBefore: null,
        destinationAfter: destination,
      });
    },
  );

  it('restores a crossed-off match locally while preserving its destination fields', async () => {
    const crossed = itemRow('milk-b', 'b', 'milk', {
      crossedOffAt: '2026-01-02T00:00:00.000Z',
      favorite: true,
      position: 'm',
    });
    await db.items.put(crossed);

    await queueTransfer('milk', 'copy', 'b');

    expect(await db.items.get('milk-b')).toMatchObject({
      crossedOffAt: null,
      favorite: true,
      position: expect.any(String),
    });
    expect((await queued())[0]!.localEffect).toMatchObject({
      destinationBefore: crossed,
    });
  });

  it('previews an active and a crossed-off destination match with its revision', async () => {
    await db.items.bulkPut([
      itemRow('milk-b', 'b', 'milk', {
        crossedOffAt: '2026-01-02T00:00:00.000Z',
        itemRevision: 4,
      }),
    ]);
    await queueTransfer('milk', 'copy', 'b');
    expect((await queued())[0]!.body.destinationMatch).toEqual({
      itemId: 'milk-b',
      itemRevision: 4,
    });
  });

  it('transfers a crossed-off source item', async () => {
    await db.items.update('eggs', { crossedOffAt: '2026-01-02T00:00:00.000Z' });
    await queueTransfer('eggs', 'copy', 'b');
    expect((await queued())[0]).toMatchObject({ itemId: 'eggs' });
  });

  it.each([
    ['a missing item', 'nope', 'b'],
    ['a missing list', 'milk', 'nope'],
    ['the same list', 'milk', 'a'],
  ])('rejects %s as unavailable and queues nothing', async (_c, item, list) => {
    expect(await rejection(queueTransfer(item, 'copy', list))).toBe(
      'unavailable',
    );
    expect(await queued()).toEqual([]);
  });

  it('rejects a deleted item or a deleted destination list', async () => {
    await db.items.update('eggs', { deletedAt: '2026-01-02T00:00:00.000Z' });
    await db.lists.put(
      listRow('c', 'Gone', { deletedAt: '2026-01-02T00:00:00.000Z' }),
    );
    expect(await rejection(queueTransfer('eggs', 'copy', 'b'))).toBe(
      'unavailable',
    );
    expect(await rejection(queueTransfer('milk', 'copy', 'c'))).toBe(
      'unavailable',
    );
  });

  it('locks the source and local destination item while allowing other transfers to the same list', async () => {
    await db.items.put(itemRow('eggs-b', 'b', 'Eggs'));
    await db.lists.put(listRow('c', 'Garage'));
    await queueTransfer('milk', 'move', 'b');

    expect(await rejection(queueTransfer('milk', 'copy', 'c'))).toBe(
      'unavailable',
    );
    await queueTransfer('eggs', 'copy', 'b');
    const mutations = await queued();
    const destinationIds = mutations.map(
      (mutation) => mutation.localEffect.destinationAfter.id,
    );
    expect(transferLocks(await db.outbox.toArray())).toEqual({
      items: new Set(['milk', 'eggs', ...destinationIds]),
    });
    expect(await queued()).toHaveLength(2);
  });

  it('rejects a transfer whose destination match is the source of another open transfer', async () => {
    await db.lists.put(listRow('c', 'Garage'));
    await db.items.put(itemRow('milk-b', 'b', 'Milk'));
    await queueTransfer('milk-b', 'copy', 'c');
    expect(await rejection(queueTransfer('milk', 'copy', 'b'))).toBe(
      'itemLocked',
    );
  });

  it('keeps the transfer and its locks across a reload of the store', async () => {
    await queueTransfer('milk', 'move', 'b');
    db.close();
    const reopened = new PantryDb();
    const entries = await reopened.outbox.toArray();
    const mutation = entries[0]!.mutation;
    if (mutation.kind !== 'transferItem') throw new Error('transfer missing');
    expect(transferLocks(entries)).toEqual({
      items: new Set(['milk', mutation.localEffect.destinationAfter.id]),
    });
    reopened.close();
    await db.open();
  });
});

describe('outbox handling of a queued transfer', () => {
  it('rebases the source revision and the match revision as their predecessors settle', async () => {
    await db.items.put(itemRow('milk-b', 'b', 'Milk', { itemRevision: 2 }));
    await queueTransfer('milk', 'copy', 'b');

    await rebaseNextUnsentEdit('milk', 7);
    await rebaseNextUnsentEdit('milk-b', 5);

    const [mutation] = await queued();
    expect(mutation!.body.sourceItemRevision).toBe(7);
    expect(mutation!.body.destinationMatch).toEqual({
      itemId: 'milk-b',
      itemRevision: 5,
    });
  });

  it('lets an earlier unsent edit of the item take the rebase before the transfer', async () => {
    await enqueue({
      id: 'edit',
      kind: 'updateItem',
      listId: 'a',
      itemId: 'milk',
      baseItemRevision: 3,
      changes: { name: 'Oat milk' },
    });
    await queueTransfer('milk', 'copy', 'b');
    await rebaseNextUnsentEdit('milk', 6);
    expect(
      (await db.outbox.toArray())
        .map(({ mutation }) => mutation)
        .map((mutation) =>
          mutation.kind === 'updateItem'
            ? mutation.baseItemRevision
            : mutation.kind === 'transferItem'
              ? mutation.body.sourceItemRevision
              : null,
        ),
    ).toEqual([6, 3]);
  });

  it('follows a merged-away item or list id', async () => {
    await db.items.put(itemRow('milk-b', 'b', 'Milk'));
    await queueTransfer('milk', 'copy', 'b');
    await remapPendingIds('milk', 'server-milk');
    await remapPendingIds('milk-b', 'server-milk-b');
    await remapPendingIds('b', 'server-b');
    expect((await queued())[0]).toMatchObject({
      itemId: 'server-milk',
      body: {
        destinationListId: 'server-b',
        destinationMatch: { itemId: 'server-milk-b' },
      },
    });
  });
});

describe('retryTransfer and discardTransfer', () => {
  const block = async (reason: 'transfer_conflict' | 'transfer_id_reused') => {
    const id = await queueTransfer('milk', 'move', 'b');
    const [entry] = await db.outbox.toArray();
    await blockTransfer(entry!, { reason, status: 409 });
    return { id, seq: entry!.seq };
  };

  it('sends again with a fresh preview, the same transfer id, and its place in the queue', async () => {
    const { id, seq } = await block('transfer_conflict');
    const before = (await queued())[0]!.body;
    await db.items.update('milk', { itemRevision: 8 });
    await db.items.put(itemRow('milk-b', 'b', 'Milk', { itemRevision: 2 }));

    expect(await retryTransfer(seq)).toBe(true);

    const [entry] = await db.outbox.toArray();
    expect(entry).toMatchObject({ seq });
    expect(entry!.blocked).toBeUndefined();
    expect(entry!.mutation).toMatchObject({
      id,
      body: {
        ...before,
        sourceItemRevision: 8,
        destinationMatch: { itemId: 'milk-b', itemRevision: 2 },
      },
    });
  });

  it('replaces a transfer id the server says belongs to another operation', async () => {
    const { id, seq } = await block('transfer_id_reused');
    expect(await retryTransfer(seq)).toBe(true);
    const [mutation] = await queued();
    expect(mutation!.id).not.toBe(id);
    expect(mutation!.body.transferId).toBe(mutation!.id);
  });

  it.each([
    [
      'the source item is gone',
      () => db.items.update('milk', { deletedAt: 'x' }),
    ],
    [
      'the destination list is gone',
      () => db.lists.update('b', { deletedAt: 'x' }),
    ],
  ])('changes nothing when %s', async (_c, remove) => {
    const { seq } = await block('transfer_conflict');
    await remove();
    expect(await retryTransfer(seq)).toBe(false);
    expect((await db.outbox.get(seq))?.blocked).toBeDefined();
  });

  it('ignores an entry that is not waiting for review', async () => {
    await queueTransfer('milk', 'copy', 'b');
    const [entry] = await db.outbox.toArray();
    expect(await retryTransfer(entry!.seq)).toBe(false);
    await discardTransfer(entry!.seq);
    expect(await db.outbox.count()).toBe(1);
  });

  it('cancels a transfer waiting for review and releases its locks', async () => {
    const { seq } = await block('transfer_conflict');
    await discardTransfer(seq);
    expect(await db.outbox.count()).toBe(0);
    expect(await queueTransfer('milk', 'copy', 'b')).toBeTruthy();
  });
});

describe('other writes around an open transfer', () => {
  it('leaves a locked crossed-off item out of Clear crossed off', async () => {
    const crossed = '2026-01-02T00:00:00.000Z';
    await db.items.update('milk', { crossedOffAt: crossed });
    await db.items.update('eggs', { crossedOffAt: crossed });
    await queueTransfer('milk', 'move', 'b');
    await clearCrossedOff('a');
    expect((await db.items.get('milk'))?.deletedAt).not.toBeNull();
    expect((await db.items.get('eggs'))?.deletedAt).not.toBeNull();
  });

  it.each([
    ['source', 'a'],
    ['destination', 'b'],
  ])('drops the transfer when its %s list is deleted', async (_c, listId) => {
    await db.meta.put({ key: 'householdId', value: 'h1' });
    await queueTransfer('milk', 'copy', 'b');
    await removeList(listId);
    expect(await queued()).toEqual([]);
  });
});
