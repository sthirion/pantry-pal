import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Suggestion } from '@pantry-pal/shared';
import { ManageItemsPage } from './ManageItemsPage';
import { clearAllStores, db, setMeta } from '../services/db';
import { SUGGESTIONS_SERVER_LIMIT } from '../services/suggestions';

const USED = '2026-03-05T12:00:00.000Z';

const saved = (name: string, useCount = 1, lastUsedAt = USED): Suggestion => ({
  name,
  useCount,
  lastUsedAt,
});

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });

let fetchMock: ReturnType<typeof vi.fn>;

function respondWith(handler: () => Response | Promise<Response>) {
  fetchMock = vi.fn(async () => handler());
  vi.stubGlobal('fetch', fetchMock);
}

const serverHas = (...suggestions: Suggestion[]) =>
  respondWith(() => json(200, { suggestions }));

const requests = () =>
  fetchMock.mock.calls.map(
    ([path, init]) => `${(init as RequestInit).method} ${String(path)}`,
  );

const preserve = (name: string, householdId = 'h1') =>
  db.preservedNames.add({
    id: `preserved-${householdId}-${name}`,
    householdId,
    name,
    source: 'deleted-list',
    state: 'local-only',
    createdAt: '2026-02-01T00:00:00.000Z',
  });

const cache = (...suggestions: Suggestion[]) =>
  db.suggestions.bulkAdd(
    suggestions.map((s) => ({ ...s, nameKey: s.name.toLowerCase() })),
  );

function renderPage() {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/manage-items']}>
        <Routes>
          <Route path="/manage-items" element={<ManageItemsPage />} />
          <Route path="/lists" element={<p>Lists screen</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user, invalidate, ...view };
}

const rowNames = () =>
  within(screen.getByRole('table'))
    .getAllByRole('rowheader')
    .map((cell) => cell.textContent);

const setOnline = (online: boolean) =>
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
  serverHas();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ManageItemsPage names', () => {
  it('lists each distinct name once, sorted, from the server, deleted lists and local items', async () => {
    serverHas(saved('Milk', 3), saved('Crème', 2), saved('Zucchini'));
    await preserve('Apple');
    await preserve('milk');
    await db.items.add({
      id: 'i1',
      listId: 'l1',
      name: 'Bread',
      crossedOffAt: null,
      favorite: false,
      version: 1,
      itemRevision: 1,
      updatedAt: '2026-02-03T00:00:00.000Z',
      deletedAt: null,
    });
    renderPage();

    await screen.findByRole('table');

    await waitFor(() =>
      expect(rowNames()).toEqual([
        'Apple',
        'Bread',
        'Crème',
        'Milk',
        'Zucchini',
      ]),
    );
  });

  it('shows the use count and last-used date without a time for each name', async () => {
    serverHas(saved('Milk', 3, '2026-03-05T12:00:00.000Z'));
    renderPage();

    const row = (
      await screen.findByRole('rowheader', { name: 'Milk' })
    ).closest('tr') as HTMLElement;

    expect(within(row).getAllByRole('cell')[0]).toHaveTextContent('3');
    const date = row.querySelector('time') as HTMLTimeElement;
    expect(date).toHaveAttribute('datetime', '2026-03-05T12:00:00.000Z');
    expect(date.textContent).toMatch(/2026/);
    expect(date.textContent).not.toMatch(/:/);
  });

  it('keeps the server count and date when a local name duplicates a server name', async () => {
    serverHas(saved('Milk', 7));
    await preserve('milk');
    renderPage();

    const row = (
      await screen.findByRole('rowheader', { name: 'Milk' })
    ).closest('tr') as HTMLElement;

    expect(within(row).getAllByRole('cell')[0]).toHaveTextContent('7');
    expect(rowNames()).toEqual(['Milk']);
  });

  it('does not invent a date when the stored date is not valid', async () => {
    serverHas(saved('Milk', 1, 'not a date'));
    renderPage();

    const row = (
      await screen.findByRole('rowheader', { name: 'Milk' })
    ).closest('tr') as HTMLElement;

    expect(within(row).getAllByRole('cell')[1]).toHaveTextContent(
      'Not available',
    );
    expect(row.querySelector('time')).toBeNull();
  });

  it("leaves out another household's preserved names", async () => {
    serverHas(saved('Milk'));
    await preserve('Tea', 'h2');
    renderPage();

    await screen.findByRole('table');

    expect(rowNames()).toEqual(['Milk']);
  });

  it('shows all 2,000 server names plus 2 local-only names and discloses the cap', async () => {
    serverHas(
      ...Array.from({ length: SUGGESTIONS_SERVER_LIMIT }, (_, i) =>
        saved(`name-${String(i).padStart(4, '0')}`),
      ),
    );
    await preserve('local one');
    await preserve('name-0001');
    await preserve('local two');
    const { container } = renderPage();

    await waitFor(
      () =>
        expect(container.querySelectorAll('tbody tr')).toHaveLength(
          SUGGESTIONS_SERVER_LIMIT + 2,
        ),
      { timeout: 20_000 },
    );

    expect(
      screen.getByText(
        'Shows up to 2,000 of the most recently used saved names. Older saved names may not appear.',
      ),
    ).toBeVisible();
    expect(screen.getByText('2,002 names')).toBeVisible();
  }, 30_000);

  it('does not disclose a cap when the server returned fewer than the limit', async () => {
    serverHas(saved('Milk'));
    renderPage();

    await screen.findByRole('table');

    expect(screen.queryByText(/Older saved names may not appear/)).toBeNull();
  });

  it('warns that counts and dates of names only on this device may be incomplete', async () => {
    serverHas(saved('Milk'));
    await preserve('Apple');
    renderPage();

    expect(await screen.findByText(/may be incomplete/)).toBeVisible();
  });

  it('shows no incompleteness warning when every name came from the server', async () => {
    serverHas(saved('Milk'));
    renderPage();

    await screen.findByRole('table');

    expect(screen.queryByText(/may be incomplete/)).toBeNull();
  });
});

