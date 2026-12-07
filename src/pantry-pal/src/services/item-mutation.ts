import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { nameKey, titleCaseName } from '@pantry-pal/shared';
import type {
  ItemField,
  ItemMutationBody,
  ItemMutationConflict,
  ItemMutationRejectionCode,
  ItemMutationResponse,
  ListItem,
} from '@pantry-pal/shared';
import { nextVersion } from '../db/change-counter.js';
import type { AppTransaction } from '../db/database.js';
import { householdVersion } from '../db/household-cursor.js';
import { itemMutationReceipt, listItem } from '../db/schema.js';
import {
  findItemInScope,
  findLiveByKey,
  requireLiveList,
  toListItem,
} from './item-access.js';
import type { ItemRow, Outcome } from './item-access.js';
import { fieldsChangedAfter, recordItemChange } from './item-journal.js';
import { placeItem } from './item-position.js';
import {
  canonicalChanges,
  normalizeReceiptChanges,
  crossedOffAtFor,
  mergeChanges,
} from './item-rules.js';
import { propagateItemRename } from './name-rename.js';
import { changeBetween } from './notification-events.js';

export type ItemMutationResult =
  | { status: 'accepted'; response: ItemMutationResponse }
  | {
      status: 'rejected';
      code: ItemMutationRejectionCode;
      item: ListItem;
      itemRevision: number;
      version: number;
    };

type ReceiptRow = typeof itemMutationReceipt.$inferSelect;

function reject(
  tx: AppTransaction,
  code: ItemMutationRejectionCode,
  row: ItemRow,
): Outcome<ItemMutationResult> {
  return {
    result: {
      status: 'rejected',
      code,
      item: toListItem(row),
      itemRevision: row.itemRevision,
      version: householdVersion(tx, row.householdId),
    },
  };
}

function accept(
  tx: AppTransaction,
  mutationId: string,
  row: ItemRow,
  appliedFields: ItemField[],
  conflicts: ItemMutationConflict[],
  replayed: boolean,
): ItemMutationResponse {
  return {
    mutationId,
    item: toListItem(row),
    itemRevision: row.itemRevision,
    version: householdVersion(tx, row.householdId),
    appliedFields,
    conflicts,
    replayed,
  };
}

/** The device action time (epoch ms) of the favourite intent, absent when the mutation does not touch it. */
function favoriteActionTime(body: ItemMutationBody): number | undefined {
  return body.favoriteChangedAt === undefined
    ? undefined
    : Date.parse(body.favoriteChangedAt);
}

function isSameMutation(
  receipt: ReceiptRow,
  itemId: string,
  body: ItemMutationBody,
): boolean {
  return (
    receipt.itemId === itemId &&
    receipt.baseItemRevision === body.baseItemRevision &&
    normalizeReceiptChanges(receipt.changes) ===
      canonicalChanges(body.changes, favoriteActionTime(body))
  );
}

/**
 * Applies one item mutation inside a write transaction: household authorization first, then idempotency,
 * base-revision checks and a field-level merge in which the server value wins overlapping name and crossed-off
 * fields. A favourite change is ordered by its action time (favoriteChangedAt) and never reported as a conflict:
 * the later intent wins, an exact tie goes to unfavourite, and a superseded intent is acknowledged with the item
 * unchanged. An explicit unfavourite on an item that is already not a favourite changes nothing visible but is
 * recorded before the request is acknowledged.
 */
