import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_ASSET_URLS } from './services/backgroundAssets';

const source = readFileSync(
  join(import.meta.dirname, '..', 'public', 'sw.js'),
  'utf8',
);

type Listener = (event: FakeEvent) => void;

interface FakeEvent {
  request?: { method: string; url: string; mode?: string };
  waitUntil?: (promise: Promise<unknown>) => void;
  respondWith?: (response: Promise<unknown>) => void;
}

class FakeCache {
  readonly entries = new Map<string, unknown>();
  addAll = vi.fn((urls: string[]) => {
    for (const url of urls) this.entries.set(url, `cached:${url}`);
    return Promise.resolve();
  });
  match = vi.fn((request: string | { url: string }) =>
    Promise.resolve(
      this.entries.get(typeof request === 'string' ? request : request.url),
    ),
  );
  put = vi.fn((request: string | { url: string }, response: unknown) => {
    this.entries.set(
      typeof request === 'string' ? request : request.url,
      response,
    );
    return Promise.resolve();
  });
  // A real cache lists absolute URLs, also for entries stored by path.
  keys = vi.fn(() =>
    Promise.resolve(
      [...this.entries.keys()].map((key) => ({
        url: new URL(key, 'https://pantry.example').href,
      })),
    ),
  );
  delete = vi.fn((request: { url: string }) =>
    Promise.resolve(this.entries.delete(request.url)),
  );
}

interface Harness {
  listeners: Record<string, Listener>;
  caches: {
    stores: Map<string, FakeCache>;
    open: (name: string) => Promise<FakeCache>;
    keys: () => Promise<string[]>;
    delete: (name: string) => Promise<boolean>;
    match: (request: string) => Promise<unknown>;
  };
  fetch: ReturnType<typeof vi.fn>;
  self: {
    location: { origin: string };
    skipWaiting: ReturnType<typeof vi.fn>;
    clients: { claim: ReturnType<typeof vi.fn> };
    addEventListener: (type: string, listener: Listener) => void;
  };
}

function loadServiceWorker(): Harness {
  const listeners: Record<string, Listener> = {};
  const stores = new Map<string, FakeCache>();
  const caches = {
    stores,
    open: (name: string) => {
      if (!stores.has(name)) stores.set(name, new FakeCache());
      return Promise.resolve(stores.get(name)!);
    },
    keys: () => Promise.resolve([...stores.keys()]),
    delete: (name: string) => Promise.resolve(stores.delete(name)),
    match: (request: string) => {
      for (const store of stores.values()) {
        if (store.entries.has(request)) {
          return Promise.resolve(store.entries.get(request));
        }
      }
      return Promise.resolve(undefined);
    },
  };
  const fetchMock = vi.fn();
  const self = {
    location: { origin: 'https://pantry.example' },
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: { claim: vi.fn(() => Promise.resolve()) },
    addEventListener: (type: string, listener: Listener) => {
      listeners[type] = listener;
    },
  };
  new Function('self', 'caches', 'fetch', 'URL', 'Response', source)(
    self,
    caches,
    fetchMock,
    URL,
    Response,
  );
  return { listeners, caches, fetch: fetchMock, self };
}

/** Dispatches an install/activate event and resolves what the worker passed to waitUntil. */
async function lifecycle(harness: Harness, type: 'install' | 'activate') {
  let pending: Promise<unknown> = Promise.resolve();
  harness.listeners[type]!({ waitUntil: (p) => (pending = p) });
  await pending;
}

/** Dispatches a fetch event; returns undefined when the worker did not intercept it. */
async function dispatchFetch(
  harness: Harness,
  request: { method?: string; url: string; mode?: string },
) {
  let response: Promise<unknown> | undefined;
  const pending: Promise<unknown>[] = [];
  harness.listeners['fetch']!({
    request: { method: 'GET', ...request },
    respondWith: (p) => (response = p),
    waitUntil: (p) => pending.push(p),
  });
  if (response === undefined) return undefined;
  const value = await response;
  await Promise.all(pending);
  return { value };
}

