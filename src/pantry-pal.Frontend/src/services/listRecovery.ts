import { v7 as uuidv7 } from 'uuid';
import { displayName } from '@pantry-pal/shared';
import type {
  ApiErrorDetail,
  ListChanges,
  ListField,
  ListMoveField,
  ListMutationConflict,
  ListMutationRejectionCode,
  ListMutationResponse,
  ShoppingList,
} from '@pantry-pal/shared';
import { db } from './db';
import { isListColor, withListDefaults } from './listsView';
import {
  listFieldsOf,
  pendingListFields,
  pendingTargets,
  rebaseNextUnsentListEdit,
  rebaseNextUnsentListMove,
} from './outbox';
import {
  listFieldKey,
  type BlockReason,
  type ListFieldValue,
  type OutboxEntry,
  type UpdateListMutation,
} from './outbox.types';

const REJECTION_CODES: readonly ListMutationRejectionCode[] = [
  'BASE_VERSION_EXPIRED',
  'BASE_VERSION_AHEAD',
  'MUTATION_ID_REUSED',
];

const LIST_FIELDS: readonly ListField[] = ['name', 'favorite', 'color'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSafeInt(value: unknown, min: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min
  );
}

/** True for a complete list row as the API sends it, including the favourite, colour, and revision. */
export function isShoppingList(value: unknown): value is ShoppingList {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.favorite === 'boolean' &&
    (value.color === null || isListColor(value.color)) &&
    isSafeInt(value.version, 0) &&
    isSafeInt(value.listRevision, 1) &&
    (value.position === undefined ||
      value.position === null ||
      typeof value.position === 'string') &&
    typeof value.updatedAt === 'string' &&
    (value.deletedAt === null || typeof value.deletedAt === 'string')
  );
}

function isListField(value: unknown): value is ListField {
  return LIST_FIELDS.some((field) => field === value);
}

function isFieldValue(field: ListField, value: unknown): boolean {
  if (field === 'name') return typeof value === 'string';
  if (field === 'favorite') return typeof value === 'boolean';
  return value === null || isListColor(value);
}

function isConflict(value: unknown): value is ListMutationConflict {
  return (
    isRecord(value) &&
    isListField(value.field) &&
    isFieldValue(value.field, value.attemptedValue) &&
    isFieldValue(value.field, value.serverValue)
  );
}

/** The value the mutation tried to set for a field, as the server normalizes it; undefined if not patched. */
function attemptedValue(
  changes: ListChanges,
  field: ListField,
): ListFieldValue | undefined {
  if (field === 'name') {
    return changes.name === undefined ? undefined : displayName(changes.name);
  }
  return changes[field];
}

function hasDuplicates(fields: readonly ListField[]): boolean {
  return new Set(fields).size !== fields.length;
}

/**
 * True only for a complete accepted-mutation body that answers `mutation`; anything else cannot confirm
 * the edit was applied. A replayed outcome is checked only against the patch, because the list may have
 * moved on since the receipt was recorded.
 */
