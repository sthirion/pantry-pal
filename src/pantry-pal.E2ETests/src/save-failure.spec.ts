import type { Page } from '@playwright/test';
import {
  crossOffButton,
  expect,
  itemActionsButton,
  seedItems,
  serverItems,
  startWithList,
  syncPair,
  tabTo,
  test,
  waitingToSync,
} from './journeys.js';

type Fault =
  /** Queuing any change fails, after the local row was already written in the same transaction. */
  | { store: 'outbox'; method: 'add' }
  /** Storing this pulled item fails. */
  | { store: 'items'; method: 'put'; name: string };

type FaultWindow = Window & { healWrites?: () => void };

/** Makes one kind of IndexedDB write fail in the open page, until `healWrites` or a reload. */
async function breakWrites(page: Page, fault: Fault): Promise<void> {
  await page.evaluate((injected) => {
    const prototype = IDBObjectStore.prototype;
    const original = prototype[injected.method];
    prototype[injected.method] = function (value: unknown, key?: IDBValidKey) {
      const hit =
        this.name === injected.store &&
        (!('name' in injected) ||
          (value as { name?: string }).name === injected.name);
      if (hit) {
        throw new DOMException('Injected failure', 'QuotaExceededError');
      }
      return original.call(this, value, key);
    };
    (window as FaultWindow).healWrites = () => {
      prototype[injected.method] = original;
    };
  }, fault);
}

async function healWrites(page: Page): Promise<void> {
  await page.evaluate(() => (window as FaultWindow).healWrites?.());
}

/** Uncaught exceptions and unhandled rejections of the page. */
function collectPageErrors(page: Page): Error[] {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  return errors;
}

test.describe('Failed local writes @TEST', () => {
  test('sam sees a failed delete and can repeat it with only the keyboard', async ({
    page,
  }, testInfo) => {
    // Given
    const errors = collectPageErrors(page);
    await startWithList(page, syncPair(testInfo).sam);
    await seedItems(page, [{ name: 'Eggs' }]);
    const actions = itemActionsButton(page, 'Eggs');
    const deleteEntry = page.getByRole('menuitem', {
      name: 'Delete',
      exact: true,
    });
    const notSaved = page.getByRole('alert').filter({
      hasText: 'Your change was not saved. Please try again.',
    });
    await expect(actions).toBeVisible();
    await breakWrites(page, { store: 'outbox', method: 'add' });

    // When
    await tabTo(page, actions);
    await page.keyboard.press('Enter');
    await page.keyboard.press('End');
    await expect(deleteEntry).toBeFocused();
    await page.keyboard.press('Enter');

    // Then
    await expect(notSaved).toBeVisible();
    await expect(actions).toBeFocused();
    await expect(crossOffButton(page, 'Eggs')).toBeVisible();
    await expect(waitingToSync(page)).toHaveCount(0);

    // When the failure is gone and the delete is repeated
    await healWrites(page);
    await page.keyboard.press('Enter');
    await page.keyboard.press('End');
    await expect(deleteEntry).toBeFocused();
    await page.keyboard.press('Enter');

    // Then
    await expect(actions).toHaveCount(0);
    await expect(notSaved).toHaveCount(0);
    await expect.poll(() => serverItems(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('sam sees a failed sync update and applies it by tapping retry', async ({
    page,
  }, testInfo) => {
    // Given
    const errors = collectPageErrors(page);
    await startWithList(page, syncPair(testInfo).sam);
    const syncFailed = page.getByRole('alert').filter({
      hasText: 'Sync could not finish.',
    });
    await breakWrites(page, { store: 'items', method: 'put', name: 'Bread' });

    // When another device adds an item
    await seedItems(page, [{ name: 'Bread' }]);

    // Then
    await expect(syncFailed).toBeVisible();
    await expect(crossOffButton(page, 'Bread')).toHaveCount(0);

    // When
    await healWrites(page);
    await syncFailed
      .getByRole('button', { name: 'Try syncing again', exact: true })
      .tap();

    // Then
    await expect(crossOffButton(page, 'Bread')).toBeVisible();
    await expect(syncFailed).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
