import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import type { ApiErrorDetail, ListField } from '@pantry-pal/shared';
import { db } from '../services/db';
import type { BlockReason, ListFieldValue } from '../services/outbox.types';

/** A list edit waiting for the member: it lost to a newer value, or the server did not accept it. */
export interface ListReviewView {
  key: string;
  listId: string;
  /** `null` when the list is no longer stored locally. */
  listName: string | null;
  field: ListField;
  kind: 'conflict' | 'blocked';
  attemptedValue: ListFieldValue;
  serverValue?: ListFieldValue;
  reason?: BlockReason;
  status?: number;
  details: ApiErrorDetail[];
}

const EMPTY: ListReviewView[] = [];

async function read(listId?: string): Promise<ListReviewView[]> {
  const [stored, lists] = await Promise.all([
    listId === undefined
      ? db.listConflicts.toArray()
      : db.listConflicts.where('listId').equals(listId).toArray(),
    db.lists.toArray(),
  ]);
  const records = stored.sort((a, b) =>
    a.recordedAt.localeCompare(b.recordedAt),
  );
  const nameOf = (id: string) => lists.find((list) => list.id === id)?.name;
  return records.map((record) => ({
    key: record.key,
    listId: record.listId,
    listName: nameOf(record.listId) ?? null,
    field: record.field,
    kind: record.kind,
    attemptedValue: record.attemptedValue,
    ...(record.serverValue !== undefined && {
      serverValue: record.serverValue,
    }),
    ...(record.reason && { reason: record.reason }),
    ...(record.status !== undefined && { status: record.status }),
    details: record.details ?? [],
  }));
}

/** The review entries of one list, or of every list without an id, from the local store; updates live. */
export function useListRecovery(listId?: string): ListReviewView[] {
  const [entries, setEntries] = useState<ListReviewView[]>(EMPTY);

  useEffect(() => {
    setEntries(EMPTY);
    const subscription = liveQuery(() => read(listId)).subscribe({
      next: setEntries,
      error: () => setEntries(EMPTY),
    });
    return () => subscription.unsubscribe();
  }, [listId]);

  return entries;
}
