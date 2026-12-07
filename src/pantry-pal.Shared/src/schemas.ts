import { z } from 'zod';
import { isValidBarcode, normalizeBarcode } from './barcode.js';
import { displayName, nameKey, titleCaseName } from './names.js';
import { MAX_POSITION_INPUT_LENGTH } from './positions.js';

export const uuidSchema = z.uuid();

export const changedAtSchema = z.iso.datetime({ offset: true });

/** ISO 8601 UTC instant with a literal `Z` and seconds; offsets such as `+00:00` are rejected. */
export const movedAtSchema = z.iso.datetime();

const boundedName = (max: number) =>
  z
    .string()
    .transform(displayName)
    .pipe(
      z
        .string()
        .min(1, `Must be 1 to ${max} characters.`)
        .max(max, `Must be 1 to ${max} characters.`),
    );

/** An item name: bounded like `boundedName` and stored in title case (the length never changes). */
const itemName = (max: number) => boundedName(max).transform(titleCaseName);

/** The fixed list colour palette; the wire value is the lower-case key. */
export const LIST_COLORS = [
  'red',
  'orange',
  'green',
  'teal',
  'blue',
  'purple',
] as const;

export const listColorSchema = z.enum(LIST_COLORS, {
  error: 'Must be a lower-case palette colour key.',
});

const favoriteSchema = z.boolean({ error: 'Must be a boolean.' });

/** Legacy upsert body; `favorite` and `color` are optional and omitted means unchanged. */
export const putListBodySchema = z.object({
  name: boundedName(100),
  changedAt: changedAtSchema,
  favorite: favoriteSchema.optional(),
  color: listColorSchema.nullable().optional(),
});

/** Changed-field patch of a list mutation: only allowlisted fields, at least one. */
export const listChangesSchema = z
  .strictObject({
    name: boundedName(100).optional(),
    favorite: favoriteSchema.optional(),
    color: listColorSchema.nullable().optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Must change at least one field.',
  });

export const listMutationBodySchema = z.strictObject({
  mutationId: uuidSchema,
  baseListRevision: z.int().positive(),
  changes: listChangesSchema,
});

/**
 * Legacy item upsert. favorite is optional: omission preserves an existing item's value and defaults a new
 * item to false; an explicit boolean is a favourite intent whose action time is changedAt.
 */
export const putItemBodySchema = z.object({
  // Kept as typed (cleaned only): the service decides a rename from it, then stores the title-case form.
  name: boundedName(200),
  crossedOff: z.boolean(),
  favorite: z.boolean().optional(),
  changedAt: changedAtSchema,
});

export const MAX_PRESERVE_NAMES = 100;

/**
 * Path params of `DELETE /api/suggestions/:nameKey`. The segment is a saved name (or its key);
 * it is validated like an item name (1 to 200 characters) and normalised with `nameKey`.
 */
export const deleteSuggestionParamsSchema = z.strictObject({
  nameKey: boundedName(200).transform(nameKey),
});

/** Body of `PATCH /api/suggestions/:nameKey`: the new display name. */
export const renameSuggestionBodySchema = z.strictObject({
  name: itemName(200),
});

/** A supported barcode (EAN-13, EAN-8, UPC-A, UPC-E), transformed to its canonical form. */
export const barcodeSchema = z
  .string({ error: 'Must be a valid EAN-13, EAN-8, UPC-A or UPC-E barcode.' })
  .refine(isValidBarcode, {
    error: 'Must be a valid EAN-13, EAN-8, UPC-A or UPC-E barcode.',
  })
  .transform((value) => normalizeBarcode(value) as string);

/** Path params of `GET`, `PUT` and `DELETE /api/barcodes/:barcode`. */
export const barcodeParamsSchema = z.strictObject({ barcode: barcodeSchema });

/** Body of `PUT /api/barcodes/:barcode`: the item name the barcode stands for. */
export const putBarcodeBodySchema = z.strictObject({ name: itemName(200) });

export const preserveSuggestionsBodySchema = z
  .strictObject({
    names: z
      .array(z.strictObject({ id: uuidSchema, name: boundedName(200) }))
      .min(1)
      .max(MAX_PRESERVE_NAMES),
  })
  .superRefine(({ names }, ctx) => {
    const ids = new Set<string>();
    names.forEach(({ id }, index) => {
      const key = id.toLowerCase();
      if (ids.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['names', index, 'id'],
          message: 'Each id must be unique.',
        });
      }
      ids.add(key);
    });
  });

/** Changed-field patch of an item mutation: only allowlisted fields, at least one. */
export const itemChangesSchema = z
  .strictObject({
    name: boundedName(200).optional(),
    crossedOff: z.boolean().optional(),
    favorite: z.boolean().optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'Must change at least one field.',
  });

/**
 * Item mutation. A favorite change carries its explicit ordering intent as favoriteChangedAt, the device
 * action time of the user's favourite/unfavourite; it is required with changes.favorite and rejected without it.
 */
export const itemMutationBodySchema = z
  .strictObject({
    mutationId: uuidSchema,
    baseItemRevision: z.int().positive(),
    changes: itemChangesSchema,
    favoriteChangedAt: changedAtSchema.optional(),
  })
  .superRefine((body, ctx) => {
    const hasFavorite = body.changes.favorite !== undefined;
    const hasIntentTime = body.favoriteChangedAt !== undefined;
    if (hasFavorite && !hasIntentTime) {
      ctx.addIssue({
        code: 'custom',
        path: ['favoriteChangedAt'],
        message: 'Required when changing favorite.',
      });
    }
    if (!hasFavorite && hasIntentTime) {
      ctx.addIssue({
        code: 'custom',
        path: ['favoriteChangedAt'],
        message: 'Only allowed when changing favorite.',
      });
    }
  });

