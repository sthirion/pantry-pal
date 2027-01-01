import type { ListItem, SyncResponse, Suggestion } from '@pantry-pal/shared';
import { DATASET, LIVE_ITEMS, deterministicId } from './dataset.js';
import type { Reply, RequestOptions } from './server.js';
import type { RunContext, Workflow } from './workflow.js';

export const NEW_ITEM_NAME = 'Benchmark item';

function expectStatus(reply: Reply, status: number): void {
  if (reply.status !== status) {
    throw new Error(`Expected status ${status}, got ${reply.status}.`);
  }
}

function expectCount(label: string, actual: number, expected: number): void {
  if (actual !== expected) {
    throw new Error(`Expected ${expected} ${label}, got ${actual}.`);
  }
}

/** One read-only request, then the timed one. */
async function timed(
  context: RunContext,
  route: string,
  options: RequestOptions = {},
): Promise<Reply> {
  const headers = { cookie: context.cookie };
  expectStatus(await context.server.request('/api/me', { headers }), 200);
  return context.server.request(route, {
    ...options,
    headers: { ...headers, ...options.headers },
  });
}

/** A workflow that only reads keeps one server process for all of its samples. */
function readWorkflow(
  id: string,
  title: string,
  thresholdMs: number,
  route: (context: RunContext) => string,
  verify: (body: unknown, context: RunContext) => void,
): Workflow {
  return {
    id,
    title,
    thresholdMs,
    open: async (context) => {
      await context.server.start();
      return {
        sample: async () => {
          const reply = await timed(context, route(context));
          expectStatus(reply, 200);
          verify(JSON.parse(reply.body), context);
          return reply.elapsedMs;
        },
      };
    },
  };
}

const fullSync = readWorkflow(
  'W1',
  'Server: GET /api/sync?since=0',
  200,
  () => '/api/sync?since=0',
  (body) => {
    const sync = body as SyncResponse;
    if (sync.full) throw new Error('Expected an incremental response.');
    expectCount('lists', sync.lists.length, DATASET.lists);
    expectCount('items', sync.items.length, LIVE_ITEMS + DATASET.deletedItems);
  },
);

const addItem: Workflow = {
  id: 'W4',
  title: 'Server: PUT a new item into the largest list',
  thresholdMs: 50,
  open: async (context) => ({
    sample: async () => {
      await context.restoreDatabase();
      await context.server.start();
      const listId = context.fixture.households.a.largestListId;
      const itemId = deterministicId('w4:item');
      const reply = await timed(
        context,
        `/api/lists/${listId}/items/${itemId}`,
        {
          method: 'PUT',
          headers: { origin: context.server.origin },
          json: {
            name: NEW_ITEM_NAME,
            crossedOff: false,
            changedAt: new Date().toISOString(),
          },
        },
      );
      expectStatus(reply, 201);
      const { item, applied } = JSON.parse(reply.body) as {
        item: ListItem;
        applied: boolean;
      };
      if (!applied || item.id !== itemId || item.listId !== listId) {
        throw new Error('The new item was not applied as sent.');
      }
      return reply.elapsedMs;
    },
  }),
};

const suggestions = readWorkflow(
  'W5',
  'Server: GET /api/suggestions',
  100,
  () => '/api/suggestions',
  (body) => {
    expectCount(
      'suggestions',
      (body as { suggestions: Suggestion[] }).suggestions.length,
      DATASET.suggestions,
    );
  },
);

const incrementalSync = readWorkflow(
  'W8',
  'Server: GET /api/sync?since=<cursor>',
  50,
  (context) => `/api/sync?since=${context.fixture.syncCursor}`,
  (body) => {
    const sync = body as SyncResponse;
    expectCount('lists', sync.lists.length, 0);
    expectCount('items', sync.items.length, DATASET.changedItems);
  },
);

export const serverWorkflows: Workflow[] = [
  fullSync,
  addItem,
  suggestions,
  incrementalSync,
];