export function isListMutationResponse(
  value: unknown,
  mutation: UpdateListMutation,
): value is ListMutationResponse {
  if (!isRecord(value) || !isShoppingList(value.list)) return false;
  const { list } = value;
  if (
    value.mutationId !== mutation.id ||
    list.id !== mutation.listId ||
    value.listRevision !== list.listRevision ||
    list.listRevision < mutation.baseListRevision ||
    !isSafeInt(value.version, 0) ||
    value.version < list.version ||
    typeof value.replayed !== 'boolean' ||
    !Array.isArray(value.appliedFields) ||
    !Array.isArray(value.conflicts)
  ) {
    return false;
  }

  const applied: unknown[] = value.appliedFields;
  if (
    !applied.every(isListField) ||
    hasDuplicates(applied) ||
    applied.some(
      (field) => attemptedValue(mutation.changes, field) === undefined,
    )
  ) {
    return false;
  }
  const conflicts: unknown[] = value.conflicts;
  if (!conflicts.every(isConflict)) return false;
  const conflictFields = conflicts.map((conflict) => conflict.field);
  if (
    hasDuplicates(conflictFields) ||
    conflicts.some(
      (conflict) =>
        applied.includes(conflict.field) ||
        conflict.attemptedValue !==
          attemptedValue(mutation.changes, conflict.field),
    )
  ) {
    return false;
  }
  if (value.replayed) return true;

  // A fresh outcome describes the row it just produced.
  return (
    list.deletedAt === null &&
    (applied.length === 0 || list.listRevision > mutation.baseListRevision) &&
    applied.every(
      (field) => list[field] === attemptedValue(mutation.changes, field),
    ) &&
    conflicts.every(
      (conflict) => conflict.serverValue === list[conflict.field],
    ) &&
    // A submitted field in neither list is a no-op only if the list already holds the attempted value.
    LIST_FIELDS.every((field) => {
      const attempted = attemptedValue(mutation.changes, field);
      return (
        attempted === undefined ||
        applied.includes(field) ||
        conflictFields.includes(field) ||
        list[field] === attempted
      );
    })
  );
}

function readDetails(body: unknown): ApiErrorDetail[] {
  if (!isRecord(body) || !isRecord(body.error)) return [];
  const { details } = body.error;
  if (!Array.isArray(details)) return [];
  return details.flatMap((detail: unknown) =>
    isRecord(detail) &&
    typeof detail.path === 'string' &&
    typeof detail.message === 'string'
      ? [{ path: detail.path, message: detail.message }]
      : [],
  );
}

export interface ListRejection {
  reason: BlockReason;
  status: number;
  /** The server's current list, sent with a `409` rejection of the mutation. */
  list?: ShoppingList;
  details: ApiErrorDetail[];
}

/** Reads a non-accepted list mutation response into a rejection and, when sent, the server's list. */
export function parseListRejection(
  status: number,
  body: unknown,
): ListRejection {
  const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
  const reason = REJECTION_CODES.find((known) => known === code) ?? 'rejected';
  const list =
    isRecord(body) && isShoppingList(body.list) ? body.list : undefined;
  return {
    reason,
    status,
    ...(list && { list }),
    details: status === 400 ? readDetails(body) : [],
  };
}

/** The server row with the fields that still have a queued local edit (or move) kept as the member set them. */
export function mergePendingFields(
  server: ShoppingList,
  local: ShoppingList | undefined,
  pending: ReadonlySet<ListMoveField> | undefined,
): ShoppingList {
  const row = withListDefaults(server);
  if (!local || !pending || pending.size === 0) return row;
  const mine = withListDefaults(local);
  return {
    ...row,
    ...(pending.has('name') && { name: mine.name }),
    ...(pending.has('favorite') && { favorite: mine.favorite }),
    ...(pending.has('color') && { color: mine.color }),
    ...(pending.has('position') && { position: mine.position ?? null }),
  };
}

/**
 * Takes the server's authoritative list row unless the whole row is queued (create or delete), keeping
 * the fields that still have a queued edit. Call inside a transaction on lists, outbox, and listConflicts.
 */
export async function putServerList(server: ShoppingList): Promise<void> {
  const [targets, fields, local] = await Promise.all([
    pendingTargets(),
    pendingListFields(),
    db.lists.get(server.id),
  ]);
  if (targets.has(server.id)) return;
  await db.lists.put(mergePendingFields(server, local, fields.get(server.id)));
}

/**
 * An accepted edit leaves the queue. Fields it applied rebase the next unsent edit of the same field and
 * retire an older review entry; fields that lost to a newer value are kept for review. The household sync
 * cursor is not moved: other members' changes may lie between it and the response's `version`.
 */
