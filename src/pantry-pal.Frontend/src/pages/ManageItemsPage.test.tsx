import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Suggestion } from '@pantry-pal/shared';
import { ManageItemsPage } from './ManageItemsPage';
import { clearAllStores, db, setMeta } from '../services/db';
import { SUGGESTIONS_SERVER_LIMIT } from '../services/suggestions';
import { reportServerReachable } from '../services/connectivity';

const USED = '2026-03-05T12:00:00.000Z';

const saved = (name: string, useCount = 1, lastUsedAt = USED): Suggestion => ({
  name,
  useCount,
  lastUsedAt,
});

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });

type Handler = (
  path: string,
  init?: RequestInit,
) => Response | Promise<Response>;

let fetchMock: ReturnType<typeof vi.fn>;

function respondWith(handler: Handler) {
  fetchMock = vi.fn(async (path: string, init?: RequestInit) =>
    handler(String(path), init),
  );
  vi.stubGlobal('fetch', fetchMock);
}

const serverHas = (...suggestions: Suggestion[]) =>
  respondWith(() => json(200, { suggestions }));

/** Serves the suggestions on GET and answers every DELETE with `onDelete`. */
const serverDeletes = (
  suggestions: Suggestion[],
  onDelete: Handler = () => new Response(null, { status: 204 }),
) =>
  respondWith((path, init) =>
    init?.method === 'DELETE'
      ? onDelete(path, init)
      : json(200, { suggestions }),
  );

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

const putList = (id: string, name: string, deletedAt: string | null = null) =>
  db.lists.add({
    id,
    name,
    favorite: false,
    color: null,
    version: 1,
    listRevision: 1,
    updatedAt: '2026-02-01T00:00:00.000Z',
    deletedAt,
  });

const putItem = (
  id: string,
  listId: string,
  name: string,
  overrides: { crossedOffAt?: string | null; deletedAt?: string | null } = {},
) =>
  db.items.add({
    id,
    listId,
    name,
    crossedOffAt: null,
    favorite: false,
    version: 1,
    itemRevision: 1,
    updatedAt: '2026-02-03T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  });

function OpenedList() {
  const { listId } = useParams();
  const state = useLocation().state as { highlightName?: string } | null;
  return (
    <p>
      Opened list {listId} highlighting {state?.highlightName}
    </p>
  );
}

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
          <Route path="/lists/:listId" element={<OpenedList />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user, invalidate, ...view };
}

const rows = () =>
  within(screen.getByRole('list', { name: 'Items' })).getAllByRole('listitem');

const rowNames = () => rows().map((row) => row.textContent);

const trash = (name: string) =>
  screen.getByRole('button', { name: `Delete ${name}` });

const setOnline = (online: boolean) =>
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);

const axeOptions = { rules: { 'color-contrast': { enabled: false } } };

