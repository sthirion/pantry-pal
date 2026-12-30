import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page, Request, Route } from '@playwright/test';
import {
  addItem,
  crossOffButton,
  expect,
  serverItems,
  startWithList,
  syncPair,
  tabTo,
  test,
  waitingToSync,
} from './journeys.js';

const UNREADABLE =
  'The server sent a response the app could not read. Your local changes are kept.';
const MARKER = 'SECRET-MARKER';
const MIN_TOUCH_TARGET = 44;

// WebKit does not route requests of a page that a service worker controls through `page.route`.
test.use({ serviceWorkers: 'block' });

const isItemPut = (request: Request): boolean =>
  request.method() === 'PUT' &&
  /\/api\/lists\/[^/]+\/items\/[^/]+$/.test(request.url());

/**
 * Adds "Eggs" offline and reconnects while every acknowledgement of it is `invalid`, until
 * `heal` lets the requests reach the server again.
 */
async function addOfflineWithInvalidAck(
  page: Page,
  invalid: Parameters<Route['fulfill']>[0],
) {
  const sent: Array<{ url: string; body: string | null }> = [];
  let broken = true;
  await page.context().setOffline(true);
  await addItem(page, 'Eggs');
  await expect(waitingToSync(page)).toBeVisible();
  await page.route('**/api/lists/*/items/*', async (route) => {
    const request = route.request();
    if (!isItemPut(request)) return route.fallback();
    sent.push({ url: request.url(), body: request.postData() });
    return broken ? route.fulfill(invalid) : route.fallback();
  });
  await page.context().setOffline(false);
  return {
    sent,
    heal: () => {
      broken = false;
    },
  };
}

/**
 * Freezes the page's timers just after an invalid answer, while the next automatic retry is at
 * least a second away. From then on only "Try syncing again" can send the change.
 */
async function holdAutomaticRetry(page: Page): Promise<void> {
  await page.waitForResponse((response) => isItemPut(response.request()));
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
}

async function expectTouchTarget(control: Locator): Promise<void> {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
  expect(box!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

test.describe('Unreadable server responses @TEST', () => {
  test('sam keeps an offline change and delivers it with only the keyboard', async ({
    page,
  }, testInfo) => {
    // Given
    await page.clock.install();
    await startWithList(page, syncPair(testInfo).sam);
    const alert = page.getByRole('alert').filter({ hasText: UNREADABLE });
    const retry = alert.getByRole('button', {
      name: 'Try syncing again',
      exact: true,
    });

    // When the reconnected change is acknowledged with an empty 200
    const ack = await addOfflineWithInvalidAck(page, {
      status: 200,
      body: '',
    });

    // Then
    await expect(alert).toBeVisible();
    await expect(waitingToSync(page)).toBeVisible();
    await expect(crossOffButton(page, 'Eggs')).toBeVisible();
    await expectTouchTarget(retry);
    await expectNoAxeViolations(page);
    expect(await serverItems(page)).toEqual([]);

    // When the answer is valid again and sam retries
    await holdAutomaticRetry(page);
    ack.heal();
    const delivered = page.waitForResponse((response) =>
      isItemPut(response.request()),
    );
    await tabTo(page, retry);
    await page.keyboard.press('Enter');
    await delivered;
    await page.clock.resume();

    // Then the same change arrives once
    await expect(alert).toHaveCount(0);
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'Eggs', crossedOff: false }]);
    expect(ack.sent.at(-1)).toEqual(ack.sent[0]);
  });

  test('sam keeps an offline change and delivers it by tapping retry', async ({
    page,
  }, testInfo) => {
    // Given
    const output: string[] = [];
    page.on('console', (message) => output.push(message.text()));
    page.on('pageerror', (error) => output.push(error.message));
    await page.clock.install();
    await startWithList(page, syncPair(testInfo).sam);
    const alert = page.getByRole('alert').filter({ hasText: UNREADABLE });

    // When the reconnected change is acknowledged with an HTML page
    const ack = await addOfflineWithInvalidAck(page, {
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><p>${MARKER}</p>`,
    });

    // Then
    await expect(alert).toBeVisible();
    await expect(waitingToSync(page)).toBeVisible();
    await expect(crossOffButton(page, 'Eggs')).toBeVisible();
    await expect(page.locator('body')).not.toContainText(MARKER);

    // When
    await holdAutomaticRetry(page);
    ack.heal();
    const delivered = page.waitForResponse((response) =>
      isItemPut(response.request()),
    );
    await alert
      .getByRole('button', { name: 'Try syncing again', exact: true })
      .tap();
    await delivered;
    await page.clock.resume();

    // Then
    await expect(alert).toHaveCount(0);
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'Eggs', crossedOff: false }]);
    expect(output.filter((line) => line.includes(MARKER))).toEqual([]);
  });
});
