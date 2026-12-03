import type { Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { expect, MARKET_ID, test } from './fixtures.js';

const longName =
  'A very long shopping list title that exceeds the available space';
const updatedAt = '2026-01-01T00:00:00.000Z';

async function openLongList(page: Page) {
  await page.route('**/api/sync**', (route) =>
    route.fulfill({
      json: {
        version: 1,
        full: true,
        lists: [
          {
            id: MARKET_ID,
            name: longName,
            version: 1,
            updatedAt,
            deletedAt: null,
          },
        ],
        items: Array.from({ length: 30 }, (_, index) => ({
          id: `item-${index}`,
          listId: MARKET_ID,
          name: `Item ${String(index).padStart(2, '0')}`,
          crossedOffAt: null,
          version: 1,
          itemRevision: 1,
          updatedAt,
          deletedAt: null,
        })),
      },
    }),
  );
  await page.goto(`/lists/${MARKET_ID}`);
  await expect(page.getByRole('heading', { name: longName })).toBeVisible();
}

test.describe('Sticky list header @TEST', () => {
  test('keeps the header and title fixed while the last item scrolls into view', async ({
    page,
    api,
  }) => {
    void api;
    await page.setViewportSize({ width: 320, height: 640 });
    await openLongList(page);
    const header = page.getByRole('banner');
    const heading = page.getByRole('heading', { name: longName });
    const back = page.getByRole('link', { name: 'Back to lists' });
    const replay = page.getByRole('button', {
      name: `Replay full list name: ${longName}`,
    });
    const beforeHeader = await header.boundingBox();
    const beforeHeading = await heading.boundingBox();
    const beforeBack = await back.boundingBox();
    const replayBox = await replay.boundingBox();
    expect(replayBox?.width).toBeGreaterThanOrEqual(44);
    expect(replayBox?.height).toBeGreaterThanOrEqual(44);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await expect(heading).not.toHaveClass(/items-title-bar__name--animating/, {
      timeout: 5000,
    });
    const animation = await heading.evaluate((element) => {
      const button = element.parentElement!.querySelector('button')!;
      return new Promise<{ elapsed: number; maximum: number; final: number }>(
        (resolve) => {
          const start = performance.now();
          let started = false;
          let maximum = 0;
          button.click();
          const frame = () => {
            const running = element.classList.contains(
              'items-title-bar__name--animating',
            );
            started ||= running;
            maximum = Math.max(maximum, element.scrollLeft);
            if (started && !running) {
              resolve({
                elapsed: performance.now() - start,
                maximum,
                final: element.scrollLeft,
              });
            } else {
              requestAnimationFrame(frame);
            }
          };
          requestAnimationFrame(frame);
        },
      );
    });
    expect(animation.maximum).toBeGreaterThan(0);
    expect(animation.final).toBe(0);
    expect(animation.elapsed).toBeLessThanOrEqual(4000);

    await page.locator('.app-scroll').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(heading).not.toHaveClass(/items-title-bar__name--animating/);
    const last = page.getByRole('button', { name: 'Actions for Item 09' });
    await expect(last).toBeInViewport();
    expect((await header.boundingBox())?.y).toBeCloseTo(beforeHeader!.y);
    expect((await heading.boundingBox())?.y).toBeCloseTo(beforeHeading!.y);
    expect((await back.boundingBox())?.y).toBeCloseTo(beforeBack!.y);
    expect(
      (await last.boundingBox())!.y + (await last.boundingBox())!.height,
    ).toBeLessThan(640);
    const bottomClearance = await last.evaluate((element) => {
      const scroller = element.closest('.app-scroll')!;
      return {
        gap:
          scroller.getBoundingClientRect().bottom -
          element.getBoundingClientRect().bottom,
        padding: parseFloat(getComputedStyle(scroller).paddingBottom),
      };
    });
    expect(bottomClearance.gap).toBeGreaterThanOrEqual(bottomClearance.padding);
    const first = page.getByRole('button', { name: 'Cross off Item 00' });
    await first.evaluate((element) => element.focus());
    await expect(first).toBeFocused();
    const focusedBox = await first.boundingBox();
    const titleBox = await page.locator('.items-title-bar').boundingBox();
    expect(focusedBox!.y).toBeGreaterThan(titleBox!.y + titleBox!.height);
    await back.click();
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
  });

  test('keeps the header fixed while the Lists screen scrolls', async ({
    page,
    api,
  }) => {
    void api;
    await page.setViewportSize({ width: 320, height: 640 });
    await page.route('**/api/sync**', (route) =>
      route.fulfill({
        json: {
          version: 1,
          full: true,
          lists: Array.from({ length: 30 }, (_, index) => ({
            id: `list-${index}`,
            name: `List ${String(index).padStart(2, '0')}`,
            version: 1,
            updatedAt,
            deletedAt: null,
          })),
          items: [],
        },
      }),
    );
    await page.goto('/lists');
    await expect(page.getByRole('link', { name: /List 29/ })).toBeVisible();
    const header = page.getByRole('banner');
    const before = await header.boundingBox();
    const scroller = page.locator('.app-scroll');
    const canScroll = await scroller.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    );
    expect(canScroll).toBe(true);
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(page.getByRole('link', { name: /List 29/ })).toBeInViewport();
    expect((await header.boundingBox())?.y).toBeCloseTo(before!.y);
    await page.context().setOffline(true);
    const offline = page.getByRole('button', { name: 'Offline', exact: true });
    await expect(offline).toBeVisible();
    const offlineBox = await offline.boundingBox();
    expect(offlineBox!.width).toBeGreaterThanOrEqual(44);
    expect(offlineBox!.height).toBeGreaterThanOrEqual(44);
  });

  test('keeps the input and active suggestion visible in a short viewport', async ({
    page,
    api,
  }) => {
    void api;
    await page.setViewportSize({ width: 320, height: 350 });
    await page.route('**/api/suggestions**', (route) =>
      route.fulfill({
        json: {
          suggestions: Array.from({ length: 8 }, (_, index) => ({
            name: `Fruit ${index}`,
            useCount: 1,
            lastUsedAt: updatedAt,
          })),
        },
      }),
    );
    await openLongList(page);
    const input = page.getByRole('combobox', { name: 'Add an item' });
    await input.fill('Fruit');
    const options = page.getByRole('listbox', { name: 'Suggestions' });
    await expect(options.getByRole('option')).toHaveCount(8);
    for (let index = 0; index < 8; index += 1) {
      await input.press('ArrowDown');
    }
    const active = options.getByRole('option', { selected: true });
    await expect(active).toBeVisible();
    const inputBox = await input.boundingBox();
    const activeBox = await active.boundingBox();
    const titleBox = await page.locator('.items-title-bar').boundingBox();
    const optionsBox = await options.boundingBox();
    const outlineOutset = await input.evaluate((element) => {
      const style = getComputedStyle(element);
      return parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    });
    expect(inputBox!.y - outlineOutset).toBeGreaterThanOrEqual(
      titleBox!.y + titleBox!.height,
    );
    expect(activeBox!.y).toBeGreaterThanOrEqual(optionsBox!.y);
    expect(activeBox!.y + activeBox!.height).toBeLessThanOrEqual(
      optionsBox!.y + optionsBox!.height,
    );
    expect(optionsBox!.y + optionsBox!.height).toBeLessThanOrEqual(350);
  });

  test('keeps focus and duplicate-highlight outlines inside the scroller', async ({
    page,
    api,
  }) => {
    void api;
    await page.setViewportSize({ width: 320, height: 640 });
    await openLongList(page);

    const back = page.getByRole('link', { name: 'Back to lists' });
    await page.getByRole('button', { name: 'Account menu for Sam' }).focus();
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();

    const input = page.getByRole('combobox', { name: 'Add an item' });
    await input.focus();
    const outlineSpace = async (selector: 'input' | 'highlight') =>
      (selector === 'input'
        ? input
        : page.getByRole('button', { name: 'Cross off Item 00' }).locator('..')
      ).evaluate((element) => {
        const scroller = element.closest('.app-scroll')!;
        const bounds = element.getBoundingClientRect();
        const clip = scroller.getBoundingClientRect();
        const style = getComputedStyle(element);
        const outline =
          parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        return {
          width: parseFloat(style.outlineWidth),
          left: bounds.left - outline - clip.left,
          right: clip.right - bounds.right - outline,
        };
      });

    const inputSpace = await outlineSpace('input');
    expect(inputSpace.width).toBeGreaterThan(0);
    expect(inputSpace.left).toBeGreaterThanOrEqual(0);
    expect(inputSpace.right).toBeGreaterThanOrEqual(0);

    await input.fill('Item 00');
    await input.press('Enter');
    await expect(
      page.getByRole('button', { name: 'Cross off Item 00' }).locator('..'),
    ).toHaveClass(/item-row--highlight/);
    const highlightSpace = await outlineSpace('highlight');
    expect(highlightSpace.width).toBeGreaterThan(0);
    expect(highlightSpace.left).toBeGreaterThanOrEqual(0);
    expect(highlightSpace.right).toBeGreaterThanOrEqual(0);
  });

  test('reduced motion presents a safe-area dialog that closes on scroll', async ({
    page,
    api,
  }) => {
    void api;
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openLongList(page);
    const trigger = page.getByRole('button', {
      name: `Show full list name: ${longName}`,
    });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Full list name' });
    await expect(dialog).toContainText(longName);
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(23);
    expect(box!.x + box!.width).toBeLessThanOrEqual(297);
    await trigger.click();
    await expect(dialog).toHaveCount(0);
    await trigger.click();
    await page.getByRole('link', { name: 'Back to lists' }).focus();
    await expect(dialog).toHaveCount(0);
    await trigger.click();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page.locator('.app-scroll').evaluate((element) => {
      element.scrollTop = 300;
    });
    await expect(dialog).toHaveCount(0);
    const triggerBox = await trigger.boundingBox();
    await page.mouse.click(
      triggerBox!.x + triggerBox!.width / 2,
      triggerBox!.y + triggerBox!.height / 2,
    );
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  });
});
