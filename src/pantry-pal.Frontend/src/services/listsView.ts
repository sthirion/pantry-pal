import {
  LIST_COLORS,
  comparePositions,
  displayName,
  nameKey,
} from '@pantry-pal/shared';
import type { ListColor, ShoppingList } from '@pantry-pal/shared';

export const LIST_NAME_MAX = 100;

export type ListNameError = 'empty' | 'tooLong' | 'duplicate';

export interface ListSummary {
  list: ShoppingList;
  /** Items not crossed off and not deleted. */
  remaining: number;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

/** Case-insensitive order for list names. */
export function compareListNames(a: string, b: string): number {
  return collator.compare(a, b);
}

/** Order inside the favourite and the other group: the member's order key, then the name for lists without one. */
export function compareWithinGroup(a: ShoppingList, b: ShoppingList): number {
  return (
    comparePositions(a.position ?? null, b.position ?? null) ||
    compareListNames(a.name, b.name) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Favourites first, then the others, each group in `compareWithinGroup` order. */
export function compareLists(a: ShoppingList, b: ShoppingList): number {
  if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
  return compareWithinGroup(a, b);
}

export function isListColor(value: unknown): value is ListColor {
  return LIST_COLORS.some((color) => color === value);
}

/** CSS classes that tint an element with the list's colour; empty for none or an unknown key. */
export function tintClasses(color: unknown): string {
  return isListColor(color) ? `tint tint--${color}` : '';
}

type StoredList = Omit<ShoppingList, 'favorite' | 'color' | 'listRevision'> & {
  favorite?: unknown;
  color?: unknown;
  listRevision?: unknown;
};

/** Reads a stored or pulled row, defaulting what older rows lack: not favourite, no colour, revision 1. */
export function withListDefaults(list: StoredList): ShoppingList {
  const { favorite, color, listRevision, ...rest } = list;
  return {
    ...rest,
    favorite: favorite === true,
    color: isListColor(color) ? color : null,
    listRevision:
      typeof listRevision === 'number' &&
      Number.isSafeInteger(listRevision) &&
      listRevision >= 1
        ? listRevision
        : 1,
  };
}

/** Returns why a list name is not allowed, or `null` when it is. `excludeId` is the list being renamed. */
export function validateListName(
  name: string,
  lists: readonly ShoppingList[],
  excludeId?: string,
): ListNameError | null {
  const cleaned = displayName(name);
  if (cleaned.length === 0) return 'empty';
  if (cleaned.length > LIST_NAME_MAX) return 'tooLong';
  const key = nameKey(cleaned);
  const clash = lists.some(
    (list) =>
      list.deletedAt === null &&
      list.id !== excludeId &&
      nameKey(list.name) === key,
  );
  return clash ? 'duplicate' : null;
}
