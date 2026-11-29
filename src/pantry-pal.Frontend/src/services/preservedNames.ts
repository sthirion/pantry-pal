import { displayName } from '@pantry-pal/shared';
import { db } from './db';
import { syncEngine } from './sync-engine';

export async function retryPreservedName(
  id: string,
  value: string,
): Promise<void> {
  const name = displayName(value);
  if (name.length === 0 || name.length > 200) {
    throw new Error('Name must contain 1 to 200 characters.');
  }
  await db.transaction('rw', db.preservedNames, async () => {
    const entry = await db.preservedNames.get(id);
    if (!entry || entry.state !== 'review') {
      throw new Error('This name is no longer waiting for review.');
    }
    await db.preservedNames.update(id, {
      name,
      state: 'pending',
      errorStatus: undefined,
    });
  });
  await syncEngine.flush();
}

export async function cancelPreservation(id: string): Promise<void> {
  await db.transaction('rw', db.preservedNames, async () => {
    const entry = await db.preservedNames.get(id);
    if (!entry || (entry.state !== 'pending' && entry.state !== 'review')) {
      throw new Error('This name is no longer awaiting preservation.');
    }
    await db.preservedNames.update(id, {
      state: 'local-only',
      errorStatus: undefined,
    });
  });
}

export async function dismissNotAdded(id: string): Promise<void> {
  await db.transaction('rw', db.preservedNames, async () => {
    const entry = await db.preservedNames.get(id);
    if (!entry || entry.source !== 'item-not-added') {
      throw new Error('This notice is no longer available.');
    }
    if (entry.state === 'saved') {
      await db.preservedNames.delete(id);
    } else {
      await db.preservedNames.update(id, { noticeDismissed: true });
    }
  });
}

export async function retryBlockedCreate(seq: number): Promise<void> {
  await db.transaction('rw', db.outbox, async () => {
    const entry = await db.outbox.get(seq);
    if (
      !entry ||
      entry.mutation.kind !== 'putItem' ||
      entry.blocked?.status !== 403
    ) {
      throw new Error('This item is no longer waiting for access.');
    }
    await db.outbox.update(seq, { blocked: undefined });
  });
  await syncEngine.flush();
}
