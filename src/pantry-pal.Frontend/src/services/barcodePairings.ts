import { normalizeBarcode } from '@pantry-pal/shared';
import type {
  PutBarcodeBody,
  PutBarcodePairingResponse,
} from '@pantry-pal/shared';
import { ApiError, apiRequest } from './apiClient';
import { db, getMeta } from './db';
import { expectNoContent, expectResponse } from './invalidResponse';
import { isPairingResponse } from './responses';

async function householdHeader(): Promise<Record<string, string>> {
  const household = await getMeta<string>('householdId');
  if (household === undefined) throw new Error('No household is known.');
  return { 'X-Pantry-Household': household };
}

function canonical(input: string): string {
  const barcode = normalizeBarcode(input);
  if (barcode === null) throw new Error('Not a valid barcode.');
  return barcode;
}

/**
 * Saves a barcode pairing on the server (online only), then writes the returned pairing to this device.
 * Rejects on a network failure or any error response, leaving the device untouched and queuing nothing.
 */
export async function savePairing(input: string, name: string): Promise<void> {
  const barcode = canonical(input);
  const headers = await householdHeader();
  const body: PutBarcodeBody = { name };
  const response = expectResponse(
    await apiRequest<unknown>(`/api/barcodes/${barcode}`, {
      method: 'PUT',
      body,
      headers,
    }),
    (value): value is PutBarcodePairingResponse =>
      isPairingResponse(value, barcode),
  );
  await db.barcodes.put(response.pairing);
}

/**
 * Removes a barcode pairing on the server (online only), then on this device. A `404` counts as removed
 * (another device got there first). Rejects for every other failure, leaving the device untouched.
 */
export async function removePairing(input: string): Promise<void> {
  const barcode = canonical(input);
  const headers = await householdHeader();
  try {
    expectNoContent(
      await apiRequest<unknown>(`/api/barcodes/${barcode}`, {
        method: 'DELETE',
        headers,
      }),
    );
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
  }
  await db.barcodes.delete(barcode);
}
