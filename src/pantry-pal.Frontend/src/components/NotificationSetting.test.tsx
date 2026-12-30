import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installPushBrowser,
  removePushBrowser,
  type PushOptions,
} from '../test/pushBrowser';
import { NotificationSetting } from './NotificationSetting';

const QUEUE_KEY = 'pantry-pal.pendingPushRemovals';
const PUBLIC_KEY = 'AQID_w';

interface Server {
  keyStatus: number;
  saveStatus: number;
  removeStatus: number;
  settingsKeyId: string;
  keyBody?: unknown;
  settingsBody?: unknown;
  saveBody?: unknown;
  removeBody?: unknown;
}

let server: Server;
let fetchMock: ReturnType<typeof vi.fn>;

function json(status: number, body: unknown = {}) {
  return Promise.resolve(
    new Response(status === 204 ? null : JSON.stringify(body), { status }),
  );
}

function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const path = String(input);
  const method = init?.method ?? 'GET';
  if (path === '/api/notifications/vapid-public-key') {
    return json(
      server.keyStatus,
      server.keyBody ?? {
        publicKey: PUBLIC_KEY,
        applicationServerKeyId: 'key-1',
      },
    );
  }
  if (path.startsWith('/api/notifications/settings?endpoint=')) {
    return json(
      200,
      server.settingsBody ?? {
        enabled: true,
        subscriptionId: 's1',
        applicationServerKeyId: server.settingsKeyId,
        pendingRemoteRemoval: false,
      },
    );
  }
  if (path === '/api/notifications/subscriptions' && method === 'POST') {
    return json(
      server.saveStatus,
      server.saveBody ?? { subscriptionId: 's1', enabled: true },
    );
  }
  if (path === '/api/notifications/subscriptions' && method === 'DELETE') {
    return json(server.removeStatus, server.removeBody);
  }
  return json(404);
}

function requestsTo(method: string) {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === method,
  );
}

function renderSetting() {
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <NotificationSetting />
    </QueryClientProvider>,
  );
  return { user, ...view };
}

const notificationSwitch = () =>
  screen.getByRole('switch', { name: 'Notify me about list changes' });

async function settled() {
  await waitFor(() =>
    expect(screen.getByRole('status')).not.toHaveTextContent(/^$|Working/),
  );
}

function setUp(options?: PushOptions) {
  return installPushBrowser(options);
}

beforeEach(() => {
  localStorage.clear();
  server = {
    keyStatus: 200,
    saveStatus: 201,
    removeStatus: 204,
    settingsKeyId: 'key-1',
  };
  fetchMock = vi.fn(fakeFetch);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  removePushBrowser();
  vi.restoreAllMocks();
});

describe('device state', () => {
  it('disables the switch and explains it when the browser cannot show notifications', async () => {
    renderSetting();

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'This browser cannot show notifications.',
      ),
    );
    expect(notificationSwitch()).toBeDisabled();
  });

  it('treats a browser without a registered service worker as unable to show notifications', async () => {
    setUp({ registered: false });
    renderSetting();

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'This browser cannot show notifications.',
      ),
    );
  });

  it('disables the switch and points to browser settings when notifications are blocked', async () => {
    setUp({ permission: 'denied' });
    renderSetting();

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'blocked in your browser settings',
      ),
    );
    expect(notificationSwitch()).toBeDisabled();
  });

  it('shows the switch on when permission is granted and the device is subscribed', async () => {
    setUp({ permission: 'granted', subscribed: 'https://push.example/a' });
    renderSetting();

    await waitFor(() => expect(notificationSwitch()).toBeChecked());
    expect(screen.getByRole('status')).toHaveTextContent(
      'Notifications are on for this device.',
    );
  });

  it('shows the switch off when permission is granted but there is no subscription', async () => {
    setUp({ permission: 'granted' });
    renderSetting();

    await settled();
    expect(notificationSwitch()).not.toBeChecked();
    expect(notificationSwitch()).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Notifications are off for this device.',
    );
  });

  it('shows the switch off when a subscription exists but permission was withdrawn', async () => {
    setUp({ permission: 'default', subscribed: 'https://push.example/a' });
    renderSetting();

    await settled();
    expect(notificationSwitch()).not.toBeChecked();
  });

  it('shows removal as pending while a removal is queued from an earlier session', async () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(['https://push.example/a']));
    setUp({ permission: 'granted' });
    renderSetting();

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'The server will be told when you are back online.',
      ),
    );
    expect(notificationSwitch()).not.toBeChecked();
  });
});

