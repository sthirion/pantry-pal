import AxeBuilder from '@axe-core/playwright';
import { expect, MARKET_ID, openMarketList, test } from './fixtures.js';

// Measured on main c6332fc with the standard Market fixture and Pixel 7 viewport.
const MAIN_INPUT_TOP = 302.875;

test.describe('Compact list controls @TEST', () => {
  test('preserves names and alignment while saving at least 60px on Pixel 7', async ({
    page,
    api,
  }) => {
    void api;
    await page.setViewportSize({ width: 412, height: 839 });
    await openMarketList(page);
    const input = page.getByRole('combobox', { name: 'Add an item' });
    const add = page.getByRole('button', { name: 'Add item' });
    const back = page.getByRole('link', { name: 'Back to lists' });
    await expect(input).toHaveAttribute('placeholder', 'Add an item');
    await expect(page.getByText('Add an item', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Back to lists', { exact: true })).toHaveCount(
      0,
    );
    await expect(back).toHaveAttribute('href', '/lists');
    const backBox = await back.boundingBox();
    expect(backBox!.width).toBeGreaterThanOrEqual(44);
    expect(backBox!.height).toBeGreaterThanOrEqual(44);

    const checkAlignment = async () => {
      const inputBox = await input.boundingBox();
      const addBox = await add.boundingBox();
      expect(
        Math.abs(
          inputBox!.y + inputBox!.height / 2 - addBox!.y - addBox!.height / 2,
        ),
      ).toBeLessThanOrEqual(1);
      return inputBox!;
    };
    expect((await checkAlignment()).y).toBeLessThanOrEqual(MAIN_INPUT_TOP - 60);
    await add.click();
    await expect(page.getByRole('alert')).toHaveText('Enter an item name.');
    await checkAlignment();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await page.getByRole('button', { name: 'Sign out' }).focus();
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();
    const outline = await back.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        style: style.outlineStyle,
        width: parseFloat(style.outlineWidth),
      };
    });
    expect(outline.style).toBe('solid');
    expect(outline.width).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
  });

  test('keeps the arrow usable with a 100-character title at 320px', async ({
    page,
    api,
  }) => {
    void api;
    const name = 'A'.repeat(100);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.route('**/api/sync**', (route) =>
      route.fulfill({
        json: {
          version: 1,
          full: true,
          lists: [
            {
              id: MARKET_ID,
              name,
              version: 1,
              updatedAt: '2026-01-01T00:00:00.000Z',
              deletedAt: null,
            },
          ],
          items: [],
        },
      }),
    );
    await page.goto(`/lists/${MARKET_ID}`);
    await expect(page.getByRole('heading', { name })).toBeVisible();
    const arrow = page.getByRole('link', { name: 'Back to lists' });
    const box = await arrow.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
  });

  for (const scheme of ['light', 'dark'] as const) {
    test(`placeholder has at least 4.5:1 contrast in ${scheme}`, async ({
      page,
      api,
    }) => {
      void api;
      await page.emulateMedia({ colorScheme: scheme });
      await openMarketList(page);
      const ratio = await page
        .getByRole('combobox', { name: 'Add an item' })
        .evaluate((element) => {
          const rgb = (color: string) => {
            const channels = color.match(/[\d.]+/g);
            if (!channels || channels.length < 3)
              throw new Error(`Unexpected color: ${color}`);
            return channels.slice(0, 3).map(Number);
          };
          const luminance = (channels: number[]) => {
            const [red, green, blue] = channels.map((value) => {
              const channel = value / 255;
              return channel <= 0.04045
                ? channel / 12.92
                : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
          };
          const foreground = getComputedStyle(element, '::placeholder');
          if (foreground.opacity !== '1')
            throw new Error('Placeholder is translucent');
          const values = [
            luminance(rgb(foreground.color)),
            luminance(rgb(getComputedStyle(element).backgroundColor)),
          ].sort((a, b) => b - a);
          return (values[0]! + 0.05) / (values[1]! + 0.05);
        });
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    });
  }
});
