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

export const authService = {
  getMe: async (): Promise<MeResponse> => {
    if (!navigator.onLine) return readOfflineSession();

    let me: MeResponse;
    try {
      me = await apiRequest<MeResponse>('/api/me');
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        await db.sessions.clear();
      }
      if (error instanceof TypeError && !navigator.onLine) {
        return readOfflineSession();
      }
      throw error;
    }
    await db.sessions.put({ id: 'current', me });
    return me;
  },
  signIn: (credentials: SignInCredentials) =>
    apiRequest<unknown>('/api/auth/sign-in/email', {
      method: 'POST',
      body: credentials,
    }),
  signOut: () =>
    apiRequest<unknown>('/api/auth/sign-out', { method: 'POST', body: {} }),
};
