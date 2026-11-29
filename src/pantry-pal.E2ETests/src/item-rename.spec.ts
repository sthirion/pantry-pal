import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page, Request, TestInfo } from '@playwright/test';
import type { Credentials } from './journeys.js';
import {
  addItem,
  crossOff,
  crossOffButton,
  deleteItem,
  expect,
  itemActionsButton,
  joinList,
  restoreButton,
  sam,
  seedItems,
  serverItems,
  startWithList,
  syncPair,
  tabTo,
  test,
  waitingToSync,
} from './journeys.js';

const renameButton = (page: Page): Locator =>
  page.getByRole('button', { name: 'Rename', exact: true });

const saveButton = (page: Page): Locator =>
  page.getByRole('button', { name: 'Save', exact: true });

const nameInput = (page: Page, name: string): Locator =>
  page.getByLabel(`New name for ${name}`, { exact: true });

const alertWith = (page: Page, text: string): Locator =>
  page.getByRole('alert').filter({ hasText: text });

/** Opens the item's menu and chooses Rename using only the keyboard. */
async function openRenameWithKeyboard(page: Page, name: string): Promise<void> {
  const actions = itemActionsButton(page, name);
  await tabTo(page, actions);
  await page.keyboard.press('Enter');
  await expect(actions).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(renameButton(page)).toBeFocused();
  await page.keyboard.press('Enter');
}

async function expectWholeNameSelected(input: Locator): Promise<void> {
  await expect(input).toBeFocused();
  const [start, end, length] = await input.evaluate((element) => {
    const field = element as HTMLInputElement;
    return [field.selectionStart, field.selectionEnd, field.value.length];
  });
  expect(length).toBeGreaterThan(0);
  expect([start, end]).toEqual([0, length]);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

/** Item names in the order the list shows them (active items first). */
async function displayedNames(page: Page): Promise<string[]> {
  const labels = await page
    .getByRole('button', { name: /^Cross off / })
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('aria-label') ?? ''),
    );
  return labels.map((label) => label.replace(/^Cross off /, ''));
}

test.describe('Rename an item from its menu: keyboard @TEST', () => {
  test('opens the editor from the keyboard, selects the name and returns focus after saving', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Rename');
    await addItem(page, 'milk');

    // When
    await openRenameWithKeyboard(page, 'milk');

    // Then
    await expectWholeNameSelected(nameInput(page, 'milk'));

    // When
    await page.keyboard.type('oat milk');
    await page.keyboard.press('Enter');

    // Then
    await expect(crossOffButton(page, 'oat milk')).toBeFocused();
    await expect(nameInput(page, 'milk')).toHaveCount(0);
    await expect(itemActionsButton(page, 'oat milk')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'oat milk', crossedOff: false }]);
  });

  test('Escape discards the typed name and returns focus to the cross-off button', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Rename');
    await addItem(page, 'milk');
    await openRenameWithKeyboard(page, 'milk');
    await expectWholeNameSelected(nameInput(page, 'milk'));
    await page.keyboard.type('never saved');

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(crossOffButton(page, 'milk')).toBeFocused();
    await expect(nameInput(page, 'milk')).toHaveCount(0);
    await expect(crossOffButton(page, 'never saved')).toHaveCount(0);
    await expect(waitingToSync(page)).toHaveCount(0);
  });
});

test.describe('Rename an item from its menu: touch @TEST', () => {
  test('renaming a crossed-off item by tapping keeps it crossed off and focuses its restore button', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Rename');
    await addItem(page, 'bread');
    await crossOff(page, 'bread');

    // When
    await itemActionsButton(page, 'bread').tap();
    await renameButton(page).tap();
    await expectWholeNameSelected(nameInput(page, 'bread'));
    await nameInput(page, 'bread').fill('rye bread');
    await saveButton(page).tap();

    // Then
    await expect(restoreButton(page, 'rye bread')).toBeFocused();
    await expect(crossOffButton(page, 'rye bread')).toHaveCount(0);
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'rye bread', crossedOff: true }]);
  });
});

