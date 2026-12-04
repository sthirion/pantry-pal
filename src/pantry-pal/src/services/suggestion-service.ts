import { and, desc, eq, isNull } from 'drizzle-orm';
import { nameKey } from '@pantry-pal/shared';
import type {
  NameInUseList,
  PreserveSuggestionsBody,
  PreserveSuggestionsResponse,
  Suggestion,
} from '@pantry-pal/shared';
import type { AppDatabase } from '../db/database.js';
import { itemSuggestion, listItem, shoppingList } from '../db/schema.js';
import type { HouseholdEventHub } from '../realtime/household-event-hub.js';
import { renameName } from './name-rename.js';
import type { RenameSuggestionResult } from './name-rename.js';

export const MAX_SUGGESTIONS = 2000;

export type DeleteSuggestionResult =
  | { status: 'deleted' }
  | { status: 'notFound' }
  | { status: 'inUse'; lists: NameInUseList[] };

export class SuggestionService {
  constructor(
    private readonly db: AppDatabase,
    private readonly now: () => number = Date.now,
    private readonly hub?: HouseholdEventHub,
  ) {}

  preserve(
    householdId: string,
    names: PreserveSuggestionsBody['names'],
  ): PreserveSuggestionsResponse['results'] {
    const lastUsedAt = this.now();
    return this.db.transaction((tx) =>
      names.map<PreserveSuggestionsResponse['results'][number]>(
        ({ id, name }) => {
          const inserted = tx
            .insert(itemSuggestion)
            .values({
              householdId,
              nameKey: nameKey(name),
              name,
              useCount: 1,
              lastUsedAt,
            })
            .onConflictDoNothing({
              target: [itemSuggestion.householdId, itemSuggestion.nameKey],
            })
            .run();
          return { id, status: inserted.changes ? 'added' : 'existing' };
        },
      ),
    );
  }

  /**
   * Deletes one saved name unless a live list of the household still holds a live item with that key.
   * `notFound` also covers a key that only exists in another household.
   */
  delete(householdId: string, key: string): DeleteSuggestionResult {
    return this.db.transaction((tx) => {
      const saved = tx
        .select({ nameKey: itemSuggestion.nameKey })
        .from(itemSuggestion)
        .where(
          and(
            eq(itemSuggestion.householdId, householdId),
            eq(itemSuggestion.nameKey, key),
          ),
        )
        .get();
      if (!saved) return { status: 'notFound' };

      const lists = tx
        .selectDistinct({ id: shoppingList.id, name: shoppingList.name })
        .from(listItem)
        .innerJoin(shoppingList, eq(listItem.listId, shoppingList.id))
        .where(
          and(
            eq(listItem.householdId, householdId),
            eq(listItem.nameKey, key),
            isNull(listItem.deletedAt),
            eq(shoppingList.householdId, householdId),
            isNull(shoppingList.deletedAt),
          ),
        )
        .orderBy(shoppingList.nameKey, shoppingList.id)
        .all();
      if (lists.length > 0) return { status: 'inUse', lists };

      tx.delete(itemSuggestion)
        .where(
          and(
            eq(itemSuggestion.householdId, householdId),
            eq(itemSuggestion.nameKey, key),
          ),
        )
        .run();
      return { status: 'deleted' };
    });
  }

  /** Renames a saved name everywhere in the household; publishes when synced rows changed. */
  rename(
    householdId: string,
    key: string,
    name: string,
  ): RenameSuggestionResult {
    const { result, version } = this.db.transaction((tx) =>
      renameName(tx, this.now(), householdId, key, name),
    );
    if (version !== undefined) this.hub?.publish(householdId, version);
    return result;
  }

  /** Up to `MAX_SUGGESTIONS` of the household's suggestions, most recently used first. */
  list(householdId: string): Suggestion[] {
    return this.db
      .select()
      .from(itemSuggestion)
      .where(eq(itemSuggestion.householdId, householdId))
      .orderBy(desc(itemSuggestion.lastUsedAt), itemSuggestion.nameKey)
      .limit(MAX_SUGGESTIONS)
      .all()
      .map((row) => ({
        name: row.name,
        useCount: row.useCount,
        lastUsedAt: new Date(row.lastUsedAt).toISOString(),
      }));
  }
}
