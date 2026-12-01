import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { nameKey } from '@pantry-pal/shared';
import type {
  ListMoveBody,
  ListMutationBody,
  PutListBody,
  ShoppingList,
} from '@pantry-pal/shared';
import { nextVersion } from '../db/change-counter.js';
import type { AppDatabase, AppTransaction } from '../db/database.js';
import { listItem, shoppingList } from '../db/schema.js';
import type { HouseholdEventHub } from '../realtime/household-event-hub.js';
import { findList, findLiveByKey, toShoppingList } from './list-access.js';
import type { ListRow, Outcome } from './list-access.js';
import { recordListChange } from './list-journal.js';
import { applyListMove } from './list-move.js';
import type { ListMoveResult } from './list-move.js';
import { applyListMutation } from './list-mutation.js';
import type { ListMutationResult } from './list-mutation.js';
import { placeList } from './list-position.js';
import { changedListFields } from './list-rules.js';
import { changeBetween, emitChanges } from './notification-events.js';
import type { ItemChangeSink } from './notification-events.js';

export interface PutListResult {
  created: boolean;
  list: ShoppingList;
  applied: boolean;
  mergedFromId?: string;
}

export type DeleteListResult =
  | { status: 'deleted' }
  | { status: 'stale'; list: ShoppingList };

export class ListService {
  constructor(
    private readonly db: AppDatabase,
    private readonly hub: HouseholdEventHub,
    private readonly now: () => number = Date.now,
    private readonly sink?: ItemChangeSink,
  ) {}

  /**
   * Legacy upsert by client id with last-write-wins, same-name merge and rename conflict detection.
   * Optional `favorite` and `color` set the initial values on create and apply to a non-stale existing list.
   */
  put(householdId: string, listId: string, body: PutListBody): PutListResult {
    const changedAt = this.clamp(body.changedAt);
    const key = nameKey(body.name);
    const outcome = this.db.transaction((tx): Outcome<PutListResult> => {
      const existing = findList(tx, listId);
      if (existing) {
        if (existing.householdId !== householdId) {
          throw new HTTPException(403);
        }
        return this.putExisting(tx, existing, body, key, changedAt);
      }
      const sameName = findLiveByKey(tx, householdId, key);
      if (sameName) return this.merge(tx, sameName, listId, changedAt);
      return this.create(tx, householdId, listId, body, key, changedAt);
    });
    this.publish(householdId, outcome);
    return outcome.result;
  }

  /** Merges a changed-field patch against the list's journal; the server wins overlapping fields. */
  mutate(
    householdId: string,
    listId: string,
    body: ListMutationBody,
  ): ListMutationResult {
    const outcome = this.db.transaction((tx) =>
      applyListMutation(tx, this.now(), householdId, listId, body),
    );
    this.publish(householdId, outcome);
    return outcome.result;
  }

  /** Reorders a list inside its favourite group; the later device `movedAt` wins a same-list race. */
  move(
    householdId: string,
    listId: string,
    body: ListMoveBody,
  ): ListMoveResult {
    const outcome = this.db.transaction((tx) =>
      applyListMove(tx, this.now(), householdId, listId, body),
    );
    this.publish(householdId, outcome);
    return outcome.result;
  }

  /**
   * Soft-deletes a list and its live items; repeats and unknown ids are no-ops. `actorId` is the writing user;
   * without it the removed items notify nobody.
   */
  delete(
    householdId: string,
    listId: string,
    changedAtIso: string,
    actorId?: string,
  ): DeleteListResult {
    const changedAt = this.clamp(changedAtIso);
    const outcome = this.db.transaction((tx): Outcome<DeleteListResult> => {
      const existing = findList(tx, listId);
      if (!existing) return { result: { status: 'deleted' } };
      if (existing.householdId !== householdId) throw new HTTPException(403);
      if (existing.deletedAt !== null) return { result: { status: 'deleted' } };
      if (changedAt < existing.updatedAt) {
        return {
          result: { status: 'stale', list: toShoppingList(existing) },
        };
      }
      const version = nextVersion(tx);
      const liveItems = tx
        .select()
        .from(listItem)
        .where(and(eq(listItem.listId, listId), isNull(listItem.deletedAt)))
        .all();
      tx.update(shoppingList)
        .set({ deletedAt: changedAt, updatedAt: changedAt, version })
        .where(eq(shoppingList.id, listId))
        .run();
      tx.update(listItem)
        .set({
          deletedAt: changedAt,
          favorite: false,
          favoriteIntentAt: null,
          updatedAt: sql`max(${listItem.updatedAt}, ${changedAt})`,
          version,
        })
        .where(and(eq(listItem.listId, listId), isNull(listItem.deletedAt)))
        .run();
      return {
        result: { status: 'deleted' },
        version,
        changes: liveItems.flatMap((row) =>
          changeBetween(row, { ...row, deletedAt: changedAt }),
        ),
      };
    });
    this.publish(householdId, outcome, actorId);
    return outcome.result;
  }

