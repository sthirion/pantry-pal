import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  addItem,
  deleteItem,
  expect,
  sam,
  startWithList,
  test,
  uniqueName,
} from './journeys.js';

async function savedSuggestionNames(page: Page): Promise<string[]> {
  const response = await page.request.get('/api/suggestions');
  const body = (await response.json()) as {
    suggestions: Array<{ name: string }>;
  };
  return body.suggestions.map((suggestion) => suggestion.name);
}

async function openManageItems(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Account menu for / }).click();
  await page.getByRole('menuitem', { name: 'Items', exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Manage items' }),
  ).toBeVisible();
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

test.describe('Manage items @TEST', () => {
  test('sam deletes an item name that is on no list', async ({ page }) => {
    // Given
    const item = uniqueName('Forgotten');
    await startWithList(page, sam);
    await addItem(page, item);
    await expect.poll(() => savedSuggestionNames(page)).toContain(item);
    await deleteItem(page, item);
    await page.goto('/manage-items');
    const trash = page.getByRole('button', {
      name: `Delete ${item}`,
      exact: true,
    });
    await expect(trash).toBeVisible();

    // When
    await trash.click();
    const dialog = page.getByRole('dialog', { name: `Delete “${item}”?` });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page);
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();

    // Then
    await expect(trash).toHaveCount(0);
    await expect(page.getByText(`“${item}” deleted`)).toBeAttached();
    await expect.poll(() => savedSuggestionNames(page)).not.toContain(item);
  });

  test('sam cannot delete an item name that is on a list', async ({ page }) => {
    // Given
    const item = uniqueName('Kept');
    const listName = await startWithList(page, sam, 'Blocking');
    await addItem(page, item);
    await expect.poll(() => savedSuggestionNames(page)).toContain(item);
    await openManageItems(page);
    const trash = page.getByRole('button', {
      name: `Delete ${item}`,
      exact: true,
    });
    await expect(trash).toBeVisible();

    // When
    await trash.click();

    // Then
    const dialog = page.getByRole('dialog', {
      name: `“${item}” can’t be deleted`,
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('listitem')).toHaveText([listName]);
    await expect(
      dialog.getByRole('button', { name: 'Close', exact: true }),
    ).toBeFocused();
    await expectNoAxeViolations(page);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(trash).toBeFocused();
    expect(await savedSuggestionNames(page)).toContain(item);
  });

  test('sam follows a list link from the blocked dialog to the highlighted item', async ({
    page,
  }) => {
    // Given
    const item = uniqueName('Linked');
    const listName = await startWithList(page, sam, 'Linking');
    await addItem(page, item);
    await expect.poll(() => savedSuggestionNames(page)).toContain(item);
    await openManageItems(page);
    await page
      .getByRole('button', { name: `Delete ${item}`, exact: true })
      .click();
    const dialog = page.getByRole('dialog');

    // When
    await dialog.getByRole('link', { name: listName, exact: true }).click();

    // Then
    await expect(page).toHaveURL(/\/lists\/[^/]+$/);
    await expect(page.getByRole('heading', { name: listName })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    // Arriving from the link shows only the border, not the "Already on the list" note.
    await expect(page.locator('.item-row--highlight')).toBeVisible();
    await expect(page.getByText('Already on the list')).toHaveCount(0);
  });

  test('sam renames an item and the list shows the new name', async ({
    page,
  }) => {
    // Given
    const item = uniqueName('Mispelt');
    const renamed = uniqueName('Corrected');
    const listName = await startWithList(page, sam, 'Renaming');
    await addItem(page, item);
    await expect.poll(() => savedSuggestionNames(page)).toContain(item);
    await openManageItems(page);

    // When
    const name = page.getByRole('button', {
      name: `Rename ${item}`,
      exact: true,
    });
    await name.tap();
    await page.getByRole('button', { name: 'Cancel', exact: true }).tap();
    await name.tap();
    const field = page.getByRole('textbox', { name: `New name for ${item}` });
    await expect(field).toBeFocused();
    await expectNoAxeViolations(page);
    await field.fill(renamed);
    await page.getByRole('button', { name: 'Save', exact: true }).tap();

    // Then
    await expect(
      page.getByRole('button', { name: `Rename ${renamed}`, exact: true }),
    ).toBeFocused();
    await page.goto('/lists');
    await page.getByRole('link', { name: listName }).click();
    await expect(page.getByText(renamed, { exact: true })).toBeVisible();
    await expect(page.getByText(item, { exact: true })).toHaveCount(0);
  });
});
