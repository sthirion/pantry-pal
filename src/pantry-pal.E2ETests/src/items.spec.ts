import {
  addItem,
  createList,
  expect,
  openList,
  sam,
  startWithList,
  syncPair,
  test,
  uniqueName,
} from './journeys.js';

test.describe('Item management @TEST', () => {
  test('sam can add, cross off and restore an item', async ({
    page,
  }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam);

    // When
    await addItem(page, 'milk');
    await page.getByRole('button', { name: 'Cross off milk' }).click();

    // Then
    const restore = page.getByRole('button', { name: 'Restore milk' });
    await expect(restore).toBeVisible();
    await expect(restore).toHaveAttribute('aria-pressed', 'true');

    // When
    await restore.click();

    // Then
    await expect(
      page.getByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
  });

  test('sam can rename an item', async ({ page }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam);
    await addItem(page, 'bred');

    // When
    await page.getByRole('button', { name: 'Actions for bred' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await page.getByLabel('New name for bred').fill('bread');
    await page.getByRole('button', { name: 'Save' }).click();

    // Then
    await expect(
      page.getByRole('button', { name: 'Cross off bread' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Cross off bred' }),
    ).toHaveCount(0);
  });

  test('sam can delete an item', async ({ page }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam);
    await addItem(page, 'eggs');

    // When
    await page.getByRole('button', { name: 'Actions for eggs' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();

    // Then
    await expect(
      page.getByRole('button', { name: 'Cross off eggs' }),
    ).toHaveCount(0);
    await expect(page.getByText('No items yet.')).toBeVisible();
  });

  test('sam can clear crossed-off items', async ({ page }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam);
    await addItem(page, 'milk');
    await addItem(page, 'butter');
    await page.getByRole('button', { name: 'Cross off milk' }).click();
    await expect(
      page.getByRole('button', { name: 'Restore milk' }),
    ).toBeVisible();

    // When
    await page.getByRole('button', { name: 'Clear crossed off' }).click();
    await expect(page.getByText('Remove 1 crossed-off item?')).toBeVisible();
    await page
      .getByRole('group', { name: 'Confirm clearing crossed-off items' })
      .getByRole('button', { name: 'Clear crossed off' })
      .click();

    // Then
    await expect(
      page.getByRole('button', { name: 'Restore milk' }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Cross off butter' }),
    ).toBeVisible();
  });

  test('a blank item name is rejected', async ({ page }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam);

    // When
    await page.getByRole('combobox', { name: 'Add an item' }).fill('   ');
    await page.getByRole('button', { name: 'Add item' }).click();

    // Then
    await expect(page.getByText('Enter an item name.')).toBeVisible();
  });

  test('items persist after a reload', async ({ page }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam);
    await addItem(page, 'apples');

    // When
    await page.reload();

    // Then
    await expect(
      page.getByRole('button', { name: 'Cross off apples' }),
    ).toBeVisible();
  });

  test('sam can choose a suggestion', async ({ page }) => {
    // Given
    await startWithList(page, sam);
    const input = page.getByRole('combobox', { name: 'Add an item' });

    // When
    await input.fill('oat');
    await page.getByRole('option', { name: 'oat milk', exact: true }).click();

    // Then
    await expect(
      page.getByRole('button', { name: 'Cross off oat milk' }),
    ).toBeVisible();
    await expect(input).toHaveValue('');
  });

  test('sam can choose a suggestion from the keyboard', async ({ page }) => {
    // Given
    await startWithList(page, sam);
    const similarName = 'Organic Extra Virgin Olive Oil';
    await addItem(page, similarName);
    await page.getByRole('link', { name: 'Back to lists' }).click();
    const listName = uniqueName('Keyboard suggestions');
    await createList(page, listName);
    await openList(page, listName);
    const input = page.getByRole('combobox', { name: 'Add an item' });

    // When
    await input.fill('oliv');
    const target = page.getByRole('option', { name: 'olive oil', exact: true });
    await expect(target).toBeVisible();
    await expect(
      page.getByRole('option', { name: similarName, exact: true }),
    ).toBeVisible();
    // Suggestions refresh in the background; wait until the list stops changing
    let previous = '';
    await expect
      .poll(async () => {
        const current = (await page.getByRole('option').allTextContents()).join(
          '|',
        );
        const settled = current === previous;
        previous = current;
        return settled;
      })
      .toBe(true);
    const count = await page.getByRole('option').count();
    for (let index = 0; index < count; index++) {
      await input.press('ArrowDown');
      if ((await target.getAttribute('aria-selected')) === 'true') break;
    }
    await expect(target).toHaveAttribute('aria-selected', 'true');
    await input.press('Enter');

    // Then
    await expect(
      page.getByRole('button', { name: 'Cross off olive oil' }),
    ).toBeVisible();
  });
});
