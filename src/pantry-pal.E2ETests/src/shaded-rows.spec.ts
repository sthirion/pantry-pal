import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page, Request } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { tabTo } from './journeys.js';

function colorContrast(
  foregroundColor: string,
  backgroundColor: string,
): number {
  const luminance = (color: string) => {
    const components = color.match(
      /^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/,
    );
    if (
      !components ||
      (components[4] !== undefined && Number(components[4]) !== 1)
    ) {
      throw new Error(`Unexpected color: ${color}`);
    }
    const [red, green, blue] = components.slice(1, 4).map((value) => {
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
  secondary: Locator | null,
  assertUnchanged: () => Promise<void>,
): Promise<void> {
  const left = await primary.boundingBox();
  const right = secondary ? await secondary.boundingBox() : null;
  const row = await primary.locator('..').boundingBox();
  expect(left).not.toBeNull();
  if (secondary) expect(right).not.toBeNull();
  expect(row).not.toBeNull();
  const y = left!.y + left!.height / 2;
  const sameLine = right && right.y <= y && y <= right.y + right.height;
  const edge = sameLine ? right.x : row!.x + row!.width - 12;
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
  await assertUnchanged();
  await page.touchscreen.tap(x, y);
  await assertUnchanged();
}

async function checkItemBlankSpace(
  page: Page,
  target: Locator,
  targetId: string,
  secondary: Locator,
  sentinel: Locator,
  toggledSentinel: Locator,
  sentinelId: string,
) {
  const unexpected: Request[] = [];
  const recordWrite = (request: Request) => {
    if (
      request.method() === 'PUT' &&
      new URL(request.url()).pathname.endsWith(`/items/${targetId}`)
    ) {
      unexpected.push(request);
    }
  };
  page.on('request', recordWrite);
  try {
    await clickBlankSpace(page, target, secondary, async () => {
      const sent = page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname.endsWith(`/items/${sentinelId}`),
      );
      await sentinel.click();
      expect((await sent).ok()).toBe(true);
      await expect(toggledSentinel).toBeVisible();
      expect(unexpected).toHaveLength(0);
      await expect(target).toBeVisible();
      const restored = page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          new URL(response.url()).pathname.endsWith(`/items/${sentinelId}`),
      );
      await toggledSentinel.click();
      expect((await restored).ok()).toBe(true);
      await expect(sentinel).toBeVisible();
    });
  } finally {
    page.off('request', recordWrite);
  }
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
      const addList = page.getByRole('button', { name: 'Add new list' });
      await expect(addList).toHaveAttribute('title', 'Add new list');
      await expect(addList).toHaveAttribute('aria-expanded', 'false');
      const addBox = await addList.boundingBox();
      const headingBox = await page
        .getByRole('heading', { name: 'Lists' })
        .boundingBox();
      expect(addBox).not.toBeNull();
      expect(headingBox).not.toBeNull();
      expect(addBox!.width).toBeGreaterThanOrEqual(44);
      expect(addBox!.height).toBeGreaterThanOrEqual(44);
      expect(addBox!.x).toBeGreaterThan(headingBox!.x + headingBox!.width);
      expect(
        Math.abs(
          addBox!.y +
            addBox!.height / 2 -
            (headingBox!.y + headingBox!.height / 2),
        ),
      ).toBeLessThanOrEqual(1);
      const logoBox = await page
        .getByText('Pantry Pal', { exact: true })
        .boundingBox();
      const accountBox = await page
        .getByRole('button', { name: /Sam/ })
        .boundingBox();
      expect(logoBox).not.toBeNull();
      expect(accountBox).not.toBeNull();
      expect(
        Math.abs(
          logoBox!.y +
            logoBox!.height / 2 -
            (accountBox!.y + accountBox!.height / 2),
        ),
      ).toBeLessThanOrEqual(1);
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
      const reorder = page.getByRole('button', {
        name: 'Reorder Market',
        exact: true,
      });
      const reorderBox = await reorder.boundingBox();
      const rowBox = await listRow.boundingBox();
      const pillBox = await pill.boundingBox();
      expect(reorderBox).not.toBeNull();
      expect(rowBox).not.toBeNull();
      expect(pillBox).not.toBeNull();
      expect(linkBox!.x).toBe(rowBox!.x);
      expect(linkBox!.width + reorderBox!.width + 8).toBe(rowBox!.width);
      expect(reorderBox!.width).toBeGreaterThanOrEqual(44);
      expect(linkBox!.height).toBe(rowBox!.height);
      expect(reorderBox!.x + reorderBox!.width).toBe(rowBox!.x + rowBox!.width);
      expect(reorderBox!.x - (pillBox!.x + pillBox!.width)).toBe(20);
      await link.click({
        position: { x: linkBox!.width - 2, y: linkBox!.height / 2 },
      });
      await expect(page.getByRole('heading', { name: 'Market' })).toBeVisible();
      await page.getByRole('link', { name: 'Back to lists' }).click();
      await addList.click();
      const dialog = page.getByRole('dialog', { name: 'Add new list' });
      await expect(dialog).toBeVisible();
      await expect(page.getByLabel('New list name')).toBeFocused();
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.getByLabel('New list name').fill('Pantry');
      await page.getByRole('button', { name: 'Create list' }).click();
      await expect(dialog).not.toBeVisible();
      const otherList = page.getByRole('link', {
        name: 'Pantry no items left',
      });
      await expect(otherList).toBeVisible();
      const listRows = page
        .getByRole('list', { name: 'Lists' })
        .getByRole('listitem');
      const firstListBox = await listRows.nth(0).boundingBox();
      const secondListBox = await listRows.nth(1).boundingBox();
      expect(firstListBox).not.toBeNull();
      expect(secondListBox).not.toBeNull();
      const [upperRow, lowerRow] =
        firstListBox!.y <= secondListBox!.y
          ? [firstListBox!, secondListBox!]
          : [secondListBox!, firstListBox!];
      expect(lowerRow.y - upperRow.y - upperRow.height).toBeGreaterThanOrEqual(
        8,
      );
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await addList.focus();
      const manageLink = page.getByRole('link', {
        name: 'Manage items',
        exact: true,
      });
      await tabTo(page, manageLink);
      await tabTo(page, link);
      await expect(link).toHaveCSS('outline-style', 'solid');
      await expect(link).toHaveCSS('outline-width', '3px');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: 'Market' })).toBeVisible();

      const active = page.getByRole('button', { name: 'Cross off milk' });
      const crossed = page.getByRole('button', { name: 'Restore bread' });
      await expect(active).toBeVisible();
      const activeRow = active.locator('..');
      const crossedRow = crossed.locator('..');
      for (const [control, name] of [
        [active, 'milk'],
        [crossed, 'bread'],
      ] as const) {
        const label = await control
          .getByText(name, { exact: true })
          .boundingBox();
        const row = await control.locator('..').boundingBox();
        expect(label).not.toBeNull();
        expect(row).not.toBeNull();
        expect(
          Math.abs(label!.y + label!.height / 2 - (row!.y + row!.height / 2)),
        ).toBeLessThanOrEqual(1);
      }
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
      await checkItemBlankSpace(
        page,
        active,
        '0192f0c3-0000-7000-8000-000000000001',
        page.getByRole('button', { name: 'Actions for milk' }),
        crossed,
        page.getByRole('button', { name: 'Cross off bread' }),
        '0192f0c3-0000-7000-8000-000000000003',
      );
      await checkItemBlankSpace(
        page,
        crossed,
        '0192f0c3-0000-7000-8000-000000000003',
        page.getByRole('button', { name: 'Actions for bread' }),
        active,
        page.getByRole('button', { name: 'Restore milk' }),
        '0192f0c3-0000-7000-8000-000000000001',
      );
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

  test('mobile create dialog can be cancelled and reopened with its draft', async ({
    page,
    api,
  }) => {
    void api;
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/lists');
    const add = page.getByRole('button', { name: 'Add new list' });
    await add.click();
    const dialog = page.getByRole('dialog', { name: 'Add new list' });
    const input = dialog.getByLabel('New list name');
    await input.fill('Draft');
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(add).toBeFocused();
    await add.click();
    await expect(input).toHaveValue('Draft');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(add).toBeFocused();
  });
});
