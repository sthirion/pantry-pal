import Dexie, { type EntityTable } from 'dexie';
import { v7 as uuidv7 } from 'uuid';
import type {
  BarcodePairing,
  ListItem,
  ShoppingList,
  Suggestion,
} from '@pantry-pal/shared';
import type { HouseholdAppearance } from './appearance.types';
import type { MeResponse } from './auth.types';
import { withListDefaults } from './listsView';
import type {
  ConflictRecord,
  ListReviewRecord,
  MoveReviewRecord,
  OutboxEntry,
  QueuedMutation,
} from './outbox.types';

export type { OutboxEntry } from './outbox.types';

export type MetaKey = 'cursor' | 'userId' | 'householdId' | 'resync';

export interface MetaRecord {
  key: MetaKey;
  value: string | number;
}

export interface StoredSession {
  id: 'current';
  me: MeResponse;
}

/** A suggestion row keyed by its normalized name so lookups are case-insensitive. */
export interface StoredSuggestion extends Suggestion {
  nameKey: string;
}

export interface PreservedName {
  id: string;
  householdId: string;
  name: string;
  source: 'deleted-list' | 'item-not-added' | 'unsynced-item' | 'scanned';
  state: 'pending' | 'review' | 'local-only' | 'saved' | 'awaiting-create';
  createdAt: string;
  createMutation?: Extract<QueuedMutation, { kind: 'putItem' }>;
  errorStatus?: number;
  noticeDismissed?: boolean;
}

/**
 * A scanned pairing the server rejected on replay. It stays until the member dismisses it, so it survives reloads;
 * the row's existence is the "not dismissed" flag. At most one per barcode.
 */
export interface PairingRejection {
  barcode: string;
  name: string;
  status: number;
  recordedAt: string;
}

/** The last household appearance this device saw for a user, so it shows while offline. */
export interface StoredAppearance extends HouseholdAppearance {
  userId: string;
}

/** An authorized uploaded image, keyed by the signed-in user and the server-issued image UUID. */
export interface StoredAppearanceImage {
  key: string;
  userId: string;
  imageId: string;
  contentType: string;
  data: ArrayBuffer;
  cachedAt: string;
}

export const appearanceImageKey = (userId: string, imageId: string): string =>
  `${userId}:${imageId}`;

export class PantryDb extends Dexie {
  lists!: EntityTable<ShoppingList, 'id'>;
  items!: EntityTable<ListItem, 'id'>;
  suggestions!: EntityTable<StoredSuggestion, 'nameKey'>;
  outbox!: EntityTable<OutboxEntry, 'seq'>;
  meta!: EntityTable<MetaRecord, 'key'>;
  itemConflicts!: EntityTable<ConflictRecord, 'mutationId'>;
  preservedNames!: EntityTable<PreservedName, 'id'>;
  listConflicts!: EntityTable<ListReviewRecord, 'key'>;
  moveReviews!: EntityTable<MoveReviewRecord, 'key'>;
  appearance!: EntityTable<StoredAppearance, 'userId'>;
  appearanceImages!: EntityTable<StoredAppearanceImage, 'key'>;
  sessions!: EntityTable<StoredSession, 'id'>;
  barcodes!: EntityTable<BarcodePairing, 'barcode'>;
  pairingRejections!: EntityTable<PairingRejection, 'barcode'>;

  constructor(name = 'pantry-pal') {
    super(name);
    this.version(1).stores({
      lists: 'id',
      items: 'id, listId',
      suggestions: 'nameKey',
      outbox: '++seq',
      meta: 'key',
    });
    this.version(2)
      .stores({ itemConflicts: 'mutationId, listId' })
      // Rows stored before 2 lack `itemRevision`; the next pull starts from scratch to fill it in.
      .upgrade((tx) => tx.table('meta').delete('cursor'));
    this.version(3).stores({
      preservedNames: 'id, householdId, state, [householdId+state]',
    });
    this.version(4)
      .stores({})
      .upgrade(async (tx) => {
        // Rows stored before 4 lack `favorite`: show them as not favourite now, and start the next pull
        // from scratch so every row is refilled with the server's value.
        await tx
          .table('items')
          .toCollection()
          .modify((item: { favorite?: boolean }) => {
            item.favorite = false;
          });
        await tx.table('meta').delete('cursor');
      });
    this.version(5)
      .stores({ listConflicts: 'key, listId' })
      .upgrade(async (tx) => {
        // Rows stored before 5 lack the favourite, colour, and revision; fill them and refresh on the next pull.
        await tx
          .table<ShoppingList>('lists')
          .toCollection()
          .modify((row) => {
            Object.assign(row, withListDefaults(row));
          });
        await tx.table('meta').delete('cursor');
      });
    this.version(7)
      .stores({ moveReviews: 'key, listId' })
      .upgrade(async (tx) => {
        // Rows stored before 7 lack `position`: they sort after placed rows until the next pull, which starts
        // from scratch so every row is refilled with the server's order key.
        for (const table of ['lists', 'items']) {
          await tx
            .table(table)
            .toCollection()
            .modify((row: { position?: string | null }) => {
              row.position ??= null;
            });
        }
        await tx.table('meta').delete('cursor');
      });
    this.version(8).stores({
      appearance: 'userId',
      appearanceImages: 'key, userId',
    });
    this.version(9).stores({ sessions: 'id' });
    this.version(10)
      .stores({ barcodes: 'barcode' })
      // A client older than 10 skipped `barcodes` in its pulls; the next pull starts from scratch to fill them.
      .upgrade((tx) => tx.table('meta').delete('cursor'));
    this.version(11).stores({ pairingRejections: 'barcode' });
  }
}