describe('ManageItemsPage search', () => {
  it('matches substrings ignoring case and accents and leaves stored names unchanged', async () => {
    serverHas(saved('Crème'), saved('Creme'), saved('Oat milk'));
    const { user } = renderPage();
    await screen.findByRole('table');

    await user.type(
      screen.getByRole('searchbox', { name: 'Search item names' }),
      'CREM',
    );

    expect(rowNames()).toEqual(['Creme', 'Crème']);
    expect(
      (await db.suggestions.toArray()).map((entry) => entry.name).sort(),
    ).toEqual(['Creme', 'Crème', 'Oat milk']);
  });

  it('announces how many names match', async () => {
    serverHas(saved('Crème'), saved('Creme'), saved('Oat milk'));
    const { user } = renderPage();
    await screen.findByRole('table');
    expect(screen.getByText('3 names')).toBeVisible();

    await user.type(screen.getByRole('searchbox'), 'creme');

    expect(screen.getByText('Showing 2 of 3 names')).toHaveAttribute(
      'role',
      'status',
    );
  });

  it('shows a no-match state and clearing the search restores the names and focus', async () => {
    serverHas(saved('Milk'), saved('Tea'));
    const { user } = renderPage();
    await screen.findByRole('table');
    const search = screen.getByRole('searchbox');

    await user.type(search, 'zzz');

    expect(screen.getByText('No item names match "zzz".')).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(rowNames()).toEqual(['Milk', 'Tea']);
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });

  it('sends no write while opening, searching and clearing', async () => {
    serverHas(saved('Milk'));
    const { user } = renderPage();
    await screen.findByRole('table');

    await user.type(screen.getByRole('searchbox'), 'mi');
    await user.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(requests()).toEqual(['GET /api/suggestions']);
  });
});

