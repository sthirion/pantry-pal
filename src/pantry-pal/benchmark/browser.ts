import path from 'node:path';
import { chromium, devices } from '@playwright/test';
import type { BrowserContext, Page, Request } from '@playwright/test';
import { restoreDirectory, snapshotDirectory } from './files.js';
import {
  deleteLocalData,
  serviceWorkerControls,
  serviceWorkerReady,
  storeCount,
  waitForQuiet,
  watchForEnd,
} from './page-scripts.js';
import type { BenchWindow, EndCondition } from './page-scripts.js';
import { PROTOCOL } from './stats.js';
import { DATASET, LARGEST_ITEMS } from './dataset.js';
import type { RunContext } from './workflow.js';

/** A page that shares the app's origin without starting the app. */
const INERT_PAGE = '/favicon.svg';
const DAY_SECONDS = 24 * 60 * 60;

export interface Browser {
  context: BrowserContext;
  page: Page;
}

export function largestListPath(context: RunContext): string {
  return `/lists/${context.fixture.households.a.largestListId}`;
}

export function overviewShown(context: RunContext): EndCondition {
  const { lists } = context.fixture.households.a;
  return {
    selector: '.list-row--list',
    count: lists.length,
    listCounts: Object.fromEntries(
      lists.map((list) => [list.name, list.activeItems]),
    ),
  };
}

export const allItemsShown: EndCondition = {
  selector: '.item-row',
  count: LARGEST_ITEMS,
};

export async function quiet(page: Page): Promise<void> {
  await page.evaluate(waitForQuiet, PROTOCOL.quietMs);
}

export async function throttle(browser: Browser): Promise<void> {
  const session = await browser.context.newCDPSession(browser.page);
  await session.send('Emulation.setCPUThrottlingRate', {
    rate: PROTOCOL.cpuThrottle,
  });
}

/** The duration the page measured, once its end condition has been painted. */
export async function elapsed(page: Page): Promise<number> {
  const handle = await page.waitForFunction(
    () => (globalThis as unknown as BenchWindow).__benchElapsed,
    undefined,
    { timeout: PROTOCOL.browserTimeoutMs },
  );
  return (await handle.jsonValue())!;
}

export async function waitForEnd(
  page: Page,
  condition: EndCondition,
): Promise<void> {
  await page.evaluate(watchForEnd, condition);
  await elapsed(page);
}

/** Opens the largest list and waits until its rows and the suggestion pool have loaded. */
export async function openLargestList(
  page: Page,
  context: RunContext,
): Promise<void> {
  // Awaited together, so a failed load never leaves the response wait unhandled.
  await Promise.all([
    page.waitForResponse('**/api/suggestions'),
    page
      .goto(largestListPath(context))
      .then(() => waitForEnd(page, allItemsShown)),
  ]);
  await quiet(page);
}

const isApi = (url: string) => new URL(url).pathname.startsWith('/api/');

/** Records every API answer of 400 or more, and which requests are still unanswered. */
function watchApi(browserContext: BrowserContext) {
  const pending = new Set<Request>();
  let failure: string | undefined;
  browserContext.on('request', (request) => {
    if (isApi(request.url())) pending.add(request);
  });
  browserContext.on('requestfailed', (request) => pending.delete(request));
  browserContext.on('response', (response) => {
    const request = response.request();
    pending.delete(request);
    if (isApi(response.url()) && response.status() >= 400) {
      const { pathname } = new URL(response.url());
      failure ??= `${request.method()} ${pathname} answered ${response.status()}.`;
    }
  });
  return {
    /** Lets the page finish what it still sends, so a late failure is seen before closing. */
    settle: async (page: Page) => {
      do await quiet(page);
      while (pending.size > 0 && failure === undefined);
    },
    check: () => {
      if (failure !== undefined) throw new Error(failure);
    },
  };
}

/**
 * Runs `work` in a browser on the profile and always closes it; `work` has the sample timeout.
 * Any API answer of 400 or more fails it, also one that arrives after `work` has finished.
 */
export async function withBrowser<T>(
  context: RunContext,
  profile: string,
  work: (browser: Browser) => Promise<T>,
): Promise<T> {
  context.signal.throwIfAborted();
  const browserContext = await chromium.launchPersistentContext(profile, {
    ...devices[PROTOCOL.device],
    baseURL: context.server.origin,
    locale: 'en-US',
    // The harness handles signals itself, so it can still remove the profile.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  let timer: NodeJS.Timeout | undefined;
  let abort: (() => void) | undefined;
  try {
    browserContext.setDefaultTimeout(PROTOCOL.browserTimeoutMs);
    const api = watchApi(browserContext);
    const page = browserContext.pages()[0] ?? (await browserContext.newPage());
    const stopped = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('The browser sample timed out.')),
        PROTOCOL.browserTimeoutMs,
      );
      abort = () => reject(new Error('Interrupted.'));
      context.signal.addEventListener('abort', abort, { once: true });
    });
    const finished = work({ context: browserContext, page }).then(
      async (result) => {
        await api.settle(page);
        return result;
      },
    );
    // A failed API answer explains a failure better than the timeout it caused.
    return await Promise.race([finished, stopped]).finally(api.check);
  } finally {
    clearTimeout(timer);
    if (abort) context.signal.removeEventListener('abort', abort);
    await browserContext.close();
  }
}

/**
 * Builds the signed-in profile of one workflow and snapshots it with the browser closed. `synced`
 * holds the local data, suggestion pool and cached shell; `empty` the same without local data.
 */
export async function prepareProfile(
  context: RunContext,
  name: string,
  kind: 'synced' | 'empty',
): Promise<() => string> {
  const profile = path.join(context.runDir, `profile-${name}`);
  const snapshot = path.join(context.runDir, `profile-${name}-snapshot`);
  await withBrowser(context, profile, async ({ context: chrome, page }) => {
    const version = chrome.browser()?.version();
    if (version) context.recordEnvironment('chromium', version);
    await chrome.addCookies(
      context.cookie.split('; ').map((pair) => {
        const separator = pair.indexOf('=');
        return {
          name: pair.slice(0, separator),
          value: pair.slice(separator + 1),
          url: context.server.origin,
          // Without an expiry the cookie would be gone when the browser closes.
          expires: Math.floor(Date.now() / 1000) + DAY_SECONDS,
        };
      }),
    );
    await page.goto('/lists');
    await waitForEnd(page, overviewShown(context));
    await page.evaluate(serviceWorkerReady);
    await page.waitForFunction(serviceWorkerControls);
    // A second opening, under the worker's control, fills the asset cache.
    await openLargestList(page, context);
    const stored = await page.evaluate(storeCount, 'suggestions');
    if (stored !== DATASET.suggestions) {
      throw new Error(`Expected ${DATASET.suggestions} names, got ${stored}.`);
    }
    await page.goto('/lists');
    await waitForEnd(page, overviewShown(context));
    await quiet(page);
    if (kind === 'empty') {
      await page.goto(INERT_PAGE);
      await page.evaluate(deleteLocalData);
    }
  });
  snapshotDirectory(profile, snapshot);
  return () => {
    restoreDirectory(snapshot, profile);
    return profile;
  };
}
