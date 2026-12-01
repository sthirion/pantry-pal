import { isPositionKey, positionBetween } from '@pantry-pal/shared';

/** An entry of one favourite group, in display order. */
export interface Ordered {
  id: string;
  position?: string | null;
}

export type MoveDirection = 'up' | 'down';

function usable(key: string | null | undefined): key is string {
  return typeof key === 'string' && isPositionKey(key);
}

/**
 * A key between two neighbours (`null` for the start or end of the group). When the neighbours leave no room
 * the key is only a hint of where the entry was dropped: the server rebalances the group around it.
 */
export function keyBetween(
  before: string | null | undefined,
  after: string | null | undefined,
): string {
  const low = usable(before) ? before : null;
  const high = usable(after) ? after : null;
  return positionBetween(low, high) ?? `${low ?? high ?? ''}V`;
}

/** The key that places an entry after every member of the group. */
export function keyAtEnd(group: readonly Ordered[]): string {
  return keyBetween(group.at(-1)?.position, null);
}

/** The key that places an entry before every member of the group. */
export function keyAtTop(group: readonly Ordered[]): string {
  return keyBetween(null, group[0]?.position);
}

export interface PlannedMove {
  /** Index the entry ends up at within its group. */
  toIndex: number;
  position: string;
}

/**
 * Where `id` lands when dropped at `toIndex` among the other members of `group` (clamped to the group),
 * or `null` when that is the place it already holds. The result never leaves the group, so it never
 * crosses a favourite boundary.
 */
export function planMove(
  group: readonly Ordered[],
  id: string,
  toIndex: number,
): PlannedMove | null {
  const from = group.findIndex((entry) => entry.id === id);
  if (from === -1) return null;
  const others = group.filter((entry) => entry.id !== id);
  const index = Math.min(Math.max(Math.trunc(toIndex), 0), others.length);
  if (index === from) return null;
  return {
    toIndex: index,
    position: keyBetween(others[index - 1]?.position, others[index]?.position),
  };
}

/** The plan for moving `id` one place up or down, or `null` at the edge of its group. */
export function planStep(
  group: readonly Ordered[],
  id: string,
  direction: MoveDirection,
): PlannedMove | null {
  const from = group.findIndex((entry) => entry.id === id);
  if (from === -1) return null;
  return planMove(group, id, from + (direction === 'up' ? -1 : 1));
}
