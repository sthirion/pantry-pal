import type { ItemTransferAction } from '@pantry-pal/shared';
import {
  discardBlockedEdit,
  keepServerValues,
  resubmitAttemptedValues,
  resubmitBlockedEdit,
} from '../services/itemRecovery';
import {
  clearCrossedOff,
  removeItem,
  saveFavorite,
  saveItem,
  saveItemPosition,
} from '../services/mutations';
import { syncEngine } from '../services/sync-engine';
import {
  discardTransfer,
  queueTransfer,
  retryTransfer,
} from '../services/transfers';
import { resolveTransferReview } from '../services/transferRecovery';

/** Local-first item writes for one list; each asks the sync engine to send the change (it stays queued when offline). */
export function useItemActions(listId: string) {
  const flush = () => void syncEngine.flush().catch(() => undefined);
  return {
    add: async (name: string) => {
      const id = await saveItem(listId, { name, crossedOff: false });
      flush();
      return id;
    },
    /** Renames, crosses off, or restores an existing item. */
    update: async (id: string, name: string, crossedOff: boolean) => {
      await saveItem(listId, { name, crossedOff }, id);
      flush();
    },
    /** An explicit favourite or unfavourite by the member; only this path queues a favourite intent. */
    setFavorite: async (id: string, favorite: boolean) => {
      await saveFavorite(id, favorite);
      flush();
    },
    /** Moves an active item to a position key within its favourite group. */
    move: async (id: string, position: string) => {
      await saveItemPosition(id, position);
      flush();
    },
    remove: async (id: string) => {
      await removeItem(listId, id);
      flush();
    },
    clearCrossedOff: async () => {
      await clearCrossedOff(listId);
      flush();
    },
    /** Reconciliation of conflicts and blocked edits; each resubmission is a new mutation. */
    keepServerValues,
    resubmitAttemptedValues: async (mutationId: string) => {
      await resubmitAttemptedValues(mutationId);
      flush();
    },
    discardBlockedEdit: async (seq: number) => {
      await discardBlockedEdit(seq);
      flush();
    },
    resubmitBlockedEdit: async (seq: number) => {
      await resubmitBlockedEdit(seq);
      flush();
    },
    /** Queues a copy or move of an item to another list; rejects with `TransferUnavailableError` when it cannot be queued. */
    transfer: async (
      id: string,
      action: ItemTransferAction,
      destinationListId: string,
    ) => {
      await queueTransfer(id, action, destinationListId);
      flush();
    },
    /** Sends a transfer waiting for review again; false when its source or destination is gone. */
    retryTransfer: async (seq: number) => {
      const queued = await retryTransfer(seq);
      flush();
      return queued;
    },
    discardTransfer,
    keepTransferEdits: (seq: number) => resolveTransferReview(seq, 'keep'),
    revertTransferEffect: (seq: number) => resolveTransferReview(seq, 'revert'),
  };
}
