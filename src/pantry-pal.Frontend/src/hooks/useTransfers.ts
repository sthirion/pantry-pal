import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import type { ItemTransferAction, ListItem } from '@pantry-pal/shared';
import { db } from '../services/db';
import { compareLists, withListDefaults } from '../services/listsView';
import type { BlockedState } from '../services/outbox.types';

/** A copy or move that is queued or waiting for review. */
export interface TransferView {
  seq: number;
  action: ItemTransferAction;
  sourceListId: string;
  sourceItemId: string;
  /** `null` when the item is no longer stored locally. */
  sourceName: string | null;
  destinationListId: string;
  destinationName: string | null;
  /** Set when the server did not accept the transfer; nothing was applied. */
  blocked?: BlockedState;
}

/** Why a row is locked: it is the source of a transfer, or the destination item the transfer will touch. */
export interface ItemLock {
  role: 'source' | 'destination';
  action: ItemTransferAction;
  /** The list on the other side of the transfer. */
  listName: string | null;
  review: boolean;
}

/** A list an item can be transferred to, with its live items for the preview. */
export interface DestinationList {
  id: string;
  name: string;
  items: ListItem[];
}

export interface TransfersState {
  status: 'loading' | 'ready' | 'error';
  transfers: TransferView[];
  locks: ReadonlyMap<string, ItemLock>;
  /** The household's other live lists, in display order; read from the local store, so it works offline. */
  destinations: DestinationList[];
  retry: () => void;
}

type TransferData = Omit<TransfersState, 'status' | 'retry'>;

const EMPTY: TransferData = {
  transfers: [],
  locks: new Map<string, ItemLock>(),
  destinations: [],
};

async function read(listId: string): Promise<TransferData> {
  const [lists, items, entries] = await Promise.all([
    db.lists.toArray(),
    db.items.toArray(),
    db.outbox.orderBy('seq').toArray(),
  ]);
  const nameOfList = (id: string) =>
    lists.find((list) => list.id === id)?.name ?? null;
  const nameOfItem = (id: string) =>
    items.find((item) => item.id === id)?.name ?? null;
  const transfers: TransferView[] = [];
  const locks = new Map<string, ItemLock>();
  for (const { seq, mutation, blocked } of entries) {
    if (mutation.kind !== 'transferItem') continue;
    const { body } = mutation;
    transfers.push({
      seq,
      action: body.action,
      sourceListId: mutation.listId,
      sourceItemId: mutation.itemId,
      sourceName: nameOfItem(mutation.itemId),
      destinationListId: body.destinationListId,
      destinationName: nameOfList(body.destinationListId),
      ...(blocked && { blocked }),
    });
    if (blocked && !blocked.recoveryRequired) continue;
    const review = blocked?.recoveryRequired === true;
    locks.set(mutation.itemId, {
      role: 'source',
      action: body.action,
      listName: nameOfList(body.destinationListId),
      review,
    });
    const destinationItemId = mutation.localEffect.destinationAfter.id;
    if (destinationItemId !== mutation.itemId) {
      locks.set(destinationItemId, {
        role: 'destination',
        action: body.action,
        listName: nameOfList(mutation.listId),
        review,
      });
    }
  }
  const liveItems = items.filter((item) => item.deletedAt === null);
  const destinations = lists
    .filter((list) => list.deletedAt === null && list.id !== listId)
    .map((list) => withListDefaults(list))
    .sort(compareLists)
    .map((list) => ({
      id: list.id,
      name: list.name,
      items: liveItems.filter((item) => item.listId === list.id),
    }));
  return { transfers, locks, destinations };
}

/** The open transfers, the item locks they hold, and the lists open to a new transfer; updates live. */
export function useTransfers(listId: string): TransfersState {
  const [status, setStatus] = useState<TransfersState['status']>('loading');
  const [data, setData] = useState<TransferData>(EMPTY);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setStatus('loading');
    const subscription = liveQuery(() => read(listId)).subscribe({
      next: (next) => {
        setData(next);
        setStatus('ready');
      },
      error: () => setStatus('error'),
    });
    return () => subscription.unsubscribe();
  }, [attempt, listId]);

  return {
    ...data,
    status,
    retry: () => setAttempt((value) => value + 1),
  };
}
