import { and, eq } from 'drizzle-orm';
import type { BarcodePairing } from '@pantry-pal/shared';
import { nextVersion } from '../db/change-counter.js';
import type { AppDatabase, AppTransaction } from '../db/database.js';
import { householdVersion } from '../db/household-cursor.js';
import { barcodePairing } from '../db/schema.js';
import type { HouseholdEventHub } from '../realtime/household-event-hub.js';

export type BarcodePairingRow = typeof barcodePairing.$inferSelect;

export interface PutBarcodeResult {
  /** True when the pairing is new or was restored from a tombstone. */
  created: boolean;
  pairing: BarcodePairing;
  /** The household sync cursor after the write. */
  version: number;
}

export function toBarcodePairing(row: BarcodePairingRow): BarcodePairing {
  return {
    barcode: row.barcode,
    name: row.name,
    version: row.version,
    updatedAt: new Date(row.updatedAt).toISOString(),
    deletedAt:
      row.deletedAt === null ? null : new Date(row.deletedAt).toISOString(),
  };
}

function findRow(
  tx: AppDatabase | AppTransaction,
  householdId: string,
  barcode: string,
): BarcodePairingRow | undefined {
  return tx
    .select()
    .from(barcodePairing)
    .where(
      and(
        eq(barcodePairing.householdId, householdId),
        eq(barcodePairing.barcode, barcode),
      ),
    )
    .get();
}

/** Household-scoped barcode pairings; `barcode` arguments are canonical and `householdId` comes from the session. */
export class BarcodeService {
  constructor(
    private readonly db: AppDatabase,
    private readonly hub: HouseholdEventHub,
    private readonly now: () => number = Date.now,
  ) {}

  /** The live pairing, or `undefined` when none exists (also for a barcode paired only elsewhere). */
  get(householdId: string, barcode: string): BarcodePairing | undefined {
    const row = findRow(this.db, householdId, barcode);
    return row && row.deletedAt === null ? toBarcodePairing(row) : undefined;
  }

  /**
   * Creates, restores or renames the pairing. Saving the exact current name changes nothing: no version is
   * used and no event is published. The last committed save wins.
   */
  put(householdId: string, barcode: string, name: string): PutBarcodeResult {
    const written = this.db.transaction(
      (tx): PutBarcodeResult & { changed: boolean } => {
        const existing = findRow(tx, householdId, barcode);
        if (existing && existing.deletedAt === null && existing.name === name) {
          return {
            created: false,
            changed: false,
            pairing: toBarcodePairing(existing),
            version: householdVersion(tx, householdId),
          };
        }
        const version = nextVersion(tx);
        const at = this.now();
        const row = existing
          ? tx
              .update(barcodePairing)
              .set({ name, version, updatedAt: at, deletedAt: null })
              .where(
                and(
                  eq(barcodePairing.householdId, householdId),
                  eq(barcodePairing.barcode, barcode),
                ),
              )
              .returning()
              .get()
          : tx
              .insert(barcodePairing)
              .values({
                householdId,
                barcode,
                name,
                version,
                createdAt: at,
                updatedAt: at,
                deletedAt: null,
              })
              .returning()
              .get();
        return {
          created: !existing || existing.deletedAt !== null,
          changed: true,
          pairing: toBarcodePairing(row),
          version: householdVersion(tx, householdId),
        };
      },
    );
    if (written.changed) this.hub.publish(householdId, written.pairing.version);
    return {
      created: written.created,
      pairing: written.pairing,
      version: written.version,
    };
  }

  /** Soft-deletes the live pairing. Returns false, without using a version, when there is none. */
  delete(householdId: string, barcode: string): boolean {
    const version = this.db.transaction((tx): number | undefined => {
      const existing = findRow(tx, householdId, barcode);
      if (!existing || existing.deletedAt !== null) return undefined;
      const next = nextVersion(tx);
      const at = this.now();
      tx.update(barcodePairing)
        .set({ deletedAt: at, updatedAt: at, version: next })
        .where(
          and(
            eq(barcodePairing.householdId, householdId),
            eq(barcodePairing.barcode, barcode),
          ),
        )
        .run();
      return next;
    });
    if (version === undefined) return false;
    this.hub.publish(householdId, version);
    return true;
  }
}
