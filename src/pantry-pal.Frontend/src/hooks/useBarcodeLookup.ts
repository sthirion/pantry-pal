import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import { normalizeBarcode } from '@pantry-pal/shared';
import { db } from '../services/db';

export type BarcodeLookup =
  | { status: 'invalid' }
  | { status: 'loading'; barcode: string }
  | { status: 'notPaired'; barcode: string }
  | { status: 'paired'; barcode: string; name: string };

interface LocalRead {
  readonly barcode: string;
  readonly name: string | null;
}

/** Looks a scanned or typed code up in the local pairing store only (updates live, never calls the network). */
export function useBarcodeLookup(input: string): BarcodeLookup {
  const barcode = normalizeBarcode(input);
  const [read, setRead] = useState<LocalRead | null>(null);

  useEffect(() => {
    if (barcode === null) return undefined;
    const subscription = liveQuery(() => db.barcodes.get(barcode)).subscribe({
      next: (row) =>
        setRead({
          barcode,
          name: row !== undefined && row.deletedAt === null ? row.name : null,
        }),
      error: () => setRead({ barcode, name: null }),
    });
    return () => subscription.unsubscribe();
  }, [barcode]);

  if (barcode === null) return { status: 'invalid' };
  if (read?.barcode !== barcode) return { status: 'loading', barcode };
  return read.name === null
    ? { status: 'notPaired', barcode }
    : { status: 'paired', barcode, name: read.name };
}
