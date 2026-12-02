import type { Hono } from 'hono';
import { z } from 'zod';
import { uuidSchema } from '@pantry-pal/shared';
import type { Auth } from '../auth.js';
import type { AppDatabase } from '../db/database.js';
import {
  forbiddenResponse,
  notFoundResponse,
  ValidationError,
} from '../errors.js';
import { requireHousehold, requireSession } from '../middleware.js';
import { MAX_IMAGE_BYTES, processImage } from '../services/appearance-image.js';
import {
  putAppearanceBodySchema,
  type AppearanceService,
} from '../services/appearance-service.js';
import { parseJsonBody, parseWith } from '../validation.js';

/** Room for the boundary lines and part headers around the file; the file itself is counted separately. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const MAX_BODY_BYTES = MAX_IMAGE_BYTES + MULTIPART_OVERHEAD_BYTES;
const FILE_FIELD = 'file';

const imageParamSchema = z.object({ imageId: uuidSchema });

const invalidUpload = (message: string) =>
  new ValidationError([{ path: FILE_FIELD, message }]);

/** Buffers the request body, giving up as soon as it exceeds what a valid upload can need. */
async function readBoundedBody(request: Request): Promise<Buffer> {
  const declared = Number(request.headers.get('content-length'));
  if (declared > MAX_BODY_BYTES) {
    throw invalidUpload('The upload is larger than 10 MiB.');
  }
  if (!request.body) throw invalidUpload('The upload has no body.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    if (received > MAX_BODY_BYTES) {
      await reader.cancel();
      throw invalidUpload('The upload is larger than 10 MiB.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Extracts the bytes of the one `file` field of a multipart body. */
async function readUploadedFile(request: Request): Promise<Buffer> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    throw invalidUpload('Content-Type must be multipart/form-data.');
  }
  const body = await readBoundedBody(request);
  let form: FormData;
  try {
    form = await new Response(body, {
      headers: { 'content-type': contentType },
    }).formData();
  } catch {
    throw invalidUpload('The multipart body is malformed.');
  }
  const entries = [...form.entries()];
  const [entry] = entries;
  if (entries.length !== 1 || entry?.[0] !== FILE_FIELD) {
    throw invalidUpload('Send exactly one field named "file".');
  }
  const file = entry[1];
  if (typeof file === 'string') {
    throw invalidUpload('The "file" field must be a file.');
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw invalidUpload('The file is larger than 10 MiB.');
  }
  return Buffer.from(await file.arrayBuffer());
}

/**
 * Mounts `/api/appearance*`. Every route needs a session and a household taken from the session;
 * the household never comes from the request.
 */
export function registerAppearanceRoutes(
  app: Hono,
  deps: { auth: Auth; db: AppDatabase; appearance: AppearanceService },
): void {
  const session = requireSession(deps.auth);
  const household = requireHousehold(deps.db);
  const { appearance } = deps;

  app.get('/api/appearance', session, household, (c) =>
    c.json(appearance.get(c.get('householdId'))),
  );

  app.put('/api/appearance', session, household, async (c) => {
    const body = await parseJsonBody(c, putAppearanceBodySchema);
    return c.json(appearance.setMode(c.get('householdId'), body.mode));
  });

  app.put('/api/appearance/image', session, household, async (c) => {
    const bytes = await readUploadedFile(c.req.raw);
    const image = await processImage(bytes);
    return c.json(appearance.replaceImage(c.get('householdId'), image));
  });

  app.get('/api/appearance/images/:imageId', session, household, (c) => {
    const { imageId } = parseWith(imageParamSchema, c.req.param());
    const result = appearance.getImage(
      c.get('householdId'),
      imageId.toLowerCase(),
    );
    if (result.status === 'forbidden') return forbiddenResponse(c);
    if (result.status === 'not_found') return notFoundResponse(c);
    return c.body(new Uint8Array(result.data), 200, {
      'Content-Type': result.contentType,
      'Content-Length': String(result.data.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  });
}