let harness: Harness;
beforeEach(() => {
  harness = loadServiceWorker();
});

describe('service worker lifecycle', () => {
  it('precaches the app shell on install and activates immediately', async () => {
    await lifecycle(harness, 'install');

    const cache = harness.caches.stores.get('pantry-pal-shell-v1')!;
    expect(cache.addAll).toHaveBeenCalledWith([
      '/',
      '/manifest.webmanifest',
      '/icons/icon.svg',
      ...Object.values(BACKGROUND_ASSET_URLS),
    ]);
    expect(harness.self.skipWaiting).toHaveBeenCalledOnce();
  });

  it('deletes outdated caches on activate and claims open clients', async () => {
    await harness.caches.open('pantry-pal-shell-v0');
    await harness.caches.open('pantry-pal-shell-v1');

    await lifecycle(harness, 'activate');

    expect([...harness.caches.stores.keys()]).toEqual(['pantry-pal-shell-v1']);
    expect(harness.self.clients.claim).toHaveBeenCalledOnce();
  });
});

describe('service worker fetch handling', () => {
  it.each([
    ['an API request', { url: 'https://pantry.example/api/me' }],
    ['an SSE stream', { url: 'https://pantry.example/api/events' }],
    ['a non-GET request', { method: 'POST', url: 'https://pantry.example/x' }],
    ['a cross-origin request', { url: 'https://cdn.example/lib.js' }],
  ])('does not intercept %s', async (_label, request) => {
    const result = await dispatchFetch(harness, request);

    expect(result).toBeUndefined();
    expect(harness.fetch).not.toHaveBeenCalled();
  });

  it('serves navigations from the network when online', async () => {
    const online = new Response('fresh');
    harness.fetch.mockResolvedValue(online);

    const result = await dispatchFetch(harness, {
      url: 'https://pantry.example/lists',
      mode: 'navigate',
    });

    expect(result?.value).toBe(online);
  });

  it('falls back to the cached shell for navigations when offline', async () => {
    await lifecycle(harness, 'install');
    harness.fetch.mockRejectedValue(new TypeError('offline'));

    const result = await dispatchFetch(harness, {
      url: 'https://pantry.example/lists',
      mode: 'navigate',
    });

    expect(result?.value).toBe('cached:/');
  });

  it('refreshes the offline shell after an online navigation to a new deployment', async () => {
    await lifecycle(harness, 'install');
    harness.fetch.mockResolvedValue(
      new Response('<html>new deployment</html>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    );
    await dispatchFetch(harness, {
      url: 'https://pantry.example/lists',
      mode: 'navigate',
    });
    harness.fetch.mockRejectedValue(new TypeError('offline'));

    const offline = await dispatchFetch(harness, {
      url: 'https://pantry.example/lists',
      mode: 'navigate',
    });

    expect(await (offline?.value as Response).text()).toBe(
      '<html>new deployment</html>',
    );
  });

  it.each([
    [503, 'text/html'],
    [200, 'image/jpeg'],
  ])('does not replace the offline shell with %i %s', async (status, type) => {
    await lifecycle(harness, 'install');
    harness.fetch.mockResolvedValue(
      new Response('not the app shell', {
        status,
        headers: { 'Content-Type': type },
      }),
    );

    await dispatchFetch(harness, {
      url: 'https://pantry.example/lists',
      mode: 'navigate',
    });

    expect(await harness.caches.match('/')).toBe('cached:/');
  });

  describe('assets of earlier deployments', () => {
    const ORIGIN = 'https://pantry.example';
    // The shape Vite writes: chunks and files by source, with their style sheets and other assets.
    const manifest = {
      'index.html': {
        file: 'assets/index-new.js',
        css: ['assets/index-new.css'],
        assets: ['assets/reader-new.wasm'],
      },
      'src/services/barcode-decoder.ts': {
        file: 'assets/barcode-decoder-new.js',
      },
    };
    const current = [
      `${ORIGIN}/assets/index-new.js`,
      `${ORIGIN}/assets/index-new.css`,
      `${ORIGIN}/assets/reader-new.wasm`,
      `${ORIGIN}/assets/barcode-decoder-new.js`,
    ];
    const outdated = [
      `${ORIGIN}/assets/index-old.js`,
      `${ORIGIN}/assets/reader-old.wasm`,
    ];
    const shellFile = `${ORIGIN}/icons/icon.svg`;

    async function navigateWith(manifestResponse: () => Promise<Response>) {
      const cache = await harness.caches.open('pantry-pal-shell-v1');
      for (const url of [...current, ...outdated, shellFile]) {
        cache.entries.set(url, 'cached');
      }
      harness.fetch.mockImplementation((request: unknown) =>
        request === '/asset-manifest.json'
          ? manifestResponse()
          : Promise.resolve(
              new Response('<html></html>', {
                headers: { 'Content-Type': 'text/html' },
              }),
            ),
      );
      await dispatchFetch(harness, {
        url: `${ORIGIN}/lists`,
        mode: 'navigate',
      });
      return [...cache.entries.keys()].filter((key) => key !== '/').sort();
    }

    it('drops the ones the current build no longer has, and nothing else', async () => {
      const cached = await navigateWith(() =>
        Promise.resolve(new Response(JSON.stringify(manifest))),
      );

      expect(cached).toEqual([...current, shellFile].sort());
    });

    it.each([
      ['cannot be fetched', () => Promise.reject(new TypeError('offline'))],
      [
        'is missing',
        () => Promise.resolve(new Response('{}', { status: 404 })),
      ],
      ['is not JSON', () => Promise.resolve(new Response('<html></html>'))],
      ['names no asset', () => Promise.resolve(new Response('{}'))],
    ])('keeps them all when the manifest %s', async (_label, response) => {
      const cached = await navigateWith(response);

      expect(cached).toEqual([...current, ...outdated, shellFile].sort());
    });
  });

  it('returns a network error for navigations when offline and nothing is cached', async () => {
    harness.fetch.mockRejectedValue(new TypeError('offline'));

    const result = await dispatchFetch(harness, {
      url: 'https://pantry.example/lists',
      mode: 'navigate',
    });

    expect((result?.value as Response).type).toBe('error');
  });

  it('serves a cached static asset and refreshes it in the background', async () => {
    const cache = await harness.caches.open('pantry-pal-shell-v1');
    cache.entries.set('https://pantry.example/assets/app.js', 'old');
    const fresh = new Response('new');
    harness.fetch.mockResolvedValue(fresh);

    const result = await dispatchFetch(harness, {
      url: 'https://pantry.example/assets/app.js',
    });
    await vi.waitFor(() => expect(cache.put).toHaveBeenCalledOnce());

    expect(result?.value).toBe('old');
    const [putRequest, putResponse] = cache.put.mock.calls[0]!;
    expect(putRequest).toMatchObject({
      url: 'https://pantry.example/assets/app.js',
    });
    expect(await (putResponse as Response).text()).toBe('new');
  });

  it('fetches and caches an uncached static asset', async () => {
    const cache = await harness.caches.open('pantry-pal-shell-v1');
    const fresh = new Response('body');
    harness.fetch.mockResolvedValue(fresh);

    const result = await dispatchFetch(harness, {
      url: 'https://pantry.example/assets/new.js',
    });

    expect(result?.value).toBe(fresh);
    expect(cache.put).toHaveBeenCalledOnce();
  });

  it('does not cache a failed static asset response', async () => {
    const cache = await harness.caches.open('pantry-pal-shell-v1');
    harness.fetch.mockResolvedValue(new Response('nope', { status: 404 }));

    await dispatchFetch(harness, {
      url: 'https://pantry.example/assets/missing.js',
    });

    expect(cache.put).not.toHaveBeenCalled();
  });

  it('returns a network error for an uncached static asset when offline', async () => {
    harness.fetch.mockRejectedValue(new TypeError('offline'));

    const result = await dispatchFetch(harness, {
      url: 'https://pantry.example/assets/app.js',
    });

    expect((result?.value as Response).type).toBe('error');
  });
});
