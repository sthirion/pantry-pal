import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import { db } from '../services/db';
import type { PreservedName } from '../services/db';

interface PreservationState {
  entries: PreservedName[];
  blockedCreates: { seq: number; name: string }[];
  error: boolean;
}

export function usePreservedNames(): PreservationState {
  const [state, setState] = useState<PreservationState>({
    entries: [],
    blockedCreates: [],
    error: false,
  });

  useEffect(() => {
    const subscription = liveQuery(async () => {
      const householdId = (await db.meta.get('householdId'))?.value;
      if (typeof householdId !== 'string')
        return { entries: [], blockedCreates: [] };
      const entries = await db.preservedNames
        .where('householdId')
        .equals(householdId)
        .toArray();
      const queued = await db.outbox.toArray();
      return {
        entries: entries.filter(
          (entry) =>
            entry.state === 'pending' ||
            entry.state === 'review' ||
            (entry.source === 'item-not-added' && !entry.noticeDismissed),
        ),
        blockedCreates: queued.flatMap(({ seq, mutation, blocked }) =>
          mutation.kind === 'putItem' && blocked?.status === 403
            ? [{ seq, name: mutation.body.name }]
            : [],
        ),
      };
    }).subscribe({
      next: (result) => setState({ ...result, error: false }),
      error: () => setState({ entries: [], blockedCreates: [], error: true }),
    });
    return () => subscription.unsubscribe();
  }, []);

  return state;
}
