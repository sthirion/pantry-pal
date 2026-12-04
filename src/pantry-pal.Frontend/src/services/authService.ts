import { ApiError, apiRequest } from './apiClient';
import type { MeResponse } from './auth.types';
import { db } from './db';

export interface SignInCredentials {
  readonly email: string;
  readonly password: string;
}

export class SessionExpiredError extends Error {
  constructor() {
    super('Session expired. Please go online to renew your session.');
    this.name = 'SessionExpiredError';
  }
}

export function sessionIsValid(me: MeResponse): boolean {
  return Date.parse(me.sessionExpiresAt) > Date.now();
}

async function readOfflineSession(): Promise<MeResponse> {
  const cached = await db.sessions.get('current');
  if (cached) {
    if (!sessionIsValid(cached.me)) throw new SessionExpiredError();
    return cached.me;
  }
  throw new TypeError('No verified session is available offline.');
}

const isNonEmptyString = (value: unknown): boolean =>
  typeof value === 'string' && value.length > 0;

/** A portal page or hostile body must never replace the cached session. */
export function isSessionPayload(value: unknown): value is MeResponse {
  if (typeof value !== 'object' || value === null) return false;
  const { user, household, sessionExpiresAt } = value as Record<
    string,
    unknown
  >;
  const idOf = (entity: unknown) =>
    typeof entity === 'object' && entity !== null
      ? (entity as { id?: unknown }).id
      : undefined;
  return (
    isNonEmptyString(idOf(user)) &&
    isNonEmptyString(idOf(household)) &&
    typeof sessionExpiresAt === 'string' &&
    Number.isFinite(Date.parse(sessionExpiresAt))
  );
}

const isDefinitiveRejection = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 401 || error.status === 403);

async function fetchVerifiedMe(): Promise<MeResponse> {
  const me = await apiRequest<unknown>('/api/me');
  if (!isSessionPayload(me)) throw new SyntaxError('Invalid session body');
  await db.sessions.put({ id: 'current', me });
  return me;
}

export const authService = {
  getMe: async (): Promise<MeResponse> => {
    if (!navigator.onLine) return readOfflineSession();

    try {
      return await fetchVerifiedMe();
    } catch (error) {
      if (isDefinitiveRejection(error)) {
        await db.sessions.clear();
        throw error;
      }
      // Any other outcome means the server is unavailable, not that the session is bad.
      return readOfflineSession();
    }
  },
  /** Only a freshly verified session: never falls back to the cache (a previous user's session may be cached). */
  getVerifiedMe: async (): Promise<MeResponse> => {
    try {
      return await fetchVerifiedMe();
    } catch (error) {
      if (isDefinitiveRejection(error)) await db.sessions.clear();
      throw error;
    }
  },
  signIn: (credentials: SignInCredentials) =>
    apiRequest<unknown>('/api/auth/sign-in/email', {
      method: 'POST',
      body: credentials,
    }),
  signOut: () =>
    apiRequest<unknown>('/api/auth/sign-out', { method: 'POST', body: {} }),
};
