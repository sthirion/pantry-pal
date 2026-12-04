import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  deleteSuggestionParamsSchema,
  preserveSuggestionsBodySchema,
  renameSuggestionBodySchema,
  sinceQuerySchema,
} from '@pantry-pal/shared';
import type { ApiErrorDetail } from '@pantry-pal/shared';
import type { Auth } from '../auth.js';
import type { AppDatabase } from '../db/database.js';
import {
  nameInUseResponse,
  nameOnListResponse,
  notFoundResponse,
  ValidationError,
} from '../errors.js';
import { requireHousehold, requireSession } from '../middleware.js';
import type { SuggestionService } from '../services/suggestion-service.js';
import type { SyncService } from '../services/sync-service.js';
import { collect, parseJsonBody, parseWith } from '../validation.js';

/** Mounts sync and suggestion routes scoped to the session user's household. */
export function registerSyncRoutes(
  app: Hono,
  deps: {
    auth: Auth;
    db: AppDatabase;
    sync: SyncService;
    suggestions: SuggestionService;
  },
): void {
  const session = requireSession(deps.auth);
  const household = requireHousehold(deps.db);

  app.get('/api/sync', session, household, async (c) => {
    const details: ApiErrorDetail[] = [];
    const since = await collect(details, () =>
      parseWith(sinceQuerySchema, c.req.query('since')),
    );
    if (since === undefined) throw new ValidationError(details);
    return c.json(deps.sync.getChanges(c.get('householdId'), since));
  });

  app.get('/api/suggestions', session, household, (c) =>
    c.json({ suggestions: deps.suggestions.list(c.get('householdId')) }),
  );

  // Online-only; no journal, version bump or SSE event: suggestions are not part of /api/sync.
  app.delete('/api/suggestions/:nameKey', session, household, async (c) => {
    if (c.req.header('X-Pantry-Household') !== c.get('householdId')) {
      throw new HTTPException(403);
    }
    if (Object.keys(c.req.query()).length > 0) {
      throw new ValidationError([
        { path: '', message: 'Query parameters are not supported.' },
      ]);
    }
    const params = parseWith(deleteSuggestionParamsSchema, c.req.param());
    const result = deps.suggestions.delete(
      c.get('householdId'),
      params.nameKey,
    );
    if (result.status === 'notFound') return notFoundResponse(c);
    if (result.status === 'inUse') return nameInUseResponse(c, result.lists);
    return c.body(null, 204);
  });

  // Online-only. Renamed items and barcode pairings reach other devices through /api/sync.
  app.patch('/api/suggestions/:nameKey', session, household, async (c) => {
    if (c.req.header('X-Pantry-Household') !== c.get('householdId')) {
      throw new HTTPException(403);
    }
    if (Object.keys(c.req.query()).length > 0) {
      throw new ValidationError([
        { path: '', message: 'Query parameters are not supported.' },
      ]);
    }
    const params = parseWith(deleteSuggestionParamsSchema, c.req.param());
    const body = await parseJsonBody(c, renameSuggestionBodySchema);
    const result = deps.suggestions.rename(
      c.get('householdId'),
      params.nameKey,
      body.name,
    );
    if (result.status === 'notFound') return notFoundResponse(c);
    if (result.status === 'onList') return nameOnListResponse(c, result.lists);
    return c.json({ suggestion: result.suggestion });
  });

  app.post('/api/suggestions/preserve-batch', session, household, async (c) => {
    // The header is a precondition; the authenticated session determines the scope.
    if (c.req.header('X-Pantry-Household') !== c.get('householdId')) {
      throw new HTTPException(403);
    }
    if (Object.keys(c.req.query()).length > 0) {
      throw new ValidationError([
        { path: '', message: 'Query parameters are not supported.' },
      ]);
    }
    const body = await parseJsonBody(c, preserveSuggestionsBodySchema);
    return c.json({
      results: deps.suggestions.preserve(c.get('householdId'), body.names),
    });
  });
}
