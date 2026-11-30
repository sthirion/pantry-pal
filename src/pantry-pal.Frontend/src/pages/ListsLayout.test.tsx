import 'fake-indexeddb/auto';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemsPage } from './ItemsPage';
import { ListsLayout } from './ListsLayout';
import { ListsPage } from './ListsPage';
import { clearAllStores, db, setMeta } from '../services/db';
import { saveItem, saveList } from '../services/mutations';

vi.mock('../services/sync-engine', () => ({
  syncEngine: { flush: vi.fn().mockResolvedValue(undefined) },
}));

const MARKET = 'id-Market';

let width = 1024;
const resizeListeners = new Set<() => void>();

const stubViewport = (initialWidth: number) => {
  width = initialWidth;
  vi.stubGlobal('matchMedia', (query: string) => {
    const minWidth = Number(/min-width: (\d+)px/.exec(query)?.[1]);
    return {
      get matches() {
        return width >= minWidth;
      },
      addEventListener: (_type: string, listener: () => void) =>
        resizeListeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        resizeListeners.delete(listener),
    };
  });
};

const resizeTo = (next: number) =>
  act(() => {
    width = next;
    resizeListeners.forEach((listener) => listener());
  });

beforeEach(async () => {
  resizeListeners.clear();
  await clearAllStores();
  await setMeta('householdId', 'h1');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Location() {
  const { pathname } = useLocation();
  return <output aria-label="Current path">{pathname}</output>;
}

function History() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => void navigate(-1)}>
        History back
      </button>
      <button type="button" onClick={() => void navigate(1)}>
        History forward
      </button>
    </>
  );
}

const renderLayout = (path: string, viewport = 1024) => {
  stubViewport(viewport);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Location />
      <History />
      <Routes>
        <Route element={<ListsLayout />}>
          <Route path="/lists" element={<ListsPage />} />
          <Route path="/lists/:listId" element={<ItemsPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
};

const seed = async () => {
  await saveList('Garden', 'id-Garden');
  await saveList('Market', MARKET);
  await saveItem(MARKET, { name: 'milk', crossedOff: false });
  await saveItem('id-Garden', { name: 'seeds', crossedOff: false });
  await db.outbox.clear();
};

const path = () => screen.getByLabelText('Current path').textContent;
const listsPane = () => screen.getByRole('region', { name: 'Lists' });
const openPane = () => screen.getByRole('region', { name: 'Open list' });
const listLink = (name: string) =>
  within(listsPane()).findByRole('link', { name: new RegExp(`^${name}`) });
const backLink = () => screen.queryByRole('link', { name: 'Back to lists' });
const announcer = () =>
  document.querySelector<HTMLElement>('[role="status"][aria-live="polite"]');

const expectStablePanes = () => {
  expect(screen.getAllByRole('main')).toHaveLength(1);
  expect(screen.getAllByRole('region')).toHaveLength(2);
  expect(listsPane()).toBeInTheDocument();
  expect(openPane()).toBeInTheDocument();
  expect(
    within(listsPane()).getByRole('heading', { level: 1, name: 'Lists' }),
  ).toBeVisible();
  expect(
    within(openPane()).getByRole('heading', { level: 2, name: 'Open list' }),
  ).toBeInTheDocument();
};

describe('ListsLayout breakpoint', () => {
  it('shows one screen at a time at 1,023 px', async () => {
    await seed();
    renderLayout('/lists/id-Market', 1023);

    expect(
      await screen.findByRole('link', { name: 'Back to lists' }),
    ).toBeVisible();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /^Garden/ }),
    ).not.toBeInTheDocument();
  });

  it('shows the lists and the open list together at 1,024 px', async () => {
    await seed();
    renderLayout('/lists/id-Market', 1024);

    expect(await listLink('Garden')).toBeVisible();
    expect(
      await within(openPane()).findByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
  });

  it('keeps the narrow lists screen without panes at 1,023 px', async () => {
    await seed();
    renderLayout('/lists', 1023);

    expect(await screen.findByRole('link', { name: /^Market/ })).toBeVisible();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(screen.queryByText('Select a list')).not.toBeInTheDocument();
  });
});

