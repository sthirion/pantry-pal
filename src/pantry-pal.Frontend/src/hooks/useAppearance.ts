import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { HouseholdAppearance } from '../services/appearance.types';
import {
  readStoredAppearance,
  storeAppearance,
  trackAppearanceCache,
} from '../services/appearanceCache';
import { appearanceService } from '../services/appearanceService';
import { ApiError } from '../services/apiClient';
import { QUERY_KEYS } from '../services/queryKeys';

export type AppearanceAccess = 'ok' | 'unauthorized' | 'forbidden';

export interface AppearanceState {
  /** The household appearance to use: the server's, or the last one this device saw when the server cannot be reached. Never set once access is refused. */
  readonly appearance?: HouseholdAppearance;
  readonly access: AppearanceAccess;
  /** True until the first answer from the server, so the current state is not yet known. */
  readonly loading: boolean;
  /** The last load from the server failed for a reason other than access. */
  readonly loadFailed: boolean;
  /** Fetches the authoritative appearance; rejects when it cannot be fetched. */
  readonly refresh: () => Promise<void>;
  /** Takes a write response in, unless a newer revision is already known. */
  readonly apply: (
    next: HouseholdAppearance,
    isCurrent?: () => boolean,
  ) => void;
}

export function accessOf(error: unknown): AppearanceAccess {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'unauthorized';
    if (error.status === 403) return 'forbidden';
  }
  return 'ok';
}

/** The household appearance for a signed-in user, shared by every component that shows or changes it. */
export function useAppearance(userId: string | undefined): AppearanceState {
  const queryClient = useQueryClient();
  const key = QUERY_KEYS.appearance(userId);

  const live = useQuery({
    queryKey: key,
    queryFn: async () => {
      const isCurrent = trackAppearanceCache();
      const fetched = await appearanceService.get();
      // An older response must not replace a newer revision seen meanwhile.
      const known = queryClient.getQueryData<HouseholdAppearance>(key);
      const latest =
        known && known.revision > fetched.revision ? known : fetched;
      await storeAppearance(userId!, latest, isCurrent);
      return latest;
    },
    enabled: userId !== undefined,
    retry: false,
    networkMode: 'always',
  });

  const stored = useQuery({
    queryKey: QUERY_KEYS.storedAppearance(userId),
    queryFn: async () => (await readStoredAppearance(userId!)) ?? null,
    enabled: userId !== undefined,
    networkMode: 'always',
    staleTime: Infinity,
    gcTime: 0,
  });

  const access = accessOf(live.error);
  useEffect(() => {
    // The existing session check sees the 401 and sends the user to sign in.
    if (access === 'unauthorized') {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
    }
  }, [access, queryClient]);

  const appearance =
    access === 'ok' ? (live.data ?? stored.data ?? undefined) : undefined;

  return {
    appearance,
    access,
    loading: live.isPending,
    loadFailed: live.isError && access === 'ok',
    refresh: async () => {
      await live.refetch({ throwOnError: true });
    },
    apply: (next, isCurrent) => {
      queryClient.setQueryData<HouseholdAppearance>(key, (old) =>
        old && old.revision > next.revision ? old : next,
      );
      if (userId) void storeAppearance(userId, next, isCurrent);
    },
  };
}
