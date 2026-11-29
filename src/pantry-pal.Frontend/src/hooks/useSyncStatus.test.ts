import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearAllStores, db, setMeta } from '../services/db';
import { saveList } from '../services/mutations';
import { useSyncStatus } from './useSyncStatus';

beforeEach(clearAllStores);

describe('useSyncStatus', () => {
  it('reports the pending count as changes are queued', async () => {
    const { result } = renderHook(() => useSyncStatus());
    await waitFor(() => expect(result.current.pendingCount).toBe(0));
    await act(async () => {
      await saveList('A');
    });
    await waitFor(() => expect(result.current.pendingCount).toBe(1));
  });

  it('tracks the online and offline events', async () => {
    const { result } = renderHook(() => useSyncStatus());
    act(() => window.dispatchEvent(new Event('offline')));
    expect(result.current.online).toBe(false);
    act(() => window.dispatchEvent(new Event('online')));
    expect(result.current.online).toBe(true);
  });

  it('counts pending and review names only for the current household', async () => {
    await setMeta('householdId', 'h1');
    await saveList('A');
    await db.preservedNames.bulkAdd(
      (
        [
          ['one', 'h1', 'pending'],
          ['two', 'h1', 'review'],
          ['three', 'h2', 'pending'],
          ['four', 'h2', 'review'],
        ] as const
      ).map(([id, householdId, state]) => ({
        id,
        householdId,
        name: id,
        state,
        source: 'deleted-list' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
      })),
    );

    const { result } = renderHook(() => useSyncStatus());
    await waitFor(() => {
      expect(result.current.pendingCount).toBe(2);
      expect(result.current.reviewCount).toBe(1);
    });
    await act(async () => {
      await db.preservedNames.delete('one');
    });
    await waitFor(() => expect(result.current.pendingCount).toBe(1));
  });
});
