import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { i18n } from './i18n';
import { installPushBrowser, removePushBrowser } from './test/pushBrowser';
import { reloadDevicePreferences } from './services/devicePreferences';
import { clearAllStores, db, setMeta } from './services/db';

vi.mock('./services/barcode-decoder', () => ({
  createWasmDetector: () => Promise.resolve({ detect: async () => [] }),
}));

const SOURCE_KEY = 'settings.scanner.source.manual';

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

describe('scanner settings screen', () => {
  const english = structuredClone(i18n.getResourceBundle('en', 'translation'));

  afterEach(() => {
    i18n.addResourceBundle('en', 'translation', english, true, true);
  });

  it('takes the description, button and result text from the translations', async () => {
    const override = (key: string, value: string) =>
      i18n.addResource('en', 'translation', `settings.scanner.${key}`, value);
    override('description', 'Other description');
    override('test', 'Other button');
    override('lastScanned', 'Other result {{value}}');
    const { user } = renderApp('/settings/scanner');

    await user.click(
      await screen.findByRole('button', { name: 'Other button' }),
    );
    await user.type(screen.getByLabelText('Barcode number'), '96385074{Enter}');

    expect(screen.getByText('Other description')).toBeVisible();
    expect(screen.getByTestId('scanner-last')).toHaveTextContent(
      'Other result 96385074',
    );
  });

  async function openScreen() {
    const view = renderApp('/settings/scanner');
    const button = await screen.findByRole('button', {
      name: 'Test the scanner',
    });
    return { ...view, button, last: screen.getByTestId('scanner-last') };
  }

  async function typeNumber(
    user: ReturnType<typeof userEvent.setup>,
    value: string,
  ) {
    await user.click(screen.getByRole('button', { name: 'Test the scanner' }));
    await user.type(screen.getByLabelText('Barcode number'), `${value}{Enter}`);
  }

  it('describes the test and starts with an empty live region', async () => {
    const { last } = await openScreen();

    expect(
      screen.getByRole('heading', { level: 1, name: 'Scanner' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Try the barcode scanner on this device/),
    ).toBeVisible();
    expect(
      screen.queryByText('This screen is coming soon.'),
    ).not.toBeInTheDocument();
    expect(last).toHaveAttribute('role', 'status');
    expect(last).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes the scanner after a result, shows it in the same live region and returns focus', async () => {
    const { user, button, last } = await openScreen();
    button.focus();

    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.type(
      screen.getByLabelText('Barcode number'),
      '4006381333931{Enter}',
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('scanner-last')).toBe(last);
    expect(last).toHaveTextContent('Last scanned: 4006381333931 (manual)');
    expect(button).toHaveFocus();
  });

  it('shows the translated name of the source, not its code', async () => {
    i18n.addResource('en', 'translation', SOURCE_KEY, 'typed in');
    const { user, last } = await openScreen();

    await typeNumber(user, '96385074');

    expect(last).toHaveTextContent('Last scanned: 96385074 (typed in)');
  });

  it('stays empty when the scanner is closed without a result', async () => {
    const { user, button, last } = await openScreen();

    await user.click(button);
    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(last).toBeEmptyDOMElement();
  });

  it('keeps the previous result when the scanner is closed without a new one', async () => {
    const { user, button, last } = await openScreen();
    await typeNumber(user, '96385074');

    await user.click(button);
    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(last).toHaveTextContent('Last scanned: 96385074 (manual)');
  });

  it('has no accessibility violations after a result', async () => {
    const { user, container } = await openScreen();
    await typeNumber(user, '96385074');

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

describe('scanner in the header', () => {
  beforeEach(async () => {
    await clearAllStores();
    await setMeta('householdId', 'h1');
    localStorage.clear();
    reloadDevicePreferences();
  });

  const headerButton = () =>
    screen.findByRole('button', { name: 'Scan a product' });

  it('is greyed out until the switch on Settings > Scanner is turned on, without a reload', async () => {
    const { user } = renderApp('/settings/scanner');
    const icon = await headerButton();
    const scannerSwitch = await screen.findByRole('switch', {
      name: 'Scan with the header button',
    });

    expect(scannerSwitch).not.toBeChecked();
    expect(icon).toHaveAttribute('aria-disabled', 'true');
    await user.click(icon);
    expect(screen.getByTestId('scanner-hint')).toHaveTextContent(
      'The scanner can be enabled in settings.',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(scannerSwitch);

    expect(icon).toHaveAttribute('aria-disabled', 'false');
  });

  it('sits to the left of the profile avatar', async () => {
    renderApp('/settings/scanner');
    const icon = await headerButton();
    const avatar = await screen.findByRole('button', {
      name: 'Account menu for Sam',
    });

    expect(
      icon.compareDocumentPosition(avatar) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('opens the scanner when on and saves a paired name to Manage items with no list open', async () => {
    localStorage.setItem(
      'pantry-pal.device-preferences',
      JSON.stringify({ scannerEnabled: true }),
    );
    reloadDevicePreferences();
    await db.barcodes.put({
      barcode: '4006381333931',
      name: 'Milk',
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    });
    const { user } = renderApp('/settings/scanner');

    await user.click(await headerButton());
    await user.type(
      await screen.findByLabelText('Barcode number'),
      '4006381333931{Enter}',
    );

    expect(
      await screen.findByText('Saved "Milk" to Manage items.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('keeps the test button working with the switch off and saves nothing', async () => {
    await db.barcodes.put({
      barcode: '4006381333931',
      name: 'Milk',
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    });
    const { user } = renderApp('/settings/scanner');

    await user.click(
      await screen.findByRole('button', { name: 'Test the scanner' }),
    );
    await user.type(
      screen.getByLabelText('Barcode number'),
      '4006381333931{Enter}',
    );

    expect(screen.getByTestId('scanner-last')).toHaveTextContent(
      'Last scanned: 4006381333931 (manual)',
    );
    expect(await db.preservedNames.count()).toBe(0);
    expect(await db.items.count()).toBe(0);
  });

  it('shows a rejected pairing as a persistent alert in the recovery area until it is dismissed', async () => {
    await db.pairingRejections.put({
      barcode: '4006381333931',
      name: 'Milk',
      status: 400,
      recordedAt: '2026-01-01T00:00:00.000Z',
    });
    const { user } = renderApp('/settings/scanner');

    expect(
      await screen.findByText(/Could not pair barcode 4006381333931/),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: 'Dismiss the notice about barcode 4006381333931',
      }),
    );

    await waitFor(() =>
      expect(
        screen.queryByText(/Could not pair barcode/),
      ).not.toBeInTheDocument(),
    );
  });
});
