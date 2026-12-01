import { and, count, eq, inArray, isNull } from 'drizzle-orm';
import type { PushNotificationPayload } from '@pantry-pal/shared';
import type { AppDatabase } from '../db/database.js';
import { listItem, shoppingList } from '../db/schema.js';
import { buildPayload, finalChange } from './notification-message.js';
import type { ListLabel, SummaryItem } from './notification-message.js';
import { stateOf } from './notification-events.js';
import type { ItemChangeBatch, ItemState } from './notification-events.js';
import { defaultNotificationLog } from './push-sender.js';
import type { NotificationLog, PushSender } from './push-sender.js';
import type {
  PushSubscriptionRow,
  PushSubscriptionStore,
} from './push-subscription-store.js';

/** A recipient's fixed grouping window, `[first eligible change, first eligible change + WINDOW_MS)`. */
export const WINDOW_MS = 300_000;

export type Cancel = () => void;
export type Schedule = (run: () => void, delayMs: number) => Cancel;

export const defaultSchedule: Schedule = (run, delayMs) => {
  const timer = setTimeout(run, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
};

/** An item changed in a window: its state before the group's first change to it, and its latest known name. */
interface Entry {
  listId: string;
  name: string;
  before: ItemState;
}
type Entries = Map<string, Entry>;

interface Window {
  closesAt: number;
  entries: Entries;
  cancel: Cancel;
}

/** Merges `newer` into `older`: the earliest `before` and the latest name win. */
function mergeEntries(older: Entries | undefined, newer: Entries): Entries {
  const merged: Entries = new Map();
  for (const [id, entry] of older ?? []) merged.set(id, { ...entry });
  for (const [id, entry] of newer) {
    const known = merged.get(id);
    merged.set(id, known ? { ...known, name: entry.name } : { ...entry });
  }
  return merged;
}

export interface NotificationServiceOptions {
  now?: () => number;
  schedule?: Schedule;
  log?: NotificationLog;
}

/**
 * Turns accepted item changes into push notifications: one fixed window per recipient across all lists, a net
 * summary at close, and delivery to each of the recipient's devices within its rolling allowance. State is in
 * memory only, so a restart drops pending groups; accepted writes are never affected.
 */
export class NotificationService {
  private readonly now: () => number;
  private readonly schedule: Schedule;
  private readonly log: NotificationLog;
  private readonly windows = new Map<string, Window>();
  /** Changes waiting for a device's allowance, by subscription id. */
  private readonly deferred = new Map<string, Entries>();
  private readonly retryTimers = new Map<string, Cancel>();

  constructor(
    private readonly db: AppDatabase,
    private readonly store: PushSubscriptionStore,
    private readonly sender: PushSender,
    options: NotificationServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? defaultSchedule;
    this.log = options.log ?? defaultNotificationLog;
  }

  /** Adds the accepted changes to the window of every other household member who has a subscribed device. */
  accept(batch: ItemChangeBatch): void {
    const recipients = this.store.recipientsFor(
      batch.householdId,
      batch.actorId,
    );
    const at = this.now();
    for (const userId of recipients) {
      const { entries } = this.windowAt(userId, at);
      for (const change of batch.changes) {
        const known = entries.get(change.itemId);
        if (known) known.name = change.name;
        else {
          entries.set(change.itemId, {
            listId: change.listId,
            name: change.name,
            before: change.before,
          });
        }
      }
    }
  }

  /** The open window at `at`; a window whose end has been reached closes first, so the boundary starts a new one. */
  private windowAt(userId: string, at: number): Window {
    const open = this.windows.get(userId);
    if (open && at < open.closesAt) return open;
    if (open) this.close(userId);
    const window: Window = {
      closesAt: at + WINDOW_MS,
      entries: new Map(),
      cancel: this.schedule(() => this.close(userId), WINDOW_MS),
    };
    this.windows.set(userId, window);
    return window;
  }

  private close(userId: string): void {
    const window = this.windows.get(userId);
    if (!window) return;
    window.cancel();
    this.windows.delete(userId);
    this.run(() => this.deliver(userId, window.entries));
  }

  /** Runs delivery work detached from the write path; a failure is logged without its message. */
  private run(work: () => Promise<void>): void {
    work().catch((error: unknown) => {
      this.log('notification.delivery_error', {
        error: error instanceof Error ? error.name : 'unknown',
      });
    });
  }

  private async deliver(userId: string, entries: Entries): Promise<void> {
    for (const subscription of this.store.subscriptionsOf(userId)) {
      const pending = mergeEntries(this.deferred.get(subscription.id), entries);
      this.deferred.delete(subscription.id);
      const stopBatch = await this.attempt(subscription, pending);
      if (stopBatch) return;
    }
  }

  /** Sends the net summary to one device; resolves `true` when the sender's credentials were refused. */
  private async attempt(
    subscription: PushSubscriptionRow,
    entries: Entries,
  ): Promise<boolean> {
    const payload = this.summarize(subscription.householdId, entries);
    if (!payload) return false;
    const outcome = await this.sender.send(subscription, payload);
    if (outcome === 'gone') this.store.removeById(subscription.id);
    else if (outcome === 'deferred') this.defer(subscription, entries);
    return outcome === 'unauthorized';
  }

  /** Keeps the changes for the device and retries once its allowance returns. */
  private defer(subscription: PushSubscriptionRow, entries: Entries): void {
    this.deferred.set(
      subscription.id,
      mergeEntries(this.deferred.get(subscription.id), entries),
    );
    if (this.retryTimers.has(subscription.id)) return;
    const delay = Math.max(
      0,
      this.store.nextAllowanceAt(subscription.id) - this.now(),
    );
    this.retryTimers.set(
      subscription.id,
      this.schedule(() => {
        this.retryTimers.delete(subscription.id);
        this.run(() => this.retryDeferred(subscription.id));
      }, delay),
    );
  }

  private async retryDeferred(subscriptionId: string): Promise<void> {
    const entries = this.deferred.get(subscriptionId);
    if (!entries) return;
    this.deferred.delete(subscriptionId);
    const subscription = this.store.findById(subscriptionId);
    if (subscription) await this.attempt(subscription, entries);
  }

  /** Compares each item's state before the group with its state now; `undefined` when nothing net changed. */
  private summarize(
    householdId: string,
    entries: Entries,
  ): PushNotificationPayload | undefined {
    const rows = new Map(
      this.db
        .select()
        .from(listItem)
        .where(
          and(
            eq(listItem.householdId, householdId),
            inArray(listItem.id, [...entries.keys()]),
          ),
        )
        .all()
        .map((row) => [row.id, row] as const),
    );
    const items: SummaryItem[] = [];
    for (const [itemId, entry] of entries) {
      const row = rows.get(itemId);
      const change = finalChange(entry.before, stateOf(row));
      if (!change) continue;
      items.push({
        listId: entry.listId,
        name: row && row.deletedAt === null ? row.name : entry.name,
        change,
      });
    }
    if (items.length === 0) return undefined;
    return buildPayload(
      items,
      this.listLabels(householdId, [...new Set(items.map((i) => i.listId))]),
      this.badgeCount(householdId),
    );
  }

  private listLabels(
    householdId: string,
    listIds: string[],
  ): Map<string, ListLabel> {
    return new Map(
      this.db
        .select()
        .from(shoppingList)
        .where(
          and(
            eq(shoppingList.householdId, householdId),
            inArray(shoppingList.id, listIds),
          ),
        )
        .all()
        .map(
          (row) =>
            [
              row.id,
              { name: row.name, deleted: row.deletedAt !== null },
            ] as const,
        ),
    );
  }

  /** Active, non-crossed-off items across the household's live lists. */
  private badgeCount(householdId: string): number {
    return this.db
      .select({ n: count() })
      .from(listItem)
      .innerJoin(shoppingList, eq(shoppingList.id, listItem.listId))
      .where(
        and(
          eq(listItem.householdId, householdId),
          isNull(listItem.deletedAt),
          isNull(listItem.crossedOffAt),
          isNull(shoppingList.deletedAt),
        ),
      )
      .get()!.n;
  }
}
