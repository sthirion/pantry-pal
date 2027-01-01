import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from '@playwright/test';
import {
  allItemsShown,
  elapsed,
  largestListPath,
  openLargestList,
  overviewShown,
  prepareProfile,
  quiet,
  throttle,
  waitForEnd,
  withBrowser,
} from './browser.js';
import type { Browser } from './browser.js';
import { LARGEST_ITEMS } from './dataset.js';
import {
  storeCount,
  watchForEnd,
  watchOutboxAfterReconnect,
} from './page-scripts.js';
import { verifyQueueApplied } from './queue-check.js';
import { NEW_ITEM_NAME } from './server-workflows.js';
import { PROTOCOL } from './stats.js';
import type { RunContext, Sample, Workflow } from './workflow.js';

/** `MAX_SUGGESTIONS_SHOWN` of the frontend. */
const SUGGESTIONS_SHOWN = 8;
const ADD_FIELD = 'input[role="combobox"]';

/**
 * Every sample starts a browser on a restored copy of the profile. A workflow that writes also
 * gets the database back, which needs a newly started server.
 */
function browserWorkflow(options: {
  id: string;
  title: string;
  thresholdMs: number;
  profile: 'synced' | 'empty';
  writes: boolean;
  measure: (browser: Browser, context: RunContext) => Promise<Sample>;
  /** Runs with the browser closed; `context.server` is still running. */
  verify?: (context: RunContext) => Promise<void>;
}): Workflow {
  const { id, title, thresholdMs, profile, writes, measure, verify } = options;
  return {
    id,
    title,
    thresholdMs,
    open: async (context) => {
      await context.server.start();
      const restoreProfile = await prepareProfile(context, id, profile);
      return {
        sample: async () => {
          if (writes) {
            await context.restoreDatabase();
            await context.server.start();
          }
          const duration = await withBrowser(
            context,
            restoreProfile(),
            (browser) => measure(browser, context),
          );
          await verify?.(context);
          return duration;
        },
      };
    },
  };
}

/** Navigation to the lists overview until every list and its count are painted. */
async function openOverview(
  browser: Browser,
  context: RunContext,
): Promise<number> {
  await throttle(browser);
  await browser.page.addInitScript(watchForEnd, overviewShown(context));
  await browser.page.goto('/lists', { waitUntil: 'commit' });
  return elapsed(browser.page);
}

const openWithLocalData = browserWorkflow({
  id: 'W2',
  title: 'Browser: open the lists overview with local data',
  thresholdMs: 1000,
  profile: 'synced',
  writes: false,
  measure: openOverview,
});

const openLargest = browserWorkflow({
  id: 'W3',
  title: 'Browser: tap the largest list',
  thresholdMs: 1000,
  profile: 'synced',
  writes: false,
  measure: async (browser, context) => {
    const { page } = browser;
    await page.goto('/lists');
    await waitForEnd(page, overviewShown(context));
    await quiet(page);
    await throttle(browser);
    await page.evaluate(watchForEnd, {
      ...allItemsShown,
      startEvent: 'pointerdown' as const,
    });
    await page.locator(`a[href="${largestListPath(context)}"]`).tap();
    return elapsed(page);
  },
});

const suggest = browserWorkflow({
  id: 'W6',
  title: 'Browser: type s until 8 suggestions show',
  thresholdMs: 100,
  profile: 'synced',
  writes: false,
  measure: async (browser, context) => {
    const { page } = browser;
    await openLargestList(page, context);
    await page.locator(ADD_FIELD).focus();
    await quiet(page);
    await throttle(browser);
    await page.evaluate(watchForEnd, {
      selector: '[role="listbox"] [role="option"]',
      count: SUGGESTIONS_SHOWN,
      startEvent: 'keydown' as const,
    });
    await page.keyboard.press('s');
    return elapsed(page);
  },
});

