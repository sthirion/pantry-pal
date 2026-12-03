import { expect, openMarketList, test } from './fixtures.js';

test.describe('Offline indicator and sync errors @TEST', () => {
  test('live connection loss updates the icon and notice without reopening the app', async ({
    page,
    api,
  }) => {
    await openMarketList(page);
    await expect(page.getByRole('img', { name: 'Online' })).toBeVisible();

    api.networkDown = true;
    await page.getByRole('button', { name: 'Cross off milk' }).click();

    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
    await expect(
      page.getByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();
    await expect(page.locator('#offline-notice')).toBeVisible();
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();
    api.networkDown = false;
    await expect(page.getByRole('img', { name: 'Online' })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText(/waiting to sync/)).toHaveCount(0);
  });

  test('shopper can reopen cached lists when requests fail but the browser reports online', async ({
    page,
    api,
  }) => {
    await openMarketList(page);

    api.networkDown = true;
    await page.reload();

    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
    await expect(
      page.getByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/could not check your sign-in/)).toHaveCount(0);
  });

  test('shopper offline sees the offline notice and the pending change count', async ({
    page,
    context,
    api,
  }) => {
    // Given
    await openMarketList(page);
    api.networkDown = true;
    await context.setOffline(true);

    // When
    const addItemInput = page.getByRole('combobox', { name: 'Add an item' });
    await addItemInput.fill('apples');
    await page.getByRole('button', { name: 'Add item' }).click();
    // The form clears the draft once the add settles; typing earlier is overwritten.
    await expect(addItemInput).toHaveValue('');
    await addItemInput.fill('pears');
    await page.getByRole('button', { name: 'Add item' }).click();

    // Then
    const details = page.getByRole('button', { name: 'Offline', exact: true });
    const notice = page.locator('#offline-notice');
    await expect(notice).toHaveText(
      'You are offline. Changes are saved on this device.',
    );
    await expect(notice).toBeVisible();
    // A pointer resting on the notice keeps it open, so park the mouse away from it.
    await page.mouse.move(0, 0);
    // It slides back up on its own after a few seconds, leaving the icon.
    await expect(notice).toBeHidden({ timeout: 10_000 });
    await expect(details).toBeVisible();
    await details.click();
    await expect(notice).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Close', exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(notice).toBeHidden();
    await expect(page.getByText('2 changes waiting to sync')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Cross off apples' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Cross off pears' }),
    ).toBeVisible();
  });

  test('shopper sees a singular pending count for one change', async ({
    page,
    context,
    api,
  }) => {
    // Given
    await openMarketList(page);
    api.networkDown = true;
    await context.setOffline(true);

    // When
    await page.getByRole('button', { name: 'Cross off milk' }).click();

    // Then
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();
  });

  test('indicator is hidden while online with nothing pending', async ({
    page,
    api,
  }) => {
    // Given
    void api;

    // When
    await openMarketList(page);

    // Then
    await expect(
      page.getByRole('button', { name: 'Offline', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText(/waiting to sync/)).toHaveCount(0);
  });

  test('indicator disappears after reconnecting and syncing', async ({
    page,
    context,
    api,
  }) => {
    // Given
    await openMarketList(page);
    api.networkDown = true;
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Cross off milk' }).click();
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();

    // When
    api.networkDown = false;
    await context.setOffline(false);

    // Then
    await expect(page.getByText(/waiting to sync/)).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Offline', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Restore milk' }),
    ).toBeVisible();
  });

  test('a rejected item edit is blocked and shown for review with its attempted values', async ({
    page,
    api,
  }) => {
    // Given
    await openMarketList(page);
    api.writeStatus = 422;

    // When
    await page.getByRole('button', { name: 'Cross off milk' }).click();

    // Then
    const review = page.getByRole('region', { name: 'Changes to review' });
    await expect(review).toBeVisible();
    await expect(
      review.getByText(
        'Your change to "milk" was not accepted (error 422). Nothing was applied.',
      ),
    ).toBeVisible();
    await expect(review.getByText('Crossed off')).toBeVisible();
    await expect(review.getByText('Your value: Yes')).toBeVisible();
    await expect(page.getByText('1 change needs review')).toBeVisible();
    await expect(page.getByText(/waiting to sync/)).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Restore milk' }),
    ).toHaveCount(0);

    // When
    await page.reload();

    // Then
    const reviewAfterReload = page.getByRole('region', {
      name: 'Changes to review',
    });
    await expect(reviewAfterReload).toBeVisible();
    await expect(
      reviewAfterReload.getByText(
        'Your change to "milk" was not accepted (error 422). Nothing was applied.',
      ),
    ).toBeVisible();
    await expect(reviewAfterReload.getByText('Crossed off')).toBeVisible();
    await expect(reviewAfterReload.getByText('Your value: Yes')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Restore milk' }),
    ).toHaveCount(0);
  });

  test('shopper can discard a blocked item edit from the keyboard', async ({
    page,
    api,
  }) => {
    // Given
    await openMarketList(page);
    api.writeStatus = 422;
    await page.getByRole('button', { name: 'Cross off milk' }).click();
    const review = page.getByRole('region', { name: 'Changes to review' });
    const discard = review.getByRole('button', {
      name: 'Discard my change to milk',
      exact: true,
    });
    await expect(discard).toBeVisible();

    // When
    await discard.focus();
    await expect(discard).toBeFocused();
    await page.keyboard.press('Enter');

    // Then
    await expect(review).toHaveCount(0);
    await expect(page.getByText(/needs? review/)).toHaveCount(0);
    await expect(page.getByText(/waiting to sync/)).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Cross off milk' }),
    ).toBeVisible();
  });
});
