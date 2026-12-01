import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { liveQuery } from 'dexie';
import { ApiError } from '../services/apiClient';
import {
  deriveManageView,
  mayBeCapped,
  prepareNames,
} from '../services/manageNames';
import type {
  ManagedName,
  ManageView,
  RefreshStatus,
} from '../services/manageNames';
import { QUERY_KEYS } from '../services/queryKeys';
import { readKnownNames, refreshSuggestions } from '../services/suggestions';
import type { KnownNames } from '../services/suggestions';
import { useOnline } from './useOnline';

interface LocalState {
  loaded: boolean;
  error: boolean;
  known: KnownNames;
}

const NO_NAMES: KnownNames = { names: [], cachedCount: 0 };

export interface ManageNamesState {
  readonly view: ManageView;
  /** Empty unless `view` is `names`, so household names are never rendered in any other state. */
  readonly names: readonly ManagedName[];
  /** Names only this device knows, so their counts and dates may be partial. */
  readonly localOnlyCount: number;
  /** True when the server response was full, so older saved names may not appear. */
  readonly mayBeCapped: boolean;
  readonly refreshing: boolean;
  readonly retry: () => void;
}

function toRefreshStatus(query: {
  isSuccess: boolean;
  isError: boolean;
  error: unknown;
}): RefreshStatus {
  if (query.isSuccess) return 'succeeded';
  if (!query.isError) return 'pending';
  if (query.error instanceof ApiError) {
    if (query.error.status === 401) return 'unauthorized';
    if (query.error.status === 403) return 'forbidden';
  }
  return 'failed';
}

/** Every name the device knows (live from the local store), plus an online refresh of the saved names. Sends no writes. */
export function useManageNames(): ManageNamesState {
  const online = useOnline();
  const queryClient = useQueryClient();
  const [local, setLocal] = useState<LocalState>({
    loaded: false,
    error: false,
    known: NO_NAMES,
  });

  useEffect(() => {
    const subscription = liveQuery(readKnownNames).subscribe({
      next: (known) => setLocal({ loaded: true, error: false, known }),
      error: () => setLocal({ loaded: true, error: true, known: NO_NAMES }),
    });
    return () => subscription.unsubscribe();
  }, []);

  const refresh = useQuery({
    queryKey: QUERY_KEYS.manageNamesRefresh,
    queryFn: async () => {
      await refreshSuggestions();
      // Read now so the refreshed names and the success arrive together; the live read can land later.
      const known = await readKnownNames();
      setLocal({ loaded: true, error: false, known });
      return true;
    },
    enabled: online,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  const refreshStatus = toRefreshStatus(refresh);
  const view = deriveManageView({
    localLoaded: local.loaded,
    localFailed: local.error,
    nameCount: local.known.names.length,
    cachedCount: local.known.cachedCount,
    online,
    refresh: refreshStatus,
    refreshing: refresh.isFetching,
  });

  useEffect(() => {
    // The existing session check sees the 401 and sends the user to sign in.
    if (refreshStatus === 'unauthorized') {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
    }
  }, [refreshStatus, queryClient]);

  const prepared = useMemo(
    () => (view.kind === 'names' ? prepareNames(local.known.names) : []),
    [view.kind, local.known.names],
  );

  return {
    view,
    names: prepared,
    localOnlyCount: local.known.names.length - local.known.cachedCount,
    mayBeCapped: mayBeCapped(local.known.cachedCount),
    refreshing: refresh.isFetching,
    retry: () => void refresh.refetch(),
  };
}
