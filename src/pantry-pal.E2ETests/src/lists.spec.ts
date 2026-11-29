import {
  addItem,
  chooseListAction,
  createList,
  expect,
  openList,
  sam,
  signIn,
  test,
  uniqueName,
  waitForOfflineShell,
  waitingToSync,
} from './journeys.js';

test.describe('List management @TEST', () => {
  test('sam can create, rename and delete a list', async ({ page }) => {
    // Given
    const name = uniqueName('Weekly');
    const renamed = uniqueName('Party');
    await signIn(page, sam);

    // When
    await createList(page, name);

    // Then
    await expect(page.getByRole('link', { name })).toBeVisible();
    await expect(
      page.getByRole('button', { name: `Rename ${name}` }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: `Delete ${name}` }),
    ).toHaveCount(0);

    // When
    await openList(page, name);
    await chooseListAction(page, name, 'Rename');
    await page.getByLabel(`New name for ${name}`).fill(renamed);
    await page.getByRole('button', { name: 'Save' }).click();

    // Then
    await expect(page.getByRole('heading', { name: renamed })).toBeVisible();

    // When
    await chooseListAction(page, renamed, 'Delete');
    const confirmation = page.getByRole('group', {
      name: `Confirm deleting ${renamed}`,
    });
    await expect(confirmation).toContainText('0 items');
    const deletedListUrl = page.url();
    await confirmation.getByRole('button', { name: 'Delete list' }).click();

    // Then
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect(page.getByRole('link', { name: renamed })).toHaveCount(0);
    await page.goBack();
    await expect(page).not.toHaveURL(deletedListUrl);
  });

  test('a duplicate list name is rejected', async ({ page }) => {
    // Given
    const name = uniqueName('Dupes');
    await signIn(page, sam);
    await createList(page, name);

    // When
    await page.getByLabel('New list name').fill(name);
    await page.getByRole('button', { name: 'Create list' }).click();

    // Then
    await expect(
      page.getByText('You already have a list with this name.'),
    ).toBeVisible();
  });

  test('cancelling a delete keeps the list', async ({ page }) => {
    // Given
    const name = uniqueName('Keep');
    await signIn(page, sam);
    await createList(page, name);
    await openList(page, name);
    await addItem(page, 'milk');
    await addItem(page, 'bread');
    await page.getByRole('button', { name: 'Cross off bread' }).click();

    // When
    await chooseListAction(page, name, 'Delete');
    const confirmation = page.getByRole('group', {
      name: `Confirm deleting ${name}`,
    });
    await expect(confirmation).toContainText('2 items');
    await confirmation.getByRole('button', { name: 'Cancel' }).click();

    // Then
    await expect(page.getByRole('heading', { name })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Restore bread' }),
    ).toBeVisible();
  });

  test('the list actions menu supports keyboard opening and Escape', async ({
    page,
  }) => {
    const name = uniqueName('Keyboard');
    await signIn(page, sam);
    await createList(page, name);
    await openList(page, name);
    const trigger = page.getByRole('button', { name: `Actions for ${name}` });
    await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
  });

  test.describe('touch interaction', () => {
    test.use({ hasTouch: true });

    test('tapping a list action opens its confirmation', async ({ page }) => {
      const name = uniqueName('Touch');
      await signIn(page, sam);
      await createList(page, name);
      await openList(page, name);
      await page.getByRole('button', { name: `Actions for ${name}` }).tap();
      await page.getByRole('menuitem', { name: 'Delete' }).tap();

      await expect(
        page.getByRole('group', { name: `Confirm deleting ${name}` }),
      ).toBeVisible();
    });
  });

  test('offline deletion preserves an unsent item name after a create 404', async ({
    page,
    openAlexPage,
  }) => {
    const name = uniqueName('Offline list');
    const item = uniqueName('Offline item');
    await signIn(page, sam);
    await createList(page, name);
    await openList(page, name);
    const listId = new URL(page.url()).pathname.split('/').pop()!;
    const alexPage = await openAlexPage();
    await expect(alexPage.getByRole('link', { name })).toBeVisible();
    await waitForOfflineShell(page);
    await expect(page.getByRole('heading', { name })).toBeVisible();
    await page.context().setOffline(true);
    await expect(
      page.getByRole('button', { name: 'Offline details' }),
    ).toBeVisible();
    await addItem(page, item);
    await chooseListAction(page, name, 'Delete');
    const confirmation = page.getByRole('group', {
      name: `Confirm deleting ${name}`,
    });
    await expect(confirmation).toContainText('1 item');
    await confirmation.getByRole('button', { name: 'Delete list' }).click();
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect(page.getByRole('link', { name })).toHaveCount(0);
    await expect(waitingToSync(page)).toBeVisible();

    const changedAt = encodeURIComponent(new Date().toISOString());
    const deleted = await alexPage.request.delete(
      `/api/lists/${listId}?changedAt=${changedAt}`,
      { headers: { origin: new URL(alexPage.url()).origin } },
    );
    expect(deleted.status()).toBe(204);
    const createStatuses: number[] = [];
    page.on('response', (response) => {
      if (
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname.startsWith(
          `/api/lists/${listId}/items/`,
        )
      ) {
        createStatuses.push(response.status());
      }
    });
    await page.reload();
    const retry = page.getByRole('button', { name: 'Try again' });
    await expect(
      page.getByRole('heading', { name: 'Lists' }).or(retry),
    ).toBeVisible();
    await page.context().setOffline(false);
    if (await retry.isVisible()) await retry.click();
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect(page.getByRole('link', { name })).toHaveCount(0);
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect.poll(() => createStatuses).toContain(404);
    await expect
      .poll(async () => {
        const response = await page.request.get('/api/suggestions');
        if (!response.ok())
          throw new Error(`Suggestions returned ${response.status()}`);
        const body = (await response.json()) as {
          suggestions: Array<{ name: string }>;
        };
        return body.suggestions.map((suggestion) => suggestion.name);
      })
      .toContain(item);
  });

  test('lists persist after a reload', async ({ page }) => {
    // Given
    const name = uniqueName('Persist');
    await signIn(page, sam);
    await createList(page, name);

    // When
    await page.reload();

    // Then
    await expect(page.getByRole('link', { name })).toBeVisible();
  });
});
