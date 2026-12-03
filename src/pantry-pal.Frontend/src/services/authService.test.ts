import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './apiClient';
import { authService } from './authService';
import { clearAllStores, clearUserStores, db } from './db';

const fetchMock = vi.fn();
const ME = {
  user: { id: 'u1', name: 'Sam', email: 'sam@example.com' },
  household: { id: 'h1', name: 'The Smiths' },
  sessionExpiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
};

beforeEach(async () => {
  await clearAllStores();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ok = (body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

describe('authService', () => {
  it('requests the current session from /api/me', async () => {
    fetchMock.mockReturnValue(ok(ME));

    const me = await authService.getMe();

    expect(me).toEqual(ME);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/me',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('reuses a verified session offline without requesting the server', async () => {
    fetchMock.mockReturnValue(ok(ME));
    await authService.getMe();
    fetchMock.mockClear();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    const me = await authService.getMe();

    expect(me).toEqual(ME);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not invent a session on a device that has never signed in', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    await expect(authService.getMe()).rejects.toThrow(
      'No verified session is available offline.',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows the saved offline session until just before its server-issued expiry', async () => {
    await db.sessions.put({ id: 'current', me: ME });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(ME.sessionExpiresAt) - 1);

    const me = await authService.getMe();

    expect(me).toEqual(ME);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([0, 1])(
    'does not extend the saved session offline at expiry plus %i ms',
    async (offset) => {
      await db.sessions.put({ id: 'current', me: ME });
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      vi.spyOn(Date, 'now').mockReturnValue(
        Date.parse(ME.sessionExpiresAt) + offset,
      );

      await expect(authService.getMe()).rejects.toThrow(
        'Session expired. Please go online to renew your session.',
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect((await db.sessions.get('current'))?.me.sessionExpiresAt).toBe(
        ME.sessionExpiresAt,
      );
    },
  );

  it('does not trust an offline session with an invalid expiry', async () => {
    await db.sessions.put({
      id: 'current',
      me: { ...ME, sessionExpiresAt: 'invalid' },
    });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    await expect(authService.getMe()).rejects.toThrow(
      'Session expired. Please go online to renew your session.',
    );
  });

  it('keeps the verified session if the connection drops during the check', async () => {
    await db.sessions.put({ id: 'current', me: ME });
    fetchMock.mockImplementation(() => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      return Promise.reject(new TypeError('Failed to fetch'));
    });

    const me = await authService.getMe();

    expect(me).toEqual(ME);
  });

  it.each([401, 403])(
    'invalidates the offline session when the server rejects it with %i',
    async (status) => {
      fetchMock.mockReturnValue(ok(ME));
      await authService.getMe();
      fetchMock.mockResolvedValue(new Response('{}', { status }));

      await expect(authService.getMe()).rejects.toMatchObject({ status });

      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      await expect(authService.getMe()).rejects.toThrow(
        'No verified session is available offline.',
      );
    },
  );

  it('does not hide an online server error behind a cached session', async () => {
    await db.sessions.put({ id: 'current', me: ME });
    fetchMock.mockResolvedValue(new Response('{}', { status: 500 }));

    await expect(authService.getMe()).rejects.toMatchObject({ status: 500 });
  });

  it.each([clearUserStores, clearAllStores])(
    'removes the offline session when local user data is cleared (%#)',
    async (clear) => {
      await db.sessions.put({ id: 'current', me: ME });

      await clear();

      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      await expect(authService.getMe()).rejects.toThrow(
        'No verified session is available offline.',
      );
    },
  );

  it('posts the credentials to the email sign-in endpoint', async () => {
    fetchMock.mockReturnValue(ok({}));

    await authService.signIn({ email: 'sam@example.com', password: 'secret' });

    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe('/api/auth/sign-in/email');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      email: 'sam@example.com',
      password: 'secret',
    });
  });

  it('posts an empty JSON object to sign out', async () => {
    fetchMock.mockReturnValue(ok({ success: true }));

    await authService.signOut();

    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe('/api/auth/sign-out');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{}');
  });

  it('surfaces a rejected sign-in as an ApiError with its status', async () => {
    fetchMock.mockReturnValue(
      Promise.resolve(new Response('{}', { status: 401 })),
    );

    await expect(
      authService.signIn({ email: 'a@b.c', password: 'x' }),
    ).rejects.toEqual(expect.any(ApiError));
  });
});