describe('turning notifications on', () => {
  it('asks for permission, fetches the public key, subscribes and saves the subscription', async () => {
    const { pushManager, notification } = setUp();
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    await waitFor(() => expect(notificationSwitch()).toBeChecked());
    expect(notification.requestPermission).toHaveBeenCalledOnce();
    expect(pushManager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: new Uint8Array([1, 2, 3, 255]),
    });
    const [, init] = requestsTo('POST')[0]!;
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      subscription: {
        endpoint: 'https://push.example/new',
        keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
      },
      applicationServerKeyId: 'key-1',
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Notifications are on for this device.',
    );
  });

  it('replaces an existing subscription created with an old VAPID key', async () => {
    server.settingsKeyId = 'key-old';
    const { pushManager } = setUp({
      permission: 'granted',
      subscribed: 'https://push.example/old',
    });
    const { user } = renderSetting();

    await settled();
    await user.click(notificationSwitch());

    await waitFor(() => expect(notificationSwitch()).toBeChecked());
    expect(pushManager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: new Uint8Array([1, 2, 3, 255]),
    });
  });

  it('can be turned on from the keyboard', async () => {
    setUp();
    const { user } = renderSetting();
    await settled();

    await user.tab();
    expect(notificationSwitch()).toHaveFocus();
    await user.keyboard(' ');

    await waitFor(() => expect(notificationSwitch()).toBeChecked());
  });

  it('reuses a subscription the browser already holds instead of creating another', async () => {
    const { pushManager } = setUp({ subscribed: 'https://push.example/old' });
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    await waitFor(() => expect(notificationSwitch()).toBeChecked());
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    const [, init] = requestsTo('POST')[0]!;
    expect(
      JSON.parse((init as RequestInit).body as string).subscription.endpoint,
    ).toBe('https://push.example/old');
  });

  it('stays off and says so when the permission prompt is dismissed', async () => {
    const { pushManager } = setUp({ promptResult: 'default' });
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Permission was not granted, so notifications stay off.',
    );
    expect(notificationSwitch()).not.toBeChecked();
    expect(notificationSwitch()).toBeEnabled();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays off and blocks the switch when the permission prompt is denied', async () => {
    setUp({ promptResult: 'denied' });
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    await waitFor(() => expect(notificationSwitch()).toBeDisabled());
    expect(notificationSwitch()).not.toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent(
      'blocked in your browser settings',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('removes the new browser subscription when the server rejects it and allows a retry', async () => {
    const { state, pushManager, notification } = setUp();
    server.saveStatus = 500;
    const { user } = renderSetting();
    await settled();
    await user.click(notificationSwitch());
    const created = await vi.waitFor(() => {
      expect(pushManager.subscribe).toHaveBeenCalledOnce();
      return pushManager.subscribe.mock.results[0]!.value as Promise<{
        unsubscribe: ReturnType<typeof vi.fn>;
      }>;
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not turn on notifications.',
    );
    expect((await created).unsubscribe).toHaveBeenCalledOnce();
    expect(state.subscription).toBeNull();
    expect(notificationSwitch()).not.toBeChecked();

    server.saveStatus = 201;
    await user.click(notificationSwitch());

    await waitFor(() => expect(notificationSwitch()).toBeChecked());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(notification.permission).toBe('granted');
  });

  it('keeps a subscription it did not create when the server rejects it', async () => {
    const { state } = setUp({ subscribed: 'https://push.example/old' });
    server.saveStatus = 500;
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(state.subscription?.unsubscribe).not.toHaveBeenCalled();
  });

  it('reports a failure to fetch the public key and does not subscribe', async () => {
    const { pushManager } = setUp();
    server.keyStatus = 503;
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not turn on notifications.',
    );
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(notificationSwitch()).not.toBeChecked();
  });

  it('locks the switch and announces progress while the request runs', async () => {
    setUp();
    let release: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(
      (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).endsWith('vapid-public-key')
          ? new Promise<Response>((resolve) => (release = resolve))
          : fakeFetch(input, init),
    );
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    await waitFor(() => expect(notificationSwitch()).toBeDisabled());
    expect(screen.getByRole('status')).toHaveTextContent('Working…');
    release(
      new Response(
        JSON.stringify({ publicKey: PUBLIC_KEY, applicationServerKeyId: 'k' }),
      ),
    );
    await waitFor(() => expect(notificationSwitch()).toBeChecked());
  });
});

