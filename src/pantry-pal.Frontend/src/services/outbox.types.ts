import type {
  ApiErrorDetail,
  ItemChanges,
  ItemMutationConflict,
  ItemMutationRejectionCode,
  ListChanges,
  ListColor,
  ListField,
  MoveRejectionCode,
  OutboxMutation,
} from '@pantry-pal/shared';

/** A changed-field edit of an item the server already knows; `baseItemRevision` is the merge base. */
export interface UpdateItemMutation {
  id: string;
  kind: 'updateItem';
  listId: string;
  itemId: string;
  baseItemRevision: number;
  changes: ItemChanges;
  /**
   * Device time (ISO 8601) of the member's tap that set `changes.favorite`, captured when the edit was
   * queued, never at replay. It is the ordering intent the server compares; a favourite change without it
   * is never sent and is blocked for review instead.
   */
  favoriteChangedAt?: string;
}

/** A changed-field edit of a list the server already knows; `baseListRevision` is the merge base. */
export interface UpdateListMutation {
  id: string;
  kind: 'updateList';
  listId: string;
  baseListRevision: number;
  changes: ListChanges;
}

/**
 * A reorder of a list the server already knows. `id` is the move revision: the replay key and the tie-break
 * when two moves carry the same `movedAt`. `movedAt` is the device time of the member's action, captured when
 * the move was queued, never at replay.
 */
export interface MoveListMutation {
  id: string;
  kind: 'moveList';
  listId: string;
  baseListRevision: number;
  position: string;
  movedAt: string;
}

/** A reorder of an active item the server already knows; see `MoveListMutation`. */
export interface MoveItemMutation {
  id: string;
  kind: 'moveItem';
  listId: string;
  itemId: string;
  baseItemRevision: number;
  position: string;
  movedAt: string;
}

export type MoveMutation = MoveListMutation | MoveItemMutation;

export type QueuedMutation =
  | OutboxMutation
  | UpdateItemMutation
  | UpdateListMutation
  | MoveMutation;

/** Why a queued edit stopped: a stable server code, `rejected` for any other non-accepted status, or `missingFavoriteTime` for a favourite change without its action time. */
export type BlockReason =
  | ItemMutationRejectionCode
  | 'rejected'
  | 'missingFavoriteTime';

/** Marks a queued edit the server did not accept; it waits here until the member reconciles it. */
export interface BlockedState {
  reason: BlockReason;
  status: number;
  /** Item revision the server reported with the rejection, the base for a new attempt. */
  serverItemRevision?: number;
  /** Field-level validation details of a `400`, so the member can correct the patch. */
  details?: ApiErrorDetail[];
}

/** One queued change; `seq` is auto-incremented, so it orders the queue. */
export interface OutboxEntry {
  seq: number;
  mutation: QueuedMutation;
  blocked?: BlockedState;
}

/** Attempted values the server did not take because the same field changed after the edit's base. */
export interface ConflictRecord {
  /** Id of the accepted mutation that reported the conflict. */
  mutationId: string;
  listId: string;
  itemId: string;
  conflicts: ItemMutationConflict[];
  recordedAt: string;
}

/** Why a move was not applied: a stable server code, or `rejected` for any other non-accepted status. */
export type MoveReviewReason = MoveRejectionCode | 'rejected';

/**
 * A move the server did not accept, kept for the member until dismissed. At most one per list or item
 * (`key`); the row shows the server's order meanwhile, never a nearby position the member did not choose.
 */
export interface MoveReviewRecord {
  /** `list:<id>` or `item:<id>`. */
  key: string;
  kind: 'list' | 'item';
  targetId: string;
  /** The list an item belongs to; the lists screen shows list reviews, a list page its items'. */
  listId: string | null;
  attemptedPosition: string;
  reason: MoveReviewReason;
  status: number;
  recordedAt: string;
}

export function moveReviewKey(kind: 'list' | 'item', id: string): string {
  return `${kind}:${id}`;
}

export type ListFieldValue = string | boolean | ListColor | null;

/** Primary key of a list review entry: at most one per list and field. */
export function listFieldKey(listId: string, field: ListField): string {
  return `${listId}:${field}`;
}

/**
 * A list edit waiting for the member to reconcile it. A `conflict` was accepted but lost to a newer
 * value of the same field; `blocked` was not accepted and holds later edits of that list field.
 */
export interface ListReviewRecord {
  key: string;
  listId: string;
  field: ListField;
  kind: 'conflict' | 'blocked';
  attemptedValue: ListFieldValue;
  /** The value the server kept; only a conflict reports it. */
  serverValue?: ListFieldValue;
  reason?: BlockReason;
  status?: number;
  /** Merge base the server reported with a rejection, the base for a new attempt. */
  serverListRevision?: number;
  /** Queue position of the blocked edit, so a retry keeps its place before later edits. */
  seq?: number;
  details?: ApiErrorDetail[];
  recordedAt: string;
}
