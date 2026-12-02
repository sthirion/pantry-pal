import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { BackgroundMode } from '../services/appearance.types';
import { trackAppearanceCache } from '../services/appearanceCache';
import {
  MAX_UPLOAD_BYTES,
  appearanceService,
} from '../services/appearanceService';
import { ApiError } from '../services/apiClient';
import { QUERY_KEYS } from '../services/queryKeys';
import type { AppearanceState } from './useAppearance';
import { useOnline } from './useOnline';

/** A write that definitely did not change the household's background. */
export type WriteProblem =
  | 'offline'
  | 'invalidImage'
  | 'invalidChoice'
  | 'rejected'
  | 'denied';

type WriteRequest =
  | { readonly kind: 'mode'; readonly mode: BackgroundMode }
  | { readonly kind: 'image'; readonly file: File };

type Failure = WriteProblem | 'uncertain' | 'unauthorized';

const BAD_REQUEST = 400;
const PAYLOAD_TOO_LARGE = 413;
const SERVER_ERROR = 500;

function failureOf(error: unknown, kind: WriteRequest['kind']): Failure {
  // A lost response, a server error or a malformed answer leaves the outcome unknown.
  if (!(error instanceof ApiError) || error.status >= SERVER_ERROR) {
    return 'uncertain';
  }
  if (error.status === 401) return 'unauthorized';
  if (error.status === 403) return 'denied';
  if (error.status === BAD_REQUEST || error.status === PAYLOAD_TOO_LARGE) {
    return kind === 'image' ? 'invalidImage' : 'invalidChoice';
  }
  return 'rejected';
}

export interface AppearanceWrites {
  readonly busy: 'saving' | 'uploading' | 'reconciling' | null;
  readonly problem: WriteProblem | null;
  /** The last write may or may not have committed; the server's state is being, or has yet to be, confirmed. */
  readonly pendingConfirmation: boolean;
  readonly selectMode: (mode: BackgroundMode) => void;
  readonly upload: (file: File) => void;
  /** Fetches the authoritative state again. It never repeats the write. */
  readonly confirm: () => void;
}

/** Household background changes. They need a connection, are never queued, and are never replayed after a doubtful answer. */
export function useAppearanceWrites(
  appearanceState: AppearanceState,
): AppearanceWrites {
  const online = useOnline();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<WriteProblem | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const { apply, refresh } = appearanceState;

  const confirm = async () => {
    setReconciling(true);
    try {
      await refresh();
      setPendingConfirmation(false);
    } catch {
      // The status stays, so the member can check again.
    } finally {
      setReconciling(false);
    }
  };

  const write = useMutation({
    mutationFn: async (request: WriteRequest) => {
      const isCurrent = trackAppearanceCache();
      const next =
        request.kind === 'mode'
          ? await appearanceService.setMode(request.mode)
          : await appearanceService.uploadImage(request.file);
      return { next, isCurrent };
    },
    onMutate: () => setProblem(null),
    onSuccess: ({ next, isCurrent }) => {
      apply(next, isCurrent);
      setPendingConfirmation(false);
      void refresh().catch(() => undefined);
    },
    onError: (error, request) => {
      const failure = failureOf(error, request.kind);
      if (failure === 'uncertain') {
        setPendingConfirmation(true);
        void confirm();
      } else if (failure === 'unauthorized') {
        // The existing session check sends the user to sign in.
        void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
      } else {
        setProblem(failure);
        if (failure === 'denied') refresh().catch(() => undefined);
      }
    },
  });

  const busy = write.isPending
    ? write.variables?.kind === 'image'
      ? 'uploading'
      : 'saving'
    : reconciling
      ? 'reconciling'
      : null;

  const attempt = (request: WriteRequest) => {
    if (busy) return;
    if (!online) {
      setProblem('offline');
      return;
    }
    if (request.kind === 'image' && request.file.size > MAX_UPLOAD_BYTES) {
      setProblem('invalidImage');
      return;
    }
    write.mutate(request);
  };

  return {
    busy,
    problem,
    pendingConfirmation,
    selectMode: (mode) => attempt({ kind: 'mode', mode }),
    upload: (file) => attempt({ kind: 'image', file }),
    confirm: () => {
      if (!busy) void confirm();
    },
  };
}
