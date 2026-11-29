import { desc, eq } from 'drizzle-orm';
import { nameKey } from '@pantry-pal/shared';
import type {
  PreserveSuggestionsBody,
  PreserveSuggestionsResponse,
  Suggestion,
} from '@pantry-pal/shared';
import type { AppDatabase } from '../db/database.js';
import { itemSuggestion } from '../db/schema.js';

export const MAX_SUGGESTIONS = 2000;

export class SuggestionService {
  constructor(
    private readonly db: AppDatabase,
    private readonly now: () => number = Date.now,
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
