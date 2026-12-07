import { randomInt } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import {
  addItem,
  createList,
  crossOff,
  crossOffButton,
  expect,
  itemActionsButton,
  openList,
  renameItem,
  restoreButton,
  savedNames,
  serverItems,
  startWithList,
  syncPair,
  tabTo,
  test,
  titleCase,
  uniqueName,
  waitingToSync,
} from './journeys.js';

/** Digits only, so the unique part of a name never changes when it is title-cased. */
const tag = (): string => `${Date.now()}${randomInt(100, 1000)}`;

const manageRow = (page: Page, name: string): Locator =>
  page.getByRole('button', { name: `Rename ${name}`, exact: true });

async function openManageItems(page: Page): Promise<void> {
  await page.goto('/manage-items');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Manage items' }),
  ).toBeVisible();
}

async function openListByName(page: Page, name: string): Promise<void> {
  await page.goto('/lists');
  await openList(page, name);
}

/**
 * Sam starts a "Weekly" list holding `typed` and a "Party" list holding the same item (crossed off when
 * asked). Returns the list names and the name as the app shows it. The page ends on "Weekly".
 */
async function weeklyAndParty(
  page: Page,
  member: Parameters<typeof startWithList>[1],
  typed: string,
  partyCrossedOff: boolean,
): Promise<{ weekly: string; party: string; shown: string }> {
  const shown = titleCase(typed);
  const weekly = await startWithList(page, member, 'Weekly');
  await addItem(page, typed);
  await expect
    .poll(() => serverItems(page))
    .toEqual([{ name: shown, crossedOff: false }]);
  await page.goto('/lists');
  const party = uniqueName('Party');
  await createList(page, party);
  await openList(page, party);
  await addItem(page, typed);
  if (partyCrossedOff) await crossOff(page, shown);
  await expect
    .poll(() => serverItems(page))
    .toEqual([{ name: shown, crossedOff: partyCrossedOff }]);
  await openListByName(page, weekly);
  await expect(crossOffButton(page, shown)).toBeVisible();
  return { weekly, party, shown };
}

