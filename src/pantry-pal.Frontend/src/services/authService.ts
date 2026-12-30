import { ApiError, apiRequest } from './apiClient';
import type { MeResponse } from './auth.types';
import { db } from './db';
import { expectResponse } from './invalidResponse';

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
  const fieldOf = (entity: unknown, field: string) =>
    typeof entity === 'object' && entity !== null
      ? (entity as Record<string, unknown>)[field]
      : undefined;
  return (
    isNonEmptyString(fieldOf(user, 'id')) &&
    typeof fieldOf(user, 'name') === 'string' &&
    typeof fieldOf(user, 'email') === 'string' &&
    isNonEmptyString(fieldOf(household, 'id')) &&
    typeof fieldOf(household, 'name') === 'string' &&
    typeof sessionExpiresAt === 'string' &&
    Number.isFinite(Date.parse(sessionExpiresAt))
  );
}

const isSignedOut = (value: unknown): value is { success: true } =>
  typeof value === 'object' &&
  value !== null &&
  (value as { success?: unknown }).success === true;

const isDefinitiveRejection = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 401 || error.status === 403);

async function fetchVerifiedMe(): Promise<MeResponse> {
  const me = expectResponse(
    await apiRequest<unknown>('/api/me'),
    isSessionPayload,
  );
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
      // `/api/me` verifies the sign-in, so this body is never read.
      ignoreBody: true,
    }),
  signOut: async (): Promise<void> => {
    expectResponse(
      await apiRequest<unknown>('/api/auth/sign-out', {
        method: 'POST',
        body: {},
      }),
      isSignedOut,
    );
  },
};