beforeEach(async () => {
  reportServerReachable(true);
  await clearAllStores();
  await setMeta('householdId', 'h1');
  serverHas();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ManageItemsPage rows', () => {
  it('lists each distinct name once, sorted, from the server, deleted lists and local items', async () => {
    serverHas(saved('Milk', 3), saved('Crème', 2), saved('Zucchini'));
    await preserve('Apple');
    await preserve('milk');
    await putItem('i1', 'l1', 'Bread');
    renderPage();

    await screen.findByRole('list', { name: 'Items' });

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

  it('shows plain rows with no table, use counts or dates', async () => {
    serverHas(saved('Milk', 3, '2026-03-05T12:00:00.000Z'));
    const { container } = renderPage();

    await screen.findByText('Milk');

    expect(screen.queryByRole('table')).toBeNull();
    expect(container.querySelector('time')).toBeNull();
    expect(screen.queryByText(/Times used|Last used/)).toBeNull();
    expect(rows()[0]).toHaveTextContent(/^Milk$/);
  });

  it('keeps one row when a local name duplicates a server name', async () => {
    serverHas(saved('Milk', 7));
    await preserve('milk');
    renderPage();

    await screen.findByText('Milk');

    expect(rowNames()).toEqual(['Milk']);
  });

  it("leaves out another household's preserved names", async () => {
    serverHas(saved('Milk'));
    await preserve('Tea', 'h2');
    renderPage();

    await screen.findByText('Milk');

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
    renderPage();

    await waitFor(
      () => expect(rows()).toHaveLength(SUGGESTIONS_SERVER_LIMIT + 2),
      {
        timeout: 20_000,
      },
    );

    expect(
      screen.getByText(
        'Shows up to 2,000 of the most recently used saved items. Older saved items may not appear.',
      ),
    ).toBeVisible();
    expect(screen.getByText('2,002 items')).toBeVisible();
  }, 30_000);

  it('does not disclose a cap when the server returned fewer than the limit', async () => {
    serverHas(saved('Milk'));
    renderPage();

    await screen.findByText('Milk');

    expect(screen.queryByText(/Older saved items may not appear/)).toBeNull();
  });

  it('warns that the list may be incomplete when some items exist only on this device', async () => {
    serverHas(saved('Milk'));
    await preserve('Apple');
    renderPage();

    expect(await screen.findByText(/may be incomplete/)).toBeVisible();
  });

  it('shows no incompleteness warning when every name came from the server', async () => {
    serverHas(saved('Milk'));
    renderPage();

    await screen.findByText('Milk');

    expect(screen.queryByText(/may be incomplete/)).toBeNull();
  });

  it('gives each row a delete button named for the item', async () => {
    serverHas(saved('Milk'));
    renderPage();

    const button = await screen.findByRole('button', { name: 'Delete Milk' });

    expect(button).toHaveAttribute('title', 'Delete Milk');
    expect(button).toHaveClass('icon-button');
  });
});

describe('ManageItemsPage search', () => {
  it('labels the search "Search items"', async () => {
    serverHas(saved('Milk'));
    renderPage();

    expect(
      await screen.findByRole('searchbox', { name: 'Search items' }),
    ).toBeVisible();
  });

  it('matches substrings ignoring case and accents and leaves stored names unchanged', async () => {
    serverHas(saved('Crème'), saved('Creme'), saved('Oat milk'));
    const { user } = renderPage();
    await screen.findByText('Oat milk');

    await user.type(screen.getByRole('searchbox'), 'CREM');

    expect(rowNames()).toEqual(['Creme', 'Crème']);
    expect(
      (await db.suggestions.toArray()).map((entry) => entry.name).sort(),
    ).toEqual(['Creme', 'Crème', 'Oat milk']);
  });

  it('counts "3 items" and announces how many items match', async () => {
    serverHas(saved('Crème'), saved('Creme'), saved('Oat milk'));
    const { user } = renderPage();
    await screen.findByText('Oat milk');
    expect(screen.getByText('3 items')).toBeVisible();

    await user.type(screen.getByRole('searchbox'), 'creme');

    expect(screen.getByText('Showing 2 of 3 items')).toHaveAttribute(
      'role',
      'status',
    );
  });

  it('uses the singular for one item', async () => {
    serverHas(saved('Milk'));
    renderPage();

    expect(await screen.findByText('1 item')).toBeVisible();
  });

  it('shows a no-match state and clearing the search restores the names and focus', async () => {
    serverHas(saved('Milk'), saved('Tea'));
    const { user } = renderPage();
    await screen.findByText('Tea');
    const search = screen.getByRole('searchbox');

    await user.type(search, 'zzz');

    expect(screen.getByText('No items match "zzz".')).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Items' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(rowNames()).toEqual(['Milk', 'Tea']);
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });

  it('sends no write while opening, searching and clearing', async () => {
    serverHas(saved('Milk'));
    const { user } = renderPage();
    await screen.findByText('Milk');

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

    await screen.findByText('Milk');

    expect(rowNames()).toEqual(['Apple', 'Milk']);
    expect(
      screen.getByText(
        'You are offline. Showing the items saved on this device.',
      ),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows local names and explains that connecting loads saved items when the server cache is empty', async () => {
    setOnline(false);
    await preserve('Apple');
    renderPage();

    await screen.findByText('Apple');

    expect(
      screen.getByText(/Connect to the internet to load saved items/),
    ).toBeVisible();
  });

  it('does not claim the household is empty when offline with nothing cached or local', async () => {
    setOnline(false);
    renderPage();

    expect(
      await screen.findByText(/saved items could not be loaded/),
    ).toBeVisible();
    expect(screen.queryByText(/No items yet/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('refreshes when the connection returns', async () => {
    const online = setOnline(false);
    serverHas(saved('Milk'));
    renderPage();
    await screen.findByText(/saved items could not be loaded/);

    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('online')));

    expect(await screen.findByText('Milk')).toBeVisible();
    expect(screen.queryByText(/You are offline/)).toBeNull();
  });

  it('disables the delete buttons and says editing needs a connection', async () => {
    setOnline(false);
    await cache(saved('Milk'));
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.click(trash('Milk'));

    expect(
      screen.getByText('Renaming and deleting items needs a connection.'),
    ).toBeVisible();
    expect(trash('Milk')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not mention connections for deleting while online', async () => {
    serverHas(saved('Milk'));
    renderPage();
    await screen.findByText('Milk');

    expect(screen.queryByText(/needs a connection/)).toBeNull();
    expect(trash('Milk')).toHaveAttribute('aria-disabled', 'false');
  });
});

describe('ManageItemsPage loading and empty', () => {
  it('shows loading, not an empty state, while the first refresh runs with no names', async () => {
    let finish: (response: Response) => void = () => undefined;
    respondWith(() => new Promise<Response>((resolve) => (finish = resolve)));
    renderPage();

    expect(await screen.findByRole('status')).toHaveTextContent('Loading…');
    expect(screen.queryByText(/No items yet/)).toBeNull();
    await act(async () => finish(json(200, { suggestions: [] })));

    expect(await screen.findByText(/No items yet/)).toBeVisible();
  });

  it('shows the empty state after a successful refresh with no saved or local names', async () => {
    renderPage();

    expect(await screen.findByText(/No items yet/)).toBeVisible();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('shows names instead of an empty state when only local names exist', async () => {
    await preserve('Apple');
    renderPage();

    expect(await screen.findByText('Apple')).toBeVisible();
    expect(screen.queryByText(/No items yet/)).toBeNull();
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
      await screen.findByText(/The items shown may be out of date/),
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

    expect(await screen.findByText(/Could not load saved items/)).toBeVisible();
    expect(screen.queryByText(/No items yet/)).toBeNull();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(/No items yet/)).toBeVisible();
  });

  it('keeps cached rows and shows the offline notice after a network failure', async () => {
    respondWith(() => Promise.reject(new TypeError('Failed to fetch')));
    await cache(saved('Milk'));
    renderPage();

    expect(
      await screen.findByText(
        'You are offline. Showing the items saved on this device.',
      ),
    ).toBeVisible();
    expect(rowNames()).toEqual(['Milk']);
  });

  it('surfaces a local read failure instead of an empty state', async () => {
    vi.spyOn(db.suggestions, 'toArray').mockRejectedValue(new Error('broken'));
    renderPage();

    expect(
      await screen.findByText(/Could not read the items saved on this device/),
    ).toBeVisible();
    expect(screen.queryByText(/No items yet/)).toBeNull();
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
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['me'] });
  });

  it('removes names already shown when a retry returns 401', async () => {
    let status = 500;
    respondWith(() => json(status));
    await cache(saved('Milk'));
    const { user } = renderPage();
    await screen.findByText('Milk');
    status = 401;

    await user.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(/Your session has expired/)).toBeVisible();
    expect(screen.queryByText('Milk')).toBeNull();
  });
});

describe('ManageItemsPage deleting a name', () => {
  it('asks to confirm, then sends DELETE with the encoded name and household header and removes the row', async () => {
    serverDeletes([saved('Milk'), saved('Oat / milk'), saved('Tea')]);
    const { user } = renderPage();
    await screen.findByText('Tea');

    await user.click(trash('Oat / milk'));
    const dialog = await screen.findByRole('dialog', {
      name: 'Delete “Oat / milk”?',
    });
    expect(
      within(dialog).getByText(
        'It will no longer be suggested when adding items.',
      ),
    ).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(rowNames()).toEqual(['Milk', 'Tea']));
    const call = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit).method === 'DELETE',
    ) as [string, RequestInit];
    expect(call[0]).toBe(
      `/api/suggestions/${encodeURIComponent('Oat / milk')}`,
    );
    expect(call[1].headers).toMatchObject({ 'X-Pantry-Household': 'h1' });
    expect(await db.suggestions.get('oat / milk')).toBeUndefined();
  });

  it('announces the deletion and moves focus to the next row', async () => {
    serverDeletes([saved('Milk'), saved('Tea'), saved('Zucchini')]);
    const { user } = renderPage();
    await screen.findByText('Zucchini');

    await user.click(trash('Tea'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('“Tea” deleted')).toBeInTheDocument();
    await waitFor(() => expect(trash('Zucchini')).toHaveFocus());
  });

  it('moves focus to the previous row when the last row is deleted', async () => {
    serverDeletes([saved('Milk'), saved('Tea')]);
    const { user } = renderPage();
    await screen.findByText('Tea');

    await user.click(trash('Tea'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(trash('Milk')).toHaveFocus());
  });

  it('moves focus to the search field when no row is left in the results', async () => {
    serverDeletes([saved('Milk'), saved('Tea')]);
    const { user } = renderPage();
    await screen.findByText('Tea');
    await user.type(screen.getByRole('searchbox'), 'tea');

    await user.click(trash('Tea'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus());
  });

  it('does nothing when the confirmation is cancelled and returns focus to the trash button', async () => {
    serverDeletes([saved('Milk')]);
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.click(trash('Milk'));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(rowNames()).toEqual(['Milk']);
    expect(requests()).toEqual(['GET /api/suggestions']);
    expect(trash('Milk')).toHaveFocus();
  });

  it('closes the confirmation on Escape and returns focus to the trash button', async () => {
    serverDeletes([saved('Milk')]);
    const { user } = renderPage();
    await screen.findByText('Milk');
    await user.click(trash('Milk'));
    const dialog = await screen.findByRole('dialog');

    fireEvent(dialog, new Event('cancel', { cancelable: true }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trash('Milk')).toHaveFocus();
  });

  it('blocks deleting a name that is on a list, names the lists, and sends no request', async () => {
    serverDeletes([saved('Milk')]);
    await putList('a', 'Zoo party');
    await putList('b', 'Market');
    await putList('c', 'Gone', '2026-03-01T00:00:00.000Z');
    await putItem('i1', 'a', 'Milk');
    await putItem('i2', 'b', 'milk', { crossedOffAt: USED });
    await putItem('i3', 'c', 'Milk');
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.click(trash('Milk'));

    const dialog = await screen.findByRole('dialog', {
      name: '“Milk” can’t be deleted',
    });
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((entry) => entry.textContent),
    ).toEqual(['Market', 'Zoo party']);
    expect(
      within(dialog)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/lists/b', '/lists/a']);
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    expect(requests()).toEqual(['GET /api/suggestions']);
  });

  it('links each list the local check finds by its name and id, sorted by name', async () => {
    serverDeletes([saved('jjj')]);
    await putList('id-zeta', 'Zeta');
    await putList('id-alpha', 'Alpha');
    await putItem('i1', 'id-zeta', 'jjj');
    await putItem('i2', 'id-alpha', 'jjj');
    const { user } = renderPage();
    await screen.findByText('jjj');

    await user.click(trash('jjj'));

    const dialog = await screen.findByRole('dialog');
    const links = within(dialog).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Alpha', 'Zeta']);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/lists/id-alpha',
      '/lists/id-zeta',
    ]);
  });

  it('follows a list link: closes the dialog and opens the list with the item name in router state', async () => {
    serverDeletes([saved('Milk')]);
    await putList('a', 'Market');
    await putItem('i1', 'a', 'Milk');
    const { user } = renderPage();
    await screen.findByText('Milk');
    await user.click(trash('Milk'));
    const dialog = await screen.findByRole('dialog');

    await user.click(within(dialog).getByRole('link', { name: 'Market' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Opened list a highlighting Milk')).toBeVisible();
  });

  it('keeps the list links reachable by keyboard after the Close button', async () => {
    serverDeletes([saved('Milk')]);
    await putList('a', 'Market');
    await putItem('i1', 'a', 'Milk');
    const { user } = renderPage();
    await screen.findByText('Milk');
    await user.click(trash('Milk'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();

    await user.tab({ shift: true });

    expect(within(dialog).getByRole('link', { name: 'Market' })).toHaveFocus();
  });

  it('closes the blocked dialog and returns focus to the trash button', async () => {
    serverDeletes([saved('Milk')]);
    await putList('a', 'Market');
    await putItem('i1', 'a', 'Milk');
    const { user } = renderPage();
    await screen.findByText('Milk');
    await user.click(trash('Milk'));

    await user.click(await screen.findByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trash('Milk')).toHaveFocus();
    expect(rowNames()).toEqual(['Milk']);
  });

  it('ignores removed items and deleted lists when checking', async () => {
    serverDeletes([saved('Milk')]);
    await putList('a', 'Market');
    await putItem('i1', 'a', 'Milk', { deletedAt: USED });
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.click(trash('Milk'));

    expect(
      await screen.findByRole('dialog', { name: 'Delete “Milk”?' }),
    ).toBeVisible();
  });

  it('shows the server lists when the server answers 409', async () => {
    serverDeletes([saved('Milk')], () =>
      json(409, {
        error: {
          code: 'name_in_use',
          message: 'in use',
          details: {
            code: 'nameInUse',
            lists: [
              { id: 'server-costco', name: 'Costco' },
              { id: 'server-market', name: 'Market' },
            ],
          },
        },
      }),
    );
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.click(trash('Milk'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog', {
      name: '“Milk” can’t be deleted',
    });
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((entry) => entry.textContent),
    ).toEqual(['Costco', 'Market']);
    expect(
      within(dialog)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/lists/server-costco', '/lists/server-market']);
    expect(rowNames()).toEqual(['Milk']);
  });

  it('treats 404 as already deleted', async () => {
    serverDeletes([saved('Milk'), saved('Tea')], () =>
      json(404, { error: { code: 'not_found' } }),
    );
    const { user } = renderPage();
    await screen.findByText('Tea');

    await user.click(trash('Milk'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(rowNames()).toEqual(['Tea']));
    expect(screen.getByText('“Milk” deleted')).toBeInTheDocument();
  });

  it('shows an alert and keeps the row when the delete fails', async () => {
    serverDeletes([saved('Milk')], () => json(500));
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.click(trash('Milk'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    expect(
      await screen.findByText('Could not delete “Milk”. Please try again.'),
    ).toHaveAttribute('role', 'alert');
    expect(rowNames()).toEqual(['Milk']);
    expect(trash('Milk')).toHaveAttribute('aria-disabled', 'false');
  });

  it('disables that row’s button while its delete is in flight', async () => {
    let finish: (response: Response) => void = () => undefined;
    serverDeletes(
      [saved('Milk'), saved('Tea')],
      () => new Promise<Response>((resolve) => (finish = resolve)),
    );
    const { user } = renderPage();
    await screen.findByText('Tea');

    await user.click(trash('Milk'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(trash('Milk')).toHaveAttribute('aria-disabled', 'true'),
    );
    expect(trash('Tea')).toHaveAttribute('aria-disabled', 'false');
    await act(async () => finish(new Response(null, { status: 204 })));
    await waitFor(() => expect(rowNames()).toEqual(['Tea']));
  });

  it('does not bring a deleted name back from a removed item', async () => {
    serverDeletes([saved('Milk'), saved('Tea')]);
    await putList('a', 'Market');
    await putItem('i1', 'a', 'Milk', { deletedAt: USED });
    const { user } = renderPage();
    await screen.findByText('Tea');

    await user.click(trash('Milk'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(rowNames()).toEqual(['Tea']));
    expect(screen.queryByText('Milk')).toBeNull();
  });

  it('also forgets the name preserved for this household', async () => {
    serverDeletes([saved('Milk')]);
    await preserve('milk');
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.click(trash('Milk'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(db.preservedNames.count()).resolves.toBe(0));
  });
});

describe('ManageItemsPage accessibility', () => {
  it('has a level-one heading, a labelled search, a named list and a way back', async () => {
    serverHas(saved('Milk'));
    renderPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Manage items' }),
    ).toBeVisible();
    expect(
      await screen.findByRole('searchbox', { name: 'Search items' }),
    ).toBeVisible();
    expect(screen.getByRole('list', { name: 'Items' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Back' })).toBeVisible();
  });

  it('returns to the lists screen from the back button', async () => {
    const { user } = renderPage();
    await screen.findByRole('heading', { name: 'Manage items' });

    await user.click(screen.getByRole('button', { name: 'Back' }));

    expect(screen.getByText('Lists screen')).toBeVisible();
  });

  it('can be used by keyboard alone: back, search, clear, then a name and its delete button', async () => {
    serverHas(saved('Milk'));
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.tab();
    expect(screen.getByRole('button', { name: 'Back' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('searchbox')).toHaveFocus();
    await user.keyboard('mi');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Clear search' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('searchbox')).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Rename Milk' })).toHaveFocus();
    await user.tab();
    expect(trash('Milk')).toHaveFocus();
  });

  it('has no axe violations with names and a search term', async () => {
    serverHas(saved('Crème'), saved('Creme'), saved('Milk'));
    const { user, container } = renderPage();
    await screen.findByText('Milk');
    await user.type(screen.getByRole('searchbox'), 'cre');

    const results = await axe.run(container, axeOptions);

    expect(results.violations).toEqual([]);
  });

  it('has no axe violations in the stale state with a retry button', async () => {
    respondWith(() => json(500));
    await cache(saved('Milk'));
    const { container } = renderPage();
    await screen.findByText(/may be out of date/);

    const results = await axe.run(container, axeOptions);

    expect(results.violations).toEqual([]);
  });

  it('has no axe violations with the confirmation open', async () => {
    serverHas(saved('Milk'));
    const { user, container } = renderPage();
    await screen.findByText('Milk');
    await user.click(trash('Milk'));
    await screen.findByRole('dialog');

    const results = await axe.run(container, axeOptions);

    expect(results.violations).toEqual([]);
  });

  it('has no axe violations with the blocked dialog open', async () => {
    serverHas(saved('Milk'));
    await putList('a', 'Market');
    await putItem('i1', 'a', 'Milk');
    const { user, container } = renderPage();
    await screen.findByText('Milk');
    await user.click(trash('Milk'));
    await screen.findByRole('dialog');

    const results = await axe.run(container, axeOptions);

    expect(results.violations).toEqual([]);
  });
});

describe('ManageItemsPage rename', () => {
  const renameButton = (name: string) =>
    screen.getByRole('button', { name: `Rename ${name}` });

  const field = (name: string) =>
    screen.getByRole('textbox', { name: `New name for ${name}` });

  /** Serves the suggestions on GET and answers every PATCH with `onPatch`. */
  const serverRenames = (suggestions: Suggestion[], onPatch: Handler) =>
    respondWith((path, init) =>
      init?.method === 'PATCH'
        ? onPatch(path, init)
        : json(200, { suggestions }),
    );

  async function edit(name: string, typed: string) {
    const view = renderPage();
    await screen.findByText(name);
    await view.user.click(renameButton(name));
    await view.user.clear(field(name));
    await view.user.type(field(name), `${typed}{Enter}`);
    return view;
  }

  it('saves the new name, shows it and focuses it', async () => {
    serverRenames([saved('Mlik', 3)], () =>
      json(200, { suggestion: saved('Milk', 3) }),
    );

    await edit('Mlik', '  Milk ');

    await waitFor(() => expect(renameButton('Milk')).toHaveFocus());
    expect(rowNames()).toEqual(['Milk']);
    expect(screen.getByText('“Mlik” renamed to “Milk”')).toBeInTheDocument();
    expect(requests()).toContain('PATCH /api/suggestions/Mlik');
    const [, init] = fetchMock.mock.calls.find(
      ([, options]) => (options as RequestInit).method === 'PATCH',
    ) as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify({ name: 'Milk' }));
    expect(init.headers).toMatchObject({ 'X-Pantry-Household': 'h1' });
  });

  it('sends and announces the title-cased name for a lower-case typed name', async () => {
    serverRenames([saved('Milk', 3)], () =>
      json(200, { suggestion: saved('Whole Milk', 3) }),
    );

    await edit('Milk', 'whole  milk');

    expect(
      await screen.findByText('“Milk” renamed to “Whole Milk”'),
    ).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls.find(
      ([, options]) => (options as RequestInit).method === 'PATCH',
    ) as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify({ name: 'Whole Milk' }));
  });

  it('keeps the editor open and names the lists that already hold the new name', async () => {
    serverRenames([saved('Mlik')], () =>
      json(409, {
        error: {
          code: 'name_on_list',
          message: 'The new name is already on a list.',
          details: {
            code: 'nameOnList',
            lists: [
              { id: 'l2', name: 'Weekly' },
              { id: 'l1', name: 'Party' },
            ],
          },
        },
      }),
    );

    await edit('Mlik', 'Milk');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '“Milk” is already on: Party, Weekly.',
    );
    expect(field('Mlik')).toHaveValue('Milk');
    expect(await db.suggestions.get('mlik')).toBeDefined();
  });

  it('reports a failed save and keeps the old name', async () => {
    serverRenames([saved('Mlik')], () => json(500));

    await edit('Mlik', 'Milk');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not rename “Mlik”. Please try again.',
    );
    expect(await db.suggestions.get('mlik')).toBeDefined();
  });

  it('says so when the server has no saved name to rename', async () => {
    serverRenames([saved('Mlik')], () => json(404));

    await edit('Mlik', 'Milk');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '“Mlik” isn’t saved for your household yet, so it can’t be renamed.',
    );
  });

  it('rejects a blank name without a request', async () => {
    serverRenames([saved('Milk')], () => json(500));

    await edit('Milk', '   ');

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(requests().filter((r) => r.startsWith('PATCH'))).toEqual([]);
  });

  it('closes without a request when the typed text equals the saved name', async () => {
    serverRenames([saved('Milk')], () => json(500));

    await edit('Milk', '  Milk ');

    await waitFor(() => expect(renameButton('Milk')).toHaveFocus());
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(requests().filter((r) => r.startsWith('PATCH'))).toEqual([]);
  });

  it('sends and announces nothing when the typed lower-case text title-cases to the saved name', async () => {
    serverRenames([saved('Milk')], () => json(500));

    await edit('Milk', 'milk');

    await waitFor(() => expect(renameButton('Milk')).toHaveFocus());
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText(/renamed to/)).toBeNull();
    expect(requests().filter((r) => r.startsWith('PATCH'))).toEqual([]);
  });

  it('still renames when only the case changes to upper case', async () => {
    serverRenames([saved('Milk')], () =>
      json(200, { suggestion: saved('MILK') }),
    );

    await edit('Milk', 'MILK');

    await waitFor(() =>
      expect(requests()).toContain('PATCH /api/suggestions/Milk'),
    );
    const [, init] = fetchMock.mock.calls.find(
      ([, options]) => (options as RequestInit).method === 'PATCH',
    ) as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify({ name: 'MILK' }));
  });

  it('closes without a request on Escape and returns focus to the name', async () => {
    serverRenames([saved('Milk')], () => json(500));
    const { user } = renderPage();
    await screen.findByText('Milk');
    await user.click(renameButton('Milk'));

    await user.type(field('Milk'), 'x{Escape}');

    expect(renameButton('Milk')).toHaveFocus();
    expect(requests().filter((r) => r.startsWith('PATCH'))).toEqual([]);
  });

  it('does not open the editor offline', async () => {
    setOnline(false);
    await cache(saved('Milk'));
    const { user } = renderPage();
    await screen.findByText('Milk');

    await user.click(renameButton('Milk'));

    expect(renameButton('Milk')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
