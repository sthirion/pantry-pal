import { isNameChange, titleCaseName } from '@pantry-pal/shared';
import type {
  ItemChanges,
  ItemField,
  ItemMoveField,
  ItemMutationConflict,
} from '@pantry-pal/shared';

/** The mergeable view of a stored item. */
export interface ItemValues {
  name: string;
  crossedOff: boolean;
  favorite: boolean;
}

/** The stored favourite and its ordering register: the action time (epoch ms) of the winning explicit intent. */
export interface FavoriteRegister {
  favorite: boolean;
  favoriteIntentAt: number | null;
}

/** An explicit favourite or unfavourite action by a user with its device action time (epoch ms, never clamped). */
export interface FavoriteIntent {
  value: boolean;
  at: number;
}

/**
 * apply: the intent wins and changes the value. noop: the item already holds the value. lost: an older (or
 * equal-time favourite) intent differing from the stored value, which stays. recordAt is the new register time
 * to store, when the register has to advance.
 */
export interface FavoriteResolution {
  outcome: 'apply' | 'noop' | 'lost';
  recordAt?: number;
}

/** A soft-deleted row has no favourite state: it is false and carries no ordering history. */
export function favoriteRegister(row: {
  favorite: boolean;
  favoriteIntentAt: number | null;
  deletedAt: number | null;
}): FavoriteRegister {
  return row.deletedAt === null
    ? { favorite: row.favorite, favoriteIntentAt: row.favoriteIntentAt }
    : { favorite: false, favoriteIntentAt: null };
}

/**
 * Orders favourite intents as a last-writer-wins register: the later action time wins; at equal times an
 * unfavourite beats a favourite; an intent equal to the stored value wins nothing. The winner is the same
 * whatever the arrival order. A repeated favourite never advances the register, an explicit unfavourite that is
 * newer than the register does, even when the item is already not a favourite.
 */
export function resolveFavorite(
  current: FavoriteRegister,
  intent: FavoriteIntent,
): FavoriteResolution {
  const registered = current.favoriteIntentAt;
  if (intent.value === current.favorite) {
    return !intent.value && (registered === null || intent.at > registered)
      ? { outcome: 'noop', recordAt: intent.at }
      : { outcome: 'noop' };
  }
  const wins =
    registered === null ||
    intent.at > registered ||
    (intent.at === registered && !intent.value);
  return wins ? { outcome: 'apply', recordAt: intent.at } : { outcome: 'lost' };
}

export interface MergeDecision {
  /** Fields whose value actually changes; empty when the mutation is a no-op. */
  changed: ItemField[];
  /** Overlapping name or crossed-off fields: the server value wins and the attempted value is reported. */
  conflicts: ItemMutationConflict[];
  /** New favourite register time to store (an applied intent or a recorded explicit no-op unfavourite). */
  favoriteIntentAt?: number;
}

/**
 * Splits a patch into fields to apply and fields that overlap a change newer than the patch's base.
 * A field already at its target value is a no-op, even when it overlaps a newer change. A differing name or
 * crossed-off field that overlaps a newer change is a conflict. A differing favourite never is: it is ordered by
 * its action time (favoriteAt) alone, so it either applies or is acknowledged as superseded, without review.
 */
export function mergeChanges(
  current: ItemValues & { favoriteIntentAt: number | null },
  changes: ItemChanges,
  intervening: ReadonlySet<ItemMoveField>,
  favoriteAt?: number,
): MergeDecision {
  const changed: ItemField[] = [];
  const conflicts: ItemMutationConflict[] = [];
  let favoriteIntentAt: number | undefined;
  if (changes.name !== undefined && isNameChange(current.name, changes.name)) {
    if (intervening.has('name')) {
      conflicts.push({
        field: 'name',
        attemptedValue: titleCaseName(changes.name),
        serverValue: current.name,
      });
    } else {
      changed.push('name');
    }
  }
  if (
    changes.crossedOff !== undefined &&
    changes.crossedOff !== current.crossedOff
  ) {
    if (intervening.has('crossedOff')) {
      conflicts.push({
        field: 'crossedOff',
        attemptedValue: changes.crossedOff,
        serverValue: current.crossedOff,
      });
    } else {
      changed.push('crossedOff');
    }
  }
  if (changes.favorite !== undefined && favoriteAt !== undefined) {
    const resolution = resolveFavorite(current, {
      value: changes.favorite,
      at: favoriteAt,
    });
    if (resolution.outcome === 'apply') changed.push('favorite');
    // A lost intent is acknowledged without a change or a conflict: the register already holds a later one.
    if (resolution.outcome !== 'lost') favoriteIntentAt = resolution.recordAt;
  }
  return {
    changed,
    conflicts,
    ...(favoriteIntentAt !== undefined && { favoriteIntentAt }),
  };
}

