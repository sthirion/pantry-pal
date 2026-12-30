import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncResponse } from '@pantry-pal/shared';
import { documentedAck } from '../test/acks';
import { ApiError } from './apiClient';
import { reportServerReachable } from './connectivity';
import { clearAllStores, db, setMeta } from './db';
import { retryPreservedName } from './preservedNames';
import { applyScan } from './scanOutcome';
import { SyncEngine } from './sync-engine';
import { resetNotices } from './syncNotices';

vi.mock('./sync-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sync-engine')>();
  return { ...actual, syncEngine: { flush: vi.fn(async () => undefined) } };
});

const CODE = '4006381333931';
const AT = '2026-01-01T00:00:00.000Z';
const pairing = (name: string, version = 4) => ({
  barcode: CODE,
  name,
  version,
  updatedAt: AT,
  deletedAt: null,
});

function makeEngine(handler: (path: string, init?: unknown) => unknown) {
  const request = vi.fn(async (path: string, init?: unknown) => {
    const result = handler(path, init);
    if (result instanceof Error) throw result;
    return result === undefined
      ? documentedAck(path, init as { method?: string; body?: unknown })
      : result;
  });
  const sleep = vi.fn(async () => undefined);
  const onAuthRequired = vi.fn();
  const onError = vi.fn();
  const engine = new SyncEngine({
    request: request as never,
    sleep,
    onError,
    onAuthRequired,
  });
  return { engine, request, sleep, onAuthRequired, onError };
}

const snapshot = (over: Partial<SyncResponse> = {}): SyncResponse => ({
  version: 9,
  full: false,
  lists: [],
  items: [],
  barcodes: [],
  ...over,
});

beforeEach(async () => {
  reportServerReachable(true);
  await clearAllStores();
  resetNotices();
  await setMeta('householdId', 'h1');
  await db.lists.put({
    id: 'l1',
    name: 'Weekly',
    version: 1,
    updatedAt: AT,
    deletedAt: null,
  });
});

describe('replaying a queued pairing', () => {
  it('sends PUT /api/barcodes/:barcode with the name and the household header, before the item entry', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: 'l1', pair: true });
    const { engine, request } = makeEngine((path) =>
      path.startsWith('/api/barcodes/')
        ? { pairing: pairing('Milk'), version: 9 }
        : undefined,
    );

    await engine.flush();

    expect(request.mock.calls.map(([path]) => path)).toEqual([
      `/api/barcodes/${CODE}`,
      expect.stringMatching(/^\/api\/lists\/l1\/items\//),
    ]);
    expect(request.mock.calls[0]?.[1]).toEqual({
      method: 'PUT',
      body: { name: 'Milk' },
      headers: { 'X-Pantry-Household': 'h1' },
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('stores the server pairing and clears the entry on 200 (idempotent replay)', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: true });
    const { engine } = makeEngine(() => ({
      pairing: pairing('Milk', 12),
      version: 12,
    }));

    await engine.flush();

    expect(await db.outbox.count()).toBe(0);
    expect(await db.barcodes.get(CODE)).toMatchObject({
      name: 'Milk',
      version: 12,
    });
  });

  it.each([
    ['408', new ApiError(408)],
    ['429', new ApiError(429)],
    ['500', new ApiError(500)],
    ['network', new Error('offline')],
  ])('keeps the entry and retries after a %s', async (_label, failure) => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: true });
    let calls = 0;
    const { engine, sleep } = makeEngine(() =>
      ++calls === 1 ? failure : { pairing: pairing('Milk'), version: 9 },
    );

    await engine.flush();

    expect(sleep).toHaveBeenCalledTimes(1);
    expect(calls).toBe(2);
    expect(await db.pairingRejections.count()).toBe(0);
  });

  it('pauses on 401, keeps the entry and the local pairing, and records no rejection', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: true });
    const { engine, onAuthRequired } = makeEngine(() => new ApiError(401));

    await engine.flush();

    expect(onAuthRequired).toHaveBeenCalledTimes(1);
    expect(await db.outbox.count()).toBe(1);
    expect((await db.barcodes.get(CODE))?.name).toBe('Milk');
    expect(await db.pairingRejections.count()).toBe(0);
  });

  it('retries a 2xx that does not name the pairing', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: true });
    let calls = 0;
    const { engine, sleep } = makeEngine(() =>
      ++calls === 1 ? {} : { pairing: pairing('Milk'), version: 9 },
    );

    await engine.flush();

    expect(sleep).toHaveBeenCalledTimes(1);
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('a rejected pairing (4xx)', () => {
  it('removes the entry, deletes the optimistic row and records a rejection when nothing was paired before', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: true });
    const { engine, request, onError } = makeEngine(() => new ApiError(400));

    await engine.flush();

    expect(request).toHaveBeenCalledTimes(1);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.barcodes.get(CODE)).toBeUndefined();
    expect(await db.pairingRejections.get(CODE)).toMatchObject({
      barcode: CODE,
      name: 'Milk',
      status: 400,
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('restores the previous pairing from the entry', async () => {
    await db.barcodes.put(pairing('Old', 7));
    await applyScan({ barcode: CODE, name: 'New', listId: null, pair: true });
    const { engine } = makeEngine(() => new ApiError(403));

    await engine.flush();

    expect(await db.barcodes.get(CODE)).toEqual(pairing('Old', 7));
    expect(await db.pairingRejections.get(CODE)).toMatchObject({
      name: 'New',
      status: 403,
    });
  });

  it('leaves the item and the saved name applied and still sends the item', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: 'l1', pair: true });
    const { engine, request } = makeEngine((path) =>
      path.startsWith('/api/barcodes/') ? new ApiError(422) : undefined,
    );

    await engine.flush();

    expect(request).toHaveBeenCalledTimes(2);
    expect(await db.items.count()).toBe(1);
    expect(await db.outbox.count()).toBe(0);
  });

  it('restores the original pairing once both queued scans of the same code are rejected', async () => {
    await db.barcodes.put(pairing('Old', 7));
    await applyScan({ barcode: CODE, name: 'First', listId: null, pair: true });
    await applyScan({
      barcode: CODE,
      name: 'Second',
      listId: null,
      pair: true,
    });
    const { engine, request } = makeEngine(() => new ApiError(400));

    await engine.flush();

    // Each was rejected in turn, so the pairing ends where it began.
    expect(request).toHaveBeenCalledTimes(2);
    expect(await db.barcodes.get(CODE)).toEqual(pairing('Old', 7));
    expect(await db.outbox.count()).toBe(0);
    expect(await db.pairingRejections.get(CODE)).toMatchObject({
      name: 'Second',
    });
  });

  it('shows a later scan row until its own result is known', async () => {
    await applyScan({ barcode: CODE, name: 'First', listId: null, pair: true });
    await applyScan({
      barcode: CODE,
      name: 'Second',
      listId: null,
      pair: true,
    });
    const first = await db.outbox.orderBy('seq').first();
    let calls = 0;
    const stopAfterFirst = makeEngine(() => {
      calls += 1;
      return calls === 1 ? new ApiError(400) : new Error('offline');
    });
    stopAfterFirst.sleep.mockImplementation(async () => {
      throw new Error('stop');
    });

    await stopAfterFirst.engine.flush().catch(() => undefined);

    expect(await db.barcodes.get(CODE)).toMatchObject({ name: 'Second' });
    const [rest] = await db.outbox.toArray();
    expect(rest?.seq).not.toBe(first?.seq);
    expect(rest?.mutation).toMatchObject({
      kind: 'putBarcode',
      name: 'Second',
      previous: null,
    });
  });
});

