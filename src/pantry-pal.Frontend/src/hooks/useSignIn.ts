import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { ApiError } from '../services/apiClient';
import { authService } from '../services/authService';
import type { SignInCredentials } from '../services/authService';
import { QUERY_KEYS } from '../services/queryKeys';

export type SignInFailure =
  | 'invalidCredentials'
  | 'tooManyAttempts'
  | 'offline'
  | 'generic';

export function signInFailureFor(error: unknown): SignInFailure {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'invalidCredentials';
    if (error.status === 429) return 'tooManyAttempts';
  }
  if (error instanceof TypeError || !navigator.onLine) return 'offline';
  return 'generic';
}

export function useSignIn() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    // Run while offline so the failure is reported instead of the mutation pausing forever.
    networkMode: 'always',
    mutationFn: async (credentials: SignInCredentials) => {
      await authService.signIn(credentials);
      // Load the session before navigating so the guarded lists screen renders without a redirect.
      await queryClient.fetchQuery({
        queryKey: QUERY_KEYS.me,
        queryFn: authService.getVerifiedMe,
        staleTime: 0,
      });
    },
    onSuccess: () => navigate('/lists', { replace: true }),
  });
}
