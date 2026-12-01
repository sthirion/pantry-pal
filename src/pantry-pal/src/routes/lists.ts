import type { Hono } from 'hono';
import { z } from 'zod';
import {
  changedAtSchema,
  listMutationBodySchema,
  putListBodySchema,
  uuidSchema,
} from '@pantry-pal/shared';
import type { ApiErrorDetail } from '@pantry-pal/shared';
import type { Auth } from '../auth.js';
import type { AppDatabase } from '../db/database.js';
import { listMutationRejectionResponse, ValidationError } from '../errors.js';
import { requireHousehold, requireSession } from '../middleware.js';
import type { ListService } from '../services/list-service.js';
import { collect, parseJsonBody, parseWith } from '../validation.js';

const listIdParamSchema = z.object({ listId: uuidSchema });
const deleteQuerySchema = z.object({ changedAt: changedAtSchema });
const MUTATION_KEYS = ['mutationId', 'baseListRevision', 'changes'];

/** A body naming any mutation field is a changed-field mutation; anything else is the legacy upsert. */
function isListMutationRequest(raw: unknown): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    !Array.isArray(raw) &&
    MUTATION_KEYS.some((key) => key in raw)
  );
}

/** Mounts `PUT` and `DELETE /api/lists/:listId`, scoped to the session user's household. */
export function registerListRoutes(
  app: Hono,
  deps: { auth: Auth; db: AppDatabase; lists: ListService },
): void {
  const session = requireSession(deps.auth);
  const household = requireHousehold(deps.db);

  app.put('/api/lists/:listId', session, household, async (c) => {
    const details: ApiErrorDetail[] = [];
    const params = await collect(details, () =>
      parseWith(listIdParamSchema, c.req.param()),
    );
    // The wrapper tells a rejected body (already reported) from a valid JSON `null` or scalar.
    const json = await collect(details, async () => ({
      raw: await parseJsonBody(c, z.unknown()),
    }));

    if (json && isListMutationRequest(json.raw)) {
      const mutation = await collect(details, () =>
        parseWith(listMutationBodySchema, json.raw),
      );
      if (!params || !mutation) throw new ValidationError(details);
      const outcome = deps.lists.mutate(
        c.get('householdId'),
        params.listId,
        mutation,
      );
      return outcome.status === 'accepted'
        ? c.json(outcome.response, 200)
        : listMutationRejectionResponse(c, outcome);
    }

    const body =
      json &&
      (await collect(details, () => parseWith(putListBodySchema, json.raw)));
    if (!params || !body) throw new ValidationError(details);

    const result = deps.lists.put(c.get('householdId'), params.listId, body);
    return c.json(
      {
        list: result.list,
        applied: result.applied,
        ...(result.mergedFromId !== undefined && {
          mergedFromId: result.mergedFromId,
        }),
      },
      result.created ? 201 : 200,
    );
  });

  app.delete('/api/lists/:listId', session, household, async (c) => {
    const details: ApiErrorDetail[] = [];
    const params = await collect(details, () =>
      parseWith(listIdParamSchema, c.req.param()),
    );
    const query = await collect(details, () =>
      parseWith(deleteQuerySchema, { changedAt: c.req.query('changedAt') }),
    );
    if (!params || !query) throw new ValidationError(details);

    const result = deps.lists.delete(
      c.get('householdId'),
      params.listId,
      query.changedAt,
      c.get('user').id,
    );
    if (result.status === 'stale') {
      return c.json({ list: result.list, applied: false }, 200);
    }
    return c.body(null, 204);
  });
}
