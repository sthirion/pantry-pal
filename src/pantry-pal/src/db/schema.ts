import { sql } from 'drizzle-orm';
import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { ListColor } from '@pantry-pal/shared';

/** Better Auth core `user` table. Timestamps use `timestamp_ms` because Better Auth writes `Date`s. */
export const user = sqliteTable(
  'user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: integer('email_verified', { mode: 'boolean' })
      .notNull()
      .default(false),
    image: text('image'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [uniqueIndex('user_email_unique').on(t.email)],
);

/** Better Auth `session` table. */
export const session = sqliteTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    token: text('token').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [
    uniqueIndex('session_token_unique').on(t.token),
    index('session_user_id_idx').on(t.userId),
  ],
);

/** Better Auth `account` table (holds the credential password hash). */
export const account = sqliteTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: integer('access_token_expires_at', {
      mode: 'timestamp_ms',
    }),
    refreshTokenExpiresAt: integer('refresh_token_expires_at', {
      mode: 'timestamp_ms',
    }),
    scope: text('scope'),
    password: text('password'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('account_user_id_idx').on(t.userId)],
);

/** Better Auth `verification` table (unused by the enabled endpoints, required by the adapter). */
export const verification = sqliteTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
);

export const household = sqliteTable('household', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const householdMember = sqliteTable(
  'household_member',
  {
    householdId: text('household_id')
      .notNull()
      .references(() => household.id),
    userId: text('user_id')
      .notNull()
      .references(() => user.id),
    role: text('role', { enum: ['owner', 'member'] }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.userId] }),
    uniqueIndex('household_member_user_id_unique').on(t.userId),
  ],
);

export const shoppingList = sqliteTable(
  'shopping_list',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id').notNull(),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    version: integer('version').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
    favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
    /** A palette key; the API validates it, so an unknown stored value is never written. */
    color: text('color').$type<ListColor>(),
    /** Per-list merge revision, separate from the household-wide `version` sync cursor. */
    listRevision: integer('list_revision').notNull().default(1),
    /** Greatest `listRevision` whose journal entry was pruned; 0 while the history is complete. */
    prunedThroughListRevision: integer('pruned_through_list_revision')
      .notNull()
      .default(0),
    /** Fractional order key within the household's favourite group; null on a tombstone. */
    position: text('position'),
    /** Device action time (epoch ms) of the winning move; null until a move or after a re-placement. */
    positionMovedAt: integer('position_moved_at'),
    /** `moveRevision` of the winning move: the tie-breaker when two moves share one action time. */
    positionMoveRevision: text('position_move_revision'),
  },
  (t) => [
    uniqueIndex('shopping_list_household_name_key_live_unique')
      .on(t.householdId, t.nameKey)
      .where(sql`${t.deletedAt} IS NULL`),
    index('shopping_list_household_version_idx').on(t.householdId, t.version),
  ],
);

/** One row per accepted list change: the fields it changed, ordered by `listRevision`. */
export const listChange = sqliteTable(
  'list_change',
  {
    listId: text('list_id')
      .notNull()
      .references(() => shoppingList.id, { onDelete: 'cascade' }),
    householdId: text('household_id').notNull(),
    listRevision: integer('list_revision').notNull(),
    mutationId: text('mutation_id').notNull(),
    /** JSON array of the changed field names. */
    fields: text('fields').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.listId, t.listRevision] }),
    index('list_change_created_at_idx').on(t.createdAt),
  ],
);

/** Idempotency receipt of an accepted list mutation; lives as long as its list. */
export const listMutationReceipt = sqliteTable(
  'list_mutation_receipt',
  {
    householdId: text('household_id').notNull(),
    mutationId: text('mutation_id').notNull(),
    listId: text('list_id')
      .notNull()
      .references(() => shoppingList.id, { onDelete: 'cascade' }),
    baseListRevision: integer('base_list_revision').notNull(),
    /** Canonical JSON of the normalized patch. */
    changes: text('changes').notNull(),
    /** JSON array of the fields the mutation applied. */
    appliedFields: text('applied_fields').notNull(),
    /** JSON array of `{ field, attemptedValue, serverValue }`. */
    conflicts: text('conflicts').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.mutationId] }),
    index('list_mutation_receipt_list_id_idx').on(t.listId),
  ],
);

