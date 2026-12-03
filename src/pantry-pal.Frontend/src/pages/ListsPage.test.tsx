import 'fake-indexeddb/auto';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ListsPage } from './ListsPage';
import { clearAllStores, db } from '../services/db';
import { saveItem, saveList } from '../services/mutations';

vi.mock('../services/sync-engine', () => ({
  syncEngine: { flush: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../hooks/useSession', () => ({
  useSession: () => ({
    status: 'signedIn',
    me: {
      user: { id: 'u1', name: 'Sam', email: 's@example.com' },
      household: { id: 'h1', name: 'The Smiths' },
    },
  }),
}));

beforeEach(async () => {
  await clearAllStores();
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <ListsPage />
    </MemoryRouter>,
  );

const seed = async (...names: string[]) => {
  for (const name of names) await saveList(name, `id-${name}`);
  await db.outbox.clear();
};

const outbox = async () => (await db.outbox.toArray()).map((e) => e.mutation);

describe('ListsPage', () => {
  it('shows an empty state with the inline add row always visible', async () => {
    renderPage();

    expect(await screen.findByText(/No lists yet/)).toBeVisible();
    expect(screen.getByLabelText('Add a list')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add list' })).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('has no plus button in the title bar and no dialog', async () => {
    const { container } = renderPage();
    await screen.findByLabelText('Add a list');

    expect(
      container.querySelector('.lists-title-bar button'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Add new list' }),
    ).not.toBeInTheDocument();
  });

  it('shows the add row above the list rows', async () => {
    await seed('Market');
    renderPage();

    const input = await screen.findByLabelText('Add a list');
    const rows = screen.getByRole('list');

    expect(
      input.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('does not show the add row while loading or after a load error', async () => {
    const spy = vi
      .spyOn(db.lists, 'toArray')
      .mockRejectedValue(new Error('boom'));
    renderPage();

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByLabelText('Add a list')).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('orders lists case-insensitively and counts items not crossed off', async () => {
    await seed('pharmacy', 'Garden Center', 'Market');
    await saveItem('id-Market', { name: 'milk', crossedOff: false });
    await saveItem('id-Market', { name: 'eggs', crossedOff: false });
    await saveItem('id-Market', { name: 'bread', crossedOff: true });
    renderPage();

    const rows = await screen.findAllByRole('listitem');

    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByRole('link')).toHaveAccessibleName(
      'pharmacy no items left',
    );
    expect(within(rows[1]!).getByRole('link')).toHaveAccessibleName(
      'Garden Center no items left',
    );
    expect(within(rows[2]!).getByRole('link')).toHaveAccessibleName(
      'Market 2 items left',
    );
  });

  it('uses the singular for one remaining item and ignores deleted items', async () => {
    await seed('Market');
    const kept = await saveItem('id-Market', {
      name: 'milk',
      crossedOff: false,
    });
    expect(kept).toBeTruthy();
    const gone = await saveItem('id-Market', {
      name: 'eggs',
      crossedOff: false,
    });
    await db.items.update(gone, { deletedAt: new Date().toISOString() });
    renderPage();

    expect(
      await screen.findByRole('link', { name: 'Market 1 item left' }),
    ).toBeVisible();
  });

  it('links each list to its list screen', async () => {
    await seed('Market');
    renderPage();

    expect(await screen.findByRole('link', { name: /Market/ })).toHaveAttribute(
      'href',
      '/lists/id-Market',
    );
  });

  it('has no link to the Manage items page', async () => {
    renderPage();
    await screen.findByLabelText('Add a list');

    expect(
      screen.queryByRole('link', { name: 'Manage items' }),
    ).not.toBeInTheDocument();
  });

  it('creates a list at once, queues it, clears the field, keeps focus and announces it', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/No lists yet/);

    await user.type(screen.getByLabelText('Add a list'), '  Hardware   Store ');
    await user.click(screen.getByRole('button', { name: 'Add list' }));

    expect(
      await screen.findByRole('link', { name: /Hardware Store/ }),
    ).toBeVisible();
    expect(screen.getByLabelText('Add a list')).toHaveValue('');
    expect(screen.getByLabelText('Add a list')).toHaveFocus();
    expect(screen.getByText('List “Hardware Store” added')).toBeInTheDocument();
    expect(await outbox()).toMatchObject([
      { kind: 'putList', body: { name: 'Hardware Store' } },
    ]);
  });

  it('creates a list when Enter is pressed in the field', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/No lists yet/);

    await user.type(screen.getByLabelText('Add a list'), 'Market{Enter}');

    expect(await screen.findByRole('link', { name: /Market/ })).toBeVisible();
    expect(screen.getByLabelText('Add a list')).toHaveFocus();
  });

  it('keeps the draft and reports a local save failure', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/No lists yet/);
    await user.type(screen.getByLabelText('Add a list'), 'Market');
    const save = vi
      .spyOn(db.lists, 'put')
      .mockRejectedValueOnce(new Error('save failed'));

    await user.click(screen.getByRole('button', { name: 'Add list' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save this list name. Please try again.',
    );
    expect(screen.getByLabelText('Add a list')).toHaveValue('Market');
    save.mockRestore();
  });

  it.each([
    ['an empty name', '   ', 'Enter a list name.'],
    ['a name over 100 characters', 'a'.repeat(101), 'at most 100 characters'],
    [
      'a duplicate ignoring case and spacing',
      '  market ',
      'already have a list',
    ],
  ])(
    'shows an inline error and creates nothing for %s',
    async (_c, text, message) => {
      await seed('Market');
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('link', { name: /Market/ });

      await user.type(screen.getByLabelText('Add a list'), text);
      await user.click(screen.getByRole('button', { name: 'Add list' }));

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(message);
      const input = screen.getByLabelText('Add a list');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAttribute('aria-describedby', alert.id);
      expect(input).toHaveFocus();
      expect(await db.lists.count()).toBe(1);
      expect(await outbox()).toEqual([]);
    },
  );

  it('accepts a 100-character name', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/No lists yet/);

    await user.type(screen.getByLabelText('Add a list'), 'a'.repeat(100));
    await user.click(screen.getByRole('button', { name: 'Add list' }));

    await waitFor(async () => expect(await db.lists.count()).toBe(1));
  });

  it('shows no rename or delete controls on list rows', async () => {
    await seed('Market');
    renderPage();
    await screen.findByRole('link', { name: /Market/ });
    expect(
      screen.queryByRole('button', { name: 'Rename Market' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Delete Market' }),
    ).not.toBeInTheDocument();
  });

  it('updates live when the local store changes', async () => {
    renderPage();
    await screen.findByText(/No lists yet/);

    await act(async () => {
      await saveList('Market', 'x');
    });

    expect(await screen.findByRole('link', { name: /Market/ })).toBeVisible();
  });

  it('shows an error when the local store cannot be read', async () => {
    const spy = vi
      .spyOn(db.lists, 'toArray')
      .mockRejectedValue(new Error('boom'));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load your lists',
    );
    spy.mockRestore();
  });
});
