import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  addItem,
  chooseListAction,
  createList,
  emptyStatePersona,
  expect,
  jo,
  openSignedInPage,
  openList,
  sam,
  signIn,
  syncPair,
  startWithList,
  test,
  uniqueName,
} from './journeys.js';

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

test.describe('Accessibility of the real screens @TEST', () => {
  test('sign-in screen has no axe violations', async ({ page }) => {
    // Given / When
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  test('sign-in error state has no axe violations', async ({ page }) => {
    // Given
    await page.goto('/sign-in');

    // When
    await page.getByLabel('Email').fill(sam.email);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  test('lists screen has no axe violations', async ({ page }) => {
    // Given / When
    await startWithList(page, sam, 'Axe');
    await expect(page.getByText('Back to lists', { exact: true })).toHaveCount(
      0,
    );
    await page.getByRole('link', { name: 'Back to lists' }).click();
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  test('items screen and its suggestions have no axe violations', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Axe');
    await addItem(page, 'milk');
    await addItem(page, 'bread');
    await page.getByRole('button', { name: 'Cross off bread' }).click();
    await expect(
      page.getByRole('button', { name: 'Restore bread' }),
    ).toBeVisible();

    // When
    await expectNoAxeViolations(page);
    await page.getByRole('combobox', { name: 'Add an item' }).fill('o');
    await expect(page.getByRole('listbox')).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  test('confirmation prompts have no axe violations', async ({ page }) => {
    // Given
    await startWithList(page, sam, 'Axe');
    await addItem(page, 'milk');
    await page.getByRole('button', { name: 'Cross off milk' }).click();

    // When
    await page.getByRole('button', { name: 'Clear crossed off' }).click();
    await expect(page.getByText('Remove 1 crossed-off item?')).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  test('not-found screen has no axe violations', async ({ page }) => {
    // Given
    await signIn(page, sam);

    // When
    await page.goto('/no-such-page');
    await expect(
      page.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  test('empty lists screen has no axe violations', async ({
    browser,
  }, testInfo) => {
    // Given / When
    const emptyPage = await openSignedInPage(
      browser,
      emptyStatePersona(testInfo),
      testInfo.project.use,
    );
    await expect(
      emptyPage.getByText(
        'No lists yet. Use Add new list to create your first list.',
      ),
    ).toBeVisible();

    // Then
    await expectNoAxeViolations(emptyPage);
    await emptyPage.context().close();
  });

  test('empty items screen has no axe violations', async ({ page }) => {
    // Given / When
    await startWithList(page, sam, 'Axe');
    await expect(page.getByText('No items yet.')).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  test('delete-list prompt has no axe violations', async ({
    page,
  }, testInfo) => {
    // Given
    const name = uniqueName('Axe');
    await signIn(page, syncPair(testInfo).sam);
    await createList(page, name);
    await openList(page, name);

    // When
    await chooseListAction(page, name, 'Delete');
    await expect(
      page.getByRole('group', { name: `Confirm deleting ${name}` }),
    ).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  test('list actions menu has no axe violations', async ({ page }) => {
    const name = await startWithList(page, sam, 'Axe menu');
    await page.getByRole('button', { name: `Actions for ${name}` }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test('list rename edit state has no axe violations', async ({ page }) => {
    // Given
    const name = uniqueName('Axe');
    await signIn(page, sam);
    await createList(page, name);
    await openList(page, name);

    // When
    await chooseListAction(page, name, 'Rename');
    await expect(page.getByLabel(`New name for ${name}`)).toBeFocused();

    // Then
    await expectNoAxeViolations(page);
  });

  test.describe('list actions in dark mode', () => {
    test.use({ colorScheme: 'dark' });

    test('menu, rename, and confirmation have no axe violations', async ({
      page,
    }) => {
      const name = await startWithList(page, sam, 'Dark menu');
      expect(
        await page.evaluate(
          () => matchMedia('(prefers-color-scheme: dark)').matches,
        ),
      ).toBe(true);
      const trigger = page.getByRole('button', { name: `Actions for ${name}` });
      await trigger.click();
      await expect(page.getByRole('menu')).toBeVisible();
      await expectNoAxeViolations(page);
      await page.getByRole('menuitem', { name: 'Rename' }).click();
      const input = page.getByLabel(`New name for ${name}`);
      await expect(input).toBeFocused();
      await expectNoAxeViolations(page);
      await input.fill('');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByRole('alert')).toBeVisible();
      await expectNoAxeViolations(page);
      await page.getByRole('button', { name: 'Cancel' }).click();
      await chooseListAction(page, name, 'Delete');
      await expect(
        page.getByRole('group', { name: `Confirm deleting ${name}` }),
      ).toBeVisible();
      await expectNoAxeViolations(page);
    });
  });

  test('item rename edit state has no axe violations', async ({ page }) => {
    // Given
    await startWithList(page, sam, 'Axe');
    await addItem(page, 'milk');

    // When
    await page.getByRole('button', { name: 'Actions for milk' }).click();
    await page.getByRole('button', { name: 'Rename' }).click();
    await expect(page.getByLabel('New name for milk')).toBeFocused();

    // Then
    await expectNoAxeViolations(page);
  });

  test('"list no longer exists" screen has no axe violations', async ({
    page,
    browser,
  }, testInfo) => {
    // Given
    await startWithList(page, sam, 'Axe');
    const listPath = new URL(page.url()).pathname;
    const joPage = await openSignedInPage(browser, jo, testInfo.project.use);

    // When
    await joPage.goto(listPath);
    await expect(joPage.getByText('This list no longer exists.')).toBeVisible();

    // Then
    await expectNoAxeViolations(joPage);
    await joPage.context().close();
  });
});
