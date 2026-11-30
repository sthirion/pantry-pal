import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import {
  addItem,
  chooseListAction,
  createList,
  expect,
  openList,
  sam,
  signIn,
  startWithList,
  syncPair,
  test,
  uniqueName,
  waitForOfflineShell,
  waitingToSync,
} from './journeys.js';

async function expectTouchTarget(control: Locator): Promise<void> {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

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
    await page.getByRole('button', { name: 'Add new list' }).click();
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

  test('list action controls have 44 pixel touch targets', async ({ page }) => {
    const name = await startWithList(page, sam, 'Targets');
    const trigger = page.getByRole('button', { name: `Actions for ${name}` });
    await expectTouchTarget(trigger);
    await trigger.click();
    await expectTouchTarget(page.getByRole('menuitem', { name: 'Rename' }));
    await expectTouchTarget(page.getByRole('menuitem', { name: 'Delete' }));
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await expectTouchTarget(page.getByRole('button', { name: 'Save' }));
    await expectTouchTarget(page.getByRole('button', { name: 'Cancel' }));
    await page.getByRole('button', { name: 'Cancel' }).click();
    await chooseListAction(page, name, 'Delete');
    const confirmation = page.getByRole('group', {
      name: `Confirm deleting ${name}`,
    });
    await expectTouchTarget(
      confirmation.getByRole('button', { name: 'Delete list' }),
    );
    await expectTouchTarget(
      confirmation.getByRole('button', { name: 'Cancel' }),
    );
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

  test('an offline item rejected after a remote deletion is reported without guessing the cause', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    const pair = syncPair(testInfo);
    const name = await startWithList(page, pair.sam, 'Remote deletion');
    const item = uniqueName('Unsent');
    const listId = new URL(page.url()).pathname.split('/').pop()!;
    const alexPage = await openPersonaPage(pair.alex);
    await expect(alexPage.getByRole('link', { name })).toBeVisible();
    await page.context().setOffline(true);
    await expect(
      page.getByRole('button', { name: 'Offline details' }),
    ).toBeVisible();
    await addItem(page, item);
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

    await page.context().setOffline(false);

    await expect.poll(() => createStatuses).toContain(404);
    const notice = page.getByRole('status').filter({ hasText: item });
    await expect(notice).toHaveText(
      `"${item}" was not added to the list. Its name was saved for suggestions.`,
    );
    await expect(notice).not.toContainText(
      /deleted|removed|denied|not found|404/i,
    );
    await expect(
      page.getByRole('button', { name: `Cross off ${item}` }),
    ).toHaveCount(0);
    await expect(waitingToSync(page)).toHaveCount(0);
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

    await page.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('pantry-pal');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transaction = database.transaction(
        ['meta', 'preservedNames', 'outbox'],
        'readwrite',
      );
      const household = transaction.objectStore('meta').get('householdId');
      household.onsuccess = () => {
        if (typeof household.result?.value !== 'string') {
          transaction.abort();
          return;
        }
        transaction.objectStore('preservedNames').put({
          id: 'review-test',
          householdId: household.result.value,
          name: 'Review item',
          source: 'deleted-list',
          state: 'review',
          errorStatus: 403,
          createdAt: new Date().toISOString(),
        });
        transaction.objectStore('outbox').add({
          mutation: {
            id: crypto.randomUUID(),
            kind: 'putItem',
            listId: crypto.randomUUID(),
            itemId: crypto.randomUUID(),
            body: {
              name: 'Blocked item',
              crossedOff: false,
              changedAt: new Date().toISOString(),
            },
          },
          blocked: { reason: 'rejected', status: 403 },
        });
      };
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    });
    await page.reload();
    const recovery = page.getByRole('region', {
      name: 'Names and items needing attention',
    });
    await expect(
      recovery.getByText(/household access was denied/),
    ).toBeVisible();
    for (const control of [
      recovery.getByRole('button', { name: 'Dismiss' }),
      recovery.getByRole('button', { name: 'Save and retry' }),
      recovery.getByRole('button', { name: 'Cancel saving name' }),
      recovery.getByRole('button', { name: 'Retry adding item' }),
    ]) {
      await expectTouchTarget(control);
    }
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoAxeViolations(page);
    }
    await recovery.getByRole('button', { name: 'Cancel saving name' }).click();
    await expectTouchTarget(
      recovery.getByRole('button', { name: 'Confirm cancellation' }),
    );
    await expectTouchTarget(
      recovery.getByRole('button', { name: 'Keep trying' }),
    );
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoAxeViolations(page);
    }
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
