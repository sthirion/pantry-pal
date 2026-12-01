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

/** An entry of a screen's rows: lists, or the active items of a list. */
export interface Movable extends Ordered {
  readonly name: string;
  readonly favorite: boolean;
}

export interface RowMove {
  position: string;
  /** 1-based place among all the rows once the move is applied. */
  place: number;
}

/** What a row needs to offer reordering: Move up / Move down, and drag and drop. */
export interface RowControls<Row> {
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  /** Resolves to whether the row moved. */
  readonly onStep: (row: Row, direction: MoveDirection) => Promise<boolean>;
  /** `sourceId` was dropped on this row (`targetId`). */
  readonly onDrop: (sourceId: string, targetId: string) => void;
}

/** The entry's favourite group and how many rows (the favourites) come before it. */
function groupOf(
  rows: readonly Movable[],
  id: string,
): { group: Movable[]; offset: number } | null {
  const row = rows.find((entry) => entry.id === id);
  if (!row) return null;
  const group = rows.filter((entry) => entry.favorite === row.favorite);
  return {
    group,
    offset: row.favorite ? 0 : rows.length - group.length,
  };
}

function toRowMove(plan: PlannedMove | null, offset: number): RowMove | null {
  return plan && { position: plan.position, place: offset + plan.toIndex + 1 };
}

/** One step up or down within the row's favourite group, or `null` at the edge of the group. */
export function planRowStep(
  rows: readonly Movable[],
  id: string,
  direction: MoveDirection,
): RowMove | null {
  const at = groupOf(rows, id);
  return at && toRowMove(planStep(at.group, id, direction), at.offset);
}

/** Dropping `sourceId` on `targetId`: the source takes the target's place, or `null` across a favourite boundary. */
export function planRowDrop(
  rows: readonly Movable[],
  sourceId: string,
  targetId: string,
): RowMove | null {
  const at = groupOf(rows, sourceId);
  const toIndex = at?.group.findIndex((entry) => entry.id === targetId) ?? -1;
  if (!at || toIndex === -1) return null;
  return toRowMove(planMove(at.group, sourceId, toIndex), at.offset);
}