export const listItem = sqliteTable(
  'list_item',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id').notNull(),
    listId: text('list_id')
      .notNull()
      .references(() => shoppingList.id),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    crossedOffAt: integer('crossed_off_at'),
    version: integer('version').notNull(),
    /** Per-item merge revision, separate from the household-wide `version` sync cursor. */
    itemRevision: integer('item_revision').notNull().default(1),
    /** Greatest `itemRevision` whose journal entry was pruned; 0 while the history is complete. */
    prunedThroughItemRevision: integer('pruned_through_item_revision')
      .notNull()
      .default(0),
    /** Household-wide favourite flag; always false on a soft-deleted row (see docs in story 48 design.md). */
    favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
    /**
     * Action time (epoch ms) of the winning explicit favourite intent: the ordering register of favorite.
     * Null until an explicit intent is recorded; favorite always equals the winning intent's value.
     */
    favoriteIntentAt: integer('favorite_intent_at'),
    /** Fractional order key within the list's favourite group; null on a tombstone. */
    position: text('position'),
    /** Device action time (epoch ms) of the winning move; null until a move or after a re-placement. */
    positionMovedAt: integer('position_moved_at'),
    /** `moveRevision` of the winning move: the tie-breaker when two moves share one action time. */
    positionMoveRevision: text('position_move_revision'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (t) => [
    uniqueIndex('list_item_list_name_key_live_unique')
      .on(t.listId, t.nameKey)
      .where(sql`${t.deletedAt} IS NULL`),
    index('list_item_household_version_idx').on(t.householdId, t.version),
  ],
);

/** One row per accepted item change: the fields it changed, ordered by `itemRevision`. */
export const itemChange = sqliteTable(
  'item_change',
  {
    itemId: text('item_id')
      .notNull()
      .references(() => listItem.id, { onDelete: 'cascade' }),
    householdId: text('household_id').notNull(),
    itemRevision: integer('item_revision').notNull(),
    mutationId: text('mutation_id').notNull(),
    /** JSON array of the changed field names. */
    fields: text('fields').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.itemRevision] }),
    index('item_change_created_at_idx').on(t.createdAt),
  ],
);

/** Idempotency receipt of an accepted item mutation; lives as long as its item. */
export const itemMutationReceipt = sqliteTable(
  'item_mutation_receipt',
  {
    householdId: text('household_id').notNull(),
    mutationId: text('mutation_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => listItem.id, { onDelete: 'cascade' }),
    baseItemRevision: integer('base_item_revision').notNull(),
    /** Canonical JSON of the normalized patch. */
    changes: text('changes').notNull(),
    /** JSON array of the fields the mutation applied. */
    appliedFields: text('applied_fields').notNull(),
    /** JSON array of `{ field, attemptedValue, serverValue }`. */
    conflicts: text('conflicts').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.mutationId] }),
    index('item_mutation_receipt_item_id_idx').on(t.itemId),
  ],
);

/** Idempotency receipt and accepted response snapshots; retained even if transferred rows are purged. */
export const itemTransferReceipt = sqliteTable(
  'item_transfer_receipt',
  {
    householdId: text('household_id').notNull(),
    transferId: text('transfer_id').notNull(),
    action: text('action', { enum: ['copy', 'move'] }).notNull(),
    sourceListId: text('source_list_id').notNull(),
    sourceItemId: text('source_item_id').notNull(),
    destinationListId: text('destination_list_id').notNull(),
    /** The destination item the transfer created or matched, which may differ from the id the client proposed. */
    destinationItemId: text('destination_item_id').notNull(),
    destinationOutcome: text('destination_outcome', {
      enum: ['created', 'restored', 'unchanged'],
    }).notNull(),
    sourceSnapshot: text('source_snapshot').notNull(),
    destinationSnapshot: text('destination_snapshot').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.transferId] }),
    index('item_transfer_receipt_destination_item_id_idx').on(
      t.destinationItemId,
    ),
  ],
);

