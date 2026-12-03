import 'fake-indexeddb/auto';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemsPage } from './ItemsPage';
import { clearAllStores, setMeta } from '../services/db';
import { saveItem, saveList } from '../services/mutations';

vi.mock('../services/sync-engine', () => ({
  syncEngine: { flush: vi.fn().mockResolvedValue(undefined) },
}));

const LIST = 'list-1';

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
  await saveList('Market', LIST);
  await saveItem(LIST, { name: 'Bread', crossedOff: false });
  await saveItem(LIST, { name: 'Milk', crossedOff: true });
});

const renderPage = (state?: unknown) =>
  render(
    <MemoryRouter initialEntries={[{ pathname: `/lists/${LIST}`, state }]}>
      <Routes>
        <Route path="/lists/:listId" element={<ItemsPage />} />
      </Routes>
    </MemoryRouter>,
  );

describe('ItemsPage highlight from Manage items', () => {
  it('highlights the active item whose name is in the router state', async () => {
    renderPage({ highlightName: 'bread' });

    const row = (
      await screen.findByRole('button', { name: 'Cross off Bread' })
    ).closest('li');

    await waitFor(() => expect(row).toHaveClass('item-row--highlight'));
  });

  it('highlights a crossed-off item too', async () => {
    renderPage({ highlightName: 'Milk' });

    const row = (
      await screen.findByRole('button', { name: 'Restore Milk' })
    ).closest('li');

    await waitFor(() => expect(row).toHaveClass('item-row--highlight'));
  });

  it('marks the item with the border only, without the "already on the list" note', async () => {
    renderPage({ highlightName: 'Bread' });
    const row = (
      await screen.findByRole('button', { name: 'Cross off Bread' })
    ).closest('li');
    await waitFor(() => expect(row).toHaveClass('item-row--highlight'));

    expect(screen.queryByText('Already on the list')).toBeNull();
  });

  it('highlights nothing without router state', async () => {
    renderPage();

    await screen.findByRole('button', { name: 'Cross off Bread' });

    expect(document.querySelector('.item-row--highlight')).toBeNull();
  });

  it('highlights nothing when the list has no item with that name', async () => {
    renderPage({ highlightName: 'Tea' });

    await screen.findByRole('button', { name: 'Cross off Bread' });

    expect(document.querySelector('.item-row--highlight')).toBeNull();
  });
});
