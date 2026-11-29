import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllStores, db, setMeta } from './db';
import { clearLocalData } from './localData';
import { saveItem, saveList } from './mutations';

beforeEach(async () => {
  await clearAllStores();
  localStorage.setItem('a', '1');
  sessionStorage.setItem('b', '2');
});
afterEach(() => vi.unstubAllGlobals());

describe('clearLocalData', () => {
  it('clears local and session storage', async () => {
    vi.stubGlobal('indexedDB', {});
    await clearLocalData();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('deletes other IndexedDB databases without deleting retained names', async () => {
    const deleteDatabase = vi.fn(() => {
      const request: Record<string, unknown> = {};
      queueMicrotask(() => (request.onsuccess as () => void)());
      return request;
    });
    vi.stubGlobal('indexedDB', {
      databases: () =>
        Promise.resolve([
          { name: 'lists' },
          { name: db.name },
          { name: 'outbox' },
          {},
        ]),
      deleteDatabase,
    });
    await clearLocalData();
    expect(deleteDatabase.mock.calls).toEqual([['lists'], ['outbox']]);
  });

  it('retains a pending item create for the original household on sign-out', async () => {
    await setMeta('householdId', 'h1');
    const list = await saveList('L');
    const item = await saveItem(list, { name: 'milk', crossedOff: false });
    const create = (await db.outbox.toArray()).find(
      ({ mutation }) => mutation.kind === 'putItem' && mutation.itemId === item,
    )!.mutation;
    await clearLocalData();
    expect(await db.preservedNames.get(create.id)).toMatchObject({
      householdId: 'h1',
      name: 'milk',
      state: 'awaiting-create',
      createMutation: create,
    });
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.count()).toBe(0);
  });

  it('does not clear a pending item when its household is unknown', async () => {
    const list = await saveList('L');
    const item = await saveItem(list, { name: 'milk', crossedOff: false });
    const queued = await db.outbox.toArray();

    await expect(clearLocalData()).rejects.toThrow(
      'without a household session',
    );

    expect(await db.items.get(item)).toMatchObject({ name: 'milk' });
    expect(await db.outbox.toArray()).toEqual(queued);
    expect(localStorage.getItem('a')).toBe('1');
  });

  it('rejects when a database deletion fails', async () => {
    vi.stubGlobal('indexedDB', {
      databases: () => Promise.resolve([{ name: 'lists' }]),
      deleteDatabase: () => {
        const request: Record<string, unknown> = { error: new Error('boom') };
        queueMicrotask(() => (request.onerror as () => void)());
        return request;
      },
    });
    await expect(clearLocalData()).rejects.toThrow('boom');
  });

  it('rejects when a database is blocked by an open connection', async () => {
    vi.stubGlobal('indexedDB', {
      databases: () => Promise.resolve([{ name: 'lists' }]),
      deleteDatabase: () => {
        const request: Record<string, unknown> = {};
        queueMicrotask(() => (request.onblocked as () => void)());
        return request;
      },
    });
    await expect(clearLocalData()).rejects.toThrow('lists is in use');
  });
});
