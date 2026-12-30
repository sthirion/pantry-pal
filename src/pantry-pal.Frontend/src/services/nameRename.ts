import { nameKey } from '@pantry-pal/shared';
import type {
  NameInUseList,
  NameOnListError,
  Suggestion,
} from '@pantry-pal/shared';
import { ApiError, apiRequest } from './apiClient';
import { db, getMeta } from './db';
import { expectResponse } from './invalidResponse';
import { compareNames } from './manageNames';
import { removeLocalName } from './nameDeletion';
import { nextSendable } from './outbox';
import { isRenameResponse, readNameLists } from './responses';
import { syncEngine } from './sync-engine';
import { reportSourceFailure, reportSyncFailure } from './syncNotices';

/** How long a rename waits for a sync; the engine itself keeps retrying for as long as it takes. */
export const SYNC_WAIT_MS = 10_000;

/** What renaming a saved item name came to. */
export type RenameOutcome =
  | { readonly kind: 'renamed' }
  /** Changes on this device are still waiting to be sent, so nothing was renamed. */
  | { readonly kind: 'unsynced' }
  /** The server has no saved name to rename. */
  | { readonly kind: 'notSaved' }
  /** `lists` already hold the new name next to the old one, sorted by name. */
  | { readonly kind: 'onList'; readonly lists: readonly NameInUseList[] };

function nameOnListLists(error: unknown): NameInUseList[] | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body as Partial<NameOnListError> | undefined;
  if (body?.error?.code !== 'name_on_list') return null;
  const lists = readNameLists(body.error.details?.lists);
  return lists && lists.sort((a, b) => compareNames(a.name, b.name));
}

/** Sends queued changes and pulls, giving up on waiting after `SYNC_WAIT_MS`. */
async function syncWithinLimit(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SYNC_WAIT_MS);
  });
  await Promise.race([syncEngine.sync().catch(reportSyncFailure), limit]);
  clearTimeout(timer);
}

/**
 * Sends this device's queued changes first, so none of them can bring the old name back afterwards. Then
 * renames a saved item name on the server, pulls the renamed list items, then swaps the name in the local
 * cache. Rejects for every failure other than a name clash, leaving the saved names on this device untouched.
 */
export async function renameSavedName(
  name: string,
  newName: string,
): Promise<RenameOutcome> {
  const household = await getMeta<string>('householdId');
  if (household === undefined) throw new Error('No household is known.');
  await syncWithinLimit();
  if ((await nextSendable()) !== undefined) return { kind: 'unsynced' };
  let suggestion: Suggestion;
  try {
    ({ suggestion } = expectResponse(
      await apiRequest<unknown>(
        `/api/suggestions/${encodeURIComponent(name)}`,
        {
          method: 'PATCH',
          headers: { 'X-Pantry-Household': household },
          body: { name: newName },
        },
      ),
      isRenameResponse,
    ));
  } catch (error) {
    const lists = nameOnListLists(error);
    if (lists !== null) return { kind: 'onList', lists };
    if (error instanceof ApiError && error.status === 404) {
      return { kind: 'notSaved' };
    }
    throw error;
  }
  // The rename is committed: a failed pull is reported as a sync problem, not as a failed rename.
  await syncWithinLimit();
  try {
    await db.transaction(
      'rw',
      [db.suggestions, db.preservedNames, db.meta],
      async () => {
        await removeLocalName(name);
        await db.suggestions.put({
          ...suggestion,
          nameKey: nameKey(suggestion.name),
        });
      },
    );
  } catch {
    // The old names stay until a refresh of the saved names succeeds.
    reportSourceFailure('names');
  }
  return { kind: 'renamed' };
}
