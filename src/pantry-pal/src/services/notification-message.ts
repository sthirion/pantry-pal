import type { PushNotificationPayload } from '@pantry-pal/shared';
import { sameState } from './notification-events.js';
import type { ItemState } from './notification-events.js';

export const MAX_ENTRIES = 10;
export const MAX_NAME_CODE_POINTS = 80;
export const MAX_BODY_BYTES = 3000;
const APP_TITLE = 'Pantry Pal';
/** Room kept for the final `+N more items` line. */
const OVERFLOW_RESERVE_BYTES = 40;

/** What a recipient is told about an item: its net change over the group, not each step. */
export type FinalChange = 'added' | 'crossedOff' | 'restored' | 'deleted';

const VERBS: Record<FinalChange, string> = {
  added: 'Added',
  crossedOff: 'Crossed off',
  restored: 'Restored',
  deleted: 'Deleted',
};

/** The net change from the state before the group to the state at its close; `undefined` when they are the same. */
export function finalChange(
  before: ItemState,
  after: ItemState,
): FinalChange | undefined {
  if (sameState(before, after)) return undefined;
  if (!after.exists) return 'deleted';
  if (!before.exists) return 'added';
  return after.crossedOff ? 'crossedOff' : 'restored';
}

export interface SummaryItem {
  listId: string;
  name: string;
  change: FinalChange;
}

export interface ListLabel {
  name: string;
  deleted: boolean;
}

/** Cuts to the code-point limit, marking the cut, without splitting a surrogate pair. */
export function truncateName(name: string): string {
  const points = [...name];
  if (points.length <= MAX_NAME_CODE_POINTS) return name;
  return `${points.slice(0, MAX_NAME_CODE_POINTS - 1).join('')}…`;
}

const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

/** One push message for `items` (in first-change order); lists missing from `lists` count as deleted. */
export function buildPayload(
  items: SummaryItem[],
  lists: ReadonlyMap<string, ListLabel>,
  badge: number,
): PushNotificationPayload {
  const listIds = [...new Set(items.map((item) => item.listId))];
  const multiList = listIds.length > 1;
  const only = listIds.length === 1 ? lists.get(listIds[0]!) : undefined;

  const lines = items.map((item) => {
    const listName = lists.get(item.listId)?.name;
    const suffix =
      multiList && listName !== undefined ? ` (${truncateName(listName)})` : '';
    return `${VERBS[item.change]} ${truncateName(item.name)}${suffix}`;
  });

  const shown: string[] = [];
  let bytes = 0;
  for (const line of lines.slice(0, MAX_ENTRIES)) {
    const next = bytes + (shown.length > 0 ? 1 : 0) + byteLength(line);
    if (next + OVERFLOW_RESERVE_BYTES > MAX_BODY_BYTES) break;
    shown.push(line);
    bytes = next;
  }
  if (shown.length < lines.length) {
    shown.push(`+${lines.length - shown.length} more items`);
  }

  return {
    title: only ? truncateName(only.name) : APP_TITLE,
    body: shown.join('\n'),
    lists: listIds.map((id): PushNotificationPayload['lists'][number] => {
      const label = lists.get(id);
      return !label || label.deleted ? { id, deleted: true } : { id };
    }),
    badge,
  };
}
