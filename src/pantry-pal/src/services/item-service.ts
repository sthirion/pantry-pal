import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { nameKey, titleCaseName } from '@pantry-pal/shared';
import type {
  ItemField,
  ItemMoveBody,
  ItemMutationBody,
  ItemTransferBody,
  ItemTransferResponse,
  ListItem,
  PutItemBody,
} from '@pantry-pal/shared';
import { nextVersion } from '../db/change-counter.js';
import type { AppDatabase, AppTransaction } from '../db/database.js';
import { listItem } from '../db/schema.js';
import type { HouseholdEventHub } from '../realtime/household-event-hub.js';
import {
  findItem,
  findItemInScope,
  findLiveByKey,
  onOtherList,
  recordSuggestion,
  requireLiveList,
  requireOnList,
  toListItem,
  TOMBSTONE,
} from './item-access.js';
import type { ItemRow, Outcome } from './item-access.js';
import { recordItemChange } from './item-journal.js';
import { applyItemMove } from './item-move.js';
import type { ItemMoveResult } from './item-move.js';
import { applyItemMutation } from './item-mutation.js';
import type { ItemMutationResult } from './item-mutation.js';
import { placeItem } from './item-position.js';
import { propagateItemRename } from './name-rename.js';
import { applyItemTransfer } from './item-transfer.js';
import {
  changedFields,
  crossedOffAtFor,
  decideDelete,
  favoriteRegister,
  isBatchEligible,
  isMergeIgnored,
  isPutIgnored,
  renamesItem,
  resolveFavorite,
} from './item-rules.js';
import type { FavoriteResolution } from './item-rules.js';
import { changeBetween, emitChanges } from './notification-events.js';
import type { ItemChangeSink } from './notification-events.js';

export interface PutItemResult {
  created: boolean;
  item: ListItem;
  applied: boolean;
  mergedFromId?: string;
}

export type DeleteItemResult =
  | { status: 'deleted' }
  | { status: 'stale'; item: ListItem };

export class ItemService {
  constructor(
    private readonly db: AppDatabase,
    private readonly hub: HouseholdEventHub,
    private readonly now: () => number = Date.now,
    private readonly sink?: ItemChangeSink,
  ) {}

  /**
   * Upsert by client id with last-write-wins, same-name merge, undelete and rename conflict detection.
   * `actorId` is the writing user; without it the write notifies nobody.
   */
  put(
    householdId: string,
    listId: string,
    itemId: string,
    body: PutItemBody,
    actorId?: string,
  ): PutItemResult {
    const changedAt = this.clamp(body.changedAt);
    // A favourite intent counts at the device's own action time, so it is never clamped to the server clock.
    const intentAt = Date.parse(body.changedAt);
    const key = nameKey(body.name);
    const outcome = this.db.transaction((tx): Outcome<PutItemResult> => {
      requireLiveList(tx, householdId, listId);
      const existing = findItemInScope(tx, householdId, listId, itemId);
      if (existing) {
        return this.putExisting(tx, existing, body, key, changedAt, intentAt);
      }
      // A new item is stored in title case; only an existing item keeps its stored name when it is re-sent.
      const titled = titleCaseName(body.name);
      this.reserveId(tx, householdId, listId, itemId, titled, key, changedAt);
      const sameName = findLiveByKey(tx, listId, key, itemId);
      if (sameName) {
        tx.delete(listItem)
          .where(
            and(
              eq(listItem.id, itemId),
              eq(listItem.householdId, householdId),
              eq(listItem.listId, listId),
            ),
          )
          .run();
        return this.merge(
          tx,
          sameName,
          itemId,
          body.crossedOff,
          changedAt,
          // A same-name copy is a create: only a create-as-favourite is an intent, false never unfavourites.
          body.favorite === true ? intentAt : undefined,
        );
      }
      return this.create(
        tx,
        householdId,
        listId,
        itemId,
        { ...body, name: titled },
        key,
        changedAt,
        intentAt,
      );
    });
    this.publish(householdId, outcome, actorId);
    return outcome.result;
  }

  /** Reorders an active item inside its favourite group; the later device `movedAt` wins a same-item race. */
  move(
    householdId: string,
    listId: string,
    itemId: string,
    body: ItemMoveBody,
  ): ItemMoveResult {
    const outcome = this.db.transaction((tx) =>
      applyItemMove(tx, this.now(), householdId, listId, itemId, body),
    );
    this.publish(householdId, outcome);
    return outcome.result;
  }

