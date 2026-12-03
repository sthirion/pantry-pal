import { useEffect, useReducer, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../services/apiClient';
import {
  authService,
  SessionExpiredError,
  sessionIsValid,
} from '../services/authService';
import { db } from '../services/db';
import { QUERY_KEYS } from '../services/queryKeys';
import type { MeResponse } from '../services/auth.types';
import { useOnline } from './useOnline';

export type SessionState =
  | { readonly status: 'loading' }
  | { readonly status: 'signedOut' }
  | { readonly status: 'expired'; readonly retry: () => void }
  | { readonly status: 'error'; readonly retry: () => void }
  | {
      readonly status: 'signedIn';
      readonly me: MeResponse;
    };

const MAX_TIMEOUT_MS = 2_147_483_647;

/** Opens a verified local session without waiting for the background server check. */
export function useSession(): SessionState {
  const stored = useQuery({
    queryKey: QUERY_KEYS.storedSession,
    queryFn: async () => (await db.sessions.get('current'))?.me ?? null,
    networkMode: 'always',
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const query = useQuery({
    queryKey: QUERY_KEYS.me,
    queryFn: authService.getMe,
    networkMode: 'always',
    retry: false,
    refetchOnReconnect: 'always',
    refetchOnWindowFocus: true,
  });
  const online = useOnline();
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current) {
      const revalidate = async () => {
        if (query.isFetching) {
          await query.refetch({ cancelRefetch: false });
        }
        await query.refetch({ cancelRefetch: false });
      };
      void revalidate();
    }
    wasOnline.current = online;
  }, [online, query.isFetching, query.refetch]);
  const me = query.data ?? stored.data;
  const connectionUnavailable = query.error instanceof TypeError;
  const expiresAt = me?.sessionExpiresAt;
  const [, refreshClock] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    const deadline = Date.parse(expiresAt ?? '');
    if (!Number.isFinite(deadline)) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      refreshClock();
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        timer = setTimeout(refresh, Math.min(remaining, MAX_TIMEOUT_MS));
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [expiresAt]);
  if (query.isError) {
    if (query.error instanceof ApiError && query.error.status === 401) {
      return { status: 'signedOut' };
    }
    if (query.error instanceof SessionExpiredError) {
      return { status: 'expired', retry: () => void query.refetch() };
    }
    if (!connectionUnavailable || !me) {
      return { status: 'error', retry: () => void query.refetch() };
    }
  }
  if (me && !sessionIsValid(me)) {
    return { status: 'expired', retry: () => void query.refetch() };
  }
  if (me) return { status: 'signedIn', me };
  if (stored.isError) {
    return { status: 'error', retry: () => void stored.refetch() };
  }
  return { status: 'loading' };
}
