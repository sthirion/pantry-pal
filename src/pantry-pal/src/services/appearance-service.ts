import { randomUUID } from 'node:crypto';
import { eq, ne, and } from 'drizzle-orm';
import { z } from 'zod';
import { nextVersion } from '../db/change-counter.js';
import type { AppDatabase, AppTransaction } from '../db/database.js';
import { householdAppearance, householdAppearanceImage } from '../db/schema.js';
import { ValidationError } from '../errors.js';
import type { HouseholdEventHub } from '../realtime/household-event-hub.js';
import type { ImageContentType, ProcessedImage } from './appearance-image.js';

export const APPEARANCE_MODES = ['plain', 'seasonal', 'uploaded'] as const;
export type AppearanceMode = (typeof APPEARANCE_MODES)[number];

export const putAppearanceBodySchema = z.strictObject({
  mode: z.enum(APPEARANCE_MODES),
});

export interface AppearanceResponse {
  background: { mode: AppearanceMode; imageId: string | null };
  revision: number;
}

export type ImageLookup =
  | { status: 'found'; contentType: ImageContentType; data: Buffer }
  | { status: 'forbidden' }
  | { status: 'not_found' };

const DEFAULT_APPEARANCE: AppearanceResponse = {
  background: { mode: 'plain', imageId: null },
  revision: 0,
};

interface Committed {
  response: AppearanceResponse;
  /** Set only when the write changed state, and so must be announced. */
  version?: number;
}

function toResponse(row: typeof householdAppearance.$inferSelect | undefined) {
  return row
    ? {
        background: { mode: row.mode, imageId: row.imageId },
        revision: row.revision,
      }
    : DEFAULT_APPEARANCE;
}

function readAppearance(db: AppDatabase | AppTransaction, householdId: string) {
  return db
    .select()
    .from(householdAppearance)
    .where(eq(householdAppearance.householdId, householdId))
    .get();
}

export class AppearanceService {
  constructor(
    private readonly db: AppDatabase,
    private readonly hub: HouseholdEventHub,
    private readonly now: () => number = Date.now,
  ) {}

  get(householdId: string): AppearanceResponse {
    return toResponse(readAppearance(this.db, householdId));
  }

  /** Selects a mode; the same mode is a no-op that changes no revision and announces nothing. */
  setMode(householdId: string, mode: AppearanceMode): AppearanceResponse {
    return this.commit(householdId, (tx) => {
      const current = readAppearance(tx, householdId);
      if (mode === 'uploaded' && !current?.imageId) {
        throw new ValidationError([
          { path: 'mode', message: 'No uploaded image is retained.' },
        ]);
      }
      if (mode === (current?.mode ?? 'plain')) {
        return { response: toResponse(current) };
      }
      const version = nextVersion(tx);
      const row = this.save(tx, householdId, {
        mode,
        imageId: current?.imageId ?? null,
        revision: (current?.revision ?? 0) + 1,
      });
      return { response: toResponse(row), version };
    });
  }

  /** Stores the image as the household's only retained one and selects `uploaded`. */
  replaceImage(householdId: string, image: ProcessedImage): AppearanceResponse {
    return this.commit(householdId, (tx) => {
      const current = readAppearance(tx, householdId);
      const imageId = randomUUID();
      const version = nextVersion(tx);
      tx.insert(householdAppearanceImage)
        .values({
          imageId,
          householdId,
          contentType: image.contentType,
          width: image.width,
          height: image.height,
          byteSize: image.data.length,
          data: image.data,
          createdAt: this.now(),
        })
        .run();
      const row = this.save(tx, householdId, {
        mode: 'uploaded',
        imageId,
        revision: (current?.revision ?? 0) + 1,
      });
      // Only after the appearance row stops pointing at it can the superseded image go.
      tx.delete(householdAppearanceImage)
        .where(
          and(
            eq(householdAppearanceImage.householdId, householdId),
            ne(householdAppearanceImage.imageId, imageId),
          ),
        )
        .run();
      return { response: toResponse(row), version };
    });
  }

  /** Authorizes from the image's metadata first, so another household's bytes are never read. */
  getImage(householdId: string, imageId: string): ImageLookup {
    const owner = this.db
      .select({
        householdId: householdAppearanceImage.householdId,
        contentType: householdAppearanceImage.contentType,
      })
      .from(householdAppearanceImage)
      .where(eq(householdAppearanceImage.imageId, imageId))
      .get();
    if (!owner) return { status: 'not_found' };
    if (owner.householdId !== householdId) return { status: 'forbidden' };
    const stored = this.db
      .select({ data: householdAppearanceImage.data })
      .from(householdAppearanceImage)
      .where(eq(householdAppearanceImage.imageId, imageId))
      .get();
    if (!stored) return { status: 'not_found' };
    return {
      status: 'found',
      contentType: owner.contentType,
      data: stored.data,
    };
  }

  private save(
    tx: AppTransaction,
    householdId: string,
    state: { mode: AppearanceMode; imageId: string | null; revision: number },
  ) {
    const values = { ...state, updatedAt: this.now() };
    return tx
      .insert(householdAppearance)
      .values({ householdId, ...values })
      .onConflictDoUpdate({
        target: householdAppearance.householdId,
        set: values,
      })
      .returning()
      .get();
  }

  /**
   * Runs the write in one transaction that is flushed to disk before it returns, so no response
   * is sent for a change that a power loss could still undo; announces the change once committed.
   */
  private commit(
    householdId: string,
    write: (tx: AppTransaction) => Committed,
  ): AppearanceResponse {
    const sqlite = this.db.$client;
    const previous = sqlite.pragma('synchronous', { simple: true }) as number;
    sqlite.pragma('synchronous = FULL');
    let committed: Committed;
    try {
      committed = this.db.transaction(write, { behavior: 'immediate' });
    } finally {
      sqlite.pragma(`synchronous = ${previous}`);
    }
    if (committed.version !== undefined) {
      this.hub.publish(householdId, committed.version);
    }
    return committed.response;
  }
}
