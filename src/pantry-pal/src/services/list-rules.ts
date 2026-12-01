import type {
  ListChanges,
  ListColor,
  ListField,
  ListMoveField,
  ListMutationConflict,
} from '@pantry-pal/shared';

/** The mergeable view of a stored list. */
export interface ListValues {
  name: string;
  favorite: boolean;
  color: ListColor | null;
}

export interface ListMergeDecision {
  /** Fields whose value actually changes; empty when the mutation is a no-op. */
  changed: ListField[];
  /** Overlapping fields: the server value wins and the attempted value is reported. */
  conflicts: ListMutationConflict[];
}

/**
 * Splits a patch into fields to apply and fields that overlap a change newer than the patch's base.
 * A field already at its target value is a no-op, never a conflict; a differing field that overlaps
 * a newer change is a conflict and keeps the server value.
 */
export function mergeListChanges(
  current: ListValues,
  changes: ListChanges,
  intervening: ReadonlySet<ListMoveField>,
): ListMergeDecision {
  const changed: ListField[] = [];
  const conflicts: ListMutationConflict[] = [];
  if (changes.name !== undefined && changes.name !== current.name) {
    if (intervening.has('name')) {
      conflicts.push({
        field: 'name',
        attemptedValue: changes.name,
        serverValue: current.name,
      });
    } else {
      changed.push('name');
    }
  }
  if (changes.favorite !== undefined && changes.favorite !== current.favorite) {
    if (intervening.has('favorite')) {
      conflicts.push({
        field: 'favorite',
        attemptedValue: changes.favorite,
        serverValue: current.favorite,
      });
    } else {
      changed.push('favorite');
    }
  }
  if (changes.color !== undefined && changes.color !== current.color) {
    if (intervening.has('color')) {
      conflicts.push({
        field: 'color',
        attemptedValue: changes.color,
        serverValue: current.color,
      });
    } else {
      changed.push('color');
    }
  }
  return { changed, conflicts };
}

/** Field-ordered JSON of a patch, so equal patches always compare equal. */
export function canonicalListChanges(changes: ListChanges): string {
  return JSON.stringify({
    ...(changes.name !== undefined && { name: changes.name }),
    ...(changes.favorite !== undefined && { favorite: changes.favorite }),
    ...(changes.color !== undefined && { color: changes.color }),
  });
}

/** The fields whose stored value differs from the target, in field order; omitted targets are unchanged. */
export function changedListFields(
  existing: ListValues,
  target: Partial<ListValues>,
): ListField[] {
  const changed: ListField[] = [];
  if (target.name !== undefined && target.name !== existing.name) {
    changed.push('name');
  }
  if (target.favorite !== undefined && target.favorite !== existing.favorite) {
    changed.push('favorite');
  }
  if (target.color !== undefined && target.color !== existing.color) {
    changed.push('color');
  }
  return changed;
}
