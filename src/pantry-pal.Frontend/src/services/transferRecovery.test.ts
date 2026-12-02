import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearAllStores, db } from './db';
import { saveItem } from './mutations';
import { blockTransfer, resolveTransferReview } from './transferRecovery';
import { queueTransfer } from './transfers';
import { itemRow, listRow } from '../test/transfers';

beforeEach(async () => {
  await clearAllStores();
  await db.lists.bulkPut([
    listRow('source-list', 'Market'),
    listRow('target-list', 'Pantry'),
  ]);
  await db.items.put(itemRow('milk', 'source-list', 'Milk'));
});

async function blockEditedMove() {
  await queueTransfer('milk', 'move', 'target-list');
  const entry = (await db.outbox.orderBy('seq').first())!;
  if (entry.mutation.kind !== 'transferItem')
    throw new Error('transfer missing');
  await db.items.update(entry.mutation.body.destinationItemId, {
    name: 'Oat milk',
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  await blockTransfer(entry, { reason: 'transfer_conflict', status: 409 });
  return (await db.outbox.get(entry.seq))!;
}

describe('edited transfer recovery', () => {
  it('keeps later destination edits when the member chooses Keep my edits', async () => {
    const entry = await blockEditedMove();
    expect(entry.mutation.kind).toBe('transferItem');
    if (entry.mutation.kind !== 'transferItem')
      throw new Error('transfer missing');
    const destinationId = entry.mutation.body.destinationItemId;

    expect(entry.blocked?.recoveryRequired).toBe(true);
    expect(await db.items.get('milk')).toMatchObject({ deletedAt: null });
    expect(await db.items.get(destinationId)).toMatchObject({
      name: 'Oat milk',
    });

    await resolveTransferReview(entry.seq, 'keep');

    expect(await db.items.get('milk')).toMatchObject({ deletedAt: null });
    expect(await db.items.get(destinationId)).toMatchObject({
      name: 'Oat milk',
    });
    expect(await db.outbox.get(entry.seq)).toMatchObject({
      mutation: { kind: 'putItem', itemId: destinationId },
    });
  });

  it('reverts the pending destination effect when the member explicitly chooses Revert', async () => {
    const entry = await blockEditedMove();

    expect(entry.mutation.kind).toBe('transferItem');
    if (entry.mutation.kind !== 'transferItem')
      throw new Error('transfer missing');
    const destinationId = entry.mutation.body.destinationItemId;

    await resolveTransferReview(entry.seq, 'revert');

    expect(await db.items.get('milk')).toMatchObject({ deletedAt: null });
    expect(await db.items.get(destinationId)).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
  });

  it('keeps an existing match crossed off again while preserving a later rename on Revert', async () => {
    const crossedOffAt = '2026-01-01T00:00:00.000Z';
    await db.items.put(
      itemRow('milk-match', 'target-list', 'Milk', { crossedOffAt }),
    );
    await queueTransfer('milk', 'copy', 'target-list');
    const entry = (await db.outbox.orderBy('seq').first())!;
    await saveItem(
      'target-list',
      { name: 'Oat milk', crossedOff: false },
      'milk-match',
    );
    await blockTransfer(entry, { reason: 'transfer_conflict', status: 409 });

    await resolveTransferReview(entry.seq, 'revert');

    expect(await db.items.get('milk-match')).toMatchObject({
      name: 'Oat milk',
      crossedOffAt,
    });
    expect(await db.outbox.toArray()).toHaveLength(1);
    expect((await db.outbox.toArray())[0]?.mutation).toMatchObject({
      kind: 'updateItem',
      changes: { name: 'Oat milk' },
    });
  });

  it('keeps an existing match active and queues its rename on Keep', async () => {
    const crossedOffAt = '2026-01-01T00:00:00.000Z';
    await db.items.put(
      itemRow('milk-match', 'target-list', 'Milk', { crossedOffAt }),
    );
    await queueTransfer('milk', 'copy', 'target-list');
    const entry = (await db.outbox.orderBy('seq').first())!;
    await saveItem(
      'target-list',
      { name: 'Oat milk', crossedOff: false },
      'milk-match',
    );
    await blockTransfer(entry, { reason: 'transfer_conflict', status: 409 });

    await resolveTransferReview(entry.seq, 'keep');

    expect(await db.items.get('milk-match')).toMatchObject({
      name: 'Oat milk',
      crossedOffAt: null,
    });
    expect(await db.outbox.toArray()).toHaveLength(1);
    expect((await db.outbox.toArray())[0]?.mutation).toMatchObject({
      kind: 'updateItem',
      changes: { name: 'Oat milk', crossedOff: false },
    });
  });
});
