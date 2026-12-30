import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiBytesRequest, apiRequest } from './apiClient';
import { isOnline, reportServerReachable } from './connectivity';
import { InvalidResponseError } from './invalidResponse';

function stubFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => reportServerReachable(true));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('apiRequest', () => {
  it('parses a JSON body and sends same-origin credentials', async () => {
    const fetchMock = stubFetch(new Response('{"a":1}', { status: 200 }));
    await expect(apiRequest<{ a: number }>('/api/x')).resolves.toEqual({
      a: 1,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/x',
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    );
  });

  it('serialises the body with a JSON content type', async () => {
    const fetchMock = stubFetch(new Response('{}', { status: 200 }));
    await apiRequest('/api/x', { method: 'POST', body: { k: 'v' } });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.body).toBe('{"k":"v"}');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
  });

  it('resolves undefined for a 204', async () => {
    stubFetch(new Response(null, { status: 204 }));
    await expect(apiRequest('/api/x')).resolves.toBeUndefined();
  });

  it.each([
    ['an empty 200', '', 200],
    ['an empty 201', '', 201],
    ['an HTML page', '<html>SECRET-MARKER</html>', 200],
  ])(
    'rejects %s as an invalid response without quoting it',
    async (_kind, body, status) => {
      stubFetch(new Response(body, { status }));

      const error = await apiRequest('/api/x').catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(InvalidResponseError);
      expect(String((error as Error).stack)).not.toContain('SECRET-MARKER');
      expect((error as Error).cause).toBeUndefined();
      expect(isOnline()).toBe(true);
    },
  );

  it('never reads a body the caller ignores', async () => {
    stubFetch(new Response('<html>portal</html>', { status: 200 }));
    await expect(
      apiRequest('/api/x', { ignoreBody: true }),
    ).resolves.toBeUndefined();
  });

  it('sends a FormData body as is, leaving the multipart content type to the browser', async () => {
    const fetchMock = stubFetch(new Response('{}', { status: 200 }));
    const form = new FormData();
    form.append('file', 'x');

    await apiRequest('/api/x', { method: 'PUT', body: form });

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.body).toBe(form);
    expect(init.headers).not.toHaveProperty('Content-Type');
  });

  it('throws an ApiError carrying the status for non-2xx responses', async () => {
    stubFetch(new Response('{}', { status: 429 }));
    await expect(apiRequest('/api/x')).rejects.toEqual(expect.any(ApiError));
    await expect(apiRequest('/api/x')).rejects.toMatchObject({ status: 429 });
  });

  it('carries the parsed JSON body of a failed response', async () => {
    stubFetch(
      new Response('{"error":{"code":"BASE_VERSION_EXPIRED"}}', {
        status: 409,
      }),
    );
    await expect(apiRequest('/api/x')).rejects.toMatchObject({
      status: 409,
      body: { error: { code: 'BASE_VERSION_EXPIRED' } },
    });
  });

  it('leaves the body undefined when a failed response is not JSON', async () => {
    stubFetch(new Response('<html>', { status: 502 }));
    await expect(apiRequest('/api/x')).rejects.toMatchObject({
      status: 502,
      body: undefined,
    });
  });
});

describe('apiBytesRequest', () => {
  it('returns the bytes and content type, sending same-origin credentials', async () => {
    const fetchMock = stubFetch(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }),
    );

    const result = await apiBytesRequest('/api/image');

    expect([...new Uint8Array(result.data)]).toEqual([1, 2, 3]);
    expect(result.contentType).toBe('image/png');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/image',
      expect.objectContaining({ credentials: 'same-origin' }),
    );
  });

  describe.each([
    { kind: 'JSON', request: apiRequest },
    { kind: 'binary', request: apiBytesRequest },
  ])('$kind connectivity', ({ request }) => {
    it('reports a transport failure as offline even when the browser reports online', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockRejectedValue(new TypeError('offline')),
      );

      await expect(request('/api/x')).rejects.toThrow('offline');

      expect(isOnline()).toBe(false);
    });

    it('reports recovery on an HTTP response without hiding the HTTP error', async () => {
      reportServerReachable(false);
      stubFetch(new Response('{}', { status: 503 }));

      await expect(request('/api/x')).rejects.toMatchObject({ status: 503 });

      expect(isOnline()).toBe(true);
    });

    it('does not treat a cancelled request as loss of connectivity', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockRejectedValue(new DOMException('cancelled', 'AbortError')),
      );

      await expect(request('/api/x')).rejects.toMatchObject({
        name: 'AbortError',
      });

      expect(isOnline()).toBe(true);
    });
  });

  it('throws an ApiError carrying the status for non-2xx responses', async () => {
    stubFetch(new Response('{}', { status: 404 }));
    await expect(apiBytesRequest('/api/image')).rejects.toMatchObject({
      status: 404,
    });
  });
});
