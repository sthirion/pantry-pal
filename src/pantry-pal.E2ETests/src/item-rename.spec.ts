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
  seedItems,
  serverItems,
  startWithList,
  syncPair,
  tabTo,
  test,
} from './journeys.js';

const renameButton = (page: Page): Locator =>
  page.getByRole('menuitem', { name: 'Rename', exact: true });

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
  // Opening the menu moves focus to its first item, Rename.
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

const outboxSize = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('pantry-pal');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<number>((resolve, reject) => {
        const count = database
          .transaction('outbox', 'readonly')
          .objectStore('outbox')
          .count();
        count.onsuccess = () => resolve(count.result);
        count.onerror = () => reject(count.error);
      });
    } finally {
      database.close();
    }
  });

/** Waits until the server holds exactly these items and nothing is queued, so later checks only see new edits. */
async function expectSynced(
  page: Page,
  items: Array<{ name: string; crossedOff: boolean }>,
): Promise<void> {
  await expect.poll(() => serverItems(page)).toEqual(items);
  await expect.poll(() => outboxSize(page)).toBe(0);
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
  }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam, 'Rename');
    await addItem(page, 'Milk');

    // When
    await openRenameWithKeyboard(page, 'Milk');

    // Then
    await expectWholeNameSelected(nameInput(page, 'Milk'));

    // When
    await page.keyboard.type('oat milk');
    await page.keyboard.press('Enter');

    // Then
    await expect(crossOffButton(page, 'Oat Milk')).toBeFocused();
    await expect(nameInput(page, 'Milk')).toHaveCount(0);
    await expect(itemActionsButton(page, 'Oat Milk')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'Oat Milk', crossedOff: false }]);
  });

  const dismissals: Array<{
    label: string;
    dismiss: (page: Page) => Promise<void>;
  }> = [
    { label: 'Escape', dismiss: (page) => page.keyboard.press('Escape') },
    {
      label: 'Cancel',
      dismiss: (page) =>
        page.getByRole('button', { name: 'Cancel', exact: true }).click(),
    },
  ];

  for (const { label, dismiss } of dismissals) {
    test(`${label} discards the typed name and returns focus to the cross-off button`, async ({
      page,
    }, testInfo) => {
      // Given
      await startWithList(page, syncPair(testInfo).sam, 'Rename');
      await addItem(page, 'Milk');
      await expectSynced(page, [{ name: 'Milk', crossedOff: false }]);
      await openRenameWithKeyboard(page, 'Milk');
      await expectWholeNameSelected(nameInput(page, 'Milk'));
      await page.keyboard.type('never saved');

      // When
      await dismiss(page);

      // Then
      await expect(crossOffButton(page, 'Milk')).toBeFocused();
      await expect(nameInput(page, 'Milk')).toHaveCount(0);
      await expect(crossOffButton(page, 'Never Saved')).toHaveCount(0);
      await expectSynced(page, [{ name: 'Milk', crossedOff: false }]);
    });
  }
});

test.describe('Rename an item from its menu: touch @TEST', () => {
  test('renaming a crossed-off item by tapping keeps it crossed off and focuses its restore button', async ({
    page,
  }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam, 'Rename');
    await addItem(page, 'Bread');
    await crossOff(page, 'Bread');

    // When
    await itemActionsButton(page, 'Bread').tap();
    await renameButton(page).tap();
    await expectWholeNameSelected(nameInput(page, 'Bread'));
    await nameInput(page, 'Bread').fill('rye bread');
    await saveButton(page).tap();

    // Then
    await expect(restoreButton(page, 'Rye Bread')).toBeFocused();
    await expect(crossOffButton(page, 'Rye Bread')).toHaveCount(0);
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'Rye Bread', crossedOff: true }]);
  });
});

