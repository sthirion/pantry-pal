import 'fake-indexeddb/auto';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemsPage } from './ItemsPage';
import { clearAllStores, db, setMeta } from '../services/db';
import { saveItem, saveList } from '../services/mutations';

vi.mock('../services/sync-engine', () => ({
  syncEngine: { flush: vi.fn().mockResolvedValue(undefined) },
}));

const LIST = 'list-1';

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const renderPage = (listId = LIST) =>
  render(
    <MemoryRouter initialEntries={[`/lists/${listId}`]}>
      <Routes>
        <Route path="/lists/:listId" element={<ItemsPage />} />
        <Route path="/lists" element={<h1>Lists</h1>} />
      </Routes>
    </MemoryRouter>,
  );

const seed = async (
  ...items: { name: string; crossedOff?: boolean; at?: string }[]
) => {
  await saveList('Market', LIST);
  for (const { name, crossedOff = false, at } of items) {
    const id = await saveItem(LIST, { name, crossedOff });
    if (at) await db.items.update(id, { crossedOffAt: at });
  }
  await db.outbox.clear();
};

const outbox = async () => (await db.outbox.toArray()).map((e) => e.mutation);
const addField = () => screen.getByLabelText('Add an item');
const names = (list: HTMLElement) =>
  within(list)
    .getAllByRole('listitem')
    .map((li) => li.querySelector('.item-row__name')?.textContent);