describe('turning notifications off', () => {
  const ENDPOINT = 'https://push.example/a';

  async function renderOn() {
    const browser = setUp({ permission: 'granted', subscribed: ENDPOINT });
    const view = renderSetting();
    await waitFor(() => expect(notificationSwitch()).toBeChecked());
    return { ...browser, ...view };
  }

  it('unsubscribes the browser and asks the server to remove the subscription', async () => {
    const { user, state } = await renderOn();
    const subscription = state.subscription!;

    await user.click(notificationSwitch());

    await waitFor(() => expect(notificationSwitch()).not.toBeChecked());
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    const [path, init] = requestsTo('DELETE')[0]!;
    expect(path).toBe('/api/notifications/subscriptions');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      endpoint: ENDPOINT,
    });
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Notifications are off for this device.',
    );
  });

  it('switches off at once and queues the removal while offline', async () => {
    const { user } = await renderOn();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    await user.click(notificationSwitch());

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'The server will be told when you are back online.',
      ),
    );
    expect(notificationSwitch()).not.toBeChecked();
    expect(requestsTo('DELETE')).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(QUEUE_KEY)!)).toEqual([ENDPOINT]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('queues the removal when the server cannot be reached', async () => {
    const { user } = await renderOn();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    await user.click(notificationSwitch());

    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(QUEUE_KEY)!)).toEqual([ENDPOINT]),
    );
    expect(notificationSwitch()).not.toBeChecked();
  });

  it('queues the removal when the server answers with a temporary failure', async () => {
    const { user } = await renderOn();
    server.removeStatus = 503;

    await user.click(notificationSwitch());

    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(QUEUE_KEY)!)).toEqual([ENDPOINT]),
    );
  });

  it('reports a refused removal without queueing it, keeping the device off', async () => {
    const { user } = await renderOn();
    server.removeStatus = 403;

    await user.click(notificationSwitch());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'the server could not be updated',
    );
    expect(notificationSwitch()).not.toBeChecked();
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
  });

  it('keeps the switch on and reports the failure when the browser cannot unsubscribe', async () => {
    const { user, state } = await renderOn();
    state.subscription!.unsubscribe.mockRejectedValue(new Error('nope'));

    await user.click(notificationSwitch());

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(notificationSwitch()).toBeChecked();
    expect(requestsTo('DELETE')).toHaveLength(0);
  });
});

describe('accessibility', () => {
  it('has no accessibility violations while on', async () => {
    setUp({ permission: 'granted', subscribed: 'https://push.example/a' });
    const { container } = renderSetting();
    await waitFor(() => expect(notificationSwitch()).toBeChecked());

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
  });

  it('names the switch and links it to its description and status', async () => {
    setUp({ permission: 'granted' });
    renderSetting();
    await settled();

    expect(notificationSwitch()).toHaveAccessibleDescription(
      /another member of your household.*Notifications are off for this device\./,
    );
  });

  it('announces problems as an alert', async () => {
    setUp({ promptResult: 'default' });
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    expect(await screen.findByRole('alert')).toBeVisible();
  });
});

describe('unreadable answers', () => {
  const ENDPOINT = 'https://push.example/a';

  it('removes the subscription it created when saving answers without an id', async () => {
    const { state } = setUp();
    server.saveBody = { enabled: true };
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not turn on notifications.',
    );
    expect(state.subscription).toBeNull();
    expect(notificationSwitch()).not.toBeChecked();
  });

  it('keeps a subscription it did not create when saving answers without an id', async () => {
    const { state } = setUp({ subscribed: ENDPOINT });
    server.saveBody = { enabled: true };
    const { user } = renderSetting();
    await settled();

    await user.click(notificationSwitch());

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(state.subscription?.unsubscribe).not.toHaveBeenCalled();
  });

  // Each body would replace the subscription if it were used: it names another key.
  const badAnswers: [string, Partial<Server>][] = [
    ['key', { keyBody: { applicationServerKeyId: 'other' } }],
    [
      'settings',
      {
        settingsBody: {
          enabled: true,
          subscriptionId: 's1',
          applicationServerKeyId: 'key-old',
          pendingRemoteRemoval: 'no',
        },
      },
    ],
  ];

  it.each(badAnswers)(
    'keeps the browser state on screen load for an unreadable %s',
    async (_case, bodies) => {
      Object.assign(server, bodies);
      setUp({ permission: 'granted', subscribed: ENDPOINT });

      renderSetting();

      await waitFor(() => expect(notificationSwitch()).toBeChecked());
    },
  );

  it.each(badAnswers)(
    'reports a failed enable and keeps the existing subscription for an unreadable %s',
    async (_case, bodies) => {
      Object.assign(server, bodies);
      const { state } = setUp({ subscribed: ENDPOINT });
      const { user } = renderSetting();
      await settled();
      const existing = state.subscription!;

      await user.click(notificationSwitch());

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Could not turn on notifications.',
      );
      expect(existing.unsubscribe).not.toHaveBeenCalled();
      expect(requestsTo('POST')).toHaveLength(0);
    },
  );

  it('unsubscribes and queues the removal when turning off answers a body', async () => {
    const { state } = setUp({ permission: 'granted', subscribed: ENDPOINT });
    server.removeStatus = 200;
    const { user } = renderSetting();
    await waitFor(() => expect(notificationSwitch()).toBeChecked());

    await user.click(notificationSwitch());

    await waitFor(() =>
      expect(localStorage.getItem(QUEUE_KEY)).toBe(JSON.stringify([ENDPOINT])),
    );
    expect(state.subscription).toBeNull();
  });
});
