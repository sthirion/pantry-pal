import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllStores, db, setMeta } from './db';
import { renameSavedName, SYNC_WAIT_MS } from './nameRename';
import { syncEngine } from './sync-engine';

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