export const db = new PantryDb();

export async function getMeta<T extends string | number>(
  key: MetaKey,
): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined;
}

export async function setMeta(
  key: MetaKey,
  value: string | number,
): Promise<void> {
  await db.meta.put({ key, value });
}

/**
 * Records that local rows can differ from the server, so every pull replaces them until one succeeds. Each call
 * stores a new value: a pull clears only the marker it saw before its request. Call inside the transaction that
 * takes the change back.
 */
export async function markResync(): Promise<void> {
  await setMeta('resync', uuidv7());
}

/** Clears user data while keeping household-bound names that still need preservation or review. */
export async function clearUserStores(): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.lists,
      db.items,
      db.suggestions,
      db.outbox,
      db.meta,
      db.itemConflicts,
      db.listConflicts,
      db.moveReviews,
      db.preservedNames,
      db.appearance,
      db.appearanceImages,
      db.sessions,
      db.barcodes,
      db.pairingRejections,
    ],
    async () => {
      const entries = await db.outbox.orderBy('seq').toArray();
      const creates = new Map(
        entries.flatMap((entry) =>
          entry.mutation.kind === 'putItem'
            ? [[entry.mutation.itemId, entry] as const]
            : [],
        ),
      );
      if (creates.size > 0) {
        const householdId = (await db.meta.get('householdId'))?.value;
        if (typeof householdId !== 'string' || householdId.length === 0) {
          throw new Error(
            'Cannot retain pending item names without a household session.',
          );
        }
        for (const { mutation } of creates.values()) {
          if (mutation.kind !== 'putItem') continue;
          if (!(await db.preservedNames.get(mutation.id))) {
            const [item, list] = await Promise.all([
              db.items.get(mutation.itemId),
              db.lists.get(mutation.listId),
            ]);
            if (item?.deletedAt || list?.deletedAt) continue;
            await db.preservedNames.add({
              id: mutation.id,
              householdId,
              name: mutation.body.name,
              source: 'unsynced-item',
              state: 'awaiting-create',
              createMutation: mutation,
              createdAt: new Date().toISOString(),
            });
          }
        }
      }
      await Promise.all([
        db.lists.clear(),
        db.items.clear(),
        db.suggestions.clear(),
        db.outbox.clear(),
        db.meta.clear(),
        db.itemConflicts.clear(),
        db.listConflicts.clear(),
        db.moveReviews.clear(),
        db.appearance.clear(),
        db.appearanceImages.clear(),
        db.sessions.clear(),
        db.barcodes.clear(),
        db.pairingRejections.clear(),
      ]);
    },
  );
}

/** Empties every store, including retained names. */
export async function clearAllStores(): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.lists,
      db.items,
      db.suggestions,
      db.outbox,
      db.meta,
      db.itemConflicts,
      db.listConflicts,
      db.moveReviews,
      db.preservedNames,
      db.appearance,
      db.appearanceImages,
      db.sessions,
      db.barcodes,
      db.pairingRejections,
    ],
    async () => {
      await Promise.all([
        db.barcodes.clear(),
        db.pairingRejections.clear(),
        db.appearance.clear(),
        db.appearanceImages.clear(),
        db.sessions.clear(),
        db.listConflicts.clear(),
        db.moveReviews.clear(),
        db.lists.clear(),
        db.items.clear(),
        db.suggestions.clear(),
        db.outbox.clear(),
        db.meta.clear(),
        db.itemConflicts.clear(),
        db.preservedNames.clear(),
      ]);
    },
  );
}

/** Asks the browser not to evict the store; call after sign-in. Returns whether storage is persistent. */
export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return false;
  }
  return navigator.storage.persist();
}
