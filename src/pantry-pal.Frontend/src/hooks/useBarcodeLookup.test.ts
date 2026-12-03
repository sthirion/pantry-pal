import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BarcodePairing } from '@pantry-pal/shared';
import { clearAllStores, db } from '../services/db';
import { useBarcodeLookup } from './useBarcodeLookup';

const pairing = (
  barcode: string,
  name: string,
  deletedAt: string | null = null,
): BarcodePairing => ({
  barcode,
  name,
  version: 2,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt,
});

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await clearAllStores();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useBarcodeLookup', () => {
  it('returns invalid at once for a bad code, without reading storage', () => {
    const get = vi.spyOn(db.barcodes, 'get');

    const { result } = renderHook(() => useBarcodeLookup('4006381333932'));

    expect(result.current).toEqual({ status: 'invalid' });
    expect(get).not.toHaveBeenCalled();
    get.mockRestore();
  });

  it('is loading before the first local read finishes', () => {
    const { result } = renderHook(() => useBarcodeLookup('96385074'));

    expect(result.current).toEqual({ status: 'loading', barcode: '96385074' });
  });

  it('returns notPaired with the canonical barcode when nothing is stored', async () => {
    const { result } = renderHook(() => useBarcodeLookup('036000291452'));

    await waitFor(() =>
      expect(result.current).toEqual({
        status: 'notPaired',
        barcode: '0036000291452',
      }),
    );
  });

  it('returns the stored name for any accepted input form, with no network request', async () => {
    await db.barcodes.put(pairing('0036000291452', 'Tomato sauce'));

    const { result } = renderHook(() => useBarcodeLookup('036000291452'));

    await waitFor(() =>
      expect(result.current).toEqual({
        status: 'paired',
        barcode: '0036000291452',
        name: 'Tomato sauce',
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a tombstone row as notPaired', async () => {
    await db.barcodes.put(
      pairing('96385074', 'Passata', '2026-01-02T00:00:00.000Z'),
    );

    const { result } = renderHook(() => useBarcodeLookup('96385074'));

    await waitFor(() =>
      expect(result.current).toEqual({
        status: 'notPaired',
        barcode: '96385074',
      }),
    );
  });

  it('updates when the local store is renamed and when it is removed', async () => {
    await db.barcodes.put(pairing('96385074', 'Passata'));
    const { result } = renderHook(() => useBarcodeLookup('96385074'));
    await waitFor(() => expect(result.current.status).toBe('paired'));

    await act(() => db.barcodes.put(pairing('96385074', 'Tomatoes')));
    await waitFor(() =>
      expect(result.current).toMatchObject({ name: 'Tomatoes' }),
    );

    await act(() => db.barcodes.delete('96385074'));
    await waitFor(() => expect(result.current.status).toBe('notPaired'));
  });

  it('switches to loading then the new answer when the input changes', async () => {
    await db.barcodes.put(pairing('96385074', 'Passata'));
    const { result, rerender } = renderHook(
      ({ code }) => useBarcodeLookup(code),
      { initialProps: { code: '96385074' } },
    );
    await waitFor(() => expect(result.current.status).toBe('paired'));

    rerender({ code: '01234565' });

    expect(result.current).toEqual({ status: 'loading', barcode: '01234565' });
    await waitFor(() => expect(result.current.status).toBe('notPaired'));
  });
});
