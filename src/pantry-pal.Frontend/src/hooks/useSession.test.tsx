import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSession } from './useSession';
import { clearAllStores, db } from '../services/db';
import type { MeResponse } from '../services/auth.types';
import type { OutboxEntry } from '../services/outbox.types';

const HOUR_MS = 3_600_000;

const OUTBOX_ENTRY: Omit<OutboxEntry, 'seq'> = {
  mutation: {
    id: 'm1',
    kind: 'moveList',
    listId: 'l1',
    baseListRevision: 1,
    position: 'a',
    movedAt: '2026-01-01T00:00:00.000Z',
  },
};

const meExpiringIn = (ms: number): MeResponse => ({
  user: { id: 'u1', name: 'Sam', email: 'sam@example.com' },
  household: { id: 'h1', name: 'The Smiths' },
  sessionExpiresAt: new Date(Date.now() + ms).toISOString(),
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient();
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(async () => {
  await clearAllStores();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useSession', () => {
  it('shows the app offline while the cached session is still valid', async () => {
    await db.sessions.put({ id: 'current', me: meExpiringIn(24 * HOUR_MS) });

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => expect(result.current.status).toBe('signedIn'));
  });

  it('switches to expired within a second of the expiry and keeps the cache and outbox', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await db.sessions.put({ id: 'current', me: meExpiringIn(10_000) });
    await db.outbox.add(OUTBOX_ENTRY as OutboxEntry);
    const { result } = renderHook(() => useSession(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('signedIn'));

    const expiresAt = Date.parse(
      (await db.sessions.get('current'))!.me.sessionExpiresAt,
    );
    await act(() => vi.advanceTimersByTimeAsync(expiresAt - Date.now() - 500));
    expect(result.current.status).toBe('signedIn');
    await act(() => vi.advanceTimersByTimeAsync(1000));

    expect(result.current.status).toBe('expired');
    expect(await db.sessions.get('current')).toBeDefined();
    expect(await db.outbox.count()).toBe(1);
  });

  it('stays signed in after several hours when the session expires tomorrow', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await db.sessions.put({ id: 'current', me: meExpiringIn(24 * HOUR_MS) });
    const { result } = renderHook(() => useSession(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('signedIn'));

    await act(() => vi.advanceTimersByTimeAsync(6 * HOUR_MS));

    expect(result.current.status).toBe('signedIn');
  });

  it('shows the error state when nothing is cached and the device is offline', async () => {
    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => expect(result.current.status).toBe('error'));
  });
});
