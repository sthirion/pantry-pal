import {
  MAX_POSITION_LENGTH,
  comparePositions,
  isPositionKey,
  positionBetween,
  positionKeys,
} from '@pantry-pal/shared';

/** An entry of one position group: the entries a position key is ordered against. */
export interface PositionedMember {
  id: string;
  position: string | null;
}

/** Where an entry lands in its group. `key` is a device-chosen position that is honoured when it is usable. */
export type Landing =
  | { kind: 'end' }
  | { kind: 'top' }
  | { kind: 'key'; key: string };

/** The winning move of an entry: the device action time (epoch ms) and its tie-breaking `moveRevision`. */
export interface MoveRegister {
  movedAt: number | null;
  revision: string | null;
}

/** Stable group order: by key, entries without a key last, equal keys by id. */
export function sortMembers(
  members: readonly PositionedMember[],
): PositionedMember[] {
  return [...members].sort(
    (a, b) =>
      comparePositions(a.position, b.position) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * Whether an incoming move beats the stored winner: the later device action time wins, an equal time goes to
 * the higher `moveRevision`, so the outcome is the same whatever order the two moves arrive in.
 */
export function winsMove(
  stored: MoveRegister,
  incoming: { movedAt: number; revision: string },
): boolean {
  if (stored.movedAt === null || incoming.movedAt > stored.movedAt) return true;
  if (incoming.movedAt < stored.movedAt) return false;
  return incoming.revision > (stored.revision ?? '');
}

function isUsable(key: string | null): key is string {
  return (
    key !== null && isPositionKey(key) && key.length <= MAX_POSITION_LENGTH
  );
}

function isHealthy(sorted: readonly PositionedMember[]): boolean {
  return sorted.every(
    (member, index) =>
      isUsable(member.position) &&
      (index === 0 || sorted[index - 1]!.position! < member.position),
  );
}

/** A single key for the landing among healthy neighbours, or `null` when none is usable. */
function singleKey(
  sorted: readonly PositionedMember[],
  landing: Landing,
): string | null {
  if (landing.kind === 'end') {
    return positionBetween(sorted.at(-1)?.position ?? null, null);
  }
  if (landing.kind === 'top') {
    return positionBetween(null, sorted[0]?.position ?? null);
  }
  const taken = sorted.some((member) => member.position === landing.key);
  return isUsable(landing.key) && !taken ? landing.key : null;
}

function landingOrder(
  sorted: readonly PositionedMember[],
  selfId: string,
  landing: Landing,
): string[] {
  const ids = sorted.map((member) => member.id);
  if (landing.kind === 'end') return [...ids, selfId];
  if (landing.kind === 'top') return [selfId, ...ids];
  // An entry without a key sorts after every keyed one, so a device key lands before it.
  const before = sorted.findIndex(
    (member) => member.position === null || member.position >= landing.key,
  );
  return before === -1
    ? [...ids, selfId]
    : [...ids.slice(0, before), selfId, ...ids.slice(before)];
}

/**
 * Plans where `selfId` lands among the other members of its group and returns the keys to write. Normally
 * that is one key for `selfId` alone. When the group has duplicate, missing or over-long keys, or no usable
 * key remains at the landing, the whole group is rebalanced instead: evenly spaced keys in the order the
 * members and the landing imply. Only entries whose key changes (and always `selfId`) are returned.
 */
export function planPlacement(
  others: readonly PositionedMember[],
  selfId: string,
  landing: Landing,
): Map<string, string> {
  const sorted = sortMembers(others);
  if (isHealthy(sorted)) {
    const key = singleKey(sorted, landing);
    if (key !== null) return new Map([[selfId, key]]);
  }
  const order = landingOrder(sorted, selfId, landing);
  const keys = positionKeys(order.length);
  const current = new Map(sorted.map((member) => [member.id, member.position]));
  const plan = new Map<string, string>();
  order.forEach((id, index) => {
    if (id === selfId || current.get(id) !== keys[index]) {
      plan.set(id, keys[index]!);
    }
  });
  return plan;
}
