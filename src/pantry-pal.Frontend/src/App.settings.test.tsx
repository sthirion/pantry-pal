import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { installPushBrowser, removePushBrowser } from './test/pushBrowser';

const ME = {
  user: { id: 'u1', name: 'Sam', email: 'sam@example.com' },
  household: { id: 'h1', name: 'The Smiths' },
  sessionExpiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
};

let signedIn: boolean;

function json(status: number, body: unknown = {}) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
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

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderApp(path: string, entries: string[] = [path]) {
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <App />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user, ...view };
}

async function openNameMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', { name: 'Account menu for Sam' }),
  );
}

describe('settings routes', () => {
  it('sends a signed-out visitor to the sign-in screen', async () => {
    signedIn = false;
    renderApp('/settings/themes');

    expect(
      await screen.findByRole('heading', { name: 'Sign in' }),
    ).toBeInTheDocument();
  });

  it('redirects /settings to the themes screen', async () => {
    renderApp('/settings');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Themes' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/settings/themes');
  });

  it('shows the notification switch on its own screen', async () => {
    installPushBrowser({ permission: 'granted' });
    renderApp('/settings/notifications');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Notifications' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('switch', {
        name: 'Notify me about list changes',
      }),
    ).toBeEnabled();
  });

  it.each([
    ['/account/profile', 'Profile'],
    ['/account/credentials', 'Credentials'],
    ['/manage/lists', 'Lists'],
    ['/settings/font-size', 'Font size'],
    ['/settings/scanner', 'Scanner'],
  ])('shows a coming-soon screen at %s', async (path, title) => {
    renderApp(path);

    expect(
      await screen.findByRole('heading', { level: 1, name: title }),
    ).toBeInTheDocument();
    expect(screen.getByText('This screen is coming soon.')).toBeVisible();
  });

  it('goes back to the previous page with the back button', async () => {
    const { user } = renderApp('/settings/themes', [
      '/lists',
      '/settings/themes',
    ]);

    await user.click(await screen.findByRole('button', { name: 'Back' }));

    expect(await screen.findByTestId('where')).toHaveTextContent('/lists');
  });

  it('goes to the lists when the screen was opened directly', async () => {
    const { user } = renderApp('/settings/scanner');

    await user.click(await screen.findByRole('button', { name: 'Back' }));

    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent('/lists'),
    );
  });

  it('goes to the lists from the app name in the header', async () => {
    const { user } = renderApp('/settings/notifications');

    await user.click(await screen.findByRole('link', { name: 'Pantry Pal' }));

    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(/^\/lists$/),
    );
  });

  it('has no accessibility violations', async () => {
    installPushBrowser({ permission: 'granted' });
    const { container } = renderApp('/settings/notifications');
    await screen.findByRole('switch', { name: 'Notify me about list changes' });

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
  });
});

describe('name menu', () => {
  it('has no separate Settings button next to the name', async () => {
    renderApp('/lists');

    await screen.findByRole('button', { name: 'Account menu for Sam' });
    expect(
      screen.queryByRole('link', { name: 'Settings' }),
    ).not.toBeInTheDocument();
  });

  it('lists the account, manage and settings links in groups, then sign out', async () => {
    const { user } = renderApp('/lists');
    await openNameMenu(user);

    const menu = screen.getByRole('menu');
    const links = (group: string) =>
      within(within(menu).getByRole('group', { name: group }))
        .getAllByRole('menuitem')
        .map((item) => [item.textContent, item.getAttribute('href')]);
    expect(links('Account')).toEqual([
      ['Profile', '/account/profile'],
      ['Credentials', '/account/credentials'],
    ]);
    expect(links('Manage')).toEqual([
      ['Lists', '/manage/lists'],
      ['Items', '/manage-items'],
    ]);
    expect(links('Settings')).toEqual([
      ['Font size', '/settings/font-size'],
      ['Themes', '/settings/themes'],
      ['Notifications', '/settings/notifications'],
      ['Scanner', '/settings/scanner'],
    ]);
    expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toBe(
      within(menu).getAllByRole('menuitem').at(-1),
    );
  });

  it('opens a screen, closes the menu and marks the current screen', async () => {
    const { user } = renderApp('/lists');
    await openNameMenu(user);

    await user.click(screen.getByRole('menuitem', { name: 'Themes' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Themes' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await openNameMenu(user);
    expect(screen.getByRole('menuitem', { name: 'Themes' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(
      screen.getByRole('menuitem', { name: 'Notifications' }),
    ).not.toHaveAttribute('aria-current');
  });

  it('moves between entries with the arrow keys', async () => {
    const { user } = renderApp('/lists');
    await openNameMenu(user);

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Credentials' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Profile' })).toHaveFocus();
  });

  it('shows the first letter on a round trigger and the name and household inside the menu', async () => {
    const { user } = renderApp('/lists');
    const trigger = await screen.findByRole('button', {
      name: 'Account menu for Sam',
    });

    expect(trigger).toHaveTextContent('S');
    expect(trigger).toHaveAttribute('title', 'Sam');
    expect(screen.queryByText('The Smiths')).not.toBeInTheDocument();
    await user.click(trigger);
    expect(within(screen.getByRole('menu')).getByText('Sam')).toBeVisible();
    expect(
      within(screen.getByRole('menu')).getByText('The Smiths'),
    ).toBeVisible();
  });

  it('is absent while signed out', async () => {
    signedIn = false;
    renderApp('/sign-in');

    await screen.findByRole('heading', { name: 'Sign in' });
    expect(
      screen.queryByRole('button', { name: 'Account menu for Sam' }),
    ).not.toBeInTheDocument();
  });

  it('has no accessibility violations while open', async () => {
    const { user, container } = renderApp('/lists');
    await openNameMenu(user);

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
  });
});
