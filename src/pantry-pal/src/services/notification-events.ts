/** What a recipient can tell about an item: absent (never existed or deleted), active, or active and crossed off. */
export interface ItemState {
  exists: boolean;
  active: boolean;
  crossedOff: boolean;
}

export const ABSENT: ItemState = {
  exists: false,
  active: false,
  crossedOff: false,
};

interface StateRow {
  deletedAt: number | null;
  crossedOffAt: number | null;
}

export function stateOf(row: StateRow | undefined): ItemState {
  if (!row || row.deletedAt !== null) return ABSENT;
  return { exists: true, active: true, crossedOff: row.crossedOffAt !== null };
}

export function sameState(a: ItemState, b: ItemState): boolean {
  return (
    a.exists === b.exists &&
    a.active === b.active &&
    a.crossedOff === b.crossedOff
  );
}

/** One item whose visible state changed in an accepted write. */
export interface ItemStateChange {
  listId: string;
  itemId: string;
  name: string;
  before: ItemState;
  after: ItemState;
}

/** The state changes of one accepted write by `actorId`, in the household that owns them. */
export interface ItemChangeBatch {
  householdId: string;
  actorId: string;
  changes: ItemStateChange[];
}

/** Receives accepted changes after commit; it must not throw into the write path. */
export type ItemChangeSink = (batch: ItemChangeBatch) => void;

interface ChangeRow extends StateRow {
  id: string;
  listId: string;
  name: string;
}

/** The change from `before` to `after`, or none when the visible state is the same (rename, favourite, no-op). */
export function changeBetween(
  before: ChangeRow | undefined,
  after: ChangeRow,
): ItemStateChange[] {
  const from = stateOf(before);
  const to = stateOf(after);
  if (sameState(from, to)) return [];
  return [
    {
      listId: after.listId,
      itemId: after.id,
      name: after.name,
      before: from,
      after: to,
    },
  ];
}

/** Hands accepted changes to the sink; a failing sink never affects the committed write. */
export function emitChanges(
  sink: ItemChangeSink | undefined,
  actorId: string | undefined,
  householdId: string,
  changes: ItemStateChange[] | undefined,
): void {
  if (!sink || actorId === undefined || !changes?.length) return;
  try {
    sink({ householdId, actorId, changes });
  } catch {
    // The write is already committed; notification failure must not reach the caller.
  }
}
