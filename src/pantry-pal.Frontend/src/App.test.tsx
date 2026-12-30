import 'fake-indexeddb/auto';
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import * as localData from './services/localData';
import { authService } from './services/authService';
import { clearAllStores, db } from './services/db';
import { saveList } from './services/mutations';
import { apiRequest } from './services/apiClient';
import { reportServerReachable } from './services/connectivity';
import rootManifest from '../../../package.json';

const ME = {
  user: { id: 'u1', name: 'Sam', email: 'sam@example.com' },
  household: { id: 'h1', name: 'The Smiths' },
  sessionExpiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
};

interface Server {
  signedIn: boolean;
  meStatus?: number;
  suggestionsStatus?: number;
  signInStatus: number;
  signOutStatus: number;
}

let server: Server;

function json(status: number, body: unknown = {}) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const path = String(input);
  const method = init?.method ?? 'GET';
  if (path === '/api/me') {
    if (server.meStatus) return json(server.meStatus);
    return server.signedIn ? json(200, ME) : json(401);
  }
  if (path === '/api/suggestions' && server.suggestionsStatus) {
    // An expired session answers 401 and then also fails the session check.
    if (server.suggestionsStatus === 401) server.signedIn = false;
    return json(server.suggestionsStatus, { suggestions: [] });
  }
  if (path === '/api/auth/sign-in/email' && method === 'POST') {
    if (server.signInStatus === 200) server.signedIn = true;
    return json(server.signInStatus);
  }
  if (path === '/api/auth/sign-out' && method === 'POST') {
    if (server.signOutStatus === 200) server.signedIn = false;
    return json(server.signOutStatus, { success: true });
  }
  return json(404);
}

