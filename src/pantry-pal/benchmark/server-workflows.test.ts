import { describe, expect, it } from 'vitest';
import { DATASET, LIVE_ITEMS, deterministicId } from './dataset.js';
import { serverWorkflows } from './server-workflows.js';
import type { RunContext } from './workflow.js';

const LIST_ID = 'largest-list';
const rows = (count: number) => Array.from({ length: count }, () => ({}));

const fullSync = {
  full: false,
  lists: rows(DATASET.lists),
  items: rows(LIVE_ITEMS + DATASET.deletedItems),
};
const incremental = {
  full: false,
  lists: [],
  items: rows(DATASET.changedItems),
};
const names = { suggestions: rows(DATASET.suggestions) };
const added = {
  applied: true,
  item: { id: deterministicId('w4:item'), listId: LIST_ID },
};

/** Runs one sample of the workflow against a server that answers as given. */
async function sample(
  id: string,
  status: number,
  body: unknown,
  meStatus = 200,
) {
  const context = {
    cookie: 'session=synthetic',
    fixture: {
      syncCursor: 1,
      households: { a: { largestListId: LIST_ID } },
    },
    restoreDatabase: async () => {},
    server: {
      origin: 'http://127.0.0.1:1',
      start: async () => {},
      request: async (route: string) => ({
        status: route === '/api/me' ? meStatus : status,
        body: JSON.stringify(body),
        setCookies: [],
        elapsedMs: 7,
      }),
    },
  } as unknown as RunContext;
  const workflow = serverWorkflows.find((entry) => entry.id === id)!;
  const session = await workflow.open(context);
  return session.sample();
}

describe('server workflows', () => {
  it.each([
    ['W1', 200, fullSync],
    ['W4', 201, added],
    ['W5', 200, names],
    ['W8', 200, incremental],
  ])('%s counts the expected answer', async (id, status, body) => {
    await expect(sample(id, status, body)).resolves.toBe(7);
  });

  it.each([
    ['W1', 'timed status', 500, fullSync, 'got 500'],
    ['W1', 'list count', 200, { ...fullSync, lists: [] }, 'lists, got 0'],
    ['W1', 'item count', 200, { ...fullSync, items: [] }, 'items, got 0'],
    ['W1', 'full response', 200, { ...fullSync, full: true }, 'incremental'],
    ['W4', 'timed status', 200, added, 'Expected status 201, got 200'],
    ['W4', 'not applied', 201, { ...added, applied: false }, 'not applied'],
    [
      'W4',
      'other item',
      201,
      { ...added, item: { ...added.item, id: 'other' } },
      'not applied',
    ],
    [
      'W4',
      'other list',
      201,
      { ...added, item: { ...added.item, listId: 'other' } },
      'not applied',
    ],
    ['W5', 'timed status', 403, names, 'got 403'],
    ['W5', 'count', 200, { suggestions: [] }, 'suggestions, got 0'],
    ['W8', 'list count', 200, { ...incremental, lists: [{}] }, 'lists, got 1'],
    ['W8', 'item count', 200, { ...incremental, items: [] }, 'items, got 0'],
  ])('%s rejects a wrong %s', async (id, _what, status, body, message) => {
    await expect(sample(id, status, body)).rejects.toThrow(message);
  });

  it.each(['W1', 'W4', 'W5', 'W8'])(
    '%s rejects a session that /api/me does not accept',
    async (id) => {
      const status = id === 'W4' ? 201 : 200;

      await expect(sample(id, status, {}, 401)).rejects.toThrow(
        'Expected status 200, got 401.',
      );
    },
  );
});
