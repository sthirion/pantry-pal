import type { ListColor } from '@pantry-pal/shared';
import {
  dismissListReview,
  resubmitListAttempt,
} from '../services/listRecovery';
import {
  removeList,
  saveList,
  saveListFields,
  saveListPosition,
} from '../services/mutations';
import { syncEngine } from '../services/sync-engine';

/** Local-first list writes; each asks the sync engine to send the change (it stays queued when offline). */
export function useListActions() {
  const flush = () => void syncEngine.flush().catch(() => undefined);
  return {
    create: async (name: string) => {
      const id = await saveList(name);
      flush();
      return id;
    },
    rename: async (id: string, name: string) => {
      await saveList(name, id);
      flush();
    },
    /** Moves a list to a position key within its favourite group. */
    move: async (id: string, position: string) => {
      await saveListPosition(id, position);
      flush();
    },
    remove: async (id: string) => {
      await removeList(id);
      flush();
    },
    setFavorite: async (id: string, favorite: boolean) => {
      await saveListFields(id, { favorite });
      flush();
    },
    /** `null` removes the colour. */
    setColor: async (id: string, color: ListColor | null) => {
      await saveListFields(id, { color });
      flush();
    },
    /** Keeps the server's value (a conflict) or drops the rejected edit (a blocked one). */
    dismissReview: async (key: string) => {
      await dismissListReview(key);
      flush();
    },
    /** Queues the attempted value again as a new mutation from the current revision. */
    resubmitReview: async (key: string) => {
      await resubmitListAttempt(key);
      flush();
    },
  };
}
