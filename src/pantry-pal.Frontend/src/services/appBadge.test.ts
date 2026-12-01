import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListItem, ShoppingList } from '@pantry-pal/shared';
import { countBadgeItems, updateAppBadge } from './appBadge';
import { db } from './db';

const NOW = '2026-01-01T00:00:00.000Z';

function list(id: string, deletedAt: string | null = null): ShoppingList {
  return {
    id,
    name: id,
    favorite: false,
    color: null,
    version: 1,
    listRevision: 1,
    updatedAt: NOW,
    deletedAt,
  };
}

function item(
  id: string,
  listId: string,
  overrides: Partial<ListItem> = {},
): ListItem {
  return {
    id,
    listId,
    name: id,
    crossedOffAt: null,
    favorite: false,
    version: 1,
    itemRevision: 1,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

beforeEach(async () => {
  await Promise.all([db.lists.clear(), db.items.clear()]);
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'setAppBadge');
  Reflect.deleteProperty(navigator, 'clearAppBadge');
});

describe('countBadgeItems', () => {
  it('is zero without data', async () => {
    expect(await countBadgeItems()).toBe(0);
  });

  it('counts active items across live lists only', async () => {
    await db.lists.bulkAdd([list('a'), list('b')]);
    await db.items.bulkAdd([
      item('1', 'a'),
      item('2', 'a'),
      item('3', 'b'),
      item('4', 'b', { crossedOffAt: NOW }),
      item('5', 'a', { crossedOffAt: NOW }),
    ]);

    expect(await countBadgeItems()).toBe(3);
  });

  it('ignores deleted items', async () => {
    await db.lists.add(list('a'));
    await db.items.bulkAdd([
      item('1', 'a'),
      item('2', 'a', { deletedAt: NOW }),
    ]);

    expect(await countBadgeItems()).toBe(1);
  });

  it('ignores the items of a deleted list', async () => {
    await db.lists.bulkAdd([list('a'), list('gone', NOW)]);
    await db.items.bulkAdd([item('1', 'a'), item('2', 'gone')]);

    expect(await countBadgeItems()).toBe(1);
  });

  it('ignores items whose list is unknown', async () => {
    await db.items.add(item('1', 'missing'));

    expect(await countBadgeItems()).toBe(0);
  });
});

describe('updateAppBadge', () => {
  function installBadge() {
    const setAppBadge = vi.fn(() => Promise.resolve());
    const clearAppBadge = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'setAppBadge', {
      configurable: true,
      value: setAppBadge,
    });
    Object.defineProperty(navigator, 'clearAppBadge', {
      configurable: true,
      value: clearAppBadge,
    });
    return { setAppBadge, clearAppBadge };
  }

  it('shows the count on the app icon', async () => {
    const { setAppBadge, clearAppBadge } = installBadge();

    await updateAppBadge(3);

    expect(setAppBadge).toHaveBeenCalledWith(3);
    expect(clearAppBadge).not.toHaveBeenCalled();
  });

  it('clears the badge at zero', async () => {
    const { setAppBadge, clearAppBadge } = installBadge();

    await updateAppBadge(0);

    expect(clearAppBadge).toHaveBeenCalledOnce();
    expect(setAppBadge).not.toHaveBeenCalled();
  });

  it('does nothing and does not throw where the Badging API is missing', async () => {
    await expect(updateAppBadge(2)).resolves.toBeUndefined();
    await expect(updateAppBadge(0)).resolves.toBeUndefined();
  });

  it('does not throw when the platform refuses the badge', async () => {
    const { setAppBadge } = installBadge();
    setAppBadge.mockRejectedValue(new Error('refused'));

    await expect(updateAppBadge(2)).resolves.toBeUndefined();
  });
});
