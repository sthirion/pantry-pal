import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const source = readFileSync(
  join(import.meta.dirname, '..', 'public', 'sw.js'),
  'utf8',
);

interface PushEvent {
  data?: { json: () => unknown } | null;
  waitUntil: (promise: Promise<unknown>) => void;
}

interface ClickEvent {
  notification: { data?: unknown; close: ReturnType<typeof vi.fn> };
  waitUntil: (promise: Promise<unknown>) => void;
}

interface FakeWindow {
  url: string;
  focus: ReturnType<typeof vi.fn>;
  navigate: ReturnType<typeof vi.fn>;
}

const ORIGIN = 'https://pantry.example';

function fakeWindow(url: string, overrides: Partial<FakeWindow> = {}) {
  return {
    url,
    focus: vi.fn(() => Promise.resolve()),
    navigate: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

interface Harness {
  listeners: Record<string, (event: never) => void>;
  showNotification: ReturnType<typeof vi.fn>;
  openWindow: ReturnType<typeof vi.fn>;
  windows: FakeWindow[];
  navigator: {
    setAppBadge?: ReturnType<typeof vi.fn>;
    clearAppBadge?: ReturnType<typeof vi.fn>;
  };
}

function loadServiceWorker(): Harness {
  const listeners: Harness['listeners'] = {};
  const windows: FakeWindow[] = [];
  const showNotification = vi.fn(() => Promise.resolve());
  const openWindow = vi.fn(() => Promise.resolve());
  const workerNavigator: Harness['navigator'] = {
    setAppBadge: vi.fn(() => Promise.resolve()),
    clearAppBadge: vi.fn(() => Promise.resolve()),
  };
  const self = {
    location: { origin: ORIGIN },
    navigator: workerNavigator,
    registration: { showNotification },
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: {
      claim: vi.fn(() => Promise.resolve()),
      matchAll: vi.fn(() => Promise.resolve(windows)),
      openWindow,
    },
    addEventListener: (type: string, listener: (event: never) => void) => {
      listeners[type] = listener;
    },
  };
  new Function('self', 'caches', 'fetch', 'URL', 'Response', source)(
    self,
    {},
    vi.fn(),
    URL,
    Response,
  );
  return {
    listeners,
    showNotification,
    openWindow,
    windows,
    navigator: workerNavigator,
  };
}

let harness: Harness;
beforeEach(() => {
  harness = loadServiceWorker();
});

async function push(payload: unknown, { raw }: { raw?: string } = {}) {
  let pending: Promise<unknown> = Promise.resolve();
  const event: PushEvent = {
    data:
      payload === null
        ? null
        : {
            json: () => (raw === undefined ? payload : JSON.parse(raw)),
          },
    waitUntil: (promise) => (pending = promise),
  };
  harness.listeners['push']!(event as never);
  await pending;
}

async function click(data: unknown) {
  let pending: Promise<unknown> = Promise.resolve();
  const event: ClickEvent = {
    notification: { data, close: vi.fn() },
    waitUntil: (promise) => (pending = promise),
  };
  harness.listeners['notificationclick']!(event as never);
  await pending;
  return event;
}

const shownOptions = () =>
  harness.showNotification.mock.calls[0]![1] as {
    body: string;
    data: { path: string };
  };

describe('push event', () => {
  it('shows the notification text from the payload', async () => {
    await push({ title: 'Alex changed Groceries', body: 'Milk added' });

    expect(harness.showNotification).toHaveBeenCalledWith(
      'Alex changed Groceries',
      expect.objectContaining({ body: 'Milk added' }),
    );
  });

  it('opens the lists screen for a notification without list references', async () => {
    await push({ title: 'T', body: 'B' });

    expect(shownOptions().data.path).toBe('/lists');
  });

  it('opens the single list a notification refers to', async () => {
    await push({ title: 'T', body: 'B', lists: [{ id: 'list-1' }] });

    expect(shownOptions().data.path).toBe('/lists/list-1');
  });

  it('opens that list once when several changes refer to the same list', async () => {
    await push({
      title: 'T',
      body: 'B',
      lists: [{ id: 'list-1' }, { id: 'list-1' }],
    });

    expect(shownOptions().data.path).toBe('/lists/list-1');
  });

  it('opens the lists screen when the notification refers to several lists', async () => {
    await push({
      title: 'T',
      body: 'B',
      lists: [{ id: 'list-1' }, { id: 'list-2' }],
    });

    expect(shownOptions().data.path).toBe('/lists');
  });

  it('opens the lists screen when the only referenced list was deleted', async () => {
    await push({
      title: 'T',
      body: 'B',
      lists: [{ id: 'list-1', deleted: true }],
    });

    expect(shownOptions().data.path).toBe('/lists');
  });

  it.each([
    ['an empty list', []],
    ['a non-array value', 'list-1'],
    ['an entry without an id', [{}]],
    ['an entry that is not an object', ['list-1']],
    ['an id with path characters', [{ id: '../admin' }]],
    ['an id that is too long', [{ id: 'a'.repeat(65) }]],
  ])('opens the lists screen for %s', async (_label, lists) => {
    await push({ title: 'T', body: 'B', lists });

    expect(shownOptions().data.path).toBe('/lists');
  });

  it.each([
    ['no data', null],
    ['an array', []],
    ['a missing body', { title: 'Only a title' }],
    ['a missing title', { body: 'Only a body' }],
    ['a non-text title', { title: 5, body: 'B' }],
  ])(
    'shows generic content-free text and opens the lists screen for %s',
    async (_label, payload) => {
      await push(payload);

      expect(harness.showNotification).toHaveBeenCalledWith('Pantry Pal', {
        body: 'Your shared lists have changed.',
        icon: '/icons/icon-192.png',
        data: { path: '/lists' },
      });
    },
  );

  it('shows generic text when the payload is not valid JSON', async () => {
    await push(undefined, { raw: '{not json' });

    expect(harness.showNotification.mock.calls[0]![0]).toBe('Pantry Pal');
    expect(shownOptions().data.path).toBe('/lists');
  });

  it('ignores list references of a malformed message', async () => {
    await push({ body: 'No title', lists: [{ id: 'list-1' }] });

    expect(shownOptions().data.path).toBe('/lists');
  });

  it('bounds the notification text to 3,000 characters', async () => {
    await push({ title: 'x'.repeat(4000), body: 'y'.repeat(4000) });

    expect(harness.showNotification.mock.calls[0]![0]).toHaveLength(3000);
    expect(shownOptions().body).toHaveLength(3000);
  });
});

describe('push event badge', () => {
  it('sets the app badge to the count in the payload', async () => {
    await push({ title: 'T', body: 'B', badge: 4 });

    expect(harness.navigator.setAppBadge).toHaveBeenCalledWith(4);
  });

  it('clears the app badge when the count is zero', async () => {
    await push({ title: 'T', body: 'B', badge: 0 });

    expect(harness.navigator.clearAppBadge).toHaveBeenCalledOnce();
    expect(harness.navigator.setAppBadge).not.toHaveBeenCalled();
  });

  it.each([
    ['absent', undefined],
    ['negative', -1],
    ['fractional', 1.5],
    ['text', '3'],
  ])('leaves the badge alone when the count is %s', async (_label, badge) => {
    await push({ title: 'T', body: 'B', badge });

    expect(harness.navigator.setAppBadge).not.toHaveBeenCalled();
    expect(harness.navigator.clearAppBadge).not.toHaveBeenCalled();
  });

  it('still shows the notification when the Badging API is missing', async () => {
    delete harness.navigator.setAppBadge;

    await push({ title: 'T', body: 'B', badge: 2 });

    expect(harness.showNotification).toHaveBeenCalledOnce();
  });

  it('still shows the notification when the platform refuses the badge', async () => {
    harness.navigator.setAppBadge!.mockRejectedValue(new Error('refused'));

    await push({ title: 'T', body: 'B', badge: 2 });

    expect(harness.showNotification).toHaveBeenCalledOnce();
  });
});

describe('notification click', () => {
  it('closes the notification', async () => {
    const event = await click({ path: '/lists' });

    expect(event.notification.close).toHaveBeenCalledOnce();
  });

  it('focuses an open app window and sends it to the notification target', async () => {
    const open = fakeWindow(`${ORIGIN}/lists/other`);
    harness.windows.push(open);

    await click({ path: '/lists/list-1' });

    expect(open.focus).toHaveBeenCalledOnce();
    expect(open.navigate).toHaveBeenCalledWith(`${ORIGIN}/lists/list-1`);
    expect(harness.openWindow).not.toHaveBeenCalled();
  });

  it('opens a new window when no app window is open', async () => {
    await click({ path: '/lists/list-1' });

    expect(harness.openWindow).toHaveBeenCalledWith(`${ORIGIN}/lists/list-1`);
  });

  it('ignores windows of other origins', async () => {
    const foreign = fakeWindow('https://elsewhere.example/lists');
    harness.windows.push(foreign);

    await click({ path: '/lists' });

    expect(foreign.focus).not.toHaveBeenCalled();
    expect(harness.openWindow).toHaveBeenCalledWith(`${ORIGIN}/lists`);
  });

  it('tries the next window, then a new one, when a window cannot be steered', async () => {
    const stuck = fakeWindow(`${ORIGIN}/lists`, {
      navigate: vi.fn(() => Promise.reject(new Error('not controlled'))),
    });
    const fine = fakeWindow(`${ORIGIN}/lists`);
    harness.windows.push(stuck, fine);

    await click({ path: '/lists' });

    expect(fine.navigate).toHaveBeenCalledWith(`${ORIGIN}/lists`);
    expect(harness.openWindow).not.toHaveBeenCalled();
  });

  it('opens a new window when every open window refuses to navigate', async () => {
    harness.windows.push(
      fakeWindow(`${ORIGIN}/lists`, {
        focus: vi.fn(() => Promise.reject(new Error('refused'))),
      }),
    );

    await click({ path: '/lists' });

    expect(harness.openWindow).toHaveBeenCalledWith(`${ORIGIN}/lists`);
  });

  it.each([
    ['missing data', undefined],
    ['data that is not an object', 'x'],
    ['an external URL', { path: 'https://evil.example/' }],
    ['a protocol-relative path', { path: '//evil.example/lists' }],
    ['a path outside the lists', { path: '/admin' }],
    ['a list id with path characters', { path: '/lists/../admin' }],
    ['a nested list path', { path: '/lists/a/b' }],
    ['a non-text path', { path: 5 }],
  ])('only ever opens the lists screen for %s', async (_label, data) => {
    await click(data);

    expect(harness.openWindow).toHaveBeenCalledWith(`${ORIGIN}/lists`);
  });
});
