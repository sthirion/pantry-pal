import { act, renderHook, waitFor } from '@testing-library/react';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSignIn } from './useSignIn';
import { useSignOut } from './useSignOut';
import { authService } from '../services/authService';
import * as localData from '../services/localData';

vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient();
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => onlineManager.setOnline(false));
afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

describe('useSignIn while offline', () => {
  it('runs the mutation and fails instead of staying paused', async () => {
    const signIn = vi
      .spyOn(authService, 'signIn')
      .mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useSignIn(), { wrapper });

    act(() => result.current.mutate({ email: 'a@b.c', password: 'pw' }));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(result.current.isPaused).toBe(false);
  });
});

describe('useSignOut while offline', () => {
  it('runs the mutation and fails without clearing local data', async () => {
    vi.spyOn(authService, 'signOut').mockRejectedValue(
      new TypeError('Failed to fetch'),
    );
    const clear = vi.spyOn(localData, 'clearLocalData').mockResolvedValue();
    const { result } = renderHook(() => useSignOut(), { wrapper });

    act(() => result.current.mutate());

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isPaused).toBe(false);
    expect(clear).not.toHaveBeenCalled();
  });
});