const addInBrowser = browserWorkflow({
  id: 'W7',
  title: 'Browser: submit a new item until its row shows',
  thresholdMs: 200,
  profile: 'synced',
  writes: true,
  measure: async (browser, context) => {
    const { page } = browser;
    await openLargestList(page, context);
    await page.locator(ADD_FIELD).fill(NEW_ITEM_NAME);
    await quiet(page);
    await throttle(browser);
    await page.evaluate(watchForEnd, {
      selector: '.item-row__name',
      count: LARGEST_ITEMS + 1,
      text: NEW_ITEM_NAME,
      startEvent: 'keydown' as const,
    });
    // The row shows before the server has it: wait for the save too, outside the timed part.
    const [saved, duration] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          /^\/api\/lists\/[^/]+\/items\/[^/]+$/.test(
            new URL(response.url()).pathname,
          ),
      ),
      page.keyboard.press('Enter').then(() => elapsed(page)),
    ]);
    if (!saved.ok()) {
      throw new Error(`Saving the item failed with status ${saved.status()}.`);
    }
    return duration;
  },
});

const firstPull = browserWorkflow({
  id: 'W9',
  title: 'Browser: signed in with an empty local store until the lists show',
  thresholdMs: 3000,
  profile: 'empty',
  writes: true,
  measure: openOverview,
});

/** The same offline queue in every sample: all the adds, then all the cross-offs. */
async function queueOfflineChanges(
  page: Page,
  context: RunContext,
): Promise<void> {
  const { adds, crossOffs } = context.fixture.households.a.offlineChanges;
  const field = page.locator(ADD_FIELD);
  let rows = LARGEST_ITEMS;
  for (const name of adds) {
    await field.fill(name);
    await field.press('Enter');
    rows += 1;
    await waitForEnd(page, { selector: '.item-row', count: rows });
  }
  for (const item of crossOffs) {
    const toggle = `[data-item-id="${item.id}"]`;
    await page.locator(toggle).tap();
    await waitForEnd(page, {
      selector: `${toggle}[aria-pressed="true"]`,
      count: 1,
    });
  }
  const queued = await page.evaluate(storeCount, 'outbox');
  if (queued !== adds.length + crossOffs.length) {
    throw new Error(`Expected a full offline queue, got ${queued} changes.`);
  }
}

const reconnect = browserWorkflow({
  id: 'W10',
  title: 'Browser: reconnect with 25 queued changes until the outbox is empty',
  thresholdMs: 10_000,
  profile: 'synced',
  writes: true,
  measure: async (browser, context) => {
    const { page } = browser;
    await openLargestList(page, context);
    const failedSends: number[] = [];
    page.on('requestfailed', (request) => {
      if (new URL(request.url()).pathname.startsWith('/api/lists/')) {
        failedSends.push(Date.now());
      }
    });
    await browser.context.setOffline(true);
    await queueOfflineChanges(page, context);
    const firstFailure = failedSends[0];
    const wait =
      firstFailure === undefined
        ? undefined
        : firstFailure + PROTOCOL.reconnectAfterMs - Date.now();
    if (wait === undefined || wait < 0) {
      throw new Error('The offline queue did not follow the fixed sequence.');
    }
    await sleep(wait, undefined, { signal: context.signal });
    if (failedSends.length !== PROTOCOL.offlineAttempts) {
      throw new Error(
        `Expected ${PROTOCOL.offlineAttempts} failed sends, got ${failedSends.length}.`,
      );
    }
    await page.evaluate(watchOutboxAfterReconnect, PROTOCOL.outboxPollMs);
    await throttle(browser);
    let resentAt: number | undefined;
    page.on('request', (request) => {
      if (
        request.method() !== 'GET' &&
        new URL(request.url()).pathname.startsWith('/api/lists/')
      ) {
        resentAt ??= Date.now();
      }
    });
    const onlineAt = Date.now();
    await browser.context.setOffline(false);
    const duration = await elapsed(page);
    if (resentAt === undefined) {
      throw new Error('No queued change was sent after reconnecting.');
    }
    const conflicts = await page.evaluate(storeCount, 'itemConflicts');
    if (conflicts !== 0) {
      throw new Error(`${conflicts} queued changes ended in a conflict.`);
    }
    return { elapsedMs: duration, firstResendMs: resentAt - onlineAt };
  },
  verify: async (context) => {
    await context.server.stop();
    verifyQueueApplied(context.dbPath, context.fixture.households.a);
  },
});

export const browserWorkflows: Workflow[] = [
  openWithLocalData,
  openLargest,
  suggest,
  addInBrowser,
  firstPull,
  reconnect,
];
