/**
 * Fractional position keys: strings over a base-62 alphabet compared as plain strings (ASCII order), never
 * ending in the lowest digit so there is always room between two different keys. Keys only order entries of
 * one group (a household's lists of one favourite state, an active item group of one list).
 */
export const POSITION_DIGITS =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const BASE = POSITION_DIGITS.length;
const MIDDLE_DIGIT = 'V';

/** Longest key the server stores; a longer one counts as exhausted and its group is rebalanced. */
export const MAX_POSITION_LENGTH = 32;

/** Longest key the API accepts, so a device that ran out of room can still say where an entry was dropped. */
export const MAX_POSITION_INPUT_LENGTH = 128;

const KEY_PATTERN = /^[0-9A-Za-z]*[1-9A-Za-z]$/;

export function isPositionKey(value: string): boolean {
  return KEY_PATTERN.test(value);
}

function digit(char: string | undefined): number {
  return char === undefined ? 0 : POSITION_DIGITS.indexOf(char);
}

/** A key strictly between `lower` ('' for none) and `upper` (`null` for none); requires `lower < upper`. */
function midpoint(lower: string, upper: string | null): string {
  if (upper !== null) {
    let common = 0;
    while ((lower[common] ?? '0') === upper[common]) common += 1;
    if (common > 0) {
      return (
        upper.slice(0, common) +
        midpoint(lower.slice(common), upper.slice(common))
      );
    }
  }
  const low = digit(lower[0]);
  const high = upper === null ? BASE : digit(upper[0]);
  if (high - low > 1) return POSITION_DIGITS[Math.round((low + high) / 2)]!;
  if (upper !== null && upper.length > 1) return upper.slice(0, 1);
  return POSITION_DIGITS[low]! + midpoint(lower.slice(1), null);
}

/** The next key after `key`: bumps the leading digit, so appending grows a key only once in many appends. */
function successor(key: string): string {
  if (key === '') return MIDDLE_DIGIT;
  const low = digit(key[0]);
  if (low < BASE - 1) return POSITION_DIGITS[low + 1]!;
  return key[0]! + successor(key.slice(1));
}

/** A key before `key`: lowers the leading digit when there is room, otherwise halves the gap to the start. */
function predecessor(key: string): string {
  const low = digit(key[0]);
  return low > 1 ? POSITION_DIGITS[low - 1]! : midpoint('', key);
}

/**
 * A key strictly between `before` and `after` (`null` means the start or end of the group). Returns `null`
 * when no usable key remains: the neighbours are equal or reversed, a neighbour is not a key, or the result
 * would exceed `MAX_POSITION_LENGTH`. The caller then rebalances the group.
 */
export function positionBetween(
  before: string | null,
  after: string | null,
): string | null {
  if (
    (before !== null && !isPositionKey(before)) ||
    (after !== null && !isPositionKey(after)) ||
    (before !== null && after !== null && before >= after)
  ) {
    return null;
  }
  let key: string;
  if (after === null) key = successor(before ?? '');
  else if (before === null) key = predecessor(after);
  else key = midpoint(before, after);
  return key.length > MAX_POSITION_LENGTH ? null : key;
}

/** `count` evenly spaced, strictly increasing keys of equal length with room between each pair. */
export function positionKeys(count: number): string[] {
  let width = 1;
  while (BASE ** width < count) width += 1;
  return Array.from({ length: count }, (_, index) => {
    let rest = index;
    let prefix = '';
    for (let place = 0; place < width; place += 1) {
      prefix = POSITION_DIGITS[rest % BASE]! + prefix;
      rest = Math.floor(rest / BASE);
    }
    return prefix + MIDDLE_DIGIT;
  });
}

/** Orders by key; an entry without a key (legacy or not yet placed) sorts after every keyed one. */
export function comparePositions(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}