describe('ItemsPage', () => {
  it('shows the list name, an empty state, and a labelled add field', async () => {
    await seed();
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Market' }),
    ).toBeVisible();
    expect(screen.getByText(/No items yet/)).toBeVisible();
    expect(addField()).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add item' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to lists' })).toHaveAttribute(
      'href',
      '/lists',
    );
    expect(screen.queryByText('Back to lists')).not.toBeInTheDocument();
    const icon = screen
      .getByRole('link', { name: 'Back to lists' })
      .querySelector('svg');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).toHaveAttribute('data-icon', 'chevron-left');
    expect(
      screen.getByRole('heading', { name: 'Market' }),
    ).not.toContainElement(screen.getByRole('link', { name: 'Back to lists' }));
  });

  it('shows a not-found message for a missing or deleted list', async () => {
    renderPage('missing');

    expect(screen.getByRole('link', { name: 'Back to lists' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /^Actions for/ }),
    ).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'no longer exists',
    );
    expect(screen.getByRole('link', { name: 'Back to lists' })).toBeVisible();
    expect(screen.queryByLabelText('Add an item')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Actions for/ }),
    ).not.toBeInTheDocument();
  });

  it('shows an error when the local store cannot be read', async () => {
    const spy = vi.spyOn(db.lists, 'get').mockRejectedValue(new Error('boom'));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load this list',
    );
    expect(screen.getByRole('link', { name: 'Back to lists' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /^Actions for/ }),
    ).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('hides the list menu when the local lists cannot be read', async () => {
    await seed();
    const spy = vi
      .spyOn(db.lists, 'toArray')
      .mockRejectedValue(new Error('boom'));
    renderPage();

    expect(
      await screen.findByText(/Could not load your lists/),
    ).toHaveAttribute('role', 'alert');
    expect(
      screen.queryByRole('button', { name: /^Actions for/ }),
    ).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('opens the list actions menu by keyboard and restores focus on Escape', async () => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    const trigger = await screen.findByRole('button', {
      name: 'Actions for Market',
    });
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(
      screen.getAllByRole('menuitem').map((item) => item.textContent),
    ).toEqual(['Rename', 'Delete', 'Add to favourites']);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('validates, normalizes and saves an in-place list rename', async () => {
    await seed();
    await saveList('Zoo', 'zoo');
    await db.outbox.clear();
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Market' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('New name for Market');
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('Market'.length);
    await user.clear(input);
    await user.type(input, ' zoo ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent('already have a list');
    expect(await outbox()).toEqual([]);
    await user.clear(input);
    await user.type(input, '  Farm   supplies  ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByRole('heading', { name: 'Farm supplies' }),
    ).toBeVisible();
    expect(await outbox()).toMatchObject([
      {
        kind: 'updateList',
        listId: LIST,
        baseListRevision: 1,
        changes: { name: 'Farm supplies' },
      },
    ]);
  });

  it('keeps the rename input and allows retry when the local write fails', async () => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Market' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('New name for Market');
    await user.clear(input);
    await user.type(input, 'Farm');
    const spy = vi
      .spyOn(db.lists, 'put')
      .mockRejectedValueOnce(new Error('storage failed'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save',
    );
    expect(input).toHaveValue('Farm');
    expect(await outbox()).toEqual([]);
    spy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'Farm' })).toBeVisible();
  });

  it.each([
    ['', 'Enter a list name'],
    ['a'.repeat(101), 'at most 100 characters'],
  ])('does not queue an invalid list rename', async (value, message) => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Market' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('New name for Market');
    await user.clear(input);
    if (value) await user.type(input, value);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(await outbox()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      await screen.findByRole('heading', { name: 'Market' }),
    ).toBeVisible();
  });

  it('confirms an empty list and cancels without changing it', async () => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Market' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(
      screen.getByRole('group', { name: 'Confirm deleting Market' }),
    ).toHaveTextContent('0 items');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((await db.lists.get(LIST))?.deletedAt).toBeNull();
    expect(await outbox()).toEqual([]);
  });

  it('closes a stale confirmation when the list is deleted elsewhere', async () => {
    await seed({ name: 'milk' });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Market' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await act(async () => {
      await db.lists.update(LIST, { deletedAt: '2026-01-02T00:00:00.000Z' });
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'no longer exists',
    );
    expect(
      screen.queryByRole('group', { name: 'Confirm deleting Market' }),
    ).not.toBeInTheDocument();
    expect(await outbox()).toEqual([]);
  });

  it('confirms the current total and preserves names before deleting', async () => {
    await seed({ name: 'milk' }, { name: 'bread', crossedOff: true });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Market' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(
      screen.getByRole('group', { name: 'Confirm deleting Market' }),
    ).toHaveTextContent('2 items');
    expect((await db.lists.get(LIST))?.deletedAt).toBeNull();
    await act(async () => {
      await saveItem(LIST, { name: 'water', crossedOff: false });
    });
    expect(await screen.findByText(/3 items/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Delete list' }));
    expect(await screen.findByRole('heading', { name: 'Lists' })).toBeVisible();
    expect(await db.preservedNames.count()).toBe(3);
    expect((await outbox()).at(-1)).toMatchObject({
      kind: 'deleteList',
      listId: LIST,
    });
  });

  it('keeps the confirmation open after a local deletion failure', async () => {
    await seed({ name: 'milk' });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Market' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const spy = vi
      .spyOn(db.preservedNames, 'bulkAdd')
      .mockRejectedValueOnce(new Error('storage failed'));
    await user.click(screen.getByRole('button', { name: 'Delete list' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not delete',
    );
    expect((await db.lists.get(LIST))?.deletedAt).toBeNull();
    expect(await outbox()).toEqual([]);
    spy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Delete list' }));
    expect(await screen.findByRole('heading', { name: 'Lists' })).toBeVisible();
  });

  it('adds an item with Enter, queues it, and keeps the field focused and empty', async () => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: 'Market' });

    await user.type(addField(), '  green   apples {Enter}');

    expect(
      await screen.findByRole('button', { name: 'Cross off Green Apples' }),
    ).toBeVisible();
    expect(addField()).toHaveValue('');
    expect(addField()).toHaveFocus();
    expect(await outbox()).toMatchObject([
      {
        kind: 'putItem',
        listId: LIST,
        body: { name: 'Green Apples', crossedOff: false },
      },
    ]);
  });

  it('adds an item with the + button and refocuses the field', async () => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: 'Market' });

    await user.type(addField(), 'apples');
    await user.click(screen.getByRole('button', { name: 'Add item' }));

    expect(
      await screen.findByRole('button', { name: 'Cross off Apples' }),
    ).toBeVisible();
    expect(addField()).toHaveFocus();
  });

  it('adds two different items', async () => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: 'Market' });

    await user.type(addField(), 'apples{Enter}');
    await user.type(addField(), 'pears{Enter}');

    await screen.findByRole('button', { name: 'Cross off Pears' });
    expect(await db.items.count()).toBe(2);
  });

  it.each([
    ['an empty name', '   ', 'Enter an item name.'],
    ['a name over 200 characters', 'a'.repeat(201), 'at most 200 characters'],
  ])(
    'shows an inline error and adds nothing for %s',
    async (_c, text, message) => {
      await seed();
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('heading', { name: 'Market' });

      await user.type(addField(), `${text}{Enter}`);

      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(addField()).toHaveAttribute('aria-invalid', 'true');
      expect(await db.items.count()).toBe(0);
      expect(await outbox()).toEqual([]);
    },
  );

  it('accepts a 200-character name', async () => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: 'Market' });

    await user.type(addField(), `${'a'.repeat(200)}{Enter}`);

    await vi.waitFor(async () => expect(await db.items.count()).toBe(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears an earlier error after a valid add', async () => {
    await seed();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: 'Market' });

    await user.type(addField(), '{Enter}');
    expect(screen.getByRole('alert')).toBeVisible();
    await user.type(addField(), 'milk{Enter}');

    await screen.findByRole('button', { name: 'Cross off Milk' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('restores a crossed-off item instead of adding a duplicate', async () => {
    await seed({ name: 'milk', crossedOff: true });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('button', { name: 'Restore milk' });

    await user.type(addField(), 'Milk{Enter}');

    expect(
      await screen.findByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
    expect(await db.items.count()).toBe(1);
    expect(await outbox()).toMatchObject([
      {
        kind: 'updateItem',
        baseItemRevision: 1,
        changes: { crossedOff: false },
      },
    ]);
  });

  it('adds nothing and highlights an active item with the same name', async () => {
    await seed({ name: 'milk' }, { name: 'eggs' });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('button', { name: 'Cross off milk' });

    await user.type(addField(), 'MILK{Enter}');

    const row = screen
      .getByRole('button', { name: 'Cross off milk' })
      .closest('li');
    expect(row).toHaveClass('item-row--highlight');
    expect(within(row as HTMLElement).getByRole('status')).toHaveTextContent(
      'Already on the list',
    );
    expect(
      screen.getByRole('button', { name: 'Cross off eggs' }).closest('li'),
    ).not.toHaveClass('item-row--highlight');
    expect(await db.items.count()).toBe(2);
    expect(await outbox()).toEqual([]);
    expect(addField()).toHaveValue('');
  });

  it('crosses an item off with strikethrough styling and restores it on a second tap', async () => {
    await seed({ name: 'bread' });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Cross off bread' }),
    );

    const crossed = await screen.findByRole('button', {
      name: 'Restore bread',
    });
    expect(crossed).toHaveAttribute('aria-pressed', 'true');
    expect(crossed.closest('li')).toHaveClass('item-row--crossed');
    expect(screen.getByRole('heading', { name: 'Crossed Off' })).toBeVisible();
    expect((await outbox())[0]).toHaveProperty('changes', { crossedOff: true });

    await user.click(crossed);

    const back = await screen.findByRole('button', {
      name: 'Cross off bread',
    });
    expect(back).toHaveAttribute('aria-pressed', 'false');
    expect(back.closest('li')).not.toHaveClass('item-row--crossed');
    expect(
      screen.queryByRole('heading', { name: 'Crossed Off' }),
    ).not.toBeInTheDocument();
  });

  it('lists crossed-off items with the most recent first', async () => {
    await seed(
      { name: 'old', crossedOff: true, at: '2026-01-01T00:00:00.000Z' },
      { name: 'new', crossedOff: true, at: '2026-01-03T00:00:00.000Z' },
      { name: 'mid', crossedOff: true, at: '2026-01-02T00:00:00.000Z' },
    );
    renderPage();

    const section = await screen.findByRole('list', { name: 'Crossed Off' });

    expect(names(section)).toEqual(['new', 'mid', 'old']);
  });

  it('shows active items in the order they were added', async () => {
    await seed({ name: 'first' }, { name: 'second' });
    renderPage();

    const section = await screen.findByRole('list', { name: 'Items to buy' });

    expect(names(section)).toEqual(['first', 'second']);
  });

  it('renames an item through its menu and keeps it crossed off', async () => {
    await seed({ name: 'milk', crossedOff: true });
    const user = userEvent.setup();
    renderPage();

    const menu = await screen.findByRole('button', {
      name: 'Actions for milk',
    });
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    await user.click(menu);
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('New name for milk');
    await user.clear(input);
    await user.type(input, 'oat  milk');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByRole('button', { name: 'Restore Oat Milk' }),
    ).toBeVisible();
    expect(await outbox()).toHaveLength(1);
    expect((await outbox())[0]).toHaveProperty('changes', { name: 'Oat Milk' });
  });

  it.each([
    ['empty', '  ', 'Enter an item name.'],
    ['too long', 'a'.repeat(201), 'at most 200 characters'],
    ['a duplicate', ' EGGS ', 'already has an item'],
  ])('rejects renaming to %s with an inline error', async (_c, text, msg) => {
    await seed({ name: 'milk' }, { name: 'eggs' });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Actions for milk' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('New name for milk');
    await user.clear(input);
    if (text.trim()) await user.type(input, text);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.getByRole('alert')).toHaveTextContent(msg);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(await outbox()).toEqual([]);
    expect((await db.items.toArray()).map((i) => i.name).sort()).toEqual([
      'eggs',
      'milk',
    ]);
  });

  it('allows renaming an item to a different case of its own name', async () => {
    await seed({ name: 'milk' });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Actions for milk' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('New name for milk');
    await user.clear(input);
    await user.type(input, 'MILK');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByRole('button', { name: 'Cross off MILK' }),
    ).toBeVisible();
  });

  it('cancels a rename without changes', async () => {
    await seed({ name: 'milk' });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Actions for milk' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(
      screen.getByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
    expect(await outbox()).toEqual([]);
  });

  it('deletes an item through its menu at once', async () => {
    await seed({ name: 'milk' }, { name: 'eggs' });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Actions for milk' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));

    await vi.waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Cross off milk' }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole('button', { name: 'Cross off eggs' }),
    ).toBeVisible();
    expect(await outbox()).toMatchObject([
      { kind: 'deleteItem', listId: LIST },
    ]);
  });

  describe('rename from the menu', () => {
    const openRename = async (
      user: ReturnType<typeof userEvent.setup>,
      name: string,
    ) => {
      await user.click(
        await screen.findByRole('button', { name: `Actions for ${name}` }),
      );
      await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
      return screen.getByLabelText(`New name for ${name}`) as HTMLInputElement;
    };
    const removeRemotely = async (name: string) => {
      const row = (await db.items.toArray()).find((i) => i.name === name);
      await act(async () => {
        await db.items.update(row!.id, { deletedAt: '2026-02-01T00:00:00Z' });
      });
    };

    it.each([
      ['active', 'milk', false],
      ['crossed-off', 'oats', true],
    ])(
      'selects the whole name of a %s item and returns focus on Escape and Cancel',
      async (_c, name, crossedOff) => {
        await seed({ name, crossedOff });
        const user = userEvent.setup();
        renderPage();
        const toggle = () =>
          screen.getByRole('button', {
            name: `${crossedOff ? 'Restore' : 'Cross off'} ${name}`,
          });

        const input = await openRename(user, name);
        expect(input).toHaveFocus();
        expect([input.selectionStart, input.selectionEnd]).toEqual([
          0,
          name.length,
        ]);
        await user.keyboard('{Escape}');
        expect(toggle()).toHaveFocus();

        await openRename(user, name);
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(toggle()).toHaveFocus();
        expect(await outbox()).toEqual([]);
        expect(toggle()).toHaveAttribute('aria-pressed', String(crossedOff));
      },
    );

    it('only opens the menu without changing the item', async () => {
      await seed({ name: 'milk' });
      const user = userEvent.setup();
      renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Actions for milk' }),
      );

      expect(screen.queryByRole('textbox', { name: /milk/ })).toBeNull();
      expect(await outbox()).toEqual([]);
    });

    it('focuses the cross-off button named after the saved name', async () => {
      await seed({ name: 'milk' });
      const user = userEvent.setup();
      renderPage();

      const input = await openRename(user, 'milk');
      await user.clear(input);
      await user.type(input, 'Oat milk{Enter}');

      expect(
        await screen.findByRole('button', { name: 'Cross off Oat Milk' }),
      ).toHaveFocus();
    });

    it('closes without queuing an edit when the name is unchanged', async () => {
      await seed({ name: 'milk' });
      const user = userEvent.setup();
      renderPage();

      const input = await openRename(user, 'milk');
      await user.clear(input);
      await user.type(input, '  milk ');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(
        await screen.findByRole('button', { name: 'Cross off milk' }),
      ).toHaveFocus();
      expect(await outbox()).toEqual([]);
    });

    it('persists a name of exactly 200 characters', async () => {
      await seed({ name: 'milk' });
      const user = userEvent.setup();
      renderPage();
      const input = await openRename(user, 'milk');

      await user.clear(input);
      await user.paste('a'.repeat(200));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await vi.waitFor(async () =>
        expect((await db.items.toArray())[0].name).toBe(`A${'a'.repeat(199)}`),
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    it.each([
      ['milk', 'Cross off bread'],
      ['bread', 'Cross off eggs'],
    ])(
      'closes the editor, alerts and focuses the next item when %s is deleted remotely',
      async (gone, next) => {
        await seed(
          { name: 'milk' },
          { name: 'bread' },
          { name: 'eggs' },
          { name: 'oats', crossedOff: true },
        );
        const user = userEvent.setup();
        renderPage();
        await openRename(user, gone);
        const remaining = (await db.items.toArray()).length;

        await removeRemotely(gone);

        expect(await screen.findByRole('alert')).toHaveTextContent(
          'This item was deleted.',
        );
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: next })).toHaveFocus();
        expect(
          screen.queryByRole('button', { name: `Cross off ${gone}` }),
        ).not.toBeInTheDocument();
        expect((await db.items.toArray()).length).toBe(remaining);
        expect(
          (await db.items.toArray()).filter((i) => i.deletedAt === null),
        ).toHaveLength(remaining - 1);
        expect(await outbox()).toEqual([]);
      },
    );

    it('moves focus from the last active item to the first crossed-off item', async () => {
      await seed({ name: 'milk' }, { name: 'oats', crossedOff: true });
      const user = userEvent.setup();
      renderPage();
      await openRename(user, 'milk');

      await removeRemotely('milk');

      await screen.findByRole('alert');
      expect(
        screen.getByRole('button', { name: 'Restore oats' }),
      ).toHaveFocus();
    });

    it('moves focus to the previous item when the last one is deleted remotely', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' });
      const user = userEvent.setup();
      renderPage();
      await openRename(user, 'eggs');

      await removeRemotely('eggs');

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This item was deleted.',
      );
      expect(
        screen.getByRole('button', { name: 'Cross off milk' }),
      ).toHaveFocus();
    });

    it('moves focus to the list heading when no items remain', async () => {
      await seed({ name: 'milk' });
      const user = userEvent.setup();
      renderPage();
      await openRename(user, 'milk');

      await removeRemotely('milk');

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This item was deleted.',
      );
      expect(screen.getByRole('heading', { name: 'Market' })).toHaveFocus();
    });

    it('ignores deletions of other items while editing', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' });
      const user = userEvent.setup();
      renderPage();
      const input = await openRename(user, 'milk');

      await removeRemotely('eggs');

      await vi.waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Cross off eggs' }),
        ).not.toBeInTheDocument(),
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(input).toBeInTheDocument();
    });

    it('shows no alert when the member deletes the item from the menu', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' });
      const user = userEvent.setup();
      renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Actions for milk' }),
      );
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }));

      await vi.waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Cross off milk' }),
        ).not.toBeInTheDocument(),
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('clears the alert when the next rename starts or an item is toggled', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' }, { name: 'oats' });
      const user = userEvent.setup();
      renderPage();
      await openRename(user, 'milk');
      await removeRemotely('milk');
      await screen.findByRole('alert');

      await openRename(user, 'eggs');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await removeRemotely('eggs');
      await screen.findByRole('alert');
      await user.click(screen.getByRole('button', { name: 'Cross off oats' }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it.each([
      [
        'Cancel',
        async (u: ReturnType<typeof userEvent.setup>) =>
          u.click(screen.getByRole('button', { name: 'Cancel' })),
        'milk',
      ],
      [
        'Escape',
        async (u: ReturnType<typeof userEvent.setup>) => u.keyboard('{Escape}'),
        'milk',
      ],
      [
        'Save',
        async (u: ReturnType<typeof userEvent.setup>) => {
          await u.type(screen.getByLabelText('New name for milk'), ' 2');
          await u.click(screen.getByRole('button', { name: 'Save' }));
        },
        'Milk 2',
      ],
    ])(
      'shows no alert and moves no focus when the item is deleted remotely after %s',
      async (_c, finish, finalName) => {
        await seed({ name: 'milk' }, { name: 'eggs' });
        const user = userEvent.setup();
        renderPage();
        await openRename(user, 'milk');
        await finish(user);
        await screen.findByRole('button', {
          name: `Cross off ${finalName}`,
        });

        await removeRemotely(finalName);

        await vi.waitFor(() =>
          expect(
            screen.queryByRole('button', { name: `Cross off ${finalName}` }),
          ).not.toBeInTheDocument(),
        );
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(
          screen.getByRole('button', { name: 'Cross off eggs' }),
        ).not.toHaveFocus();
      },
    );

    it('still alerts for an open editor after another editor was closed', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' }, { name: 'oats' });
      const user = userEvent.setup();
      renderPage();
      await openRename(user, 'milk');
      const oats = await openRename(user, 'oats');
      await user.click(
        within(oats.closest('form')!).getByRole('button', { name: 'Cancel' }),
      );

      await removeRemotely('milk');

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This item was deleted.',
      );
      expect(
        screen.getByRole('button', { name: 'Cross off eggs' }),
      ).toHaveFocus();
    });

    it('shows no alert for an item remotely crossed off while edited and deleted later', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' });
      const user = userEvent.setup();
      renderPage();
      await openRename(user, 'milk');
      const row = (await db.items.toArray()).find((i) => i.name === 'milk')!;

      await act(async () => {
        await db.items.update(row.id, { crossedOffAt: '2026-02-01T00:00:00Z' });
      });
      await screen.findByRole('button', { name: 'Restore milk' });
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      await removeRemotely('milk');

      await vi.waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Restore milk' }),
        ).not.toBeInTheDocument(),
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cross off eggs' }),
      ).not.toHaveFocus();
    });

    it('focuses the next surviving item when its neighbour is deleted in the same update', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' }, { name: 'oats' });
      const user = userEvent.setup();
      renderPage();
      await openRename(user, 'milk');
      const rows = await db.items.toArray();

      await act(async () => {
        await db.transaction('rw', db.items, async () => {
          for (const row of rows.filter((i) => i.name !== 'oats')) {
            await db.items.update(row.id, {
              deletedAt: '2026-02-01T00:00:00Z',
            });
          }
        });
      });

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This item was deleted.',
      );
      expect(
        screen.getByRole('button', { name: 'Cross off oats' }),
      ).toHaveFocus();
    });

    it('has no axe violations with the menu open, the editor invalid, and the deletion alert shown', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' });
      const user = userEvent.setup();
      const { container } = renderPage();
      const scan = async () =>
        (
          await axe.run(container, {
            rules: { 'color-contrast': { enabled: false } },
          })
        ).violations;

      await user.click(
        await screen.findByRole('button', { name: 'Actions for milk' }),
      );
      expect(await scan()).toEqual([]);

      await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
      await user.clear(screen.getByLabelText('New name for milk'));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Enter an item name.',
      );
      expect(await scan()).toEqual([]);

      await removeRemotely('milk');
      expect(await screen.findByText('This item was deleted.')).toBeVisible();
      expect(await scan()).toEqual([]);
    });
    it('still toggles from the name and deletes from the menu', async () => {
      await seed({ name: 'milk' }, { name: 'eggs' });
      const user = userEvent.setup();
      renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Cross off milk' }),
      );
      expect(
        await screen.findByRole('button', { name: 'Restore milk' }),
      ).toBeVisible();
      await user.click(
        screen.getByRole('button', { name: 'Actions for eggs' }),
      );
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
      await vi.waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Cross off eggs' }),
        ).not.toBeInTheDocument(),
      );
    });
  });
  it('hides the clear button when nothing is crossed off', async () => {
    await seed({ name: 'milk' });
    renderPage();
    await screen.findByRole('button', { name: 'Cross off milk' });

    expect(
      screen.queryByRole('button', { name: 'Clear crossed off' }),
    ).not.toBeInTheDocument();
  });

  it('clears exactly the crossed-off items after confirming', async () => {
    await seed(
      { name: 'milk' },
      { name: 'bread', crossedOff: true },
      { name: 'eggs', crossedOff: true },
    );
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Clear crossed off' }),
    );
    expect(screen.getByText('Remove 2 crossed-off items?')).toBeVisible();
    expect(await db.items.filter((i) => i.deletedAt !== null).count()).toBe(0);

    await user.click(
      within(
        screen.getByRole('group', {
          name: 'Confirm clearing crossed-off items',
        }),
      ).getByRole('button', { name: 'Clear crossed off' }),
    );

    await vi.waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Crossed Off' }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
    expect(await outbox()).toMatchObject([
      { kind: 'deleteItems', listId: LIST },
    ]);
  });

  it('keeps crossed-off items when clearing is cancelled', async () => {
    await seed({ name: 'bread', crossedOff: true });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Clear crossed off' }),
    );
    expect(screen.getByText('Remove 1 crossed-off item?')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('button', { name: 'Restore bread' })).toBeVisible();
    expect(await outbox()).toEqual([]);
  });

  it('puts the clear button beside the Crossed Off heading, above the list', async () => {
    await seed({ name: 'bread', crossedOff: true });
    const user = userEvent.setup();
    renderPage();

    const clear = await screen.findByRole('button', {
      name: 'Clear crossed off',
    });
    const heading = screen.getByRole('heading', { name: 'Crossed Off' });
    expect(clear.parentElement).toBe(heading.parentElement);
    expect(clear).toHaveClass('icon-button');
    expect(clear.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');

    await user.click(clear);
    const group = screen.getByRole('group', {
      name: 'Confirm clearing crossed-off items',
    });
    expect(
      heading.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      group.compareDocumentPosition(
        screen.getByRole('button', { name: 'Restore bread' }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('focuses the confirm button, and returns focus to the trash button on Escape', async () => {
    await seed({ name: 'bread', crossedOff: true });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Clear crossed off' }),
    );
    expect(
      within(
        screen.getByRole('group', {
          name: 'Confirm clearing crossed-off items',
        }),
      ).getByRole('button', { name: 'Clear crossed off' }),
    ).toHaveFocus();
    await user.keyboard('{Escape}');

    expect(
      screen.getByRole('button', { name: 'Clear crossed off' }),
    ).toHaveFocus();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });

  it('returns focus to the trash button after cancelling', async () => {
    await seed({ name: 'bread', crossedOff: true });
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Clear crossed off' }),
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(
      screen.getByRole('button', { name: 'Clear crossed off' }),
    ).toHaveFocus();
  });
  it('updates live when the local store changes', async () => {
    await seed();
    renderPage();
    await screen.findByText(/No items yet/);

    await act(async () => {
      await saveItem(LIST, { name: 'synced', crossedOff: false });
    });

    expect(
      await screen.findByRole('button', { name: 'Cross off synced' }),
    ).toBeVisible();
  });

  it('adds a chosen suggestion to the list, queues it, and stops suggesting it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await seed();
    const lastUsedAt = '2026-11-01T00:00:00.000Z';
    await db.suggestions.bulkPut([
      { name: 'ice cream', nameKey: 'ice cream', useCount: 3, lastUsedAt },
      { name: 'iced tea', nameKey: 'iced tea', useCount: 1, lastUsedAt },
    ]);
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: 'Market' });
    await user.type(addField(), 'ic');

    await user.click(await screen.findByRole('option', { name: 'ice cream' }));

    expect(
      await screen.findByRole('button', { name: 'Cross off Ice Cream' }),
    ).toBeVisible();
    expect(await outbox()).toMatchObject([
      {
        kind: 'putItem',
        listId: LIST,
        body: { name: 'Ice Cream', crossedOff: false },
      },
    ]);
    await user.type(addField(), 'ic');
    expect(
      await screen.findByRole('option', { name: 'iced tea' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('option', { name: 'ice cream' }),
    ).not.toBeInTheDocument();
  });

  it('announces the crossed-off state of an item', async () => {
    await seed({ name: 'milk' }, { name: 'bread', crossedOff: true });
    renderPage();

    const crossed = await screen.findByRole('button', {
      name: 'Restore bread',
    });
    expect(crossed).toHaveAttribute('aria-pressed', 'true');
    expect(crossed).toHaveAccessibleDescription('Crossed off');
    expect(
      screen.getByRole('button', { name: 'Cross off milk' }),
    ).toHaveAccessibleDescription('');
  });

  it('keeps the screen awake while a list is open', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockResolvedValue({ release });
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request },
      configurable: true,
    });
    await seed();

    const { unmount } = renderPage();
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith('screen'));
    await Promise.resolve();
    unmount();

    expect(release).toHaveBeenCalled();
    Reflect.deleteProperty(navigator, 'wakeLock');
  });

  it('has no axe violations', async () => {
    await seed({ name: 'milk' }, { name: 'bread', crossedOff: true });
    const { container } = renderPage();
    await screen.findByRole('button', { name: 'Restore bread' });

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(results.violations).toEqual([]);
  });

  describe('recovery', () => {
    const seedConflict = async () => {
      await seed({ name: 'Online name' });
      const item = (await db.items.toArray())[0];
      await db.items.update(item.id, { itemRevision: 16 });
      await db.itemConflicts.put({
        mutationId: 'm1',
        listId: LIST,
        itemId: item.id,
        conflicts: [
          {
            field: 'name',
            attemptedValue: 'Offline name',
            serverValue: 'Online name',
          },
        ],
        recordedAt: '2026-01-01T00:00:00.000Z',
      });
      return item.id;
    };

    const seedBlocked = async (
      reason: 'BASE_VERSION_EXPIRED' | 'BASE_VERSION_AHEAD' | 'rejected',
      status = 409,
      details?: { path: string; message: string }[],
    ) => {
      await seed({ name: 'milk' });
      const item = (await db.items.toArray())[0];
      await db.outbox.add({
        mutation: {
          id: 'old-id',
          kind: 'updateItem',
          listId: LIST,
          itemId: item.id,
          baseItemRevision: 3,
          changes: { name: 'oat milk', crossedOff: true },
        },
        blocked: { reason, status, serverItemRevision: 9, details },
      });
      return item.id;
    };

    it('shows nothing when no change needs review', async () => {
      await seed({ name: 'milk' });
      renderPage();
      await screen.findByRole('button', { name: 'Cross off milk' });

      expect(
        screen.queryByRole('heading', { name: 'Changes to review' }),
      ).not.toBeInTheDocument();
    });

    it('shows the current and attempted values of a conflict after a reload', async () => {
      await seedConflict();
      renderPage();

      const section = await screen.findByRole('region', {
        name: 'Changes to review',
      });

      expect(section).toHaveTextContent('Current value: Online name');
      expect(section).toHaveTextContent('Your value: Offline name');
    });

    it('forgets the attempted value when the member keeps the current one', async () => {
      await seedConflict();
      const user = userEvent.setup();
      renderPage();

      await user.click(
        await screen.findByRole('button', {
          name: 'Keep current value of Online name',
        }),
      );

      await vi.waitFor(async () =>
        expect(await db.itemConflicts.count()).toBe(0),
      );
      expect(await outbox()).toEqual([]);
      await vi.waitFor(() =>
        expect(
          screen.queryByRole('heading', { name: 'Changes to review' }),
        ).not.toBeInTheDocument(),
      );
    });

    it('queues the attempted value as a new mutation based on the refreshed revision', async () => {
      const itemId = await seedConflict();
      const user = userEvent.setup();
      renderPage();

      await user.click(
        await screen.findByRole('button', {
          name: 'Use my value for Online name',
        }),
      );

      await vi.waitFor(async () => expect(await outbox()).toHaveLength(1));
      expect((await outbox())[0]).toMatchObject({
        kind: 'updateItem',
        itemId,
        baseItemRevision: 16,
        changes: { name: 'Offline name' },
      });
      expect(await db.itemConflicts.count()).toBe(0);
    });

    it('shows an edit blocked by an expired base with its complete patch', async () => {
      await seedBlocked('BASE_VERSION_EXPIRED');
      renderPage();

      const section = await screen.findByRole('region', {
        name: 'Changes to review',
      });

      expect(section).toHaveTextContent('too old to merge automatically');
      expect(section).toHaveTextContent('Your value: oat milk');
      expect(section).toHaveTextContent('Your value: Yes');
    });

    it('shows an edit based on a future version with its complete patch and recovery actions, keeping it queued', async () => {
      await seedBlocked('BASE_VERSION_AHEAD');
      renderPage();

      const section = await screen.findByRole('region', {
        name: 'Changes to review',
      });

      expect(section).toHaveTextContent(
        'was based on a version the server does not have',
      );
      expect(section).toHaveTextContent('Your value: oat milk');
      expect(section).toHaveTextContent('Your value: Yes');
      expect(
        within(section).getByRole('button', {
          name: 'Discard my change to milk',
        }),
      ).toBeEnabled();
      expect(
        within(section).getByRole('button', {
          name: 'Apply my change again for milk',
        }),
      ).toBeEnabled();
      for (const action of within(section).getAllByRole('button')) {
        expect(action.getAttribute('aria-label')).toMatch(
          new RegExp(`^${action.textContent}`),
        );
      }
      expect(await db.outbox.toArray()).toMatchObject([
        {
          mutation: {
            id: 'old-id',
            changes: { name: 'oat milk', crossedOff: true },
          },
          blocked: { reason: 'BASE_VERSION_AHEAD' },
        },
      ]);
    });

    it('lists the validation problems of a rejected edit and ties them to its actions', async () => {
      await seedBlocked('rejected', 400, [
        { path: 'changes.name', message: 'Must be 1 to 200 characters.' },
        { path: '', message: 'Body must be valid JSON.' },
      ]);
      renderPage();

      const problems = await screen.findByRole('list', {
        name: 'Problems with your change to milk',
      });

      expect(within(problems).getAllByRole('listitem')).toHaveLength(2);
      expect(problems).toHaveTextContent('Name: Must be 1 to 200 characters.');
      expect(problems).toHaveTextContent('Body must be valid JSON.');
      expect(
        screen.getByRole('region', { name: 'Changes to review' }),
      ).toHaveTextContent('was not valid');
      for (const name of [
        'Discard my change to milk',
        'Apply my change again for milk',
      ]) {
        expect(
          screen.getByRole('button', { name }),
        ).toHaveAccessibleDescription(/Name: Must be 1 to 200 characters\./);
      }
      expect(await outbox()).toHaveLength(1);
    });

    it('shows no problems list when the server sent no details', async () => {
      await seedBlocked('rejected', 400);
      renderPage();
      await screen.findByRole('region', { name: 'Changes to review' });

      expect(
        screen.queryByRole('list', { name: /Problems with/ }),
      ).not.toBeInTheDocument();
    });

    it.each([
      [403, 'do not have access to the list'],
      [404, 'item was not found in this list'],
      [422, 'was not accepted (error 422)'],
    ])(
      'explains a %i rejection and keeps the patch',
      async (status, message) => {
        await seedBlocked('rejected', status);
        renderPage();

        const section = await screen.findByRole('region', {
          name: 'Changes to review',
        });

        expect(section).toHaveTextContent(message);
        expect(section).toHaveTextContent('Your value: oat milk');
        expect(await outbox()).toHaveLength(1);
      },
    );

    it('discards a blocked edit only when the member asks', async () => {
      await seedBlocked('BASE_VERSION_EXPIRED');
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('region', { name: 'Changes to review' });
      expect(await outbox()).toHaveLength(1);

      await user.click(
        screen.getByRole('button', { name: 'Discard my change to milk' }),
      );

      await vi.waitFor(async () => expect(await outbox()).toEqual([]));
    });

    it('resubmits a blocked edit as a new mutation on the server revision', async () => {
      await seedBlocked('rejected');
      const user = userEvent.setup();
      renderPage();

      await user.click(
        await screen.findByRole('button', {
          name: 'Apply my change again for milk',
        }),
      );

      await vi.waitFor(async () =>
        expect((await db.outbox.toArray())[0]).not.toHaveProperty('blocked'),
      );
      const [entry] = await db.outbox.toArray();
      expect(entry.mutation).toMatchObject({
        baseItemRevision: 9,
        changes: { name: 'oat milk', crossedOff: true },
      });
      expect(entry.mutation.id).not.toBe('old-id');
    });

    it('moves focus to the heading once an entry is resolved', async () => {
      await seedConflict();
      const user = userEvent.setup();
      renderPage();

      await user.click(
        await screen.findByRole('button', {
          name: 'Keep current value of Online name',
        }),
      );

      await vi.waitFor(() =>
        expect(screen.getByRole('heading', { name: 'Market' })).toHaveFocus(),
      );
    });

    it('has no axe violations while changes need review', async () => {
      await seedConflict();
      await db.outbox.add({
        mutation: {
          id: 'y',
          kind: 'updateItem',
          listId: LIST,
          itemId: 'other-2',
          baseItemRevision: 1,
          changes: { name: 'x' },
        },
        blocked: {
          reason: 'rejected',
          status: 400,
          details: [{ path: 'changes.name', message: 'Bad.' }],
        },
      });
      await db.outbox.add({
        mutation: {
          id: 'x',
          kind: 'updateItem',
          listId: LIST,
          itemId: 'other',
          baseItemRevision: 1,
          changes: { crossedOff: true },
        },
        blocked: { reason: 'BASE_VERSION_AHEAD', status: 409 },
      });
      const { container } = renderPage();
      await screen.findByRole('region', { name: 'Changes to review' });

      const results = await axe.run(container, {
        rules: { 'color-contrast': { enabled: false } },
      });

      expect(results.violations).toEqual([]);
    });
  });
});