test.describe('Rename an item from its menu: validation @TEST', () => {
  test('an empty name shows an alert and keeps the editor open', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Rename');
    await addItem(page, 'milk');
    await openRenameWithKeyboard(page, 'milk');

    // When
    await nameInput(page, 'milk').fill('   ');
    await saveButton(page).click();

    // Then
    await expect(alertWith(page, 'Enter an item name.')).toBeVisible();
    await expect(nameInput(page, 'milk')).toBeVisible();
    await expect(nameInput(page, 'milk')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(waitingToSync(page)).toHaveCount(0);
  });

  test('a duplicate name shows an alert, keeps the editor open and accepts a corrected name', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Rename');
    await addItem(page, 'milk');
    await addItem(page, 'bread');
    await openRenameWithKeyboard(page, 'milk');

    // When
    await nameInput(page, 'milk').fill('bread');
    await page.keyboard.press('Enter');

    // Then
    await expect(
      alertWith(page, 'This list already has an item with this name.'),
    ).toBeVisible();
    await expect(nameInput(page, 'milk')).toBeVisible();

    // When
    await nameInput(page, 'milk').fill('butter');
    await page.keyboard.press('Enter');

    // Then
    await expect(crossOffButton(page, 'butter')).toBeFocused();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

test.describe('Rename an item from its menu: unchanged name @TEST', () => {
  test('saving the same name closes the editor and sends no edit', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Rename');
    await addItem(page, 'milk');
    const edits: Request[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET' && request.url().includes('/items/')) {
        edits.push(request);
      }
    });

    // When
    await openRenameWithKeyboard(page, 'milk');
    await page.keyboard.press('Enter');

    // Then
    await expect(nameInput(page, 'milk')).toHaveCount(0);
    await expect(crossOffButton(page, 'milk')).toBeFocused();

    // When
    await openRenameWithKeyboard(page, 'milk');
    await page.keyboard.type('  milk ');
    await page.keyboard.press('Enter');

    // Then
    await expect(nameInput(page, 'milk')).toHaveCount(0);
    await expect(crossOffButton(page, 'milk')).toBeFocused();

    // When a real rename proves the request observer works
    await openRenameWithKeyboard(page, 'milk');
    await page.keyboard.type('oat milk');
    await page.keyboard.press('Enter');

    // Then only that rename reached the server
    await expect(crossOffButton(page, 'oat milk')).toBeFocused();
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'oat milk', crossedOff: false }]);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.postDataJSON()).toMatchObject({
      changes: { name: 'oat milk' },
    });
  });
});