describe('ListsLayout wide panes', () => {
  it('names two pane landmarks inside a single main landmark', async () => {
    await seed();
    renderLayout('/lists/id-Market');
    await listLink('Garden');

    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(
      within(listsPane()).getByRole('heading', { level: 1, name: 'Lists' }),
    ).toBeVisible();
    expect(
      await within(openPane()).findByRole('heading', {
        level: 1,
        name: 'Market',
      }),
    ).toBeVisible();
  });

  it('selects nothing on /lists and keeps the URL', async () => {
    await seed();
    renderLayout('/lists');
    await listLink('Garden');

    expectStablePanes();
    expect(
      within(openPane()).getByRole('heading', { name: 'Select a list' }),
    ).toBeVisible();
    expect(
      within(openPane()).getByText('Select a list to see its items.'),
    ).toBeVisible();
    expect(
      within(listsPane()).queryByRole('link', { current: 'page' }),
    ).not.toBeInTheDocument();
    expect(path()).toBe('/lists');
  });

  it('selects the list of a direct URL and marks it as current', async () => {
    await seed();
    renderLayout('/lists/id-Garden');

    expect(await listLink('Garden')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /^Market/ })).not.toHaveAttribute(
      'aria-current',
    );
    expect(
      await within(openPane()).findByRole('button', {
        name: 'Cross off seeds',
      }),
    ).toBeVisible();
  });

  it('switches lists by keyboard without a reload, keeping focus and announcing politely', async () => {
    await seed();
    const user = userEvent.setup();
    renderLayout('/lists');
    const market = await listLink('Market');
    const garden = await listLink('Garden');

    const liveRegion = announcer();
    expect(liveRegion).toBeInTheDocument();
    expect(liveRegion).toBeEmptyDOMElement();

    garden.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Showing list Garden')).toBeInTheDocument();
    market.focus();
    await user.keyboard('{Enter}');

    expect(await screen.findByText('Showing list Market')).toBeInTheDocument();
    expect(announcer()).toBe(liveRegion);
    expect(liveRegion).toHaveTextContent(/^Showing list Market$/);
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');
    expect(liveRegion).toHaveAttribute('aria-atomic', 'true');
    expect(liveRegion).not.toHaveAttribute('aria-live', 'assertive');
    expect(liveRegion?.closest('[role="alert"]')).toBeNull();
    expect(liveRegion).not.toContainElement(
      document.activeElement as HTMLElement,
    );
    expect(
      await within(openPane()).findByRole('heading', { name: 'Market' }),
    ).toBeVisible();
    expect(path()).toBe('/lists/id-Market');
    expect(market).toBeInTheDocument();
    expect(market).toHaveFocus();
    expect(market).toBeVisible();
    expect(listsPane()).toContainElement(document.activeElement as HTMLElement);
    expect(market).toHaveAttribute('aria-current', 'page');
  });

  it('selects the same list and stays silent after a direct URL refresh', async () => {
    await seed();
    const first = renderLayout('/lists/id-Garden');
    await within(openPane()).findByRole('button', { name: 'Cross off seeds' });
    first.unmount();

    renderLayout('/lists/id-Garden');

    expect(await listLink('Garden')).toHaveAttribute('aria-current', 'page');
    expect(
      await within(openPane()).findByRole('button', {
        name: 'Cross off seeds',
      }),
    ).toBeVisible();
    expect(path()).toBe('/lists/id-Garden');
    expect(announcer()).toBeEmptyDOMElement();
  });

  it('does not announce a list opened from a direct URL', async () => {
    await seed();
    renderLayout('/lists/id-Market');
    await within(openPane()).findByRole('heading', { name: 'Market' });

    expect(screen.queryByText(/Showing list/)).not.toBeInTheDocument();
  });

  it('moves through earlier selections with Back and Forward', async () => {
    await seed();
    const user = userEvent.setup();
    renderLayout('/lists');
    await user.click(await listLink('Garden'));
    await user.click(await listLink('Market'));
    expect(path()).toBe('/lists/id-Market');

    await user.click(screen.getByRole('button', { name: 'History back' }));
    expect(path()).toBe('/lists/id-Garden');
    expect(
      await within(openPane()).findByRole('heading', { name: 'Garden' }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'History back' }));
    expect(path()).toBe('/lists');
    expect(
      within(openPane()).getByRole('heading', { name: 'Select a list' }),
    ).toBeVisible();
    expect(
      within(listsPane()).queryByRole('link', { current: 'page' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'History forward' }));
    expect(path()).toBe('/lists/id-Garden');
  });

  it('hides Back to lists while the list loads', async () => {
    await seed();
    renderLayout('/lists/id-Market');

    expect(backLink()).not.toBeInTheDocument();
    expectStablePanes();
    await within(openPane()).findByRole('heading', { name: 'Market' });
    expectStablePanes();
  });

  it('names the open pane while the lists load and when nothing is selected', async () => {
    renderLayout('/lists');

    expectStablePanes();
    expect(await screen.findByText(/No lists yet/)).toBeVisible();
    expectStablePanes();
  });

  it('shows the same lists and a missing-list message for a list that is not in this household', async () => {
    await seed();
    renderLayout('/lists/id-Foreign');

    expect(await within(openPane()).findByRole('alert')).toHaveTextContent(
      'This list no longer exists.',
    );
    expectStablePanes();
    expect(
      within(openPane()).queryByRole('heading', { level: 1 }),
    ).not.toBeInTheDocument();
    expect(
      within(openPane()).queryByRole('button', { name: /^Cross off/ }),
    ).not.toBeInTheDocument();
    expect(await listLink('Market')).not.toHaveAttribute('aria-current');
    expect(path()).toBe('/lists/id-Foreign');
  });

  it('shows the missing-list message beside an empty lists pane when there is no local data', async () => {
    renderLayout('/lists/id-Market');

    expect(await within(openPane()).findByRole('alert')).toHaveTextContent(
      'This list no longer exists.',
    );
    expect(await screen.findByText(/No lists yet/)).toBeVisible();
    expectStablePanes();
    expect(announcer()).toBeEmptyDOMElement();
  });

  it('hides Back to lists when the list cannot be read', async () => {
    await seed();
    vi.spyOn(db.lists, 'get').mockRejectedValue(new Error('boom'));
    renderLayout('/lists/id-Market');

    expect(await within(openPane()).findByRole('alert')).toHaveTextContent(
      'Could not load this list',
    );
    expectStablePanes();
    expect(backLink()).not.toBeInTheDocument();
  });

  it('keeps the URL and hides Back to lists for a missing list', async () => {
    await seed();
    renderLayout('/lists/missing');

    expect(await within(openPane()).findByRole('alert')).toHaveTextContent(
      'This list no longer exists.',
    );
    expectStablePanes();
    expect(backLink()).not.toBeInTheDocument();
    expect(path()).toBe('/lists/missing');
    expect(
      within(listsPane()).queryByRole('link', { current: 'page' }),
    ).not.toBeInTheDocument();
  });

  it('shows a loading status without the empty state, and selects nothing', async () => {
    renderLayout('/lists');

    expect(screen.getByText('Loading…')).toBeVisible();
    expect(screen.queryByText(/No lists yet/)).not.toBeInTheDocument();
    expect(await screen.findByText(/No lists yet/)).toBeVisible();
    expect(path()).toBe('/lists');
    expect(
      within(openPane()).getByRole('heading', { name: 'Select a list' }),
    ).toBeVisible();
  });

  it('shows the lists load error once and selects nothing', async () => {
    await seed();
    vi.spyOn(db.lists, 'toArray').mockRejectedValue(new Error('boom'));
    renderLayout('/lists/id-Market');

    expect(
      await screen.findAllByText(/Could not load your lists/),
    ).toHaveLength(1);
    expect(path()).toBe('/lists/id-Market');
  });

  it('creates a list from the left pane', async () => {
    const user = userEvent.setup();
    renderLayout('/lists');
    await screen.findByText(/No lists yet/);

    await user.click(
      within(listsPane()).getByRole('button', { name: 'Add new list' }),
    );
    await user.type(screen.getByLabelText('New list name'), 'Hardware');
    await user.click(screen.getByRole('button', { name: 'Create list' }));

    expect(await listLink('Hardware')).toBeVisible();
    expect(path()).toBe('/lists');
  });

  it('returns to /lists without selecting another list when the selected list is deleted', async () => {
    await seed();
    const user = userEvent.setup();
    renderLayout('/lists/id-Market');
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Market' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete list' }));

    expect(
      await within(openPane()).findByRole('heading', { name: 'Select a list' }),
    ).toBeVisible();
    expect(path()).toBe('/lists');
    expect(
      within(listsPane()).queryByRole('link', { current: 'page' }),
    ).not.toBeInTheDocument();
    expect(
      within(listsPane()).getByRole('heading', { name: 'Lists' }),
    ).toHaveFocus();
  });

  it('keeps the URL and shows the missing-list message when another member deletes the selected list', async () => {
    await seed();
    renderLayout('/lists/id-Market');
    await within(openPane()).findByRole('heading', { name: 'Market' });

    await act(async () => {
      await db.lists.update(MARKET, { deletedAt: '2026-01-02T00:00:00.000Z' });
    });

    expect(await within(openPane()).findByRole('alert')).toHaveTextContent(
      'This list no longer exists.',
    );
    expect(path()).toBe('/lists/id-Market');
    expect(
      within(listsPane()).queryByRole('link', { name: /^Market/ }),
    ).not.toBeInTheDocument();
  });

  it('releases the wake lock when the open list is left', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockResolvedValue({ release });
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request },
      configurable: true,
    });
    await seed();
    const user = userEvent.setup();
    renderLayout('/lists');
    await user.click(await listLink('Market'));
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith('screen'));
    expect(release).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'History back' }));

    await vi.waitFor(() => expect(release).toHaveBeenCalled());
    Reflect.deleteProperty(navigator, 'wakeLock');
  });

  it('has no axe violations', async () => {
    await seed();
    const { container } = renderLayout('/lists/id-Market');
    await within(openPane()).findByRole('button', { name: 'Cross off milk' });

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(results.violations).toEqual([]);
  });
});

describe('ListsLayout resizing', () => {
  it('keeps the URL and list data when growing across the breakpoint', async () => {
    await seed();
    renderLayout('/lists/id-Market', 1023);
    await screen.findByRole('button', { name: 'Cross off milk' });

    await resizeTo(1024);

    expect(path()).toBe('/lists/id-Market');
    expect(await listLink('Garden')).toBeVisible();
    expect(
      await within(openPane()).findByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
    expect(backLink()).not.toBeInTheDocument();
  });

  it('keeps the URL and brings back the Back link when shrinking across the breakpoint', async () => {
    await seed();
    renderLayout('/lists/id-Garden', 1024);
    await within(openPane()).findByRole('button', { name: 'Cross off seeds' });

    await resizeTo(1023);

    expect(path()).toBe('/lists/id-Garden');
    expect(
      await screen.findByRole('link', { name: 'Back to lists' }),
    ).toBeVisible();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Cross off seeds' }),
    ).toBeVisible();
  });
});