  /** Merges a changed-field patch against the item's journal; the server wins overlapping fields. */
  mutate(
    householdId: string,
    listId: string,
    itemId: string,
    body: ItemMutationBody,
    actorId?: string,
  ): ItemMutationResult {
    const outcome = this.db.transaction((tx) =>
      applyItemMutation(tx, this.now(), householdId, listId, itemId, body),
    );
    this.publish(householdId, outcome, actorId);
    return outcome.result;
  }

  /**
   * Copies or moves an item to another list of the household in one transaction: the destination effect is
   * applied before a Move removes the source, and a repeated `transferId` replays the stored outcome.
   */
  transfer(
    householdId: string,
    listId: string,
    itemId: string,
    body: ItemTransferBody,
    actorId?: string,
  ): ItemTransferResponse {
    const outcome = this.db.transaction((tx) =>
      applyItemTransfer(tx, this.now(), householdId, listId, itemId, body),
    );
    this.publish(householdId, outcome, actorId);
    return outcome.result;
  }

  /** Soft-deletes one item; unknown and already deleted ids are no-ops. */
  delete(
    householdId: string,
    listId: string,
    itemId: string,
    changedAtIso: string,
    actorId?: string,
  ): DeleteItemResult {
    const changedAt = this.clamp(changedAtIso);
    const outcome = this.db.transaction((tx): Outcome<DeleteItemResult> => {
      requireLiveList(tx, householdId, listId);
      const existing = findItem(tx, itemId);
      if (!existing) return { result: { status: 'deleted' } };
      requireOnList(existing, householdId, listId);
      const decision = decideDelete(existing, changedAt);
      if (decision === 'missing') return { result: { status: 'deleted' } };
      if (decision === 'stale') {
        return { result: { status: 'stale', item: toListItem(existing) } };
      }
      const version = nextVersion(tx);
      tx.update(listItem)
        .set({
          ...TOMBSTONE,
          deletedAt: changedAt,
          updatedAt: changedAt,
          version,
        })
        .where(eq(listItem.id, itemId))
        .run();
      return {
        result: { status: 'deleted' },
        version,
        changes: changeBetween(existing, { ...existing, deletedAt: changedAt }),
      };
    });
    this.publish(householdId, outcome, actorId);
    return outcome.result;
  }

