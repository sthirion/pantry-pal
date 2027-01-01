import { EventEmitter } from 'node:events';
import type { Page } from '@playwright/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openLargestList, withBrowser } from './browser.js';
import type { RunContext } from './workflow.js';

const launch = vi.hoisted(() => vi.fn());

vi.mock('@playwright/test', () => ({
  chromium: { launchPersistentContext: launch },
  devices: {},
}));

const context = {
  signal: new AbortController().signal,
  server: { origin: 'http://127.0.0.1:1' },
  fixture: { households: { a: { largestListId: 'largest' } } },
} as unknown as RunContext;

let events: EventEmitter;
let close: ReturnType<typeof vi.fn>;
/** What happens while the harness waits for the page to become quiet. */
let whileQuiet: () => void;

beforeEach(() => {
  events = new EventEmitter();
  close = vi.fn(async () => {});
  whileQuiet = () => {};
  const page = { evaluate: async () => whileQuiet() };
  launch.mockResolvedValue(
    Object.assign(events, {
      setDefaultTimeout: () => {},
      pages: () => [page],
      close,
    }),
  );
});

function apiRequest(path: string) {
  const request = {
    url: () => `http://127.0.0.1:1${path}`,
    method: () => 'PUT',
  };
  events.emit('request', request);
  return (status: number) =>
    events.emit('response', {
      request: () => request,
      url: request.url,
      status: () => status,
    });
}

describe('withBrowser', () => {
  it('returns the result when every API answer succeeds', async () => {
    const result = withBrowser(context, 'profile', async () => {
      apiRequest('/api/sync')(200);
      apiRequest('/favicon.svg')(404);
      return 5;
    });

    await expect(result).resolves.toBe(5);
    expect(close).toHaveBeenCalled();
  });

  it.each([400, 429, 500])(
    'fails a sample that got a %i from the API',
    async (status) => {
      const result = withBrowser(context, 'profile', async () => {
        apiRequest('/api/sync?since=1')(status);
        return 5;
      });

      await expect(result).rejects.toThrow(`PUT /api/sync answered ${status}.`);
      expect(close).toHaveBeenCalled();
    },
  );

  it('waits for an unanswered request, so a late failure counts', async () => {
    let answer: (status: number) => void;
    let waits = 0;
    whileQuiet = () => {
      if (++waits === 2) answer(500);
    };

    const result = withBrowser(context, 'profile', async () => {
      answer = apiRequest('/api/lists/a/items/b');
      return 5;
    });

    await expect(result).rejects.toThrow('answered 500');
  });

  it('names the API failure rather than what it caused', async () => {
    const result = withBrowser(context, 'profile', async () => {
      apiRequest('/api/sync')(500);
      throw new Error('Timeout 60000ms exceeded.');
    });

    await expect(result).rejects.toThrow('PUT /api/sync answered 500.');
    expect(close).toHaveBeenCalled();
  });
});

describe('openLargestList', () => {
  it('reports a failed load and leaves no response wait unhandled', async () => {
    let rejectWait: (error: Error) => void;
    const page = {
      waitForResponse: () =>
        new Promise((_, reject) => {
          rejectWait = reject;
        }),
      goto: async () => {
        throw new Error('Navigation failed.');
      },
    } as unknown as Page;

    await expect(openLargestList(page, context)).rejects.toThrow(
      'Navigation failed.',
    );
    // Closing the browser ends the wait; Vitest fails the run on an unhandled rejection.
    rejectWait!(new Error('The page was closed.'));
    await new Promise((resolve) => setImmediate(resolve));
  });
});