export const itemSuggestion = sqliteTable(
  'item_suggestion',
  {
    householdId: text('household_id').notNull(),
    nameKey: text('name_key').notNull(),
    name: text('name').notNull(),
    useCount: integer('use_count').notNull(),
    lastUsedAt: integer('last_used_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.nameKey] }),
    index('item_suggestion_household_last_used_idx').on(
      t.householdId,
      sql`${t.lastUsedAt} desc`,
    ),
  ],
);

/** One row per household and canonical barcode; removal is a soft delete so it syncs as a tombstone. */
export const barcodePairing = sqliteTable(
  'barcode_pairing',
  {
    householdId: text('household_id').notNull(),
    barcode: text('barcode').notNull(),
    name: text('name').notNull(),
    version: integer('version').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.barcode] }),
    index('barcode_pairing_household_version_idx').on(t.householdId, t.version),
  ],
);

export const syncState = sqliteTable('sync_state', {
  householdId: text('household_id').primaryKey(),
  purgedThroughVersion: integer('purged_through_version').notNull(),
});

/** Single-row (id 1) record of the last daily tombstone purge, in epoch milliseconds. */
export const maintenanceState = sqliteTable('maintenance_state', {
  id: integer('id').primaryKey(),
  lastRunAt: integer('last_run_at').notNull(),
});

export const changeCounter = sqliteTable('change_counter', {
  id: integer('id').primaryKey(),
  value: integer('value').notNull(),
});

/** One Web Push subscription per browser device (`endpoint`); it survives sign-out and session invalidation. */
export const pushSubscription = sqliteTable(
  'push_subscription',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    householdId: text('household_id')
      .notNull()
      .references(() => household.id),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    /** Identifies the VAPID key pair the browser subscribed with. */
    applicationServerKeyId: text('application_server_key_id').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('push_subscription_endpoint_unique').on(t.endpoint),
    index('push_subscription_user_id_idx').on(t.userId),
    index('push_subscription_household_id_idx').on(t.householdId),
  ],
);

/** The household's single retained uploaded background; the bytes are private and served only through the API. */
export const householdAppearanceImage = sqliteTable(
  'household_appearance_image',
  {
    imageId: text('image_id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => household.id),
    contentType: text('content_type', {
      enum: ['image/jpeg', 'image/png', 'image/webp'],
    }).notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    byteSize: integer('byte_size').notNull(),
    data: blob('data', { mode: 'buffer' }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('household_appearance_image_household_id_idx').on(t.householdId),
  ],
);

/** One row per household once its appearance first changes; no row means plain, revision 0. */
export const householdAppearance = sqliteTable('household_appearance', {
  householdId: text('household_id')
    .primaryKey()
    .references(() => household.id),
  mode: text('mode', { enum: ['plain', 'seasonal', 'uploaded'] })
    .notNull()
    .default('plain'),
  /** The retained image, kept while another mode is selected; null until the first upload. */
  imageId: text('image_id').references(() => householdAppearanceImage.imageId),
  /** Increases by one for every committed mode change or image replacement. */
  revision: integer('revision').notNull().default(0),
  updatedAt: integer('updated_at').notNull(),
});

/** One row per push attempt (successful or not): the ledger of the rolling per-device handoff limit. */
export const pushHandoff = sqliteTable(
  'push_handoff',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => pushSubscription.id, { onDelete: 'cascade' }),
    attemptedAt: integer('attempted_at').notNull(),
  },
  (t) => [
    index('push_handoff_subscription_attempted_idx').on(
      t.subscriptionId,
      t.attemptedAt,
    ),
  ],
);
