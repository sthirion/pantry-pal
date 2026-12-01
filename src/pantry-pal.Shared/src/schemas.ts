import { z } from 'zod';
import { displayName } from './names.js';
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
  name: boundedName(200),
  crossedOff: z.boolean(),
  favorite: z.boolean().optional(),
  changedAt: changedAtSchema,
});

export const MAX_PRESERVE_NAMES = 100;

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
