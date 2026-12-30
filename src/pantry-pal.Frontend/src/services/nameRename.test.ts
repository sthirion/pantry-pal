import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { clearAllStores, db, setMeta } from './db';
import { renameSavedName, SYNC_WAIT_MS } from './nameRename';
import { refreshSuggestions } from './suggestions';
import { syncEngine } from './sync-engine';
import {
  clearSourceFailure,
  clearSyncFailure,
  reportSourceFailure,
  resetNotices,
  useSyncNotices,
} from './syncNotices';

const CHANGED = '2026-03-05T12:00:00.000Z';

const queueCreate = () =>
  db.outbox.add({
    mutation: {
      id: 'm1',
      kind: 'putItem',
      listId: 'l1',
      itemId: 'i1',
      body: { name: 'Mlik', crossedOff: false, changedAt: CHANGED },
    },
  });

const renamed = () =>
  new Response(
    JSON.stringify({
      suggestion: { name: 'Milk', useCount: 1, lastUsedAt: CHANGED },
    }),
  );

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
  fetchMock = vi.fn(async () => renamed());
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('renameSavedName cache swap', () => {
  const alerted = () =>
    renderHook(() => useSyncNotices()).result.current.syncError;

  beforeEach(async () => {
    resetNotices();
    vi.spyOn(syncEngine, 'sync').mockResolvedValue();
    await db.suggestions.bulkPut(
      ['Mlik', 'Eggs'].map((name) => ({
        name,
        nameKey: name.toLowerCase(),
        useCount: 1,
        lastUsedAt: CHANGED,
      })),
    );
    await db.preservedNames.put({
      id: 'p1',
      householdId: 'h1',
      name: 'Mlik',
      source: 'deleted-list',
      state: 'pending',
      createdAt: CHANGED,
    });
  });

  const cached = async () =>
    (await db.suggestions.toArray()).map((entry) => entry.name).sort();

  it('replaces the old name, preserved copy included', async () => {
    await renameSavedName('Mlik', 'Milk');

    expect(await cached()).toEqual(['Eggs', 'Milk']);
    expect(await db.preservedNames.count()).toBe(0);
    expect(alerted()).toBe(false);
  });

  it('keeps the old entries and alerts, but reports the rename, when storing the new name fails', async () => {
    vi.spyOn(db.suggestions, 'put').mockRejectedValue(new Error('boom'));

    const outcome = await renameSavedName('Mlik', 'Milk');

    expect(outcome).toEqual({ kind: 'renamed' });
    expect(await cached()).toEqual(['Eggs', 'Mlik']);
    expect(await db.preservedNames.count()).toBe(1);
    expect(alerted()).toBe(true);
  });

  it('keeps the alert until the saved names are refreshed', async () => {
    reportSourceFailure('names');
    clearSyncFailure();
    clearSourceFailure('pull');
    expect(alerted()).toBe(true);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          suggestions: [{ name: 'Milk', useCount: 1, lastUsedAt: CHANGED }],
        }),
      ),
    );

    await refreshSuggestions();

    expect(await cached()).toEqual(['Milk']);
    expect(alerted()).toBe(false);
  });

  it('leaves the cache alone when the server rejects the rename', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 }));

    await expect(renameSavedName('Mlik', 'Milk')).rejects.toThrow();

    expect(await cached()).toEqual(['Eggs', 'Mlik']);
  });
});

describe('renameSavedName with queued changes', () => {
  it('sends them before it renames', async () => {
    await queueCreate();
    vi.spyOn(syncEngine, 'sync').mockImplementation(async () => {
      expect(fetchMock.mock.calls.length > 0).toBe(
        (await db.outbox.count()) === 0,
      );
      await db.outbox.clear();
    });

    const outcome = await renameSavedName('Mlik', 'Milk');

    expect(outcome).toEqual({ kind: 'renamed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renames nothing while they are still waiting', async () => {
    await queueCreate();
    vi.spyOn(syncEngine, 'sync').mockResolvedValue();

    const outcome = await renameSavedName('Mlik', 'Milk');

    expect(outcome).toEqual({ kind: 'unsynced' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops waiting for a sync that keeps retrying', async () => {
    await queueCreate();
    const sync = vi
      .spyOn(syncEngine, 'sync')
      .mockReturnValue(new Promise<void>(() => {}));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const outcome = renameSavedName('Mlik', 'Milk');
    await vi.waitFor(() => expect(sync).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(SYNC_WAIT_MS);

    expect(await outcome).toEqual({ kind: 'unsynced' });
  });
});