describe('ManageItemsPage offline', () => {
  it('shows the names saved on the device without asking the server', async () => {
    setOnline(false);
    await cache(saved('Milk', 4));
    await preserve('Apple');
    renderPage();

    await screen.findByRole('table');

    expect(rowNames()).toEqual(['Apple', 'Milk']);
    expect(
      screen.getByText(
        'You are offline. Showing the item names saved on this device.',
      ),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows local names and explains that connecting loads saved names when the server cache is empty', async () => {
    setOnline(false);
    await preserve('Apple');
    renderPage();

    await screen.findByRole('table');

    expect(rowNames()).toEqual(['Apple']);
    expect(
      screen.getByText(/Connect to the internet to load saved item names/),
    ).toBeVisible();
  });

  it('does not claim the household is empty when offline with nothing cached or local', async () => {
    setOnline(false);
    renderPage();

    expect(
      await screen.findByText(/saved item names could not be loaded/),
    ).toBeVisible();
    expect(screen.queryByText(/No item names yet/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('refreshes when the connection returns', async () => {
    const online = setOnline(false);
    serverHas(saved('Milk'));
    renderPage();
    await screen.findByText(/saved item names could not be loaded/);

    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('online')));

    expect(
      await screen.findByRole('rowheader', { name: 'Milk' }),
    ).toBeVisible();
    expect(screen.queryByText(/You are offline/)).toBeNull();
  });
});

describe('ManageItemsPage loading and empty', () => {
  it('shows loading, not an empty state, while the first refresh runs with no names', async () => {
    let finish: (response: Response) => void = () => undefined;
    respondWith(() => new Promise<Response>((resolve) => (finish = resolve)));
    renderPage();

    expect(await screen.findByRole('status')).toHaveTextContent('Loading…');
    expect(screen.queryByText(/No item names yet/)).toBeNull();
    await act(async () => finish(json(200, { suggestions: [] })));

    expect(await screen.findByText(/No item names yet/)).toBeVisible();
  });

  it('shows the empty state after a successful refresh with no saved or local names', async () => {
    renderPage();

    expect(await screen.findByText(/No item names yet/)).toBeVisible();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('shows names instead of an empty state when only local names exist', async () => {
    await preserve('Apple');
    renderPage();

    expect(
      await screen.findByRole('rowheader', { name: 'Apple' }),
    ).toBeVisible();
    expect(screen.queryByText(/No item names yet/)).toBeNull();
  });
});

describe('ManageItemsPage refresh failures', () => {
  it('keeps the rows, says they may be out of date, and retries', async () => {
    let fail = true;
    respondWith(() =>
      fail ? json(500) : json(200, { suggestions: [saved('Milk')] }),
    );
    await cache(saved('Milk'));
    const { user } = renderPage();

    expect(
      await screen.findByText(/The names shown may be out of date/),
    ).toBeVisible();
    expect(rowNames()).toEqual(['Milk']);
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(screen.queryByText(/may be out of date/)).toBeNull(),
    );
    expect(rowNames()).toEqual(['Milk']);
    expect(requests()).toEqual([
      'GET /api/suggestions',
      'GET /api/suggestions',
    ]);
  });

  it('offers retry instead of an empty state when the refresh fails with no names', async () => {
    let fail = true;
    respondWith(() => (fail ? json(500) : json(200, { suggestions: [] })));
    const { user } = renderPage();

    expect(
      await screen.findByText(/Could not load saved item names/),
    ).toBeVisible();
    expect(screen.queryByText(/No item names yet/)).toBeNull();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(/No item names yet/)).toBeVisible();
  });

  it('treats a network failure like a failed refresh', async () => {
    respondWith(() => Promise.reject(new TypeError('Failed to fetch')));
    await cache(saved('Milk'));
    renderPage();

    expect(
      await screen.findByText(/The names shown may be out of date/),
    ).toBeVisible();
  });

  it('surfaces a local read failure instead of an empty state', async () => {
    vi.spyOn(db.suggestions, 'toArray').mockRejectedValue(new Error('broken'));
    renderPage();

    expect(
      await screen.findByText(
        /Could not read the item names saved on this device/,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/No item names yet/)).toBeNull();
  });
});

describe('ManageItemsPage authorization', () => {
  it('shows access denied and no household names on 403', async () => {
    respondWith(() => json(403));
    await cache(saved('Milk'));
    await preserve('Apple');
    renderPage();

    expect(await screen.findByText(/Access denied/)).toBeVisible();
    expect(screen.queryByText('Milk')).toBeNull();
    expect(screen.queryByText('Apple')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('withholds household names and asks the session check to run on 401', async () => {
    respondWith(() => json(401));
    await cache(saved('Milk'));
    const { invalidate } = renderPage();

    const alert = await screen.findByText(/Your session has expired/);

    expect(
      within(alert).getByRole('link', { name: 'Sign in' }),
    ).toHaveAttribute('href', '/sign-in');
    expect(screen.queryByText('Milk')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['me'] });
  });

  it('removes names already shown when a retry returns 401', async () => {
    let status = 500;
    respondWith(() => json(status));
    await cache(saved('Milk'));
    const { user } = renderPage();
    await screen.findByRole('rowheader', { name: 'Milk' });
    status = 401;

    await user.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(/Your session has expired/)).toBeVisible();
    expect(screen.queryByText('Milk')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('ManageItemsPage accessibility', () => {
  it('has a level-one heading, a labelled search, a captioned table with headers and a way back', async () => {
    serverHas(saved('Milk'));
    renderPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Manage items' }),
    ).toBeVisible();
    expect(
      await screen.findByRole('searchbox', { name: 'Search item names' }),
    ).toBeVisible();
    const table = screen.getByRole('table', {
      name: 'Item names with how often and when each was last used',
    });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual(['Name', 'Times used', 'Last used']);
    expect(screen.getByRole('link', { name: 'Back to lists' })).toHaveAttribute(
      'href',
      '/lists',
    );
  });

  it('returns to the lists screen from the back link', async () => {
    const { user } = renderPage();
    await screen.findByRole('heading', { name: 'Manage items' });

    await user.click(screen.getByRole('link', { name: 'Back to lists' }));

    expect(screen.getByText('Lists screen')).toBeVisible();
  });

  it('can be used by keyboard alone: back link, then search, then clear', async () => {
    serverHas(saved('Milk'));
    const { user } = renderPage();
    await screen.findByRole('table');

    await user.tab();
    expect(screen.getByRole('link', { name: 'Back to lists' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('searchbox')).toHaveFocus();
    await user.keyboard('mi');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Clear search' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('has no axe violations with names and a search term', async () => {
    serverHas(saved('Crème'), saved('Creme'), saved('Milk'));
    const { user, container } = renderPage();
    await screen.findByRole('table');
    await user.type(screen.getByRole('searchbox'), 'cre');

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(results.violations).toEqual([]);
  });

  it('has no axe violations in the stale state with a retry button', async () => {
    respondWith(() => json(500));
    await cache(saved('Milk'));
    const { container } = renderPage();
    await screen.findByText(/may be out of date/);

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(results.violations).toEqual([]);
  });
});