/** A fractional position key: letters and digits, not ending in 0 (see `positionBetween`). */
export const positionSchema = z
  .string()
  .max(MAX_POSITION_INPUT_LENGTH, 'Must be at most 128 characters.')
  .regex(
    /^[0-9A-Za-z]*[1-9A-Za-z]$/,
    'Must be a position key of letters and digits that does not end in 0.',
  );

/**
 * Reorder of a list. `moveRevision` is the device's unique id of the move: it is the replay key and, when two
 * moves carry the same `movedAt`, the higher value wins. `movedAt` is the device action time and is never
 * clamped. `changes` may carry independent fields; the favourite state is not one of them, because a move
 * stays inside its group.
 */
export const listMoveBodySchema = z.strictObject({
  moveRevision: uuidSchema,
  baseListRevision: z.int().positive(),
  position: positionSchema,
  movedAt: movedAtSchema,
  changes: z
    .strictObject({
      name: boundedName(100).optional(),
      color: listColorSchema.nullable().optional(),
    })
    .optional(),
});

/** Reorder of an active item; `changes` may rename it but never crosses it off or favourites it. */
export const itemMoveBodySchema = z.strictObject({
  moveRevision: uuidSchema,
  baseItemRevision: z.int().positive(),
  position: positionSchema,
  movedAt: movedAtSchema,
  changes: z.strictObject({ name: boundedName(200).optional() }).optional(),
});

export const ITEM_TRANSFER_ACTIONS = ['copy', 'move'] as const;

/**
 * Copy or move of an item to another list of the household. `transferId` is the idempotency key of the
 * operation; `destinationItemId` is the id the destination item takes when the destination list has no
 * item of the same name (a match keeps its own id). `sourceItemRevision` and `destinationMatch` are the
 * source revision and the destination match (`null` for none) the member previewed; the server rejects the
 * whole transfer when either differs at commit.
 */
export const itemTransferBodySchema = z.strictObject({
  transferId: uuidSchema,
  action: z.enum(ITEM_TRANSFER_ACTIONS, { error: 'Must be copy or move.' }),
  destinationListId: uuidSchema,
  destinationItemId: uuidSchema,
  sourceItemRevision: z.int().positive(),
  destinationMatch: z
    .strictObject({ itemId: uuidSchema, itemRevision: z.int().positive() })
    .nullable(),
});

export const deleteItemsBodySchema = z.object({
  itemIds: z.array(uuidSchema).min(1).max(500),
  changedAt: changedAtSchema,
});

/** `since` query parameter: non-negative integer string, defaults to 0. */
export const sinceQuerySchema = z
  .string()
  .regex(/^\d+$/, 'Must be a non-negative integer.')
  .transform(Number)
  .pipe(
    z.number().refine(Number.isSafeInteger, 'Must be a non-negative integer.'),
  )
  .default(0);

const PUSH_ENDPOINT_MAX = 2048;
const PUSH_P256DH_MAX = 128;
const PUSH_AUTH_MAX = 64;
const KEY_ID_MAX = 64;
const BLOCKED_HOST_SUFFIXES = ['localhost', 'local', 'internal', 'localdomain'];

/**
 * SSRF guard for a push endpoint the server will POST to: https on the default port, no credentials or
 * fragment, and a public-looking DNS name (no IP literal, single-label or local-network host).
 */
export function isSafePushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    url.hash !== ''
  ) {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') || /^[\d.]+$/.test(host) || !host.includes('.')) {
    return false;
  }
  return !BLOCKED_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

const pushEndpointSchema = z
  .string({ error: 'Must be a string.' })
  .max(PUSH_ENDPOINT_MAX, `Must be at most ${PUSH_ENDPOINT_MAX} characters.`)
  .refine(isSafePushEndpoint, 'Must be a public https push service URL.');

const base64UrlSchema = (max: number) =>
  z
    .string({ error: 'Must be a string.' })
    .min(1, 'Must not be empty.')
    .max(max, `Must be at most ${max} characters.`)
    .regex(/^[A-Za-z0-9_-]+$/, 'Must be base64url.');

/** Body of `POST /api/notifications/subscriptions`: one browser PushSubscription plus its key id. */
export const saveSubscriptionBodySchema = z.strictObject({
  subscription: z.strictObject({
    endpoint: pushEndpointSchema,
    keys: z.strictObject({
      p256dh: base64UrlSchema(PUSH_P256DH_MAX),
      auth: base64UrlSchema(PUSH_AUTH_MAX),
    }),
  }),
  applicationServerKeyId: base64UrlSchema(KEY_ID_MAX),
});

/** Body of `DELETE /api/notifications/subscriptions`. */
export const removeSubscriptionBodySchema = z.strictObject({
  endpoint: pushEndpointSchema,
});

/** Body of `PUT /api/notifications/settings`; `endpoint` names the current device's subscription. */
export const updateNotificationSettingsBodySchema = z.strictObject({
  enabled: z.boolean({ error: 'Must be a boolean.' }),
  endpoint: pushEndpointSchema,
});

/** Query of `GET /api/notifications/settings`; omitted means this device has no subscription. */
export const notificationSettingsQuerySchema = z.strictObject({
  endpoint: pushEndpointSchema.optional(),
});
