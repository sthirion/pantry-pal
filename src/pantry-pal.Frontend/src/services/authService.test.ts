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

  it.each([404, 408, 429, 500, 502, 503, 504, 511])(
    'keeps the cached session when the server answers %i',
    async (status) => {
      await db.sessions.put({ id: 'current', me: ME });
      fetchMock.mockResolvedValue(new Response('down', { status }));

      const me = await authService.getMe();

      expect(me).toEqual(ME);
      expect((await db.sessions.get('current'))?.me).toEqual(ME);
    },
  );

  it('keeps the cached session when the network fails while the browser reports online', async () => {
    await db.sessions.put({ id: 'current', me: ME });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    expect(await authService.getMe()).toEqual(ME);
    expect((await db.sessions.get('current'))?.me).toEqual(ME);
  });

  it.each([
    ['an HTML portal page', '<html>Log in to Wi-Fi</html>'],
    ['JSON without a user id', JSON.stringify({ ...ME, user: {} })],
    ['JSON with an empty user id', JSON.stringify({ ...ME, user: { id: '' } })],
    ['JSON without a household id', JSON.stringify({ ...ME, household: {} })],
    [
      'JSON with an empty household id',
      JSON.stringify({ ...ME, household: { id: '' } }),
    ],
    [
      'JSON with an unparseable expiry',
      JSON.stringify({ ...ME, sessionExpiresAt: 'soon' }),
    ],
    ['JSON null', 'null'],
  ])(
    'falls back to the cached session and never caches %s',
    async (_label, body) => {
      const cached = {
        ...ME,
        user: { ...ME.user, name: 'Cached' },
      };
      await db.sessions.put({ id: 'current', me: cached });
      fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

      expect(await authService.getMe()).toEqual(cached);
      expect((await db.sessions.get('current'))?.me).toEqual(cached);
    },
  );

  it.each([
    ['a 503', () => new Response('down', { status: 503 })],
    [
      'a portal page',
      () => new Response('<html>Wi-Fi</html>', { status: 200 }),
    ],
  ])(
    'verifying the session never falls back to the previous user cache on %s',
    async (_label, respond) => {
      await db.sessions.put({
        id: 'current',
        me: { ...ME, user: { ...ME.user, id: 'other' } },
      });
      fetchMock.mockImplementation(() => Promise.resolve(respond()));

      await expect(authService.getVerifiedMe()).rejects.toBeDefined();
    },
  );

  it('verifying the session returns and caches the fresh payload', async () => {
    fetchMock.mockReturnValue(ok(ME));

    expect(await authService.getVerifiedMe()).toEqual(ME);
    expect((await db.sessions.get('current'))?.me).toEqual(ME);
  });

  it('verifying the session clears the cache on a 401', async () => {
    await db.sessions.put({ id: 'current', me: ME });
    fetchMock.mockResolvedValue(new Response('{}', { status: 401 }));

    await expect(authService.getVerifiedMe()).rejects.toMatchObject({
      status: 401,
    });
    expect(await db.sessions.count()).toBe(0);
  });

  it('reports the connection as unavailable when the server is down and nothing is cached', async () => {
    fetchMock.mockResolvedValue(new Response('down', { status: 503 }));

    await expect(authService.getMe()).rejects.toBeInstanceOf(TypeError);
  });

  it('reports an expired cached session when the server is down', async () => {
    await db.sessions.put({
      id: 'current',
      me: {
        ...ME,
        sessionExpiresAt: new Date(Date.now() - 1000).toISOString(),
      },
    });
    fetchMock.mockResolvedValue(new Response('down', { status: 502 }));

    await expect(authService.getMe()).rejects.toThrow(
      'Session expired. Please go online to renew your session.',
    );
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