  /** Soft-deletes the eligible listed items in one transaction; any foreign or other-list id aborts it. */
  deleteBatch(
    householdId: string,
    listId: string,
    itemIds: string[],
    changedAtIso: string,
    actorId?: string,
  ): void {
    const changedAt = this.clamp(changedAtIso);
    const ids = [...new Set(itemIds)];
    const outcome = this.db.transaction((tx): Outcome<undefined> => {
      requireLiveList(tx, householdId, listId);
      const rows = tx
        .select()
        .from(listItem)
        .where(inArray(listItem.id, ids))
        .all();
      if (rows.some((row) => row.householdId !== householdId)) {
        throw new HTTPException(403);
      }
      if (rows.some((row) => row.listId !== listId)) throw onOtherList();
      const eligibleRows = rows.filter((row) =>
        isBatchEligible(row, changedAt),
      );
      if (eligibleRows.length === 0) return { result: undefined };
      const version = nextVersion(tx);
      tx.update(listItem)
        .set({
          ...TOMBSTONE,
          deletedAt: changedAt,
          updatedAt: changedAt,
          version,
        })
        .where(
          inArray(
            listItem.id,
            eligibleRows.map((row) => row.id),
          ),
        )
        .run();
      return {
        result: undefined,
        version,
        changes: eligibleRows.flatMap((row) =>
          changeBetween(row, { ...row, deletedAt: changedAt }),
        ),
      };
    });
    this.publish(householdId, outcome, actorId);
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

  /** Journals a legacy write's changed fields under a server-generated mutation id. */
  private journal(tx: AppTransaction, row: ItemRow, fields: ItemField[]): void {
    if (fields.length === 0) return;
    recordItemChange(tx, {
      householdId: row.householdId,
      itemId: row.id,
      itemRevision: row.itemRevision,
      mutationId: randomUUID(),
      fields,
      createdAt: this.now(),
    });
  }

  private putExisting(
    tx: AppTransaction,
    existing: ItemRow,
    body: PutItemBody,
    key: string,
    changedAt: number,
    intentAt: number,
  ): Outcome<PutItemResult> {
    // A tombstone has no favourite history: a restore starts from false unless the request says otherwise.
    const register = favoriteRegister(existing);
    const favorite =
      body.favorite === undefined
        ? undefined
        : resolveFavorite(register, { value: body.favorite, at: intentAt });
    if (isPutIgnored(existing, body.name, body.crossedOff, changedAt)) {
      // The favourite is ordered by its own action time, so it is not ignored with a stale name write; a
      // tombstone is never touched by a write that is itself ignored (no resurrection).
      return existing.deletedAt === null
        ? this.favoriteOnly(tx, existing, favorite, changedAt)
        : {
            result: {
              created: false,
              item: toListItem(existing),
              applied: false,
            },
          };
    }
    if (findLiveByKey(tx, existing.listId, key, existing.id)) {
      throw new HTTPException(409);
    }
    const target = favorite?.outcome === 'apply' ? body.favorite : undefined;
    // A rename is decided on the typed text before title-casing: re-sending the stored name changes nothing.
    const renamed = renamesItem(existing, body.name);
    const storedName = renamed ? titleCaseName(body.name) : existing.name;
    const changed = changedFields(
      { ...existing, favorite: register.favorite },
      {
        name: body.name,
        crossedOff: body.crossedOff,
        favorite: target ?? register.favorite,
      },
    );
    const version = nextVersion(tx);
    // An active item that is restored goes to the top of its group; one that is new to its group (undeleted
    // or regrouped by a favourite change) goes to the end. A crossed-off item is in no group.
    const restored =
      existing.deletedAt === null && existing.crossedOffAt !== null;
    const position =
      !body.crossedOff &&
      (existing.deletedAt !== null ||
        existing.crossedOffAt !== null ||
        changed.includes('favorite'))
        ? placeItem(
            tx,
            this.now(),
            existing.householdId,
            existing.listId,
            existing.id,
            target ?? register.favorite,
            { kind: restored ? 'top' : 'end' },
            version,
          )
        : undefined;
    const row = tx
      .update(listItem)
      .set({
        name: storedName,
        nameKey: key,
        crossedOffAt: crossedOffAtFor(
          existing.crossedOffAt,
          body.crossedOff,
          changedAt,
        ),
        favorite: target ?? register.favorite,
        favoriteIntentAt: favorite?.recordAt ?? register.favoriteIntentAt,
        ...(position !== undefined && {
          position,
          positionMovedAt: null,
          positionMoveRevision: null,
        }),
        updatedAt: changedAt,
        deletedAt: null,
        version,
        itemRevision: existing.itemRevision + (changed.length > 0 ? 1 : 0),
      })
      .where(eq(listItem.id, existing.id))
      .returning()
      .get();
    this.journal(tx, row, changed);
    if (renamed) {
      if (existing.deletedAt === null) {
        propagateItemRename(
          tx,
          this.now(),
          existing.householdId,
          existing.id,
          existing.nameKey,
          storedName,
          version,
        );
      } else {
        // A restored tombstone is not a rename of the managed item.
        recordSuggestion(tx, existing.householdId, key, storedName, this.now());
      }
    }
    return {
      result: { created: false, item: toListItem(row), applied: true },
      version,
      changes: changeBetween(existing, row),
    };
  }

  /**
   * Applies only the favourite of a write whose other fields are ignored: a changed value takes one new version,
   * a recorded explicit unfavourite stores its ordering time without a version, anything else changes nothing.
   */
  private favoriteOnly(
    tx: AppTransaction,
    existing: ItemRow,
    resolution: FavoriteResolution | undefined,
    changedAt: number,
    mergedFromId?: string,
  ): Outcome<PutItemResult> {
    const base = {
      created: false,
      ...(mergedFromId !== undefined && { mergedFromId }),
    };
    if (resolution?.recordAt === undefined) {
      return {
        result: { ...base, item: toListItem(existing), applied: false },
      };
    }
    const where = eq(listItem.id, existing.id);
    if (resolution.outcome !== 'apply') {
      const row = tx
        .update(listItem)
        .set({ favoriteIntentAt: resolution.recordAt })
        .where(where)
        .returning()
        .get();
      return { result: { ...base, item: toListItem(row), applied: false } };
    }
    const version = nextVersion(tx);
    // The item changes favourite group, so an active one lands at the end of its new group.
    const position =
      existing.crossedOffAt === null
        ? placeItem(
            tx,
            this.now(),
            existing.householdId,
            existing.listId,
            existing.id,
            !existing.favorite,
            { kind: 'end' },
            version,
          )
        : undefined;
    const row = tx
      .update(listItem)
      .set({
        favorite: !existing.favorite,
        favoriteIntentAt: resolution.recordAt,
        ...(position !== undefined && {
          position,
          positionMovedAt: null,
          positionMoveRevision: null,
        }),
        updatedAt: Math.max(changedAt, existing.updatedAt),
        version,
        itemRevision: existing.itemRevision + 1,
      })
      .where(where)
      .returning()
      .get();
    this.journal(tx, row, ['favorite']);
    return {
      result: { ...base, item: toListItem(row), applied: true },
      version,
    };
  }

  /**
   * Applies the create to the live same-name item; its display name is kept as stored. `favoriteAt` is set only
   * for a create-as-favourite (its creation time is then the intent time); omitted or false never unfavourites.
   */
  private merge(
    tx: AppTransaction,
    target: ItemRow,
    requestedId: string,
    crossedOff: boolean,
    changedAt: number,
    favoriteAt: number | undefined,
  ): Outcome<PutItemResult> {
    const favorite =
      favoriteAt === undefined
        ? undefined
        : resolveFavorite(target, { value: true, at: favoriteAt });
    if (isMergeIgnored(target, crossedOff, changedAt)) {
      return this.favoriteOnly(tx, target, favorite, changedAt, requestedId);
    }
    const favorited = favorite?.outcome === 'apply';
    const changed = changedFields(target, {
      name: target.name,
      crossedOff,
      favorite: favorited || target.favorite,
    });
    const version = nextVersion(tx);
    // A restore goes to the top of the item's group; a re-add that favourites it is new to its group.
    const restored = target.crossedOffAt !== null && !crossedOff;
    const position =
      !crossedOff && (restored || favorited)
        ? placeItem(
            tx,
            this.now(),
            target.householdId,
            target.listId,
            target.id,
            favorited || target.favorite,
            { kind: restored ? 'top' : 'end' },
            version,
          )
        : undefined;
    const row = tx
      .update(listItem)
      .set({
        crossedOffAt: crossedOffAtFor(
          target.crossedOffAt,
          crossedOff,
          changedAt,
        ),
        ...(favorited && { favorite: true, favoriteIntentAt: favoriteAt }),
        ...(position !== undefined && {
          position,
          positionMovedAt: null,
          positionMoveRevision: null,
        }),
        updatedAt: changedAt,
        version,
        itemRevision: target.itemRevision + (changed.length > 0 ? 1 : 0),
      })
      .where(eq(listItem.id, target.id))
      .returning()
      .get();
    this.journal(tx, row, changed);
    return {
      result: {
        created: false,
        item: toListItem(row),
        applied: true,
        mergedFromId: requestedId,
      },
      version,
      changes: changeBetween(target, row),
    };
  }
  /**
   * Claims an unused id with a tombstoned candidate row and no cursor advance. An id already taken outside this
   * household and list answers 404, like a missing item, without a lookup by id alone. The candidate is either
   * deleted (merge) or finalized (create) in the same transaction, so it never escapes.
   */
  private reserveId(
    tx: AppTransaction,
    householdId: string,
    listId: string,
    id: string,
    name: string,
    key: string,
    changedAt: number,
  ): void {
    const reserved = tx
      .insert(listItem)
      .values({
        id,
        householdId,
        listId,
        name,
        nameKey: key,
        crossedOffAt: null,
        version: 0,
        createdAt: this.now(),
        updatedAt: changedAt,
        deletedAt: changedAt,
      })
      .onConflictDoNothing({ target: listItem.id })
      .returning({ id: listItem.id })
      .get();
    if (!reserved) throw new HTTPException(404);
  }

  /** Finalizes the reserved candidate as a live item under exactly one new household version. */
  private create(
    tx: AppTransaction,
    householdId: string,
    listId: string,
    id: string,
    body: PutItemBody,
    key: string,
    changedAt: number,
    intentAt: number,
  ): Outcome<PutItemResult> {
    const version = nextVersion(tx);
    const row = tx
      .update(listItem)
      .set({
        crossedOffAt: crossedOffAtFor(null, body.crossedOff, changedAt),
        // Only a create-as-favourite is an intent (at its creation time); false is just the default.
        ...(body.favorite === true && {
          favorite: true,
          favoriteIntentAt: intentAt,
        }),
        position: placeItem(
          tx,
          this.now(),
          householdId,
          listId,
          id,
          body.favorite === true,
          { kind: 'end' },
          version,
        ),
        version,
        createdAt: this.now(),
        updatedAt: changedAt,
        deletedAt: null,
      })
      .where(eq(listItem.id, id))
      .returning()
      .get();
    recordSuggestion(tx, row.householdId, key, body.name, this.now());
    return {
      result: { created: true, item: toListItem(row), applied: true },
      version,
      changes: changeBetween(undefined, row),
    };
  }
}
