import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import type { ListItem, ShoppingList } from '@pantry-pal/shared';
import { clearAllStores, db, setMeta } from './db';
import { deleteSavedName, findListsWithName } from './nameDeletion';

const list = (id: string, name: string, deletedAt: string | null = null) =>
  ({
    id,
    name,
    favorite: false,
    color: null,
    version: 1,
    listRevision: 1,
    updatedAt: '2026-11-01T00:00:00.000Z',
    deletedAt,
  }) satisfies ShoppingList;

const item = (
  id: string,
  listId: string,
  name: string,
  overrides: Partial<ListItem> = {},
): ListItem => ({
  id,
  listId,
  name,
  crossedOffAt: null,
  favorite: false,
  version: 1,
  itemRevision: 1,
  updatedAt: '2026-11-01T00:00:00.000Z',
  deletedAt: null,
  ...overrides,
});

const response = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

let fetchMock: ReturnType<typeof vi.fn>;

const answer = (reply: Response | Error) => {
  fetchMock = vi.fn(async () => {
    if (reply instanceof Error) throw reply;
    return reply;
  });
  vi.stubGlobal('fetch', fetchMock);
};

const preserve = (id: string, householdId: string, name: string) =>
  db.preservedNames.add({
    id,
    householdId,
    name,
    source: 'deleted-list',
    state: 'local-only',
    createdAt: '2026-11-01T00:00:00.000Z',
  });

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('findListsWithName', () => {
  it('returns the sorted id and name of live lists with an active or crossed-off item of that name', async () => {
    await db.lists.bulkAdd([list('a', 'Zoo'), list('b', 'Market')]);
    await db.items.bulkAdd([
      item('1', 'a', 'Milk'),
      item('2', 'b', 'milk', { crossedOffAt: '2026-11-02T00:00:00.000Z' }),
    ]);

    expect(await findListsWithName('MILK')).toEqual([
      { id: 'b', name: 'Market' },
      { id: 'a', name: 'Zoo' },
    ]);
  });

  it('ignores removed items, deleted lists and other names', async () => {
    await db.lists.bulkAdd([
      list('a', 'Gone', '2026-11-02T00:00:00.000Z'),
      list('b', 'Market'),
    ]);
    await db.items.bulkAdd([
      item('1', 'a', 'Milk'),
      item('2', 'b', 'Milk', { deletedAt: '2026-11-02T00:00:00.000Z' }),
      item('3', 'b', 'Bread'),
    ]);

    expect(await findListsWithName('Milk')).toEqual([]);
  });
});

describe('deleteSavedName', () => {
  it('sends DELETE with the encoded name and household header, then forgets the name locally', async () => {
    await db.suggestions.put({
      name: 'Crème / brûlée',
      useCount: 1,
      lastUsedAt: 'x',
      nameKey: nameKey('Crème / brûlée'),
    });
    await preserve('p1', 'h1', 'crème / BRÛLÉE');
    await preserve('p2', 'h2', 'Crème / brûlée');
    await preserve('p3', 'h1', 'Tea');
    answer(response(204));

    const outcome = await deleteSavedName('Crème / brûlée');

    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe(
      `/api/suggestions/${encodeURIComponent('Crème / brûlée')}`,
    );
    expect(init.method).toBe('DELETE');
    expect(init.headers).toMatchObject({ 'X-Pantry-Household': 'h1' });
    expect(outcome).toEqual({ kind: 'deleted' });
    expect(
      (await db.preservedNames.toArray()).map((entry) => entry.id).sort(),
    ).toEqual(['p2', 'p3']);
    expect(await db.suggestions.get(nameKey('Crème / brûlée'))).toBeUndefined();
  });

  it('treats 404 as already deleted', async () => {
    answer(response(404, { error: { code: 'not_found' } }));

    expect(await deleteSavedName('Milk')).toEqual({ kind: 'deleted' });
  });

  it('returns the server list ids and names, sorted by name, on 409 and keeps local names', async () => {
    await preserve('p1', 'h1', 'Milk');
    answer(
      response(409, {
        error: {
          code: 'name_in_use',
          message: 'in use',
          details: {
            code: 'nameInUse',
            lists: [
              { id: '2', name: 'b list' },
              { id: '1', name: 'A list' },
            ],
          },
        },
      }),
    );

    const outcome = await deleteSavedName('Milk');

    expect(outcome).toEqual({
      kind: 'inUse',
      lists: [
        { id: '1', name: 'A list' },
        { id: '2', name: 'b list' },
      ],
    });
    expect(await db.preservedNames.count()).toBe(1);
  });

  it.each([400, 401, 403, 500])(
    'rejects on %i and keeps local names',
    async (status) => {
      await preserve('p1', 'h1', 'Milk');
      answer(response(status, { error: { code: 'internal_error' } }));

      await expect(deleteSavedName('Milk')).rejects.toMatchObject({ status });
      expect(await db.preservedNames.count()).toBe(1);
    },
  );

  it('rejects on a network failure', async () => {
    answer(new TypeError('Failed to fetch'));

    await expect(deleteSavedName('Milk')).rejects.toThrow('Failed to fetch');
  });

  it('rejects without a request when no household is known', async () => {
    await db.meta.clear();
    answer(response(204));

    await expect(deleteSavedName('Milk')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
