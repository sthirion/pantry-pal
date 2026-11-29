import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

function colorContrast(
  foregroundColor: string,
  backgroundColor: string,
): number {
  const luminance = (color: string) => {
    const components = color.match(/[\d.]+/g);
    if (!components || components.length < 3) {
      throw new Error(`Unexpected color: ${color}`);
    }
    const [red, green, blue] = components.slice(0, 3).map((value) => {
      const channel = Number(value) / 255;
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const [high, low] = [
    luminance(foregroundColor),
    luminance(backgroundColor),
  ].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

async function contrast(
  foreground: Locator,
  background: Locator,
): Promise<number> {
  const foregroundColor = await foreground.evaluate(
    (element) => getComputedStyle(element).color,
  );
  const backgroundColor = await background.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  return colorContrast(foregroundColor, backgroundColor);
}

async function clickBlankSpace(
  page: Page,
  primary: Locator,
  secondary: Locator,
): Promise<void> {
  const left = await primary.boundingBox();
  const right = await secondary.boundingBox();
  const row = await primary.locator('..').boundingBox();
  expect(left).not.toBeNull();
  expect(right).not.toBeNull();
  expect(row).not.toBeNull();
  const y = left!.y + left!.height / 2;
  const sameLine = right!.y <= y && y <= right!.y + right!.height;
  const edge = sameLine ? right!.x : row!.x + row!.width - 12;
  const space = edge - left!.x - left!.width;
  expect(space).toBeGreaterThan(4);
  const x = left!.x + left!.width + space / 2;
  expect(
    await page.evaluate(
      ({ x: targetX, y: targetY }) =>
        document.elementFromPoint(targetX, targetY)?.closest('button, a') ===
        null,
      { x, y },
    ),
  ).toBe(true);
  await page.mouse.click(x, y);
  await page.touchscreen.tap(x, y);
}

test.describe('Shaded list and item rows @TEST', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`preserves contrast, control boundaries, and accessibility in ${scheme}`, async ({
      page,
      api,
    }) => {
      void api;
      await page.setViewportSize({ width: 320, height: 800 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/lists');
      const link = page.getByRole('link', {
        name: 'Market 1 item left',
        exact: true,
      });
      await expect(link).toBeVisible();
      const listRow = link.locator('..');
      const rowBackground = await listRow.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      );
      const pageBackground = await page
        .locator('body')
        .evaluate((element) => getComputedStyle(element).backgroundColor);
      expect(rowBackground).not.toBe(pageBackground);
      expect(
        colorContrast(rowBackground, pageBackground),
      ).toBeGreaterThanOrEqual(1.2);
      expect(await contrast(link, listRow)).toBeGreaterThanOrEqual(4.5);
      const pill = link.locator('.count-pill');
      await expect(pill).toBeVisible();
      await expect(pill).toHaveText('1');
      expect(await contrast(pill, pill)).toBeGreaterThanOrEqual(4.5);
      const linkBox = await link.boundingBox();
      expect(linkBox!.width).toBeGreaterThanOrEqual(44);
      expect(linkBox!.height).toBeGreaterThanOrEqual(44);
      await clickBlankSpace(
        page,
        link,
        page.getByRole('button', { name: 'Rename Market' }),
      );
      await expect(page).toHaveURL(/\/lists$/);
      await page.getByLabel('New list name').fill('Pantry');
      await page.getByRole('button', { name: 'Create list' }).click();
      const otherList = page.getByRole('link', {
        name: 'Pantry no items left',
      });
      await expect(otherList).toBeVisible();
      const firstListBox = await listRow.boundingBox();
      const secondListBox = await otherList.locator('..').boundingBox();
      expect(
        secondListBox!.y - firstListBox!.y - firstListBox!.height,
      ).toBeGreaterThanOrEqual(8);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.getByRole('button', { name: 'Create list' }).focus();
      await page.keyboard.press('Tab');
      await expect(link).toBeFocused();
      await expect(link).toHaveCSS('outline-style', 'solid');
      await expect(link).toHaveCSS('outline-width', '3px');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: 'Market' })).toBeVisible();

      const active = page.getByRole('button', { name: 'Cross off milk' });
      const crossed = page.getByRole('button', { name: 'Restore bread' });
      await expect(active).toBeVisible();
      const activeRow = active.locator('..');
      const crossedRow = crossed.locator('..');
      expect(await contrast(active, activeRow)).toBeGreaterThanOrEqual(4.5);
      expect(
        await contrast(crossed.getByText('bread'), crossedRow),
      ).toBeGreaterThanOrEqual(4.5);
      for (const control of [
        active,
        crossed,
        page.getByRole('button', { name: 'Actions for milk' }),
      ]) {
        const box = await control.boundingBox();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
      await clickBlankSpace(
        page,
        active,
        page.getByRole('button', { name: 'Actions for milk' }),
      );
      await expect(active).toBeVisible();
      await clickBlankSpace(
        page,
        crossed,
        page.getByRole('button', { name: 'Actions for bread' }),
      );
      await expect(crossed).toBeVisible();
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

      await active.focus();
      await page.keyboard.press('Space');
      await expect(
        page.getByRole('button', { name: 'Restore milk' }),
      ).toBeVisible();
      await page.getByRole('link', { name: 'Back to lists' }).click();
      const emptyLink = page.getByRole('link', {
        name: 'Market no items left',
        exact: true,
      });
      await expect(emptyLink).toBeVisible();
      await expect(emptyLink.locator('.count-pill')).toHaveCount(0);

      await emptyLink.click();
      await page.getByRole('button', { name: 'Restore milk' }).click();
      await page.getByRole('combobox', { name: 'Add an item' }).fill('water');
      await page.getByRole('button', { name: 'Add item' }).click();
      await expect(
        page.getByRole('button', { name: 'Cross off water' }),
      ).toBeVisible();
      const activeRows = page
        .getByRole('list', { name: 'Items to buy' })
        .getByRole('listitem');
      await expect(activeRows).toHaveCount(2);
      const first = await activeRows.nth(0).boundingBox();
      const second = await activeRows.nth(1).boundingBox();
      expect(second!.y - first!.y - first!.height).toBeGreaterThanOrEqual(8);
    });
  }
});