  private clamp(changedAtIso: string): number {
    return Math.min(Date.parse(changedAtIso), this.now());
  }

  private publish(
    householdId: string,
    outcome: Outcome<unknown>,
    actorId?: string,
  ): void {
    if (outcome.version !== undefined) {
      this.hub.publish(householdId, outcome.version);
    }
    emitChanges(this.sink, actorId, householdId, outcome.changes);
  }

  private putExisting(
    tx: AppTransaction,
    existing: ListRow,
    body: PutListBody,
    key: string,
    changedAt: number,
  ): Outcome<PutListResult> {
    const stale = changedAt < existing.updatedAt;
    const restoring = existing.deletedAt !== null;
    const changed = stale
      ? []
      : changedListFields(existing, {
          name: body.name,
          favorite: body.favorite,
          color: body.color,
        });
    // An identical replay of a live list changes nothing, even with an equal or newer timestamp.
    if (stale || (!restoring && changed.length === 0)) {
      return {
        result: {
          created: false,
          list: toShoppingList(existing),
          applied: false,
        },
      };
    }
    const renamed = changed.includes('name');
    if (
      (renamed || restoring) &&
      findLiveByKey(tx, existing.householdId, key, existing.id)
    ) {
      throw new HTTPException(409);
    }
    const version = nextVersion(tx);
    // A restored or newly favourited list is new to its group, so it lands at the group's end.
    const position =
      restoring || changed.includes('favorite')
        ? placeList(
            tx,
            this.now(),
            existing.householdId,
            existing.id,
            changed.includes('favorite')
              ? body.favorite === true
              : existing.favorite,
            { kind: 'end' },
            version,
          )
        : undefined;
    const row = tx
      .update(shoppingList)
      .set({
        name: body.name,
        nameKey: key,
        // `updatedAt` means last rename, create or delete; favourite and colour changes leave it alone.
        updatedAt: renamed || restoring ? changedAt : existing.updatedAt,
        deletedAt: null,
        ...(changed.includes('favorite') && { favorite: body.favorite }),
        ...(changed.includes('color') && { color: body.color }),
        ...(position !== undefined && {
          position,
          positionMovedAt: null,
          positionMoveRevision: null,
        }),
        version,
        listRevision: existing.listRevision + (changed.length > 0 ? 1 : 0),
      })
      .where(eq(shoppingList.id, existing.id))
      .returning()
      .get();
    if (changed.length > 0) {
      recordListChange(tx, {
        householdId: row.householdId,
        listId: row.id,
        listRevision: row.listRevision,
        mutationId: randomUUID(),
        fields: changed,
        createdAt: this.now(),
      });
    }
    return {
      result: { created: false, list: toShoppingList(row), applied: true },
      version,
    };
  }

  /** Applies the create to the live same-name list; its display name is kept as stored. */
  private merge(
    tx: AppTransaction,
    target: ListRow,
    requestedId: string,
    changedAt: number,
  ): Outcome<PutListResult> {
    if (changedAt < target.updatedAt) {
      return {
        result: {
          created: false,
          list: toShoppingList(target),
          applied: false,
          mergedFromId: requestedId,
        },
      };
    }
    const version = nextVersion(tx);
    const row = tx
      .update(shoppingList)
      .set({ updatedAt: changedAt, version })
      .where(eq(shoppingList.id, target.id))
      .returning()
      .get();
    return {
      result: {
        created: false,
        list: toShoppingList(row),
        applied: true,
        mergedFromId: requestedId,
      },
      version,
    };
  }

  private create(
    tx: AppTransaction,
    householdId: string,
    id: string,
    body: PutListBody,
    key: string,
    changedAt: number,
  ): Outcome<PutListResult> {
    const version = nextVersion(tx);
    const favorite = body.favorite ?? false;
    const row = tx
      .insert(shoppingList)
      .values({
        id,
        householdId,
        name: body.name,
        nameKey: key,
        favorite,
        color: body.color ?? null,
        position: placeList(
          tx,
          this.now(),
          householdId,
          id,
          favorite,
          { kind: 'end' },
          version,
        ),
        version,
        createdAt: this.now(),
        updatedAt: changedAt,
        deletedAt: null,
      })
      .returning()
      .get();
    return {
      result: { created: true, list: toShoppingList(row), applied: true },
      version,
    };
  }
}
