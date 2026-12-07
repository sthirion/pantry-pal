import { v7 as uuidv7 } from 'uuid';
import {
  displayName,
  nameKey,
  normalizeBarcode,
  titleCaseName,
} from '@pantry-pal/shared';
import { db, getMeta } from './db';
import { saveItem } from './mutations';
import { enqueue } from './outbox';
import { readKnownNames } from './suggestions';
import { syncEngine } from './sync-engine';

/** The longest item name the server accepts. */
export const MAX_SCAN_NAME_LENGTH = 200;

export type ScanFailure =
  | 'invalidBarcode'
  | 'invalidName'
  | 'noHousehold'
  | 'saveFailed';

/** A scan that could not be applied; nothing was written. */
export class ScanError extends Error {
  readonly code: ScanFailure;

  constructor(code: ScanFailure) {
    super(code);
    this.name = 'ScanError';
    this.code = code;
  }
}

export type ScanOutcome =
  | {
      kind: 'added' | 'crossedOff' | 'restored';
      name: string;
      listName: string;
    }
  | { kind: 'saved' | 'alreadySaved'; name: string };

export interface ScanLookup {
  barcode: string;
  /** The household's name for the barcode, or `null` when it has none on this device. */
  name: string | null;
}

/** Looks a scanned code up in the local pairings (never the network); a removed pairing counts as unknown. */
export async function lookupScan(input: string): Promise<ScanLookup> {
  const barcode = normalizeBarcode(input);
  if (barcode === null) throw new ScanError('invalidBarcode');
  const row = await db.barcodes.get(barcode);
  return { barcode, name: row && row.deletedAt === null ? row.name : null };
}

/** True for a name of 1 to 200 characters once trimmed and spaced as everywhere else. */
export function isValidScanName(input: string): boolean {
  const name = displayName(input);
  return name.length > 0 && name.length <= MAX_SCAN_NAME_LENGTH;
}

/** Saves the pairing on this device at once and queues it, keeping what it replaces for a rejected replay. */
async function writePairing(
  barcode: string,
  name: string,
  householdId: string,
): Promise<void> {
  const existing = await db.barcodes.get(barcode);
  const held = existing && existing.deletedAt === null ? existing : null;
  await db.barcodes.put({
    barcode,
    name,
    version: held?.version ?? 0,
    updatedAt: new Date().toISOString(),
    deletedAt: null,
  });
  await enqueue({
    id: uuidv7(),
    kind: 'putBarcode',
    householdId,
    barcode,
    name,
    previous: held && {
      name: held.name,
      version: held.version,
      updatedAt: held.updatedAt,
    },
  });
}

async function applyToList(
  listId: string,
  listName: string,
  name: string,
): Promise<ScanOutcome> {
  const key = nameKey(name);
  const matches = (await db.items.where('listId').equals(listId).toArray())
    .filter((item) => item.deletedAt === null && nameKey(item.name) === key)
    .sort(
      (a, b) =>
        Number(a.crossedOffAt !== null) - Number(b.crossedOffAt !== null),
    );
  const match = matches[0];
  if (match) {
    const crossedOff = match.crossedOffAt === null;
    await saveItem(listId, { name: match.name, crossedOff }, match.id);
    return {
      kind: crossedOff ? 'crossedOff' : 'restored',
      name: match.name,
      listName,
    };
  }
  await saveItem(listId, { name, crossedOff: false });
  return { kind: 'added', name, listName };
}

async function saveToManageItems(
  name: string,
  householdId: string,
): Promise<ScanOutcome> {
  const known = await readKnownNames();
  const key = nameKey(name);
  if (known.names.some((entry) => nameKey(entry.name) === key)) {
    return { kind: 'alreadySaved', name };
  }
  await db.preservedNames.add({
    id: uuidv7(),
    householdId,
    name,
    source: 'scanned',
    state: 'pending',
    createdAt: new Date().toISOString(),
  });
  return { kind: 'saved', name };
}

interface ScanRequest {
  barcode: string;
  name: string;
  /** The list that is open, or `null` when none is. */
  listId: string | null;
  /** True when the barcode had no pairing: it is saved for the household together with the outcome. */
  pair: boolean;
}

/**
 * Applies one scan on this device in one transaction: the pairing (when new), then the item change or the saved
 * name, so neither is written without the other. Rejects with a `ScanError` and writes nothing on failure.
 */
export async function applyScan(request: ScanRequest): Promise<ScanOutcome> {
  const barcode = normalizeBarcode(request.barcode);
  if (barcode === null) throw new ScanError('invalidBarcode');
  if (!isValidScanName(request.name)) throw new ScanError('invalidName');
  const name = titleCaseName(request.name);
  let outcome: ScanOutcome;
  try {
    outcome = await db.transaction(
      'rw',
      [
        db.barcodes,
        db.lists,
        db.items,
        db.outbox,
        db.preservedNames,
        db.suggestions,
        db.meta,
      ],
      async () => {
        const householdId = await getMeta<string>('householdId');
        if (!householdId) throw new ScanError('noHousehold');
        if (request.pair) await writePairing(barcode, name, householdId);
        const list = request.listId
          ? await db.lists.get(request.listId)
          : undefined;
        return list && list.deletedAt === null
          ? await applyToList(list.id, list.name, name)
          : await saveToManageItems(name, householdId);
      },
    );
  } catch (error) {
    throw error instanceof ScanError ? error : new ScanError('saveFailed');
  }
  // Flushing is best effort: the scan is already queued locally and replays on the next flush.
  void syncEngine.flush().catch(() => undefined);
  return outcome;
}
