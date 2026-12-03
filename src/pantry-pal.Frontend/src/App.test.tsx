import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import * as localData from './services/localData';

const ME = {
  user: { id: 'u1', name: 'Sam', email: 'sam@example.com' },
  household: { id: 'h1', name: 'The Smiths' },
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
    return json(server.signOutStatus);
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

beforeEach(() => {
  server = { signedIn: false, signInStatus: 200, signOutStatus: 200 };
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('routing and session guard', () => {
  it('shows offline details only while the browser reports offline', async () => {
    server.signedIn = true;
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderApp('/lists');
    expect(
      await screen.findByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();
    expect(
      screen.queryByRole('img', { name: 'Online' }),
    ).not.toBeInTheDocument();
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('online')));
    expect(
      screen.queryByRole('button', { name: 'Offline', exact: true }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Online' })).toBeVisible();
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