describe('ItemsPage favourites', () => {
  const makeFavourite = async (...favourites: string[]) => {
    for (const row of await db.items.toArray()) {
      if (favourites.includes(row.name)) {
        await db.items.update(row.id, { favorite: true });
      }
    }
  };
  const activeList = () => screen.getByRole('list', { name: 'Items to buy' });
  const crossedList = () => screen.getByRole('list', { name: 'Crossed Off' });
  const toggleFavourite = async (
    user: ReturnType<typeof userEvent.setup>,
    name: string,
    label: 'Mark as favourite' | 'Remove favourite',
  ) => {
    await user.click(
      screen.getByRole('button', { name: `Actions for ${name}` }),
    );
    await user.click(screen.getByRole('menuitem', { name: label }));
  };

  it('lists favourites first among the items to buy, keeping the order inside each group', async () => {
    await seed(
      { name: 'milk' },
      { name: 'bread' },
      { name: 'eggs' },
      { name: 'rice' },
    );
    await makeFavourite('eggs', 'rice');
    renderPage();
    await screen.findByRole('list', { name: 'Items to buy' });
    expect(names(activeList())).toEqual(['eggs', 'rice', 'milk', 'bread']);
  });

  it('keeps the creation order when no item is a favourite', async () => {
    await seed({ name: 'milk' }, { name: 'bread' });
    renderPage();
    await screen.findByRole('list', { name: 'Items to buy' });
    expect(names(activeList())).toEqual(['milk', 'bread']);
    expect(document.querySelector('.item-row__star')).toBeNull();
  });

  it('keeps the creation order when every item is a favourite', async () => {
    await seed({ name: 'milk' }, { name: 'bread' });
    await makeFavourite('milk', 'bread');
    renderPage();
    await screen.findByRole('list', { name: 'Items to buy' });
    expect(names(activeList())).toEqual(['milk', 'bread']);
  });

  it('marks favourites with a star and the text Favourite', async () => {
    await seed({ name: 'milk' }, { name: 'bread' });
    await makeFavourite('bread');
    renderPage();
    const favouriteRow = (
      await screen.findByRole('button', { name: 'Cross off bread' })
    ).closest('li')!;
    expect(within(favouriteRow).getByText('Favourite')).toBeInTheDocument();
    expect(favouriteRow.querySelector('.item-row__star')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    const plainRow = screen
      .getByRole('button', { name: 'Cross off milk' })
      .closest('li')!;
    expect(within(plainRow).queryByText('Favourite')).not.toBeInTheDocument();
  });

  it('keeps a crossed-off favourite in the crossed-off section with its star and order', async () => {
    await seed(
      { name: 'milk' },
      { name: 'bread', crossedOff: true, at: '2026-01-02T00:00:00.000Z' },
      { name: 'eggs', crossedOff: true, at: '2026-01-02T00:00:00.000Z' },
    );
    await makeFavourite('eggs');
    renderPage();
    await screen.findByRole('list', { name: 'Crossed Off' });
    expect(names(activeList())).toEqual(['milk']);
    expect(names(crossedList())).toEqual(['bread', 'eggs']);
    const row = screen
      .getByRole('button', { name: 'Restore eggs' })
      .closest('li')!;
    expect(within(row).getByText('Favourite')).toBeInTheDocument();
  });

  it('marks an item as favourite: it moves to the top, is announced, keeps focus, and queues one explicit change', async () => {
    await seed({ name: 'milk' }, { name: 'bread' }, { name: 'eggs' });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('list', { name: 'Items to buy' });
    const before = Date.now();

    await toggleFavourite(user, 'eggs', 'Mark as favourite');

    await waitFor(() =>
      expect(names(activeList())).toEqual(['eggs', 'milk', 'bread']),
    );
    expect(
      await screen.findByText('eggs marked as favourite'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Actions for eggs' }),
    ).toHaveFocus();
    const queued = await outbox();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      kind: 'updateItem',
      changes: { favorite: true },
      favoriteChangedAt: expect.any(String),
    });
    const at = Date.parse(
      (queued[0] as { favoriteChangedAt: string }).favoriteChangedAt,
    );
    expect(at).toBeGreaterThanOrEqual(before);
    expect(queued[0]).not.toHaveProperty('changes.name');
    expect(queued[0]).not.toHaveProperty('changes.crossedOff');
  });

  it('announces the change in a polite live region', async () => {
    await seed({ name: 'milk' });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('list', { name: 'Items to buy' });
    await toggleFavourite(user, 'milk', 'Mark as favourite');
    const message = await screen.findByText('milk marked as favourite');
    expect(message).toHaveAttribute('aria-live', 'polite');
    expect(message).toHaveAttribute('role', 'status');
  });

  it('removes a favourite: it goes back to its place by creation order and the removal is announced', async () => {
    await seed({ name: 'milk' }, { name: 'bread' }, { name: 'eggs' });
    await makeFavourite('eggs');
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('list', { name: 'Items to buy' });
    expect(names(activeList())).toEqual(['eggs', 'milk', 'bread']);

    await toggleFavourite(user, 'eggs', 'Remove favourite');

    await waitFor(() =>
      expect(names(activeList())).toEqual(['milk', 'bread', 'eggs']),
    );
    expect(
      await screen.findByText('eggs is no longer a favourite'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Actions for eggs' }),
    ).toHaveFocus();
    expect(await outbox()).toMatchObject([
      { changes: { favorite: false }, favoriteChangedAt: expect.any(String) },
    ]);
  });

  it('keeps the favourite when the item is crossed off and returns it to the top of the active items when restored', async () => {
    await seed({ name: 'milk' }, { name: 'bread' }, { name: 'eggs' });
    await makeFavourite('eggs');
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Cross off eggs' }),
    );

    await screen.findByRole('list', { name: 'Crossed Off' });
    expect(names(activeList())).toEqual(['milk', 'bread']);
    expect(names(crossedList())).toEqual(['eggs']);
    const row = screen
      .getByRole('button', { name: 'Restore eggs' })
      .closest('li')!;
    expect(within(row).getByText('Favourite')).toBeInTheDocument();
    // The cross-off sends only the cross-off: no favourite intent.
    expect(await outbox()).toMatchObject([{ changes: { crossedOff: true } }]);
    expect(await outbox()).not.toContainEqual(
      expect.objectContaining({ favoriteChangedAt: expect.anything() }),
    );

    await user.click(screen.getByRole('button', { name: 'Restore eggs' }));
    await waitFor(() =>
      expect(names(activeList())).toEqual(['eggs', 'milk', 'bread']),
    );
    expect(
      (await db.items.toArray()).find((i) => i.name === 'eggs')?.favorite,
    ).toBe(true);
  });

  it('keeps the favourite when a favourite is renamed and sends no favourite change', async () => {
    await seed({ name: 'milk' }, { name: 'eggs' });
    await makeFavourite('eggs');
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('list', { name: 'Items to buy' });
    await user.click(screen.getByRole('button', { name: 'Actions for eggs' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'New name for eggs' });
    await user.clear(input);
    await user.type(input, 'Free-range eggs{Enter}');

    expect(
      await screen.findByRole('button', { name: 'Cross off Free-range Eggs' }),
    ).toBeInTheDocument();
    expect(names(activeList())).toEqual(['Free-range Eggs', 'milk']);
    expect(await outbox()).toMatchObject([
      { changes: { name: 'Free-range Eggs' } },
    ]);
    expect(await outbox()).not.toContainEqual(
      expect.objectContaining({ favoriteChangedAt: expect.anything() }),
    );
    const row = screen
      .getByRole('button', { name: 'Cross off Free-range Eggs' })
      .closest('li')!;
    expect(within(row).getByText('Favourite')).toBeInTheDocument();
  });

  it('shows an alert, no announcement, and leaves the item unchanged when the change cannot be saved', async () => {
    await seed({ name: 'milk' }, { name: 'eggs' });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('list', { name: 'Items to buy' });
    const add = vi
      .spyOn(db.outbox, 'add')
      .mockRejectedValueOnce(new Error('disk full'));

    await toggleFavourite(user, 'eggs', 'Mark as favourite');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not change the favourite for eggs. Please try again.',
    );
    expect(
      screen.queryByText('eggs marked as favourite'),
    ).not.toBeInTheDocument();
    expect(names(activeList())).toEqual(['milk', 'eggs']);
    expect(await outbox()).toEqual([]);
    add.mockRestore();
  });

  it('has no axe violations with favourites in both sections and the menu open', async () => {
    await seed(
      { name: 'milk' },
      { name: 'bread', crossedOff: true, at: '2026-01-02T00:00:00.000Z' },
    );
    await makeFavourite('milk', 'bread');
    const user = userEvent.setup();
    const { container } = renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Actions for milk' }),
    );
    expect(
      screen.getByRole('menuitem', { name: 'Remove favourite' }),
    ).toBeInTheDocument();

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(results.violations).toEqual([]);
  });
});