export async function settleListUpdate(
  entry: OutboxEntry,
  mutation: UpdateListMutation,
  response: ListMutationResponse,
): Promise<void> {
  await db.transaction(
    'rw',
    [db.lists, db.outbox, db.listConflicts],
    async () => {
      await db.outbox.delete(entry.seq);
      for (const field of response.appliedFields) {
        await rebaseNextUnsentListEdit(
          mutation.listId,
          field,
          response.listRevision,
        );
        await db.listConflicts.delete(listFieldKey(mutation.listId, field));
      }
      if (response.appliedFields.length > 0) {
        await rebaseNextUnsentListMove(mutation.listId, response.listRevision);
      }
      for (const conflict of response.conflicts) {
        await db.listConflicts.put({
          key: listFieldKey(mutation.listId, conflict.field),
          listId: mutation.listId,
          field: conflict.field,
          kind: 'conflict',
          attemptedValue: conflict.attemptedValue,
          serverValue: conflict.serverValue,
          recordedAt: new Date().toISOString(),
        });
      }
      await putServerList(response.list);
    },
  );
}

/**
 * Takes a rejected edit out of the queue into review, one entry per field, and refreshes the list from the
 * server when it sent one. Later edits of those fields wait for the member; other fields carry on.
 */
export async function blockListUpdate(
  entry: OutboxEntry,
  mutation: UpdateListMutation,
  rejection: ListRejection,
): Promise<void> {
  await db.transaction(
    'rw',
    [db.lists, db.outbox, db.listConflicts],
    async () => {
      await db.outbox.delete(entry.seq);
      for (const field of listFieldsOf(mutation)) {
        await db.listConflicts.put({
          key: listFieldKey(mutation.listId, field),
          listId: mutation.listId,
          field,
          kind: 'blocked',
          attemptedValue: attemptedValue(mutation.changes, field) ?? null,
          reason: rejection.reason,
          status: rejection.status,
          ...(rejection.list && {
            serverListRevision: rejection.list.listRevision,
          }),
          seq: entry.seq,
          ...(rejection.details.length > 0 && { details: rejection.details }),
          recordedAt: new Date().toISOString(),
        });
      }
      if (rejection.list) await putServerList(rejection.list);
    },
  );
}

/** Forgets a review entry: the server's value stays, or the blocked edit is dropped and later ones continue. */
export async function dismissListReview(key: string): Promise<void> {
  await db.transaction('rw', [db.outbox, db.listConflicts], async () => {
    const record = await db.listConflicts.get(key);
    if (!record) return;
    await db.listConflicts.delete(key);
    if (record.kind === 'blocked' && record.serverListRevision !== undefined) {
      await rebaseNextUnsentListEdit(
        record.listId,
        record.field,
        record.serverListRevision,
      );
    }
  });
}

function singleField(field: ListField, value: ListFieldValue): ListChanges {
  if (field === 'name') return { name: String(value) };
  if (field === 'favorite') return { favorite: value === true };
  return { color: isListColor(value) ? value : null };
}

/**
 * Queues the attempted value of a review entry as a new mutation based on the list's current revision; a
 * retried blocked edit keeps its place ahead of the edits that waited behind it. The entry stays while the
 * list is gone, because it is the only copy of the value.
 */
export async function resubmitListAttempt(key: string): Promise<void> {
  await db.transaction(
    'rw',
    [db.lists, db.outbox, db.listConflicts],
    async () => {
      const record = await db.listConflicts.get(key);
      if (!record) return;
      const stored = await db.lists.get(record.listId);
      const row = stored && withListDefaults(stored);
      if (!row || row.deletedAt !== null) return;
      await db.listConflicts.delete(key);
      if (row[record.field] === record.attemptedValue) return;
      const changes = singleField(record.field, record.attemptedValue);
      await db.lists.put({
        ...row,
        ...changes,
        ...(record.field === 'name' && {
          updatedAt: new Date().toISOString(),
        }),
      });
      const mutation: UpdateListMutation = {
        id: uuidv7(),
        kind: 'updateList',
        listId: row.id,
        baseListRevision: Math.max(
          row.listRevision,
          record.serverListRevision ?? 0,
        ),
        changes,
      };
      if (record.seq !== undefined && !(await db.outbox.get(record.seq))) {
        await db.outbox.put({ seq: record.seq, mutation });
      } else {
        await db.outbox.add({ mutation } as OutboxEntry);
      }
    },
  );
}
