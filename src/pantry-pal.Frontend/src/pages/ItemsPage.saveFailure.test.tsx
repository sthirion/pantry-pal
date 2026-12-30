import 'fake-indexeddb/auto';
import { render, screen, waitFor } from '@testing-library/react';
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

const NOT_SAVED = 'Your change was not saved. Please try again.';

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
  await saveList('Market', 'l');
});

afterEach(() => vi.restoreAllMocks());

async function open(
  ...items: { id: string; name: string; crossedOff?: boolean }[]
) {
  for (const { id, name, crossedOff = false } of items) {
    await saveItem('l', { name, crossedOff }, id);
  }
  await db.outbox.clear();
  render(
    <MemoryRouter initialEntries={['/lists/l']}>
      <Routes>
        <Route path="/lists/:listId" element={<ItemsPage />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: 'Market' });
  return userEvent.setup();
}

const failOutbox = () =>
  vi.spyOn(db.outbox, 'add').mockRejectedValue(new Error('secret detail'));

const rows = () => db.items.toArray();

async function expectNotSaved() {
  expect(await screen.findByRole('alert')).toHaveTextContent(NOT_SAVED);
  expect(screen.queryByText(/secret detail/)).not.toBeInTheDocument();
  expect(await db.outbox.count()).toBe(0);
}

const expectSaved = () =>
  waitFor(async () => {
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await db.outbox.count()).toBe(1);
  });

describe('ItemsPage when a local write fails', () => {
  it('keeps the typed name when adding fails, and adds it on the next try', async () => {
    const user = await open();
    const spy = failOutbox();
    const field = screen.getByLabelText('Add an item');

    await user.type(field, 'Bread');
    await user.click(screen.getByRole('button', { name: 'Add item' }));

    await expectNotSaved();
    expect(field).toHaveValue('Bread');
    expect(await rows()).toEqual([]);
    const { violations } = await axe.run(document.body, {
      rules: { region: { enabled: false } },
    });
    expect(violations).toEqual([]);
    spy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    await expectSaved();
    expect(field).toHaveValue('');
  });

  it('keeps the typed name when restoring a crossed-off item fails', async () => {
    const user = await open({ id: 'i', name: 'Milk', crossedOff: true });
    const spy = failOutbox();
    const field = screen.getByLabelText('Add an item');

    await user.type(field, 'milk{Enter}');

    await expectNotSaved();
    expect(field).toHaveValue('milk');
    expect((await db.items.get('i'))?.crossedOffAt).not.toBeNull();
    spy.mockRestore();
    await user.type(field, '{Enter}');
    await expectSaved();
    expect((await db.items.get('i'))?.crossedOffAt).toBeNull();
  });

  it('clears the message once another action on the row succeeds', async () => {
    const user = await open({ id: 'i', name: 'Milk' });
    const spy = failOutbox();
    await user.click(screen.getByRole('button', { name: 'Cross off Milk' }));
    await expectNotSaved();
    spy.mockRestore();

    await user.click(screen.getByRole('button', { name: 'Actions for Milk' }));
    await user.click(
      screen.getByRole('menuitem', { name: 'Mark as favourite' }),
    );

    await expectSaved();
  });

  it.each([
    ['moving the row', 'Move down'],
    ['starting a copy', 'Copy to list: Milk'],
    ['starting a move to another list', 'Move to list: Milk'],
  ])('clears a stale message on %s', async (_way, menuItem) => {
    const user = await open(
      { id: 'i', name: 'Milk' },
      { id: 'j', name: 'Eggs' },
    );
    const spy = failOutbox();
    await user.click(screen.getByRole('button', { name: 'Cross off Milk' }));
    await expectNotSaved();
    spy.mockRestore();

    await user.click(screen.getByRole('button', { name: 'Actions for Milk' }));
    await user.click(screen.getByRole('menuitem', { name: menuItem }));

    await waitFor(() =>
      expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument(),
    );
  });

  it.each(['Cancel', 'Escape'])(
    'drops the rename message on %s',
    async (way) => {
      const user = await open({ id: 'i', name: 'Milk' });
      failOutbox();
      const openEditor = async () => {
        await user.click(
          screen.getByRole('button', { name: 'Actions for Milk' }),
        );
        await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
      };
      await openEditor();
      await user.type(screen.getByRole('textbox'), 'Oats{Enter}', {
        initialSelectionStart: 0,
      });
      await expectNotSaved();

      if (way === 'Cancel') {
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
      } else {
        await user.keyboard('{Escape}');
      }

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it.each(['Cancel', 'Escape'])(
    'drops the clear crossed off message on %s',
    async (way) => {
      const user = await open({ id: 'i', name: 'Milk', crossedOff: true });
      failOutbox();
      const clear = () =>
        user.click(screen.getByRole('button', { name: 'Clear crossed off' }));
      await clear();
      await clear();
      await expectNotSaved();

      if (way === 'Cancel') {
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
      } else {
        await user.keyboard('{Escape}');
      }
      await clear();

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('leaves focus on the review button when resolving it fails', async () => {
    await db.listConflicts.put({
      key: 'l:color',
      listId: 'l',
      field: 'color',
      kind: 'conflict',
      attemptedValue: 'red',
      serverValue: null,
      recordedAt: '2026-01-01T00:00:00.000Z',
    });
    const user = await open();
    vi.spyOn(db.listConflicts, 'delete').mockRejectedValue(
      new Error('secret detail'),
    );
    const button = await screen.findByRole('button', { name: /^Keep/ });

    await user.click(button);

    await expectNotSaved();
    expect(button).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Market' })).not.toHaveFocus();
    expect(await db.listConflicts.count()).toBe(1);
  });

  it('says so when crossing off fails, and clears the message on success', async () => {
    const user = await open({ id: 'i', name: 'Milk' });
    const spy = failOutbox();

    await user.click(screen.getByRole('button', { name: 'Cross off Milk' }));

    await expectNotSaved();
    expect((await db.items.get('i'))?.crossedOffAt).toBeNull();
    spy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Cross off Milk' }));
    await expectSaved();
  });

  it('keeps the editor open with the typed name when renaming fails', async () => {
    const user = await open({ id: 'i', name: 'Milk' });
    const spy = failOutbox();

    await user.click(screen.getByRole('button', { name: 'Actions for Milk' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const field = screen.getByRole('textbox', { name: 'New name for Milk' });
    await user.clear(field);
    await user.type(field, 'Oats');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await expectNotSaved();
    expect(
      screen.getByRole('textbox', { name: 'New name for Milk' }),
    ).toHaveValue('Oats');
    spy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await expectSaved();
  });

  it('keeps the item when deleting fails, and returns focus to its menu button', async () => {
    const user = await open({ id: 'i', name: 'Milk' });
    const spy = failOutbox();
    const remove = async () => {
      await user.click(
        screen.getByRole('button', { name: 'Actions for Milk' }),
      );
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    };

    await remove();

    await expectNotSaved();
    expect((await db.items.get('i'))?.deletedAt).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Actions for Milk' }),
    ).toHaveFocus();
    spy.mockRestore();
    await remove();
    await expectSaved();
  });

  it('keeps the confirmation open when clearing crossed off fails', async () => {
    const user = await open({ id: 'i', name: 'Milk', crossedOff: true });
    const spy = failOutbox();

    await user.click(screen.getByRole('button', { name: 'Clear crossed off' }));
    await user.click(screen.getByRole('button', { name: 'Clear crossed off' }));

    await expectNotSaved();
    expect((await db.items.get('i'))?.deletedAt).toBeNull();
    spy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Clear crossed off' }));
    await expectSaved();
  });
});
