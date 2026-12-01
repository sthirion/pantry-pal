import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import { liveQuery } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListItem, ShoppingList } from '@pantry-pal/shared';
import { countBadgeItems } from '../services/appBadge';
import { db } from '../services/db';
import { useAppBadge } from './useAppBadge';

const NOW = '2026-01-01T00:00:00.000Z';

const list = (id: string): ShoppingList => ({
  id,
  name: id,
  favorite: false,
  color: null,
  version: 1,
  listRevision: 1,
  updatedAt: NOW,
  deletedAt: null,
});

const item = (id: string, crossedOffAt: string | null = null): ListItem => ({
  id,
  listId: 'a',
  name: id,
  crossedOffAt,
  favorite: false,
  version: 1,
  itemRevision: 1,
  updatedAt: NOW,
  deletedAt: null,
});

let setAppBadge: ReturnType<typeof vi.fn>;
let clearAppBadge: ReturnType<typeof vi.fn>;

/** An independent live query that sees each change the hook sees, so a test can wait for it to be delivered. */
function observeCounts() {
  const counts: number[] = [];
  const subscription = liveQuery(countBadgeItems).subscribe({
    next: (count) => counts.push(count),
  });
  return { counts, stop: () => subscription.unsubscribe() };
}

beforeEach(async () => {
  await Promise.all([db.lists.clear(), db.items.clear()]);
  setAppBadge = vi.fn(() => Promise.resolve());
  clearAppBadge = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'setAppBadge', {
    configurable: true,
    value: setAppBadge,
  });
  Object.defineProperty(navigator, 'clearAppBadge', {
    configurable: true,
    value: clearAppBadge,
  });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'setAppBadge');
  Reflect.deleteProperty(navigator, 'clearAppBadge');
});

describe('useAppBadge', () => {
  it('shows the number of open items when the app opens', async () => {
    await db.lists.add(list('a'));
    await db.items.bulkAdd([item('1'), item('2'), item('3', NOW)]);

    renderHook(() => useAppBadge());

    await waitFor(() => expect(setAppBadge).toHaveBeenCalledWith(2));
  });

  it('follows changes to the items while the app is open', async () => {
    await db.lists.add(list('a'));
    await db.items.add(item('1'));
    renderHook(() => useAppBadge());
    await waitFor(() => expect(setAppBadge).toHaveBeenCalledWith(1));

    await db.items.add(item('2'));
    await waitFor(() => expect(setAppBadge).toHaveBeenLastCalledWith(2));
  });

  it('clears the badge once every item is crossed off', async () => {
    await db.lists.add(list('a'));
    await db.items.add(item('1'));
    renderHook(() => useAppBadge());
    await waitFor(() => expect(setAppBadge).toHaveBeenCalledWith(1));

    await db.items.update('1', { crossedOffAt: NOW });

    await waitFor(() => expect(clearAppBadge).toHaveBeenCalled());
  });

  it('stops following changes after the app closes, without clearing the badge', async () => {
    await db.lists.add(list('a'));
    const { unmount } = renderHook(() => useAppBadge());
    await waitFor(() => expect(clearAppBadge).toHaveBeenCalledOnce());
    unmount();
    const control = observeCounts();

    await db.items.add(item('1'));
    await db.items.add(item('2'));

    await waitFor(() => expect(control.counts).toContain(2));
    control.stop();
    expect(setAppBadge).not.toHaveBeenCalled();
    expect(clearAppBadge).toHaveBeenCalledOnce();
  });

  it('does not fail where the Badging API is missing', async () => {
    Reflect.deleteProperty(navigator, 'setAppBadge');
    Reflect.deleteProperty(navigator, 'clearAppBadge');
    await db.lists.add(list('a'));
    await db.items.add(item('1'));
    const control = observeCounts();

    const { result } = renderHook(() => useAppBadge());

    await waitFor(() => expect(control.counts).toContain(1));
    control.stop();
    expect(result.current).toBeUndefined();
  });
});
