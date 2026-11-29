import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAllStores, db, setMeta } from '../services/db';
import * as suggestions from '../services/suggestions';
import { useSuggestionPool } from './useSuggestionPool';

beforeEach(clearAllStores);
afterEach(() => vi.restoreAllMocks());

it('merges current-household names without duplicating cached suggestions', async () => {
  await setMeta('householdId', 'h1');
  await db.suggestions.add({
    name: 'Milk',
    nameKey: 'milk',
    useCount: 7,
    lastUsedAt: '2026-01-01T00:00:00.000Z',
  });
  await db.preservedNames.bulkAdd(
    [
      { id: 'one', householdId: 'h1', name: 'milk' },
      { id: 'two', householdId: 'h1', name: 'Oat milk' },
      { id: 'three', householdId: 'h2', name: 'Tea' },
    ].map((entry) => ({
      ...entry,
      source: 'deleted-list' as const,
      state: 'local-only' as const,
      createdAt: '2026-01-02T00:00:00.000Z',
    })),
  );
  vi.spyOn(suggestions, 'refreshSuggestions').mockResolvedValue();

  const { result } = renderHook(() => useSuggestionPool());

  await waitFor(() =>
    expect(result.current).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Milk', useCount: 7 }),
        expect.objectContaining({ name: 'Oat milk' }),
      ]),
    ),
  );
  expect(result.current).toHaveLength(2);
});