describe('a scanned name saved for Manage items', () => {
  const batchReply = (init: unknown) => ({
    results: (init as { body: { names: { id: string }[] } }).body.names.map(
      ({ id }) => ({ id, status: 'added' }),
    ),
  });

  it('is kept for review with the error status on a 400, and deleted after a later 200', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: false });
    let accept = false;
    const { engine, request } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      if (path !== '/api/suggestions/preserve-batch') return undefined;
      return accept ? batchReply(init) : new ApiError(400);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });

    await engine.flush();

    expect(await db.preservedNames.toArray()).toMatchObject([
      { name: 'Milk', source: 'scanned', state: 'review', errorStatus: 400 },
    ]);

    accept = true;
    const [row] = await db.preservedNames.toArray();
    await retryPreservedName(row?.id ?? '', 'Milk');
    await engine.flush();

    expect(await db.preservedNames.count()).toBe(0);
    expect(
      request.mock.calls.filter(
        ([path]) => path === '/api/suggestions/preserve-batch',
      ),
    ).toHaveLength(2);
  });

  it('stays known after it drains, so scanning it again reports already saved and adds no row', async () => {
    const first = await applyScan({
      barcode: CODE,
      name: 'Milk',
      listId: null,
      pair: false,
    });
    const { engine } = makeEngine((path, init) =>
      path.startsWith('/api/sync') ? snapshot() : batchReply(init),
    );
    await engine.resume({ userId: 'u1', householdId: 'h1' });
    await engine.flush();
    expect(await db.preservedNames.count()).toBe(0);

    const second = await applyScan({
      barcode: CODE,
      name: 'milk',
      listId: null,
      pair: false,
    });

    expect(first.kind).toBe('saved');
    expect(second.kind).toBe('alreadySaved');
    expect(await db.preservedNames.count()).toBe(0);
  });

  it('stays saved when the pairing sent with it is rejected', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: true });
    const { engine, request } = makeEngine((path, init) => {
      if (path.startsWith('/api/sync')) return snapshot();
      if (path.startsWith('/api/barcodes/')) return new ApiError(400);
      return batchReply(init);
    });
    await engine.resume({ userId: 'u1', householdId: 'h1' });

    await engine.flush();

    expect(await db.pairingRejections.get(CODE)).toMatchObject({
      name: 'Milk',
      status: 400,
    });
    expect(await db.barcodes.get(CODE)).toBeUndefined();
    expect(request).toHaveBeenCalledWith(
      '/api/suggestions/preserve-batch',
      expect.objectContaining({
        body: { names: [expect.objectContaining({ name: 'Milk' })] },
      }),
    );
    expect(await db.preservedNames.count()).toBe(0);
  });
});

describe('pulling while a pairing is queued', () => {
  it('does not overwrite or clear the optimistic row on a replace pull', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: true });
    const { engine } = makeEngine(() =>
      snapshot({ full: true, barcodes: [pairing('Other')] }),
    );

    await engine.pull();

    expect((await db.barcodes.get(CODE))?.name).toBe('Milk');
  });

  it('does not let a pulled tombstone remove it', async () => {
    await applyScan({ barcode: CODE, name: 'Milk', listId: null, pair: true });
    const { engine } = makeEngine(() =>
      snapshot({ barcodes: [{ ...pairing('Milk'), deletedAt: AT }] }),
    );

    await engine.pull();

    expect((await db.barcodes.get(CODE))?.name).toBe('Milk');
  });

  it('still clears pairings that have nothing queued on a replace pull', async () => {
    await db.barcodes.put(pairing('Stale'));
    const { engine } = makeEngine(() => snapshot({ full: true }));

    await engine.pull();

    expect(await db.barcodes.count()).toBe(0);
  });
});
