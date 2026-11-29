import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import { nameKey } from '@pantry-pal/shared';
import type { Suggestion } from '@pantry-pal/shared';
import { db } from '../services/db';
import { buildPool, refreshSuggestions } from '../services/suggestions';

/** Suggestion candidates from the local store (updates live); refreshes the cache from the server when it can. */
export function useSuggestionPool(): Suggestion[] {
  const [pool, setPool] = useState<Suggestion[]>([]);

  useEffect(() => {
    const subscription = liveQuery(async () => {
      const [stored, items, household] = await Promise.all([
        db.suggestions.toArray(),
        db.items.toArray(),
        db.meta.get('householdId'),
      ]);
      const retained =
        typeof household?.value === 'string'
          ? await db.preservedNames
              .where('householdId')
              .equals(household.value)
              .toArray()
          : [];
      const existing = new Set(stored.map((entry) => nameKey(entry.name)));
      const localNames = retained
        .filter((entry) => !existing.has(nameKey(entry.name)))
        .map((entry) => ({
          name: entry.name,
          useCount: 1,
          lastUsedAt: entry.createdAt,
        }));
      return buildPool([...stored, ...localNames], items);
    }).subscribe({ next: setPool, error: () => setPool([]) });
    // Offline or signed out: the cached suggestions stay.
    void refreshSuggestions().catch(() => undefined);
    return () => subscription.unsubscribe();
  }, []);

  return pool;
}
