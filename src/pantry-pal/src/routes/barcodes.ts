import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { barcodeParamsSchema, putBarcodeBodySchema } from '@pantry-pal/shared';
import type { Auth } from '../auth.js';
import type { AppDatabase } from '../db/database.js';
import { notFoundResponse, ValidationError } from '../errors.js';
import { requireHousehold, requireSession } from '../middleware.js';
import type { BarcodeService } from '../services/barcode-service.js';
import { parseJsonBody, parseWith } from '../validation.js';

/** Mounts the online-only barcode pairing routes, scoped to the session user's household. */
export function registerBarcodeRoutes(
  app: Hono,
  deps: { auth: Auth; db: AppDatabase; barcodes: BarcodeService },
): void {
  const session = requireSession(deps.auth);
  const household = requireHousehold(deps.db);

  /** Header precondition, then query rejection, then the canonical barcode of the path. */
  const guard = (c: Context): string => {
    if (c.req.header('X-Pantry-Household') !== c.get('householdId')) {
      throw new HTTPException(403);
    }
    if (Object.keys(c.req.query()).length > 0) {
      throw new ValidationError([
        { path: '', message: 'Query parameters are not supported.' },
      ]);
    }
    return parseWith(barcodeParamsSchema, c.req.param()).barcode;
  };

  app.get('/api/barcodes/:barcode', session, household, (c) => {
    const barcode = guard(c);
    const pairing = deps.barcodes.get(c.get('householdId'), barcode);
    return pairing ? c.json({ pairing }) : notFoundResponse(c);
  });

  app.put('/api/barcodes/:barcode', session, household, async (c) => {
    const barcode = guard(c);
    const body = await parseJsonBody(c, putBarcodeBodySchema);
    const { created, pairing, version } = deps.barcodes.put(
      c.get('householdId'),
      barcode,
      body.name,
    );
    return c.json({ pairing, version }, created ? 201 : 200);
  });

  app.delete('/api/barcodes/:barcode', session, household, (c) => {
    const barcode = guard(c);
    return deps.barcodes.delete(c.get('householdId'), barcode)
      ? c.body(null, 204)
      : notFoundResponse(c);
  });
}