export function applyItemMutation(
  tx: AppTransaction,
  now: number,
  householdId: string,
  listId: string,
  itemId: string,
  body: ItemMutationBody,
): Outcome<ItemMutationResult> {
  requireLiveList(tx, householdId, listId);
  const existing = findItemInScope(tx, householdId, listId, itemId);
  if (!existing) throw new HTTPException(404);

  const receipt = tx
    .select()
    .from(itemMutationReceipt)
    .where(
      and(
        eq(itemMutationReceipt.householdId, householdId),
        eq(itemMutationReceipt.mutationId, body.mutationId),
      ),
    )
    .get();
  if (receipt) {
    if (!isSameMutation(receipt, itemId, body)) {
      return reject(tx, 'MUTATION_ID_REUSED', existing);
    }
    return {
      result: {
        status: 'accepted',
        response: accept(
          tx,
          body.mutationId,
          existing,
          JSON.parse(receipt.appliedFields) as ItemField[],
          JSON.parse(receipt.conflicts) as ItemMutationConflict[],
          true,
        ),
      },
    };
  }

  if (existing.deletedAt !== null) throw new HTTPException(404);
  if (body.baseItemRevision > existing.itemRevision) {
    return reject(tx, 'BASE_VERSION_AHEAD', existing);
  }
  if (body.baseItemRevision < existing.prunedThroughItemRevision) {
    return reject(tx, 'BASE_VERSION_EXPIRED', existing);
  }

  const intervening = fieldsChangedAfter(
    tx,
    householdId,
    itemId,
    body.baseItemRevision,
  );
  const favoriteAt = favoriteActionTime(body);
  const { changed, conflicts, favoriteIntentAt } = mergeChanges(
    {
      name: existing.name,
      crossedOff: existing.crossedOffAt !== null,
      favorite: existing.favorite,
      favoriteIntentAt: existing.favoriteIntentAt,
    },
    body.changes,
    intervening,
    favoriteAt,
  );

  let row = existing;
  let version: number | undefined;
  if (changed.length > 0) {
    const renamed = changed.includes('name');
    // The rename was decided on the typed text; the stored name is its title-case form.
    const newName = renamed
      ? titleCaseName(body.changes.name ?? existing.name)
      : existing.name;
    const key = nameKey(newName);
    if (renamed && findLiveByKey(tx, existing.listId, key, existing.id)) {
      throw new HTTPException(409);
    }
    const updatedAt = Math.max(now, existing.updatedAt);
    version = nextVersion(tx);
    // A restored item goes to the top of its group; an active item regrouped by a favourite change goes to
    // the end of its new group. A crossed-off item is in no group.
    const crossedOff = changed.includes('crossedOff')
      ? body.changes.crossedOff === true
      : existing.crossedOffAt !== null;
    const restored = changed.includes('crossedOff') && !crossedOff;
    const position =
      !crossedOff && (restored || changed.includes('favorite'))
        ? placeItem(
            tx,
            now,
            householdId,
            listId,
            itemId,
            changed.includes('favorite')
              ? body.changes.favorite === true
              : existing.favorite,
            { kind: restored ? 'top' : 'end' },
            version,
          )
        : undefined;
    row = tx
      .update(listItem)
      .set({
        ...(renamed && { name: newName, nameKey: key }),
        crossedOffAt: changed.includes('crossedOff')
          ? crossedOffAtFor(
              existing.crossedOffAt,
              body.changes.crossedOff === true,
              updatedAt,
            )
          : existing.crossedOffAt,
        ...(changed.includes('favorite') && {
          favorite: body.changes.favorite === true,
        }),
        ...(favoriteIntentAt !== undefined && { favoriteIntentAt }),
        ...(position !== undefined && {
          position,
          positionMovedAt: null,
          positionMoveRevision: null,
        }),
        updatedAt,
        version,
        itemRevision: existing.itemRevision + 1,
      })
      .where(
        and(
          eq(listItem.id, itemId),
          eq(listItem.householdId, householdId),
          eq(listItem.listId, listId),
        ),
      )
      .returning()
      .get();
    recordItemChange(tx, {
      householdId,
      itemId,
      itemRevision: row.itemRevision,
      mutationId: body.mutationId,
      fields: changed,
      createdAt: now,
    });
    if (renamed) {
      propagateItemRename(
        tx,
        now,
        householdId,
        itemId,
        existing.nameKey,
        newName,
        version,
      );
    }
  } else if (favoriteIntentAt !== undefined) {
    // An explicit no-op unfavourite: the ordering intent is stored, the visible state and version stay.
    row = tx
      .update(listItem)
      .set({ favoriteIntentAt })
      .where(
        and(
          eq(listItem.id, itemId),
          eq(listItem.householdId, householdId),
          eq(listItem.listId, listId),
        ),
      )
      .returning()
      .get();
  }

  tx.insert(itemMutationReceipt)
    .values({
      householdId,
      mutationId: body.mutationId,
      itemId,
      baseItemRevision: body.baseItemRevision,
      changes: canonicalChanges(body.changes, favoriteAt),
      appliedFields: JSON.stringify(changed),
      conflicts: JSON.stringify(conflicts),
      createdAt: now,
    })
    .run();

  return {
    result: {
      status: 'accepted',
      response: accept(tx, body.mutationId, row, changed, conflicts, false),
    },
    version,
    changes: changeBetween(existing, row),
  };
}
