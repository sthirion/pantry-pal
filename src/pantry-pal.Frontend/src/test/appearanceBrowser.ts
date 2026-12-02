import { act } from '@testing-library/react';
import { vi } from 'vitest';

export const ME = {
  user: { id: 'u1', name: 'Sam', email: 'sam@example.com' },
  household: { id: 'h1', name: 'The Smiths' },
};

export const IMAGE_ID = '3f2a9c1e-5b7d-4e8a-9c3d-1a2b3c4d5e6f';
export const OTHER_IMAGE_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

export type Mode = 'plain' | 'seasonal' | 'uploaded';

/** What the fake household appearance API answers with; tests change it between steps. */
export interface AppearanceServer {
  mode: Mode;
  imageId: string | null;
  revision: number;
  /** Status of `GET /api/appearance` and of any write when set. */
  getStatus: number;
  writeStatus: number;
  imageStatus: number;
  /** The next write is applied by the server, but its response never arrives. */
  loseNextWrite: boolean;
  requests: Array<{ method: string; path: string }>;
}

export function createAppearanceServer(): AppearanceServer {
  return {
    mode: 'plain',
    imageId: null,
    revision: 0,
    getStatus: 200,
    writeStatus: 200,
    imageStatus: 200,
    loseNextWrite: false,
    requests: [],
  };
}

const json = (status: number, body: unknown = {}) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

const view = (server: AppearanceServer) => ({
  background: { mode: server.mode, imageId: server.imageId },
  revision: server.revision,
});

/** Answers `/api/me` and the household appearance endpoints. */
export function appearanceFetch(server: AppearanceServer) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    if (path === '/api/me') return json(200, ME);
    if (!path.startsWith('/api/appearance')) return json(404);
    server.requests.push({ method, path });

    if (path === '/api/appearance' && method === 'GET') {
      return server.getStatus === 200
        ? json(200, view(server))
        : json(server.getStatus);
    }
    if (path.startsWith('/api/appearance/images/')) {
      return server.imageStatus === 200
        ? Promise.resolve(
            new Response(new Uint8Array([1, 2, 3]), {
              status: 200,
              headers: { 'Content-Type': 'image/png' },
            }),
          )
        : json(server.imageStatus);
    }

    // A write.
    if (server.writeStatus !== 200) return json(server.writeStatus);
    if (path === '/api/appearance/image') {
      server.imageId = OTHER_IMAGE_ID;
      server.mode = 'uploaded';
      server.revision += 1;
    } else {
      const { mode } = JSON.parse(String(init?.body)) as { mode: Mode };
      if (mode !== server.mode) {
        server.mode = mode;
        server.revision += 1;
      }
    }
    if (server.loseNextWrite) {
      server.loseNextWrite = false;
      throw new TypeError('Failed to fetch');
    }
    return json(200, view(server));
  };
}

/** Makes every image URL load, or fail, as chosen by `outcome`; jsdom never loads images itself. */
export function installImageLoader(
  outcome: (url: string) => 'loaded' | 'failed' = () => 'loaded',
) {
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(url: string) {
      queueMicrotask(() =>
        outcome(url) === 'loaded' ? this.onload?.() : this.onerror?.(),
      );
    }
  }
  vi.stubGlobal('Image', FakeImage);
}

/** jsdom has no blob URLs; undo with `removeObjectUrls`. */
export function installObjectUrls() {
  let count = 0;
  const created: string[] = [];
  const revoked: string[] = [];
  Object.assign(URL, {
    createObjectURL: () => {
      const url = `blob:test/${(count += 1)}`;
      created.push(url);
      return url;
    },
    revokeObjectURL: (url: string) => revoked.push(url),
  });
  return { created, revoked };
}

export function removeObjectUrls() {
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
}

/** A viewport whose width tests can change; at or above 1,024 px the layout is wide. */
export function installViewport(initialWidth: number) {
  let width = initialWidth;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return width >= Number(/min-width: (\d+)px/.exec(query)?.[1]);
    },
    addEventListener: (_type: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) =>
      listeners.delete(listener),
  }));
  return {
    resizeTo: (next: number) =>
      act(() => {
        width = next;
        listeners.forEach((listener) => listener());
      }),
  };
}

export function setOnline(online: boolean) {
  const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
  return spy;
}
