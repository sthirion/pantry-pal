import 'fake-indexeddb/auto';
import { act, render, screen, within } from '@testing-library/react';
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
  it('shows an empty state that invites creating a list', async () => {
    renderPage();

    expect(await screen.findByText(/No lists yet/)).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Add new list' }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('New list name')).not.toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('reveals and focuses the form, preserving a draft when collapsed', async () => {
    const user = userEvent.setup();
    renderPage();
    const add = await screen.findByRole('button', { name: 'Add new list' });

    expect(add).toHaveAttribute('title', 'Add new list');
    await user.click(add);
    const input = screen.getByLabelText('New list name');
    expect(add).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveFocus();
    await user.type(input, 'Market');
    await user.click(add);
    expect(input).not.toBeVisible();
    await user.click(add);
    expect(input).toBeVisible();
    expect(input).toHaveValue('Market');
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

  it('links to the Manage items page', async () => {
    renderPage();

    expect(
      await screen.findByRole('link', { name: 'Manage items' }),
    ).toHaveAttribute('href', '/manage-items');
  });

  it('creates a list at once, queues it, and clears the field', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/No lists yet/);

    await user.click(screen.getByRole('button', { name: 'Add new list' }));
    await user.type(
      screen.getByLabelText('New list name'),
      '  Hardware   Store ',
    );
    await user.click(screen.getByRole('button', { name: 'Create list' }));

    expect(
      await screen.findByRole('link', { name: /Hardware Store/ }),
    ).toBeVisible();
    expect(screen.getByLabelText('New list name')).toHaveValue('');
    expect(await outbox()).toMatchObject([
      { kind: 'putList', body: { name: 'Hardware Store' } },
    ]);
  });

  it('keeps the draft and reports a local save failure', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/No lists yet/);
    await user.click(screen.getByRole('button', { name: 'Add new list' }));
    await user.type(screen.getByLabelText('New list name'), 'Market');
    const save = vi
      .spyOn(db.lists, 'put')
      .mockRejectedValueOnce(new Error('save failed'));

    await user.click(screen.getByRole('button', { name: 'Create list' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save this list name. Please try again.',
    );
    expect(screen.getByLabelText('New list name')).toHaveValue('Market');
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

      await user.click(screen.getByRole('button', { name: 'Add new list' }));
      await user.type(screen.getByLabelText('New list name'), text);
      await user.click(screen.getByRole('button', { name: 'Create list' }));

      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(screen.getByLabelText('New list name')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(await db.lists.count()).toBe(1);
      expect(await outbox()).toEqual([]);
    },
  );

  it('accepts a 100-character name', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/No lists yet/);

    await user.click(screen.getByRole('button', { name: 'Add new list' }));
    await user.type(screen.getByLabelText('New list name'), 'a'.repeat(100));
    await user.click(screen.getByRole('button', { name: 'Create list' }));

    expect(await db.lists.count()).toBe(1);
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