test.describe('Rename an item from its menu: validation @TEST', () => {
  test('an empty name shows an alert and keeps the editor open', async ({
    page,
  }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam, 'Rename');
    await addItem(page, 'Milk');
    await expectSynced(page, [{ name: 'Milk', crossedOff: false }]);
    await openRenameWithKeyboard(page, 'Milk');

    // When
    await nameInput(page, 'Milk').fill('   ');
    await saveButton(page).click();

    // Then
    await expect(alertWith(page, 'Enter an item name.')).toBeVisible();
    await expect(nameInput(page, 'Milk')).toBeVisible();
    await expect(nameInput(page, 'Milk')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expectSynced(page, [{ name: 'Milk', crossedOff: false }]);
  });

  test('a duplicate name shows an alert, keeps the editor open and accepts a corrected name', async ({
    page,
  }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam, 'Rename');
    await addItem(page, 'Milk');
    await addItem(page, 'Bread');
    await openRenameWithKeyboard(page, 'Milk');

    // When
    await nameInput(page, 'Milk').fill('bread');
    await page.keyboard.press('Enter');

    // Then
    await expect(
      alertWith(page, 'This list already has an item with this name.'),
    ).toBeVisible();
    await expect(nameInput(page, 'Milk')).toBeVisible();

    // When
    await nameInput(page, 'Milk').fill('butter');
    await page.keyboard.press('Enter');

    // Then
    await expect(crossOffButton(page, 'Butter')).toBeFocused();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

test.describe('Rename an item from its menu: name length @TEST', () => {
  test('a 201-character name shows an alert, keeps the editor open and leaves the stored name unchanged', async ({
    page,
  }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam, 'Rename');
    await addItem(page, 'Milk');
    await expectSynced(page, [{ name: 'Milk', crossedOff: false }]);
    await openRenameWithKeyboard(page, 'Milk');

    // When
    await nameInput(page, 'Milk').fill('a'.repeat(201));
    await page.keyboard.press('Enter');

    // Then
    await expect(
      alertWith(page, 'An item name can have at most 200 characters.'),
    ).toBeVisible();
    await expect(nameInput(page, 'Milk')).toBeVisible();
    await expect(nameInput(page, 'Milk')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expectSynced(page, [{ name: 'Milk', crossedOff: false }]);
  });

  test('a 200-character name is accepted and stored', async ({
    page,
  }, testInfo) => {
    // Given
    const typedName = 'a'.repeat(200);
    const longName = `A${'a'.repeat(199)}`;
    await startWithList(page, syncPair(testInfo).sam, 'Rename');
    await addItem(page, 'Milk');
    await openRenameWithKeyboard(page, 'Milk');

    // When
    await nameInput(page, 'Milk').fill(typedName);
    await page.keyboard.press('Enter');

    // Then
    await expect(crossOffButton(page, longName)).toBeFocused();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expectSynced(page, [{ name: longName, crossedOff: false }]);
  });
});

test.describe('Rename an item from its menu: unchanged name @TEST', () => {
  test('saving the same name closes the editor and sends no edit', async ({
    page,
  }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam, 'Rename');
    await addItem(page, 'Milk');
    await expectSynced(page, [{ name: 'Milk', crossedOff: false }]);
    const edits: Request[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'PUT' || !request.url().includes('/items/')) {
        return;
      }
      const body = request.postDataJSON() as { changes?: unknown } | null;
      if (body?.changes !== undefined) edits.push(request);
    });

    // When
    await openRenameWithKeyboard(page, 'Milk');
    await page.keyboard.press('Enter');

    // Then
    await expect(nameInput(page, 'Milk')).toHaveCount(0);
    await expect(crossOffButton(page, 'Milk')).toBeFocused();
    await expect.poll(() => outboxSize(page)).toBe(0);

    // When
    await openRenameWithKeyboard(page, 'Milk');
    await page.keyboard.type('  milk ');
    await page.keyboard.press('Enter');

    // Then
    await expect(nameInput(page, 'Milk')).toHaveCount(0);
    await expect(crossOffButton(page, 'Milk')).toBeFocused();
    await expect.poll(() => outboxSize(page)).toBe(0);

    // When a real rename proves the request observer works
    await openRenameWithKeyboard(page, 'Milk');
    await page.keyboard.type('oat milk');
    await page.keyboard.press('Enter');

    // Then only that rename reached the server
    await expect(crossOffButton(page, 'Oat Milk')).toBeFocused();
    await expectSynced(page, [{ name: 'Oat Milk', crossedOff: false }]);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.postDataJSON()).toMatchObject({
      changes: { name: 'Oat Milk' },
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
  ): Promise<{ listName: string; order: string[]; target: string }> {
    const { sam: samMember, alex } = syncPair(testInfo);
    const listName = await startWithList(page, samMember, 'Remote delete');
    await seedItems(
      page,
      ['Apples', 'Bananas', 'Cherries']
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
    await expect(crossOffButton(page, 'Typed But Never Saved')).toHaveCount(0);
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
  }, testInfo) => {
    // Given
    await startWithList(page, syncPair(testInfo).sam, 'Axe rename');
    await addItem(page, 'Milk');

    // When
    await itemActionsButton(page, 'Milk').click();
    await expect(renameButton(page)).toBeVisible();

    // Then
    await expectNoAxeViolations(page);

    // When
    await renameButton(page).click();
    await expectWholeNameSelected(nameInput(page, 'Milk'));

    // Then
    await expectNoAxeViolations(page);

    // When
    await nameInput(page, 'Milk').fill('');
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
    }, testInfo) => {
      // Given
      const name =
        'Organic Extra Virgin Olive Oil, Cold Pressed, One Litre Bottle, Family Size';
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await startWithList(page, syncPair(testInfo).sam, 'Layout rename');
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
        page.getByRole('menuitem', { name: 'Delete', exact: true }),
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
