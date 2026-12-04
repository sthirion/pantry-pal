import type { z } from 'zod';
import type { ApiError } from './errors.js';
import type {
  deleteItemsBodySchema,
  itemChangesSchema,
  itemMoveBodySchema,
  itemMutationBodySchema,
  itemTransferBodySchema,
  listChangesSchema,
  listColorSchema,
  listMoveBodySchema,
  listMutationBodySchema,
  preserveSuggestionsBodySchema,
  putItemBodySchema,
  putBarcodeBodySchema,
  putListBodySchema,
  removeSubscriptionBodySchema,
  saveSubscriptionBodySchema,
  updateNotificationSettingsBodySchema,
} from './schemas.js';

export type ListColor = z.infer<typeof listColorSchema>;
export type PutListBody = z.infer<typeof putListBodySchema>;
export type ListChanges = z.infer<typeof listChangesSchema>;
export type ListMutationBody = z.infer<typeof listMutationBodySchema>;
export type ListField = keyof ListChanges;
export type PutItemBody = z.infer<typeof putItemBodySchema>;
export type DeleteItemsBody = z.infer<typeof deleteItemsBodySchema>;
export type ItemChanges = z.infer<typeof itemChangesSchema>;
export type ItemMutationBody = z.infer<typeof itemMutationBodySchema>;
export type PreserveSuggestionsBody = z.infer<
  typeof preserveSuggestionsBodySchema
>;
export type ItemField = keyof ItemChanges;
export type SaveSubscriptionBody = z.infer<typeof saveSubscriptionBodySchema>;
export type RemoveSubscriptionBody = z.infer<
  typeof removeSubscriptionBodySchema
>;
export type UpdateNotificationSettingsBody = z.infer<
  typeof updateNotificationSettingsBodySchema
>;

/** Current-device notification state; `pendingRemoteRemoval` is only ever set by the offline client queue. */
export interface NotificationSettings {
  enabled: boolean;
  subscriptionId: string | null;
  applicationServerKeyId: string | null;
  pendingRemoteRemoval: boolean;
}

/** Body of `POST /api/notifications/subscriptions` success (`201` first save, `200` update). */
export interface SaveSubscriptionResponse {
  subscriptionId: string;
  enabled: true;
}

/** The active VAPID public key the browser subscribes with. */
export interface PushPublicKeyResponse {
  applicationServerKeyId: string;
  publicKey: string;
}

/** Content of a Web Push message; the service worker falls back to generic text and `/lists` when it is malformed. */
export interface PushNotificationPayload {
  title: string;
  body: string;
  /** The lists the message names; one live list opens that list, anything else opens `/lists`. */
  lists: { id: string; deleted?: true }[];
  /** Active, non-crossed-off items across live lists; 0 clears the app badge. */
  badge: number;
}
export type ListMoveBody = z.infer<typeof listMoveBodySchema>;
export type ItemMoveBody = z.infer<typeof itemMoveBodySchema>;
export type ItemTransferBody = z.infer<typeof itemTransferBodySchema>;
export type ItemTransferAction = ItemTransferBody['action'];

/** What a transfer did to the destination: added a new item, made a crossed-off match active, or found it active. */
export type ItemTransferDestinationOutcome =
  | 'created'
  | 'restored'
  | 'unchanged';

/** `200` body of an accepted transfer; a Move's `source` is the removed (soft-deleted) row. */
export interface ItemTransferResponse {
  transferId: string;
  action: ItemTransferAction;
  source: ListItem;
  destination: ListItem;
  destinationOutcome: ItemTransferDestinationOutcome;
  version: number;
  replayed: boolean;
}
/** A field a list change journal can record: the patch fields plus a position change. */
export type ListMoveField = ListField | 'position';
/** A field an item change journal can record: the patch fields plus a position change. */
export type ItemMoveField = ItemField | 'position';

export interface PreserveSuggestionsResponse {
  results: { id: string; status: 'added' | 'existing' }[];
}

export interface MeResponse {
  user: { id: string; name: string; email: string };
  household: { id: string; name: string };
  sessionExpiresAt: string;
}