/**
 * Field-ordered JSON of a patch, so equal patches always compare equal. A favourite change includes its action
 * time (favoriteAt, epoch ms) because it is part of what the request means.
 */
export function canonicalChanges(
  changes: ItemChanges,
  favoriteAt?: number,
): string {
  return JSON.stringify({
    ...(changes.name !== undefined && { name: titleCaseName(changes.name) }),
    ...(changes.crossedOff !== undefined && { crossedOff: changes.crossedOff }),
    ...(changes.favorite !== undefined && {
      favorite: changes.favorite,
      favoriteChangedAt: favoriteAt,
    }),
  });
}

/**
 * A stored receipt patch with its name title-cased, so a retry compares equal to a receipt written before names
 * were title-cased. A retry differing only in first-letter case is replayed, not rejected as MUTATION_ID_REUSED.
 */
export function normalizeReceiptChanges(changes: string): string {
  const parsed = JSON.parse(changes) as { name?: unknown };
  if (typeof parsed.name !== 'string') return changes;
  return JSON.stringify({ ...parsed, name: titleCaseName(parsed.name) });
}

/** The fields whose stored value differs from the target, in field order. */
export function changedFields(
  existing: { name: string; crossedOffAt: number | null; favorite: boolean },
  target: ItemValues,
): ItemField[] {
  const changed: ItemField[] = [];
  if (isNameChange(existing.name, target.name)) changed.push('name');
  if ((existing.crossedOffAt !== null) !== target.crossedOff) {
    changed.push('crossedOff');
  }
  if (existing.favorite !== target.favorite) changed.push('favorite');
  return changed;
}

/** The stored fields the item write rules depend on; timestamps are epoch milliseconds. */
export interface ItemState {
  name: string;
  crossedOffAt: number | null;
  updatedAt: number;
  deletedAt: number | null;
}

/** A write is stale only when it is older than the stored row; an equal timestamp applies. */
export function isStale(changedAt: number, updatedAt: number): boolean {
  return changedAt < updatedAt;
}

/** `crossedOffAt` is set on false to true, cleared on false, and kept on true to true. */
export function crossedOffAtFor(
  previous: number | null,
  crossedOff: boolean,
  changedAt: number,
): number | null {
  if (!crossedOff) return null;
  return previous ?? changedAt;
}

/** Whether a `PUT` on an existing row (live or soft-deleted) is ignored rather than applied. */
export function isPutIgnored(
  existing: ItemState,
  name: string,
  crossedOff: boolean,
  changedAt: number,
): boolean {
  if (isStale(changedAt, existing.updatedAt)) return true;
  return (
    existing.deletedAt === null &&
    !isNameChange(existing.name, name) &&
    (existing.crossedOffAt !== null) === crossedOff
  );
}

/** Whether a same-name create merged into a live target is ignored rather than applied. */
export function isMergeIgnored(
  target: ItemState,
  crossedOff: boolean,
  changedAt: number,
): boolean {
  return (
    isStale(changedAt, target.updatedAt) ||
    (target.crossedOffAt !== null) === crossedOff
  );
}

/** An applied `PUT` upserts a suggestion only when the stored name changes. */
export function renamesItem(existing: ItemState, name: string): boolean {
  return isNameChange(existing.name, name);
}

export type DeleteDecision = 'missing' | 'stale' | 'delete';

/** Single `DELETE`: an already deleted row is a no-op whatever the timestamp. */
export function decideDelete(
  existing: ItemState,
  changedAt: number,
): DeleteDecision {
  if (existing.deletedAt !== null) return 'missing';
  return isStale(changedAt, existing.updatedAt) ? 'stale' : 'delete';
}

/** Batch delete: a listed row is deleted when it is live and not newer than the batch. */
export function isBatchEligible(
  existing: ItemState,
  changedAt: number,
): boolean {
  return existing.deletedAt === null && !isStale(changedAt, existing.updatedAt);
}
