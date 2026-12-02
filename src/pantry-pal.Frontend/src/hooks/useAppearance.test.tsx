import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdAppearance } from '../services/appearance.types';
import { clearAllStores, db } from '../services/db';
import {
  IMAGE_ID,
  appearanceFetch,
  createAppearanceServer,
  type AppearanceServer,
} from '../test/appearanceBrowser';
import { useAppearance } from './useAppearance';

let server: AppearanceServer;
let fetchMock: ReturnType<typeof vi.fn>;

const state = (
  revision: number,
  mode: HouseholdAppearance['background']['mode'] = 'plain',
): HouseholdAppearance => ({ background: { mode, imageId: null }, revision });

function renderAppearance(userId: string | null = 'u1') {
  const resolvedUserId = userId ?? undefined;
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useAppearance(resolvedUserId), { wrapper });
}

beforeEach(async () => {
  await clearAllStores();
  server = createAppearanceServer();
  fetchMock = vi.fn(appearanceFetch(server));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useAppearance', () => {
  it('is loading until the server answers, then gives the household state', async () => {
    server.mode = 'seasonal';
    server.revision = 3;

    const { result } = renderAppearance();

    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.appearance).toEqual(state(3, 'seasonal'));
    expect(result.current.access).toBe('ok');
  });

  it('does not ask the server without a signed-in user', () => {
    renderAppearance(null);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('saves what it loads so it is there offline', async () => {
    server.mode = 'seasonal';
    server.revision = 2;
    const { result } = renderAppearance();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await waitFor(async () =>
      expect(await db.appearance.get('u1')).toMatchObject({ revision: 2 }),
    );
  });

  it('falls back to the stored state, and says the load failed, when the server cannot be reached', async () => {
    await db.appearance.put({ userId: 'u1', ...state(4, 'seasonal') });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const { result } = renderAppearance();

    await waitFor(() => expect(result.current.loadFailed).toBe(true));
    expect(result.current.appearance).toEqual(state(4, 'seasonal'));
    expect(result.current.access).toBe('ok');
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
  ] as const)(
    'reports %i as %s and hides the household state, even a cached one',
    async (status, access) => {
      await db.appearance.put({ userId: 'u1', ...state(4, 'seasonal') });
      server.getStatus = status;

      const { result } = renderAppearance();

      await waitFor(() => expect(result.current.access).toBe(access));
      expect(result.current.appearance).toBeUndefined();
      expect(result.current.loadFailed).toBe(false);
    },
  );

  it('keeps the stored state in the device cache after a 403', async () => {
    await db.appearance.put({ userId: 'u1', ...state(4, 'seasonal') });
    server.getStatus = 403;

    const { result } = renderAppearance();
    await waitFor(() => expect(result.current.access).toBe('forbidden'));

    expect(await db.appearance.get('u1')).toBeDefined();
  });

  it('ignores a write response older than the revision already known', async () => {
    server.revision = 5;
    server.mode = 'seasonal';
    const { result } = renderAppearance();
    await waitFor(() => expect(result.current.appearance?.revision).toBe(5));

    act(() => result.current.apply(state(4, 'plain')));

    expect(result.current.appearance).toEqual(state(5, 'seasonal'));
    expect(await db.appearance.get('u1')).toMatchObject({ revision: 5 });
  });

  it('takes in a newer write response', async () => {
    server.revision = 5;
    const { result } = renderAppearance();
    await waitFor(() => expect(result.current.appearance?.revision).toBe(5));

    act(() => result.current.apply(state(6, 'seasonal')));

    await waitFor(() =>
      expect(result.current.appearance).toEqual(state(6, 'seasonal')),
    );
  });

  it('keeps the newer revision when a slower GET returns an older one', async () => {
    server.revision = 1;
    const answer = appearanceFetch(server);
    let release!: () => void;
    fetchMock.mockImplementation(
      (input, init) =>
        new Promise((resolve) => {
          release = () => resolve(answer(input, init));
        }),
    );
    const { result } = renderAppearance();
    await waitFor(() => expect(release).toBeDefined());

    act(() => result.current.apply(state(2, 'seasonal')));
    release();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.appearance).toEqual(state(2, 'seasonal'));
  });

  it('refresh fetches the authoritative state, and rejects when it cannot', async () => {
    const { result } = renderAppearance();
    await waitFor(() => expect(result.current.loading).toBe(false));
    server.mode = 'seasonal';
    server.revision = 7;

    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.appearance?.revision).toBe(7));
    server.getStatus = 500;

    await expect(act(() => result.current.refresh())).rejects.toBeDefined();
  });

  it('shows the retained image id the server reports', async () => {
    server.imageId = IMAGE_ID;
    const { result } = renderAppearance();

    await waitFor(() =>
      expect(result.current.appearance?.background.imageId).toBe(IMAGE_ID),
    );
  });
});
