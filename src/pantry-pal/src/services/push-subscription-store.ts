import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gt, lte, ne, notInArray } from 'drizzle-orm';
import type { SaveSubscriptionBody } from '@pantry-pal/shared';
import type { AppDatabase } from '../db/database.js';
import { pushHandoff, pushSubscription } from '../db/schema.js';

export type PushSubscriptionRow = typeof pushSubscription.$inferSelect;

/** At most this many push attempts per device in any rolling `HANDOFF_WINDOW_MS`. */
export const HANDOFF_LIMIT = 30;
export const HANDOFF_WINDOW_MS = 60 * 60 * 1000;

/** Push subscriptions per device and the ledger of the per-device handoff limit. */
export class PushSubscriptionStore {
  constructor(
    private readonly db: AppDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Stores the device's subscription for the session user and household, keyed by endpoint. A known endpoint is
   * updated in place and moves to the caller, since an endpoint belongs to one browser profile.
   */
  save(
    userId: string,
    householdId: string,
    body: SaveSubscriptionBody,
  ): { id: string; created: boolean } {
    const { endpoint, keys } = body.subscription;
    const at = this.now();
    return this.db.transaction((tx) => {
      const existing = tx
        .select({ id: pushSubscription.id })
        .from(pushSubscription)
        .where(eq(pushSubscription.endpoint, endpoint))
        .get();
      const values = {
        userId,
        householdId,
        p256dh: keys.p256dh,
        auth: keys.auth,
        applicationServerKeyId: body.applicationServerKeyId,
        updatedAt: at,
      };
      if (existing) {
        tx.update(pushSubscription)
          .set(values)
          .where(eq(pushSubscription.id, existing.id))
          .run();
        return { id: existing.id, created: false };
      }
      const id = randomUUID();
      tx.insert(pushSubscription)
        .values({ id, endpoint, createdAt: at, ...values })
        .run();
      return { id, created: true };
    });
  }

  /** The user's own subscription for `endpoint`; another user's is never visible. */
  findOwn(userId: string, endpoint: string): PushSubscriptionRow | undefined {
    return this.db
      .select()
      .from(pushSubscription)
      .where(
        and(
          eq(pushSubscription.userId, userId),
          eq(pushSubscription.endpoint, endpoint),
        ),
      )
      .get();
  }

  findById(id: string): PushSubscriptionRow | undefined {
    return this.db
      .select()
      .from(pushSubscription)
      .where(eq(pushSubscription.id, id))
      .get();
  }

  /** Removes the user's own subscription for `endpoint`; an absent or foreign one changes nothing. */
  removeOwn(userId: string, endpoint: string): void {
    this.db
      .delete(pushSubscription)
      .where(
        and(
          eq(pushSubscription.userId, userId),
          eq(pushSubscription.endpoint, endpoint),
        ),
      )
      .run();
  }

  removeById(id: string): void {
    this.db.delete(pushSubscription).where(eq(pushSubscription.id, id)).run();
  }

  subscriptionsOf(userId: string): PushSubscriptionRow[] {
    return this.db
      .select()
      .from(pushSubscription)
      .where(eq(pushSubscription.userId, userId))
      .all();
  }

  /** Users of the household other than `actorId` who have at least one subscribed device. */
  recipientsFor(householdId: string, actorId: string): string[] {
    return this.db
      .selectDistinct({ userId: pushSubscription.userId })
      .from(pushSubscription)
      .where(
        and(
          eq(pushSubscription.householdId, householdId),
          ne(pushSubscription.userId, actorId),
        ),
      )
      .all()
      .map((row) => row.userId);
  }

  /** Records one push attempt unless the device already used its allowance; every attempt counts, failed or not. */
  tryAcquire(subscriptionId: string): boolean {
    const at = this.now();
    return this.db.transaction((tx) => {
      const recent = tx
        .select({ n: count() })
        .from(pushHandoff)
        .where(
          and(
            eq(pushHandoff.subscriptionId, subscriptionId),
            gt(pushHandoff.attemptedAt, at - HANDOFF_WINDOW_MS),
          ),
        )
        .get()!.n;
      if (recent >= HANDOFF_LIMIT) return false;
      tx.insert(pushHandoff).values({ subscriptionId, attemptedAt: at }).run();
      return true;
    });
  }

  /** When the device may next attempt a push: now with allowance left, else when its oldest counted attempt ages out. */
  nextAllowanceAt(subscriptionId: string): number {
    const at = this.now();
    const recent = this.db
      .select({ attemptedAt: pushHandoff.attemptedAt })
      .from(pushHandoff)
      .where(
        and(
          eq(pushHandoff.subscriptionId, subscriptionId),
          gt(pushHandoff.attemptedAt, at - HANDOFF_WINDOW_MS),
        ),
      )
      .orderBy(desc(pushHandoff.attemptedAt))
      .limit(HANDOFF_LIMIT)
      .all();
    if (recent.length < HANDOFF_LIMIT) return at;
    return recent[HANDOFF_LIMIT - 1]!.attemptedAt + HANDOFF_WINDOW_MS;
  }

  /** Deletes ledger rows that no longer count toward the limit; returns how many. */
  pruneHandoffs(): number {
    return this.db
      .delete(pushHandoff)
      .where(lte(pushHandoff.attemptedAt, this.now() - HANDOFF_WINDOW_MS))
      .run().changes;
  }

  /** Deletes subscriptions made with a key pair that is no longer configured; returns how many. */
  removeUnusableKeys(keyIds: string[]): number {
    return this.db
      .delete(pushSubscription)
      .where(notInArray(pushSubscription.applicationServerKeyId, keyIds))
      .run().changes;
  }
}