export interface ShoppingList {
  id: string;
  name: string;
  favorite: boolean;
  color: ListColor | null;
  /** Household-wide sync cursor value of this list's last change; the `since` cursor domain. */
  version: number;
  /** Per-list merge revision; the base of a list mutation, never a `since` cursor. */
  listRevision: number;
  /** Fractional order key within the list's favourite group; `null` until placed and on a tombstone. */
  position?: string | null;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ListItem {
  id: string;
  listId: string;
  name: string;
  crossedOffAt: string | null;
  /** Household-wide favourite flag; always false on a tombstone. */
  favorite: boolean;
  /** Household-wide sync cursor value of this item's last change; the `since` cursor domain. */
  version: number;
  /** Per-item merge revision; the base of an item mutation, never a `since` cursor. */
  itemRevision: number;
  /** Fractional order key within the item's favourite group; `null` until placed and on a tombstone. */
  position?: string | null;
  updatedAt: string;
  deletedAt: string | null;
}

export type ItemMutationConflict =
  | { field: 'name'; attemptedValue: string; serverValue: string }
  | { field: 'crossedOff'; attemptedValue: boolean; serverValue: boolean }
  | { field: 'favorite'; attemptedValue: boolean; serverValue: boolean };

/** `200` body of an accepted item mutation; `version` is the household sync cursor. */
export interface ItemMutationResponse {
  mutationId: string;
  item: ListItem;
  itemRevision: number;
  version: number;
  appliedFields: ItemField[];
  conflicts: ItemMutationConflict[];
  replayed: boolean;
}

export type ListMutationConflict =
  | { field: 'name'; attemptedValue: string; serverValue: string }
  | { field: 'favorite'; attemptedValue: boolean; serverValue: boolean }
  | {
      field: 'color';
      attemptedValue: ListColor | null;
      serverValue: ListColor | null;
    };

/** `200` body of an accepted list mutation; `version` is the household sync cursor. */
export interface ListMutationResponse {
  mutationId: string;
  list: ShoppingList;
  listRevision: number;
  version: number;
  appliedFields: ListField[];
  conflicts: ListMutationConflict[];
  replayed: boolean;
}

/** A move that lost to a later one: the stored position stays and the attempted one is reported. */
export interface PositionConflict {
  field: 'position';
  attemptedValue: string;
  serverValue: string | null;
}

/** `200` body of an accepted list move; `applied` tells whether its position won the same-entry race. */
export interface ListMoveResponse {
  moveRevision: string;
  list: ShoppingList;
  listRevision: number;
  version: number;
  applied: boolean;
  appliedFields: ListMoveField[];
  conflicts: (ListMutationConflict | PositionConflict)[];
  replayed: boolean;
}

/** `200` body of an accepted item move; `applied` tells whether its position won the same-entry race. */
export interface ItemMoveResponse {
  moveRevision: string;
  item: ListItem;
  itemRevision: number;
  version: number;
  applied: boolean;
  appliedFields: ItemMoveField[];
  conflicts: (ItemMutationConflict | PositionConflict)[];
  replayed: boolean;
}

/** `409` body of a rejected list mutation. */
export interface ListMutationRejection extends ApiError {
  list: ShoppingList;
  listRevision: number;
  version: number;
}

/** `409` body of a rejected item mutation. */
export interface ItemMutationRejection extends ApiError {
  item: ListItem;
  itemRevision: number;
  version: number;
}

export interface Suggestion {
  name: string;
  useCount: number;
  lastUsedAt: string;
}

/** A household's pairing of a canonical barcode with an item name. */
export interface BarcodePairing {
  /** Canonical barcode: 13 digits for EAN-13 and UPC-A, 8 digits for EAN-8 and UPC-E. */
  barcode: string;
  name: string;
  /** Household-wide sync cursor value of this pairing's last change; the `since` cursor domain. */
  version: number;
  updatedAt: string;
  /** Non-null only on a tombstone in a `/api/sync` delta. */
  deletedAt: string | null;
}

/** `200` body of `GET /api/barcodes/:barcode`. */
export interface BarcodePairingResponse {
  pairing: BarcodePairing;
}

/** `201`/`200` body of `PUT /api/barcodes/:barcode`; `version` is the household sync cursor. */
export interface PutBarcodePairingResponse {
  pairing: BarcodePairing;
  version: number;
}

export type PutBarcodeBody = z.infer<typeof putBarcodeBodySchema>;

export interface SyncResponse {
  version: number;
  full: boolean;
  lists: ShoppingList[];
  items: ListItem[];
  barcodes: BarcodePairing[];
}

export interface SuggestionsResponse {
  suggestions: Suggestion[];
}

export type OutboxMutation =
  | { id: string; kind: 'putList'; listId: string; body: PutListBody }
  | { id: string; kind: 'deleteList'; listId: string; changedAt: string }
  | {
      id: string;
      kind: 'putItem';
      listId: string;
      itemId: string;
      body: PutItemBody;
    }
  | {
      id: string;
      kind: 'deleteItem';
      listId: string;
      itemId: string;
      changedAt: string;
    }
  | {
      id: string;
      kind: 'deleteItems';
      listId: string;
      body: DeleteItemsBody;
    };
