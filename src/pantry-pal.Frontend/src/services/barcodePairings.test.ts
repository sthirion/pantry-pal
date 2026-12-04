import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BarcodePairing } from '@pantry-pal/shared';
import { clearAllStores, db, setMeta } from './db';
import { removePairing, savePairing } from './barcodePairings';

const pairing = (name: string, version = 5): BarcodePairing => ({
  barcode: '0036000291452',
  name,
  version,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
});

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

let fetchMock: ReturnType<typeof vi.fn>;

const answer = (result: Response | Error) => {
  fetchMock = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  vi.stubGlobal('fetch', fetchMock);
};

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('savePairing', () => {
  it.each([200, 201])(
    'PUTs the canonical barcode with the household header and stores the pairing on %i',
    async (status) => {
      answer(reply(status, { pairing: pairing('Passata'), version: 9 }));

      await savePairing('036000291452', 'Passata');

      const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(path).toBe('/api/barcodes/0036000291452');
      expect(init.method).toBe('PUT');
      expect(init.body).toBe(JSON.stringify({ name: 'Passata' }));
      expect(new Headers(init.headers).get('X-Pantry-Household')).toBe('h1');
      expect(await db.barcodes.get('0036000291452')).toEqual(
        pairing('Passata'),
      );
      expect(await db.outbox.count()).toBe(0);
    },
  );

  it('rejects offline and leaves the store and outbox unchanged', async () => {
    await db.barcodes.put(pairing('Old'));
    answer(new TypeError('Failed to fetch'));

    await expect(savePairing('0036000291452', 'New')).rejects.toThrow(
      TypeError,
    );

    expect((await db.barcodes.get('0036000291452'))?.name).toBe('Old');
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejects on a server error without writing locally', async () => {
    answer(reply(400, { error: { code: 'validation_failed' } }));

    await expect(savePairing('0036000291452', 'New')).rejects.toMatchObject({
      status: 400,
    });

    expect(await db.barcodes.count()).toBe(0);
  });

  it('rejects an invalid barcode without calling the network', async () => {
    answer(reply(200));

    await expect(savePairing('4006381333932', 'X')).rejects.toThrow(
      'Not a valid barcode.',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects without a known household and does not call the network', async () => {
    await clearAllStores();
    answer(reply(200));

    await expect(savePairing('0036000291452', 'X')).rejects.toThrow(
      'No household is known.',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('removePairing', () => {
  beforeEach(() => db.barcodes.put(pairing('Passata')));

  it.each([204, 404])(
    'DELETEs with the household header and removes the local pairing on %i',
    async (status) => {
      answer(reply(status));

      await removePairing('036000291452');

      const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(path).toBe('/api/barcodes/0036000291452');
      expect(init.method).toBe('DELETE');
      expect(new Headers(init.headers).get('X-Pantry-Household')).toBe('h1');
      expect(await db.barcodes.count()).toBe(0);
      expect(await db.outbox.count()).toBe(0);
    },
  );

  it('rejects offline and keeps the local pairing', async () => {
    answer(new TypeError('Failed to fetch'));

    await expect(removePairing('0036000291452')).rejects.toThrow(TypeError);

    expect(await db.barcodes.count()).toBe(1);
    expect(await db.outbox.count()).toBe(0);
  });

  it('rejects on another error status and keeps the local pairing', async () => {
    answer(reply(500));

    await expect(removePairing('0036000291452')).rejects.toMatchObject({
      status: 500,
    });

    expect(await db.barcodes.count()).toBe(1);
  });

  it('rejects an invalid barcode without calling the network', async () => {
    answer(reply(204));

    await expect(removePairing('abc')).rejects.toThrow('Not a valid barcode.');

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