test.describe('Rename an item from its menu: deleted by another member @TEST', () => {
  /** Sam and Alex share a list; Sam opens the editor on one item and types a name, then Alex deletes that item. */
  async function samEditsWhileAlexDeletes(
    page: Page,
    openPersonaPage: (persona: Credentials) => Promise<Page>,
    testInfo: TestInfo,
    itemCount: number,
    editIndex: number,
  ) {
    const { sam: samMember, alex } = syncPair(testInfo);
    const listName = await startWithList(page, samMember, 'Remote delete');
    await seedItems(
      page,
      ['apples', 'bananas', 'cherries']
        .slice(0, itemCount)
        .map((name) => ({ name })),
    );
    await expect
      .poll(async () => (await displayedNames(page)).length)
      .toBe(itemCount);
    const order = await displayedNames(page);
    const alexPage = await joinList(
      () => openPersonaPage(alex),
      listName,
      order,
    );
    const target = order[editIndex]!;

    await itemActionsButton(page, target).click();
    await renameButton(page).click();
    await nameInput(page, target).fill('typed but never saved');
    await deleteItem(alexPage, target);

    return { listName, order, target };
  }

  test('the editor closes with an alert and focus moves to the next item', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given / When
    const { order, target } = await samEditsWhileAlexDeletes(
      page,
      openPersonaPage,
      testInfo,
      3,
      1,
    );

    // Then
    await expect(alertWith(page, 'This item was deleted.')).toBeVisible();
    await expect(
      page.getByRole('textbox', { name: /^New name for/ }),
    ).toHaveCount(0);
    await expect(crossOffButton(page, order[2]!)).toBeFocused();
    await expect(itemActionsButton(page, target)).toHaveCount(0);

    // When
    await page.reload();
    await expect(crossOffButton(page, order[0]!)).toBeVisible();

    // Then
    await expect(crossOffButton(page, target)).toHaveCount(0);
    await expect(crossOffButton(page, 'typed but never saved')).toHaveCount(0);
    await expect
      .poll(async () => (await serverItems(page)).map(({ name }) => name))
      .toEqual([order[0]!, order[2]!].sort());
  });

  test('the last item being deleted moves focus to the previous item', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given / When
    const { order, target } = await samEditsWhileAlexDeletes(
      page,
      openPersonaPage,
      testInfo,
      3,
      2,
    );

    // Then
    await expect(alertWith(page, 'This item was deleted.')).toBeVisible();
    await expect(crossOffButton(page, order[1]!)).toBeFocused();

    // When
    await page.reload();
    await expect(crossOffButton(page, order[0]!)).toBeVisible();

    // Then
    await expect(crossOffButton(page, target)).toHaveCount(0);
    await expect
      .poll(async () => (await serverItems(page)).map(({ name }) => name))
      .toEqual([order[0]!, order[1]!].sort());
  });

  test('the only item being deleted moves focus to the list heading', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given / When
    const { listName, target } = await samEditsWhileAlexDeletes(
      page,
      openPersonaPage,
      testInfo,
      1,
      0,
    );

    // Then
    await expect(alertWith(page, 'This item was deleted.')).toBeVisible();
    await expect(page.getByRole('heading', { name: listName })).toBeFocused();
    await expect(itemActionsButton(page, target)).toHaveCount(0);
    await expect(page.getByText('No items yet.')).toBeVisible();
  });
});

test.describe('Rename an item from its menu: accessibility and layout @TEST', () => {
  test('the open menu and the open editor have no axe violations', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Axe rename');
    await addItem(page, 'milk');

    // When
    await itemActionsButton(page, 'milk').click();
    await expect(renameButton(page)).toBeVisible();

    // Then
    await expectNoAxeViolations(page);

    // When
    await renameButton(page).click();
    await expectWholeNameSelected(nameInput(page, 'milk'));

    // Then
    await expectNoAxeViolations(page);

    // When
    await nameInput(page, 'milk').fill('');
    await page.keyboard.press('Enter');
    await expect(alertWith(page, 'Enter an item name.')).toBeVisible();

    // Then
    await expectNoAxeViolations(page);
  });

  for (const viewport of [
    { label: '320 px', width: 320, height: 640 },
    { label: 'desktop', width: 1280, height: 800 },
  ]) {
    test(`the menu and the editor stay reachable without horizontal scrolling at ${viewport.label}`, async ({
      page,
    }) => {
      // Given
      const name =
        'Organic extra virgin olive oil, cold pressed, one litre bottle, family size';
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await startWithList(page, sam, 'Layout rename');
      await addItem(page, name);
      const withinViewport = async (control: Locator) => {
        await control.scrollIntoViewIfNeeded();
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
      };
      const hasNoHorizontalOverflow = () =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        );

      // When
      await itemActionsButton(page, name).click();

      // Then
      await withinViewport(renameButton(page));
      await withinViewport(
        page.getByRole('button', { name: 'Delete', exact: true }),
      );
      expect(await hasNoHorizontalOverflow()).toBe(true);

      // When
      await renameButton(page).click();
      await expectWholeNameSelected(nameInput(page, name));

      // Then
      await withinViewport(nameInput(page, name));
      await withinViewport(saveButton(page));
      await withinViewport(
        page.getByRole('button', { name: 'Cancel', exact: true }),
      );
      expect(await hasNoHorizontalOverflow()).toBe(true);
    });
  }
});