function renderApp(path: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return user;
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Email'), 'sam@example.com');
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

beforeEach(async () => {
  await clearAllStores();
  reportServerReachable(true);
  onlineManager.setOnline(true);
  server = { signedIn: false, signInStatus: 200, signOutStatus: 200 };
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('routing and session guard', () => {
  it('updates the live offline indicator on a failed API connection and recovers without reopening', async () => {
    server.signedIn = true;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    renderApp('/lists');
    expect(await screen.findByRole('img', { name: 'Online' })).toBeVisible();
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));

    await act(async () => {
      await expect(apiRequest('/api/suggestions')).rejects.toThrow(
        'Failed to fetch',
      );
    });

    expect(
      screen.getByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();
    expect(
      screen.getByText('You are offline. Changes are saved on this device.', {
        selector: '[role="status"] span',
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Lists' })).toBeVisible();
    vi.mocked(fetch).mockImplementation(fakeFetch);
    server.suggestionsStatus = 200;
    await act(async () => {
      await apiRequest('/api/suggestions');
    });
    expect(await screen.findByRole('img', { name: 'Online' })).toBeVisible();
  });

  it('shows offline on an idle stream disconnect and checks household access on stream recovery', async () => {
    const sources: Array<{
      onopen: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    vi.stubGlobal(
      'EventSource',
      class {
        onopen: (() => void) | null = null;
        onerror: (() => void) | null = null;
        addEventListener = vi.fn();
        close = vi.fn();
        constructor() {
          sources.push(this);
        }
      },
    );
    server.signedIn = true;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    renderApp('/lists');
    expect(await screen.findByRole('img', { name: 'Online' })).toBeVisible();
    const source = sources[0]!;

    act(() => source.onerror!());

    expect(
      screen.getByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();
    expect(
      screen.getByText('You are offline. Changes are saved on this device.', {
        selector: '[role="status"] span',
      }),
    ).toBeInTheDocument();
    server.meStatus = 403;
    act(() => source.onopen!());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not check your sign-in status',
    );
    expect(screen.queryByRole('heading', { name: 'Lists' })).toBeNull();
  });

  it('shows offline details when disconnected and hides them after recovery', async () => {
    server.signedIn = true;
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    renderApp('/lists');
    expect(await screen.findByRole('img', { name: 'Online' })).toBeVisible();
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    online.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event('offline')));
    expect(
      await screen.findByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();
    expect(
      screen.getByText('You are offline. Changes are saved on this device.', {
        selector: '[role="status"] span',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('img', { name: 'Online' }),
    ).not.toBeInTheDocument();
    vi.mocked(fetch).mockImplementation(fakeFetch);
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('online')));
    expect(
      screen.queryByRole('button', { name: 'Offline', exact: true }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Online' })).toBeVisible();
  });

  it('opens the saved session without waiting for a pending sign-in check', async () => {
    server.signedIn = true;
    await authService.getMe();
    let resolveCheck: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input) === '/api/me' ? pending : fakeFetch(input, init),
    );

    renderApp('/lists');

    expect(await screen.findByRole('heading', { name: 'Lists' })).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Account menu for Sam' }),
    ).toBeVisible();
    vi.mocked(fetch).mockImplementation(fakeFetch);
    await act(async () => {
      resolveCheck(new Response(JSON.stringify(ME)));
    });
  });

  it('keeps cached lists available when the browser incorrectly reports online and recovers on focus', async () => {
    server.signedIn = true;
    await authService.getMe();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    renderApp('/lists');
    expect(
      await screen.findByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Lists' })).toBeVisible();

    vi.mocked(fetch).mockImplementation(fakeFetch);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByRole('img', { name: 'Online' })).toBeVisible();
    expect(screen.queryByText(/could not check your sign-in/)).toBeNull();
  });

  it('blocks an expired offline session and checks it again when back online', async () => {
    await db.sessions.put({
      id: 'current',
      me: { ...ME, sessionExpiresAt: new Date(Date.now() - 1).toISOString() },
    });
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    renderApp('/lists');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Session expired. Please go online to renew your session.',
    );
    expect(screen.queryByRole('heading', { name: 'Lists' })).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith('/api/me', expect.anything());

    server.signedIn = true;
    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
      onlineManager.setOnline(true);
    });

    expect(await screen.findByRole('heading', { name: 'Lists' })).toBeVisible();
  });

  it('rechecks the local expiry when an offline app returns to the foreground', async () => {
    await db.sessions.put({ id: 'current', me: ME });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    renderApp('/lists');
    expect(await screen.findByRole('heading', { name: 'Lists' })).toBeVisible();

    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(ME.sessionExpiresAt));
    act(() => document.dispatchEvent(new Event('visibilitychange')));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Session expired. Please go online to renew your session.',
    );
    expect(screen.queryByRole('heading', { name: 'Lists' })).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith('/api/me', expect.anything());
  });

  it('blocks the cached household when permission is refused on reconnection', async () => {
    server.signedIn = true;
    await authService.getMe();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    renderApp('/lists');
    expect(await screen.findByRole('heading', { name: 'Lists' })).toBeVisible();
    server.meStatus = 403;

    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
      onlineManager.setOnline(true);
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not check your sign-in status',
    );
    expect(screen.queryByRole('heading', { name: 'Lists' })).toBeNull();
    expect(await db.sessions.count()).toBe(0);
  });

  it('opens cached lists and shows the offline notice after a cold offline start', async () => {
    server.signedIn = true;
    await authService.getMe();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    await saveList('Groceries', 'offline-list');
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));

    renderApp('/lists');

    expect(await screen.findByRole('heading', { name: 'Lists' })).toBeVisible();
    expect(await screen.findByText('Groceries')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();
    expect(
      screen.getByText('You are offline. Changes are saved on this device.', {
        selector: '[role="status"] span',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/could not check your sign-in/)).toBeNull();
  });

  it('rechecks the cached session on reconnection and honours a server 401', async () => {
    server.signedIn = true;
    await authService.getMe();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    renderApp('/lists');
    expect(await screen.findByRole('heading', { name: 'Lists' })).toBeVisible();
    server.signedIn = false;

    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
      onlineManager.setOnline(true);
    });

    expect(
      await screen.findByRole('heading', { name: 'Sign in' }),
    ).toBeVisible();
    cleanup();
    online.mockReturnValue(false);
    onlineManager.setOnline(false);
    renderApp('/lists');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not check your sign-in status',
    );
  });

  it('shows a loading state while the session is checked', () => {
    renderApp('/lists');
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
  });

  it.each(['/lists', '/', '/anything-else'])(
    'sends a signed-out visitor from %s to the sign-in screen',
    async (path) => {
      renderApp(path);
      expect(
        await screen.findByRole('heading', { name: 'Sign in' }),
      ).toBeInTheDocument();
    },
  );

  it('shows the lists screen to a signed-in user, also from /', async () => {
    server.signedIn = true;
    renderApp('/');
    expect(
      await screen.findByRole('heading', { name: 'Lists' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Account menu for Sam' }),
    ).toBeVisible();
  });

  it('opens Manage items from the account menu for a signed-in user', async () => {
    server.signedIn = true;
    server.suggestionsStatus = 200;
    const user = renderApp('/lists');

    await user.click(
      await screen.findByRole('button', { name: 'Account menu for Sam' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Items' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Manage items' }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/No items yet/)).toBeVisible();
  });

  it('sends a signed-out visitor from Manage items to the sign-in screen without showing it', async () => {
    renderApp('/manage-items');

    expect(
      await screen.findByRole('heading', { name: 'Sign in' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Manage items' }),
    ).not.toBeInTheDocument();
  });

  it('follows the sign-in flow when Manage items gets a 401', async () => {
    server.signedIn = true;
    server.suggestionsStatus = 401;
    renderApp('/manage-items');

    expect(
      await screen.findByRole('heading', { name: 'Sign in' }),
    ).toBeInTheDocument();
  });

  it('shows a not-found page inside the shell for unknown paths when signed in', async () => {
    server.signedIn = true;
    renderApp('/nope');
    expect(
      await screen.findByRole('heading', { name: 'Page not found' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to lists' })).toHaveAttribute(
      'href',
      '/lists',
    );
  });

  it('does not redirect when the session check fails with a non-401 error, and can retry', async () => {
    server.meStatus = 500;
    const user = renderApp('/lists');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not check your sign-in status',
    );
    expect(
      screen.queryByRole('heading', { name: 'Sign in' }),
    ).not.toBeInTheDocument();

    server.meStatus = undefined;
    server.signedIn = true;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { name: 'Lists' }),
    ).toBeInTheDocument();
  });
});

describe('sign in', () => {
  it('lands on the lists screen with valid credentials', async () => {
    const user = renderApp('/sign-in');
    await signIn(user);
    expect(
      await screen.findByRole('heading', { name: 'Lists' }),
    ).toBeInTheDocument();
  });

  it('keeps typed credentials and focus when the viewport crosses 1,023 and 1,024 px', async () => {
    let width = 1024;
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
    const resizeTo = (next: number) =>
      act(() => {
        width = next;
        listeners.forEach((listener) => listener());
      });
    const user = renderApp('/sign-in');
    const email = await screen.findByLabelText('Email');
    await user.type(email, 'sam@example.com');
    await user.type(screen.getByLabelText('Password'), 'secret');

    await resizeTo(1023);
    await resizeTo(1024);

    expect(screen.getByLabelText('Email')).toBe(email);
    expect(email).toHaveValue('sam@example.com');
    expect(screen.getByLabelText('Password')).toHaveValue('secret');
    expect(screen.getByLabelText('Password')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByRole('heading', { name: 'Lists' }),
    ).toBeInTheDocument();
  });

  it('labels the form fields and marks them required', async () => {
    renderApp('/sign-in');
    expect(await screen.findByLabelText('Email')).toBeRequired();
    expect(screen.getByLabelText('Password')).toBeRequired();
    expect(screen.getByRole('form', { name: 'Sign in' })).toBeInTheDocument();
  });

  it.each([
    [401, 'Email or password is incorrect'],
    [429, 'Too many attempts, try again in a minute'],
    [503, 'Something went wrong. Please try again.'],
  ])('shows the right message for status %i', async (status, message) => {
    server.signInStatus = status;
    const user = renderApp('/sign-in');
    await signIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(
      screen.queryByRole('heading', { name: 'Lists' }),
    ).not.toBeInTheDocument();
  });

  it('shows the offline message, keeps the email and re-enables the button when the network fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    const user = renderApp('/sign-in');
    await signIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You are offline',
    );
    expect(screen.getByLabelText('Email')).toHaveValue('sam@example.com');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('does not open the app as the previous user when the post-sign-in session check fails', async () => {
    await db.sessions.put({
      id: 'current',
      me: {
        ...ME,
        user: { id: 'other', name: 'Alex', email: 'alex@example.com' },
      },
    });
    server.meStatus = 503;
    const user = renderApp('/sign-in');
    await signIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    );
    expect(
      screen.queryByRole('heading', { name: 'Lists' }),
    ).not.toBeInTheDocument();
  });

  it('disables the button and shows progress while signing in', async () => {
    let release: (r: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    const user = renderApp('/sign-in');
    await signIn(user);
    expect(
      await screen.findByRole('button', { name: 'Signing in…' }),
    ).toBeDisabled();
    release(new Response('{}', { status: 401 }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
  });
});

describe('sign out', () => {
  it('opens the account menu and returns focus on Escape', async () => {
    server.signedIn = true;
    const user = renderApp('/lists');
    const account = await screen.findByRole('button', {
      name: 'Account menu for Sam',
    });

    expect(account).toHaveAttribute('aria-expanded', 'false');
    await user.click(account);
    expect(account).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Profile' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(account).toHaveFocus();
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });

  it('shows the app version from the root package.json at the foot of the account menu', async () => {
    server.signedIn = true;
    const user = renderApp('/lists');

    await user.click(
      await screen.findByRole('button', { name: 'Account menu for Sam' }),
    );

    expect(screen.getByRole('menu')).toHaveTextContent(
      `Version ${rootManifest.version}`,
    );
  });

  it('clears local data and returns to the sign-in screen', async () => {
    server.signedIn = true;
    const clear = vi.spyOn(localData, 'clearLocalData').mockResolvedValue();
    const user = renderApp('/lists');
    await user.click(
      await screen.findByRole('button', { name: 'Account menu for Sam' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(
      await screen.findByRole('heading', { name: 'Sign in' }),
    ).toBeInTheDocument();
    expect(clear).toHaveBeenCalledOnce();
  });

  it('stays on the lists screen with an error when clearing local data fails', async () => {
    server.signedIn = true;
    vi.spyOn(localData, 'clearLocalData').mockRejectedValue(new Error('boom'));
    const user = renderApp('/lists');
    await user.click(
      await screen.findByRole('button', { name: 'Account menu for Sam' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Local data was not cleared',
    );
    expect(screen.getByRole('heading', { name: 'Lists' })).toBeInTheDocument();
  });

  it('does not clear local data when the server sign-out fails', async () => {
    server.signedIn = true;
    server.signOutStatus = 500;
    const clear = vi.spyOn(localData, 'clearLocalData').mockResolvedValue();
    const user = renderApp('/lists');
    await user.click(
      await screen.findByRole('button', { name: 'Account menu for Sam' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(clear).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Lists' })).toBeInTheDocument();
  });
});
