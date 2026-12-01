import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { installPushBrowser, removePushBrowser } from './test/pushBrowser';

const ME = {
  user: { id: 'u1', name: 'Sam', email: 'sam@example.com' },
  household: { id: 'h1', name: 'The Smiths' },
};

let signedIn: boolean;

function json(status: number, body: unknown = {}) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

function renderApp(path: string) {
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user, ...view };
}

beforeEach(() => {
  signedIn = true;
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) =>
      String(input) === '/api/me'
        ? signedIn
          ? json(200, ME)
          : json(401)
        : json(404),
    ),
  );
});
afterEach(() => {
  removePushBrowser();
  vi.restoreAllMocks();
});

describe('settings route', () => {
  it('sends a signed-out visitor to the sign-in screen', async () => {
    signedIn = false;
    renderApp('/settings');

    expect(
      await screen.findByRole('heading', { name: 'Sign in' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('switch', { name: 'Notify me about list changes' }),
    ).not.toBeInTheDocument();
  });

  it('shows the notification switch to a signed-in user', async () => {
    installPushBrowser({ permission: 'granted' });
    renderApp('/settings');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Settings' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Notifications' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('switch', {
        name: 'Notify me about list changes',
      }),
    ).toBeEnabled();
  });

  it('is not shown as a missing page', async () => {
    renderApp('/settings');

    await screen.findByRole('heading', { name: 'Settings' });
    expect(
      screen.queryByRole('heading', { name: 'Page not found' }),
    ).not.toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    installPushBrowser({ permission: 'granted' });
    const { container } = renderApp('/settings');
    await screen.findByRole('switch', { name: 'Notify me about list changes' });

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
  });
});

describe('header settings entry', () => {
  it('links to the settings page from the lists screen, once', async () => {
    renderApp('/lists');

    const link = await screen.findByRole('link', { name: 'Settings' });

    expect(link).toHaveAttribute('href', '/settings');
    expect(screen.getAllByRole('link', { name: 'Settings' })).toHaveLength(1);
    expect(link).not.toHaveAttribute('aria-current');
  });

  it('opens the settings page and marks itself as the current page', async () => {
    const { user } = renderApp('/lists');

    await user.click(await screen.findByRole('link', { name: 'Settings' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Settings' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('can be reached and opened with the keyboard', async () => {
    const { user } = renderApp('/lists');
    const link = await screen.findByRole('link', { name: 'Settings' });

    await waitFor(() => {
      link.focus();
      expect(link).toHaveFocus();
    });
    await user.keyboard('{Enter}');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Settings' }),
    ).toBeInTheDocument();
  });

  it('keeps the account menu working next to the settings entry', async () => {
    const { user } = renderApp('/lists');

    await user.click(
      await screen.findByRole('button', { name: 'Sam (The Smiths)' }),
    );

    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
  });

  it('is absent while signed out', async () => {
    signedIn = false;
    renderApp('/sign-in');

    await screen.findByRole('heading', { name: 'Sign in' });
    expect(
      screen.queryByRole('link', { name: 'Settings' }),
    ).not.toBeInTheDocument();
  });
});