test.describe('Item rename propagation @TEST', () => {
  test('renaming an entry on a list renames the managed item on every list and leaves one entry on Manage items', async ({
    page,
  }, testInfo) => {
    // Given
    const id = tag();
    const { weekly, party, shown } = await weeklyAndParty(
      page,
      syncPair(testInfo).sam,
      `milk ${id}`,
      true,
    );
    await expect.poll(() => savedNames(page)).toContain(shown);
    const renamed = `Oat Milk ${id}`;

    // When
    await renameItem(page, shown, `oat milk ${id}`, renamed);
    await expect
      .poll(() => savedNames(page))
      .toEqual(expect.arrayContaining([renamed]));
    await expect.poll(() => savedNames(page)).not.toContain(shown);

    // Then the other list shows the new name and the entry is still crossed off
    await openListByName(page, party);
    await expect(restoreButton(page, renamed)).toBeVisible();
    await expect(restoreButton(page, shown)).toHaveCount(0);
    await openListByName(page, weekly);
    await expect(crossOffButton(page, renamed)).toBeVisible();

    // Then Manage items holds exactly one title-cased entry and no duplicate
    await openManageItems(page);
    await expect(manageRow(page, renamed)).toHaveCount(1);
    await expect(manageRow(page, shown)).toHaveCount(0);
    await expect(manageRow(page, `oat milk ${id}`)).toHaveCount(0);
  });

  test('renaming into an existing managed item merges the two into one entry', async ({
    page,
  }, testInfo) => {
    // Given
    const id = tag();
    const member = syncPair(testInfo).sam;
    const old = `Milk ${id}`;
    const target = `Oat Milk ${id}`;
    const weekly = await startWithList(page, member, 'Weekly');
    await addItem(page, old);
    await page.goto('/lists');
    const party = uniqueName('Party');
    await createList(page, party);
    await openList(page, party);
    await addItem(page, target);
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: target, crossedOff: false }]);
    await expect
      .poll(() => savedNames(page))
      .toEqual(expect.arrayContaining([old, target]));
    await openListByName(page, weekly);
    await expect(crossOffButton(page, old)).toBeVisible();

    // When
    await renameItem(page, old, `oat milk ${id}`, target);
    await expect.poll(() => savedNames(page)).not.toContain(old);

    // Then
    await openManageItems(page);
    await expect(manageRow(page, target)).toHaveCount(1);
    await expect(manageRow(page, old)).toHaveCount(0);
    await openListByName(page, party);
    await expect(crossOffButton(page, target)).toBeVisible();
    await expect(crossOffButton(page, target)).toHaveCount(1);
  });

  test('an item added in lower case is shown and stored title-cased', async ({
    page,
  }, testInfo) => {
    // Given
    const id = tag();
    await startWithList(page, syncPair(testInfo).sam, 'Typed');

    // When
    await page
      .getByRole('combobox', { name: 'Add an item' })
      .fill(`whole milk ${id}`);
    await page.getByRole('button', { name: 'Add item' }).tap();

    // Then
    await expect(crossOffButton(page, `Whole Milk ${id}`)).toBeVisible();
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: `Whole Milk ${id}`, crossedOff: false }]);
    await expect.poll(() => savedNames(page)).toContain(`Whole Milk ${id}`);
  });

  test('renaming on Manage items title-cases the name and announces it', async ({
    page,
  }, testInfo) => {
    // Given
    const id = tag();
    await startWithList(page, syncPair(testInfo).sam, 'Managed');
    await addItem(page, `milk ${id}`);
    await expect.poll(() => savedNames(page)).toContain(`Milk ${id}`);
    await openManageItems(page);

    // When
    await manageRow(page, `Milk ${id}`).tap();
    await page
      .getByRole('textbox', { name: `New name for Milk ${id}` })
      .fill(`whole milk ${id}`);
    await page.getByRole('button', { name: 'Save', exact: true }).tap();

    // Then
    await expect(manageRow(page, `Whole Milk ${id}`)).toBeFocused();
    await expect(
      page.getByText(`“Milk ${id}” renamed to “Whole Milk ${id}”`),
    ).toBeAttached();
    await expect.poll(() => savedNames(page)).toContain(`Whole Milk ${id}`);
    await expect.poll(() => savedNames(page)).not.toContain(`Milk ${id}`);
  });

  test('an offline rename shows at once and converges on the other list and Manage items after reconnecting', async ({
    page,
  }, testInfo) => {
    // Given
    const id = tag();
    const { party, shown } = await weeklyAndParty(
      page,
      syncPair(testInfo).sam,
      `milk ${id}`,
      false,
    );
    await expect.poll(() => savedNames(page)).toContain(shown);
    const renamed = `Oat Milk ${id}`;
    await page.context().setOffline(true);
    await expect(
      page.getByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();

    // When
    await renameItem(page, shown, `oat milk ${id}`, renamed);

    // Then the renamed entry shows the new name at once
    await expect(crossOffButton(page, renamed)).toBeVisible();
    await expect(waitingToSync(page)).toHaveText('1 change waiting to sync');

    // When
    await page.context().setOffline(false);
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: renamed, crossedOff: false }]);
    await expect.poll(() => savedNames(page)).not.toContain(shown);

    // Then the other list and Manage items converge
    await openListByName(page, party);
    await expect(crossOffButton(page, renamed)).toBeVisible();
    await expect(crossOffButton(page, shown)).toHaveCount(0);
    await openManageItems(page);
    await expect(manageRow(page, renamed)).toHaveCount(1);
    await expect(manageRow(page, shown)).toHaveCount(0);
  });
});

test.describe('Item rename propagation: keyboard @TEST', () => {
  test('the list rename and the Manage items rename title-case and return focus to the renamed row', async ({
    page,
  }, testInfo) => {
    // Given
    const id = tag();
    await startWithList(page, syncPair(testInfo).sam, 'Keys');
    await addItem(page, `milk ${id}`);
    await expect.poll(() => savedNames(page)).toContain(`Milk ${id}`);
    const actions = itemActionsButton(page, `Milk ${id}`);

    // When
    await tabTo(page, actions);
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('menuitem', { name: 'Rename', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      page.getByLabel(`New name for Milk ${id}`, { exact: true }),
    ).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(`oat milk ${id}`);
    await page.keyboard.press('Enter');

    // Then
    await expect(crossOffButton(page, `Oat Milk ${id}`)).toBeFocused();
    await expect.poll(() => savedNames(page)).toContain(`Oat Milk ${id}`);
    await expect.poll(() => savedNames(page)).not.toContain(`Milk ${id}`);

    // Given
    await openManageItems(page);
    await tabTo(page, manageRow(page, `Oat Milk ${id}`));

    // When
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('textbox', { name: `New name for Oat Milk ${id}` }),
    ).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(`soy milk ${id}`);
    await page.keyboard.press('Enter');

    // Then
    await expect(manageRow(page, `Soy Milk ${id}`)).toBeFocused();
    await expect.poll(() => savedNames(page)).toContain(`Soy Milk ${id}`);
  });
});
