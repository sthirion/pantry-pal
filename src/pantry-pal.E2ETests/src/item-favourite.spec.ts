import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page, Request, TestInfo } from '@playwright/test';
import type { Credentials } from './journeys.js';
import {
  addItem,
  crossOff,
  deleteItem,
  expect,
  itemActionsButton,
  joinList,
  renameItem,
  restoreButton,
  sam,
  seedItems,
  serverItemRecords,
  serverItems,
  startWithList,
  syncPair,
  tabTo,
  test,
  waitForOfflineShell,
  waitingToSync,
  crossOffButton,
} from './journeys.js';
import { expireItemHistory } from './server-database.js';

const STAR = '\u2605';

const activeList = (page: Page): Locator =>
  page.getByRole('list', { name: 'Items to buy' });

const crossedOffList = (page: Page): Locator =>
  page.getByRole('list', { name: 'Crossed Off' });

const reviewPanel = (page: Page): Locator =>
  page.getByRole('region', { name: 'Changes to review' });

const offlineDetails = (page: Page): Locator =>
  page.getByRole('button', { name: 'Offline', exact: true });

const itemRow = (page: Page, name: string): Locator =>
  page.getByRole('listitem').filter({ has: itemActionsButton(page, name) });

/** The button that crosses an item off or restores it; the star's text state is its accessible description. */
const rowToggle = (page: Page, name: string): Locator =>
  itemRow(page, name).getByRole('button', { name: /^(Cross off|Restore) / });

async function expectFavourite(
  page: Page,
  name: string,
  favourite: boolean,
): Promise<void> {
  const toggle = rowToggle(page, name);
  const row = itemRow(page, name);
  if (favourite) {
    await expect(toggle).toHaveAccessibleDescription(/Favourite/);
    await expect(row).toContainText(STAR);
  } else {
    await expect(toggle).not.toHaveAccessibleDescription(/Favourite/);
    await expect(row).not.toContainText(STAR);
  }
}

/** Chooses the favourite action in the item's menu and waits until the row shows the new state. */
async function setFavourite(
  page: Page,
  name: string,
  favourite: boolean,
): Promise<void> {
  await itemActionsButton(page, name).click();
  await page
    .getByRole('menuitem', {
      name: favourite ? 'Mark as favourite' : 'Remove favourite',
      exact: true,
    })
    .click();
  await expectFavourite(page, name, favourite);
}

/** Names of the active items in the order the list shows them. */
async function activeNames(page: Page): Promise<string[]> {
  const labels = await activeList(page)
    .getByRole('button', { name: /^Cross off / })
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('aria-label') ?? ''),
    );
  return labels.map((label) => label.replace(/^Cross off /, ''));
}

/** Names of the live favourite items the server holds for the list the page has open. */
async function serverFavourites(page: Page): Promise<string[]> {
  const listId = new URL(page.url()).pathname.split('/').pop() ?? '';
  const response = await page.request.get('/api/sync?since=0');
  const body = (await response.json()) as {
    items: Array<{
      listId: string;
      name: string;
      favorite: boolean;
      deletedAt: string | null;
    }>;
  };
  return body.items
    .filter(
      (item) =>
        item.listId === listId && item.deletedAt === null && item.favorite,
    )
    .map((item) => item.name)
    .sort();
}

/** The server's record of one item, tombstones included, as a signed-in member's sync sees it. */
async function serverItemRecord(
  page: Page,
  id: string,
): Promise<{ favorite: boolean; deletedAt: string | null } | undefined> {
  const response = await page.request.get('/api/sync?since=0');
  const body = (await response.json()) as {
    items: Array<{ id: string; favorite: boolean; deletedAt: string | null }>;
  };
  const item = body.items.find((candidate) => candidate.id === id);
  return item && { favorite: item.favorite, deletedAt: item.deletedAt };
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

/** With the menu trigger focused, opens the menu and presses `key` on the favourite action, using only the keyboard. */
async function chooseFavouriteWithKeyboard(
  page: Page,
  name: string,
  action: 'Mark as favourite' | 'Remove favourite',
  key: 'Enter' | 'Space',
): Promise<void> {
  const trigger = itemActionsButton(page, name);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  // Opening the menu moves focus to Rename; Mark as favourite is the next item.
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('menuitem', { name: action, exact: true }),
  ).toBeFocused();
  await page.keyboard.press(key);
}

interface FavouriteWrite {
  request: Request;
  body: {
    mutationId: string;
    changes: { favorite: boolean };
    favoriteChangedAt?: string;
  };
}

interface FavouriteReply {
  status: number;
  body: { appliedFields: string[]; conflicts: unknown[] };
}

const isFavouriteWrite = (request: Request): boolean =>
  request.method() === 'PUT' &&
  request.url().includes('/items/') &&
  (request.postDataJSON() as { changes?: { favorite?: boolean } } | null)
    ?.changes?.favorite !== undefined;

/** Records every favourite change the page sends, including attempts that fail while offline. */
function recordFavouriteWrites(page: Page): FavouriteWrite[] {
  const writes: FavouriteWrite[] = [];
  page.on('request', (request) => {
    if (isFavouriteWrite(request)) {
      writes.push({
        request,
        body: request.postDataJSON() as FavouriteWrite['body'],
      });
    }
  });
  return writes;
}

/** Records the server's answers to the favourite changes the page sends. */
function recordFavouriteReplies(page: Page): FavouriteReply[] {
  const replies: FavouriteReply[] = [];
  page.on('response', (response) => {
    if (!isFavouriteWrite(response.request())) return;
    void response
      .json()
      .then((body: FavouriteReply['body']) =>
        replies.push({ status: response.status(), body }),
      )
      .catch(() => undefined);
  });
  return replies;
}

/** Sam and Alex share a list with one item; Sam goes offline and marks it as a favourite. Reconnecting Sam is left to the test. */
async function samFavouritesOffline(
  page: Page,
  openPersonaPage: (persona: Credentials) => Promise<Page>,
  testInfo: TestInfo,
  prefix: string,
): Promise<{ listName: string; alexPage: Page; name: string }> {
  const { sam: member, alex } = syncPair(testInfo);
  const name = 'fav-original';
  const listName = await startWithList(page, member, prefix);
  await seedItems(page, [{ name }]);
  const alexPage = await joinList(() => openPersonaPage(alex), listName, [
    name,
  ]);
  await expect(crossOffButton(page, name)).toBeVisible();
  await page.context().setOffline(true);
  await expect(offlineDetails(page)).toBeVisible();

  await setFavourite(page, name, true);
  await expect(page.getByText('1 change waiting to sync')).toBeVisible();

  return { listName, alexPage, name };
}

test.describe('Favourite items: menu @TEST', () => {
  test('marking an item as a favourite from its menu shows a star and keeps focus on the menu button', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Favourite menu');
    await addItem(page, 'milk');
    await expectFavourite(page, 'milk', false);

    // When
    await itemActionsButton(page, 'milk').click();
    await page
      .getByRole('menuitem', { name: 'Mark as favourite', exact: true })
      .click();

    // Then
    await expectFavourite(page, 'milk', true);
    await expect(itemActionsButton(page, 'milk')).toBeFocused();
    await expect(itemActionsButton(page, 'milk')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'milk', crossedOff: false }]);
    await expect.poll(() => serverFavourites(page)).toEqual(['milk']);

    // When
    await page.reload();

    // Then
    await expect(crossOffButton(page, 'milk')).toBeVisible();
    await expectFavourite(page, 'milk', true);
  });

  test('the menu of a favourite offers to remove it and removing it clears the star', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Favourite remove');
    await addItem(page, 'milk');
    await setFavourite(page, 'milk', true);
    await expect.poll(() => serverFavourites(page)).toEqual(['milk']);

    // When
    await itemActionsButton(page, 'milk').click();
    await expect(
      page.getByRole('menuitem', { name: 'Mark as favourite', exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole('menuitem', { name: 'Remove favourite', exact: true })
      .click();

    // Then
    await expectFavourite(page, 'milk', false);
    await expect.poll(() => serverFavourites(page)).toEqual([]);
  });
});

test.describe('Favourite items: ordering @TEST', () => {
  test('favourites are listed first in position order and removing one puts it at the end of its group', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Favourite order');
    for (const name of ['apples', 'bread', 'cheese']) {
      await addItem(page, name);
    }
    await expect
      .poll(() => activeNames(page))
      .toEqual(['apples', 'bread', 'cheese']);

    // When
    await setFavourite(page, 'cheese', true);

    // Then
    await expect
      .poll(() => activeNames(page))
      .toEqual(['cheese', 'apples', 'bread']);
    await expectFavourite(page, 'apples', false);

    // When
    await setFavourite(page, 'bread', true);

    // Then each group keeps the usual order
    await expect
      .poll(() => activeNames(page))
      .toEqual(['cheese', 'bread', 'apples']);

    // When
    await setFavourite(page, 'cheese', false);

    // Then
    await expect
      .poll(() => activeNames(page))
      .toEqual(['bread', 'apples', 'cheese']);
    await expect.poll(() => serverFavourites(page)).toEqual(['bread']);
  });

  test('crossing off a favourite keeps its star in the crossed-off section', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Favourite cross off');
    await addItem(page, 'milk');
    await addItem(page, 'bread');
    await setFavourite(page, 'milk', true);

    // When
    await crossOff(page, 'milk');

    // Then
    await expect(
      crossedOffList(page).getByRole('button', {
        name: 'Restore milk',
        exact: true,
      }),
    ).toBeVisible();
    await expectFavourite(page, 'milk', true);
    await expect.poll(() => activeNames(page)).toEqual(['bread']);
    await expect
      .poll(() => serverItems(page))
      .toEqual([
        { name: 'bread', crossedOff: false },
        { name: 'milk', crossedOff: true },
      ]);
    await expect.poll(() => serverFavourites(page)).toEqual(['milk']);
  });

  test('marking a crossed-off item as a favourite leaves it crossed off', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Favourite crossed off');
    await addItem(page, 'milk');
    await addItem(page, 'bread');
    await crossOff(page, 'milk');

    // When
    await setFavourite(page, 'milk', true);

    // Then
    await expect(
      crossedOffList(page).getByRole('button', {
        name: 'Restore milk',
        exact: true,
      }),
    ).toBeVisible();
    await expect.poll(() => activeNames(page)).toEqual(['bread']);
    await expect(crossOffButton(page, 'milk')).toHaveCount(0);
    await expect
      .poll(() => serverItems(page))
      .toEqual([
        { name: 'bread', crossedOff: false },
        { name: 'milk', crossedOff: true },
      ]);
    await expect.poll(() => serverFavourites(page)).toEqual(['milk']);
  });

  test('restoring a crossed-off favourite returns it above the other active items', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Favourite restore');
    for (const name of ['apples', 'bread', 'cheese']) {
      await addItem(page, name);
    }
    await setFavourite(page, 'bread', true);
    await crossOff(page, 'bread');
    await expect.poll(() => activeNames(page)).toEqual(['apples', 'cheese']);

    // When
    await restoreButton(page, 'bread').click();

    // Then
    await expect
      .poll(() => activeNames(page))
      .toEqual(['bread', 'apples', 'cheese']);
    await expectFavourite(page, 'bread', true);
    await expect(crossedOffList(page)).toHaveCount(0);
    await expect
      .poll(() => serverItems(page))
      .toEqual([
        { name: 'apples', crossedOff: false },
        { name: 'bread', crossedOff: false },
        { name: 'cheese', crossedOff: false },
      ]);
    await expect.poll(() => serverFavourites(page)).toEqual(['bread']);
  });
});

test.describe('Favourite items: offline @TEST', () => {
  test('a favourite chosen offline survives a reload and is replayed with the time of the tap', async ({
    page,
  }, testInfo) => {
    // Given
    const listName = await startWithList(
      page,
      syncPair(testInfo).sam,
      'Favourite offline',
    );
    await seedItems(page, [{ name: 'milk' }]);
    await expect(crossOffButton(page, 'milk')).toBeVisible();
    await waitForOfflineShell(page);
    // The helper reloads; going offline before the app has rendered the list would cut its session check short.
    await expect(crossOffButton(page, 'milk')).toBeVisible();
    await page.context().setOffline(true);
    await expect(offlineDetails(page)).toBeVisible();
    const writes = recordFavouriteWrites(page);

    // When
    const tappedFrom = Date.now();
    await setFavourite(page, 'milk', true);
    const tappedTo = Date.now();

    // Then
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();

    // When
    await page.reload();
    // The offline page must finish its session check before reconnecting; reconnecting mid-check races it.
    const retry = page.getByRole('button', { name: 'Try again' });
    await expect(
      page.getByRole('heading', { name: listName }).or(retry),
    ).toBeVisible();
    await page.context().setOffline(false);
    // A cold start offline cannot resolve the session, so the app shows its retry screen; reconnecting does not clear it.
    if (await retry.isVisible()) await retry.click();

    // Then
    await expect(page.getByRole('heading', { name: listName })).toBeVisible();
    await expect.poll(() => serverFavourites(page)).toEqual(['milk']);
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect(reviewPanel(page)).toHaveCount(0);
    await expectFavourite(page, 'milk', true);
    expect(writes.length).toBeGreaterThan(0);
    for (const { body } of writes) {
      expect(body.changes).toEqual({ favorite: true });
      expect(body.mutationId).toBe(writes[0]!.body.mutationId);
      const sentAt = Date.parse(body.favoriteChangedAt ?? '');
      expect(sentAt).toBeGreaterThanOrEqual(tappedFrom);
      expect(sentAt).toBeLessThanOrEqual(tappedTo);
    }
  });
});

test.describe('Favourite items: rejected changes @TEST', () => {
  test('a favourite change too old to merge is not applied and is shown for review', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { alexPage, name } = await samFavouritesOffline(
      page,
      openPersonaPage,
      testInfo,
      'Favourite expired',
    );
    const renamed = 'fav-renamed';
    await renameItem(alexPage, name, renamed);
    await expect
      .poll(() => serverItemRecords(alexPage))
      .toMatchObject([{ name: renamed, itemRevision: 2 }]);
    const [item] = await serverItemRecords(alexPage);
    await expireItemHistory(item!.id);

    // When
    await page.context().setOffline(false);

    // Then
    const review = reviewPanel(page);
    await expect(
      review.getByText(
        `Your change to "${renamed}" is too old to merge automatically. Nothing was applied.`,
      ),
    ).toBeVisible();
    await expect(review.getByText('Favourite', { exact: true })).toBeVisible();
    await expect(review.getByText('Your value: Yes')).toBeVisible();
    await expect(waitingToSync(page)).toHaveCount(0);
    await expectFavourite(page, renamed, false);
    expect(await serverFavourites(alexPage)).toEqual([]);

    // When
    await page.reload();

    // Then the change is kept for review across a reload
    await expect(review.getByText('Your value: Yes')).toBeVisible();
    await expectFavourite(page, renamed, false);

    // When
    await review
      .getByRole('button', {
        name: `Discard my change to ${renamed}`,
        exact: true,
      })
      .click();

    // Then
    await expect(review).toHaveCount(0);
    await expectFavourite(page, renamed, false);
    expect(await serverFavourites(alexPage)).toEqual([]);
  });

  test('a favourite change for an item that was deleted is shown for review and the item stays deleted', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { alexPage, name } = await samFavouritesOffline(
      page,
      openPersonaPage,
      testInfo,
      'Favourite deleted',
    );
    await deleteItem(alexPage, name);
    await expect.poll(() => serverItems(alexPage)).toEqual([]);

    // When
    await page.context().setOffline(false);

    // Then
    const review = reviewPanel(page);
    await expect(
      review.getByText(
        /Your change to ".*" could not be applied because the item was not found in this list\. Nothing was applied\./,
      ),
    ).toBeVisible();
    await expect(review.getByText('Favourite', { exact: true })).toBeVisible();
    await expect(review.getByText('Your value: Yes')).toBeVisible();
    await expect(itemActionsButton(page, name)).toHaveCount(0);
    await expect(waitingToSync(page)).toHaveCount(0);
    expect(await serverItems(alexPage)).toEqual([]);

    // When
    await page.reload();

    // Then the change is kept for review across a reload and the item is not brought back
    await expect(review.getByText('Your value: Yes')).toBeVisible();
    await expect(itemActionsButton(page, name)).toHaveCount(0);
    expect(await serverItems(alexPage)).toEqual([]);

    // When
    await review.getByRole('button', { name: /^Discard my change/ }).click();

    // Then
    await expect(review).toHaveCount(0);
    await expect(itemActionsButton(page, name)).toHaveCount(0);
    expect(await serverItems(alexPage)).toEqual([]);
  });
});

test.describe('Favourite items: no conflict to review @TEST', () => {
  // The server's answers are read from the page's own requests, which a service worker would hide in some browsers.
  test.use({ serviceWorkers: 'block' });

  test("sam's offline favourite that alex's later changes supersede is acknowledged without a review", async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { alexPage, name } = await samFavouritesOffline(
      page,
      openPersonaPage,
      testInfo,
      'Favourite superseded',
    );
    await setFavourite(alexPage, name, true);
    await setFavourite(alexPage, name, false);
    await expect
      .poll(() => serverItemRecords(alexPage))
      .toMatchObject([{ name, itemRevision: 3 }]);
    expect(await serverFavourites(alexPage)).toEqual([]);
    const replies = recordFavouriteReplies(page);

    // When
    await page.context().setOffline(false);

    // Then
    await expect.poll(() => replies.length).toBeGreaterThan(0);
    expect(replies[0]).toMatchObject({
      status: 200,
      body: { appliedFields: [], conflicts: [] },
    });
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect(reviewPanel(page)).toHaveCount(0);
    await expectFavourite(page, name, false);
    expect(await serverFavourites(alexPage)).toEqual([]);
    expect(await serverItemRecords(alexPage)).toMatchObject([
      { name, itemRevision: 3 },
    ]);

    // When
    await page.reload();

    // Then
    await expect(crossOffButton(page, name)).toBeVisible();
    await expect(reviewPanel(page)).toHaveCount(0);
    await expectFavourite(page, name, false);
  });

  test("sam's offline favourite merges with alex's online rename without a review", async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { alexPage, name } = await samFavouritesOffline(
      page,
      openPersonaPage,
      testInfo,
      'Favourite merge',
    );
    const renamed = 'fav-renamed';
    await renameItem(alexPage, name, renamed);
    await expect
      .poll(() => serverItemRecords(alexPage))
      .toMatchObject([{ name: renamed, itemRevision: 2 }]);
    const replies = recordFavouriteReplies(page);

    // When
    await page.context().setOffline(false);

    // Then
    await expect.poll(() => replies.length).toBeGreaterThan(0);
    expect(replies[0]).toMatchObject({
      status: 200,
      body: { appliedFields: ['favorite'], conflicts: [] },
    });
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect(reviewPanel(page)).toHaveCount(0);
    await expect(crossOffButton(page, renamed)).toBeVisible();
    await expectFavourite(page, renamed, true);
    await expect.poll(() => serverFavourites(alexPage)).toEqual([renamed]);
    await expectFavourite(alexPage, renamed, true);
    expect(await serverItemRecords(alexPage)).toMatchObject([
      { name: renamed, itemRevision: 3 },
    ]);
  });
});

test.describe('Favourite items: deleting and re-adding @TEST', () => {
  test('a deleted favourite is reported as not a favourite and adding the same name again gives a plain item', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Favourite re-add');
    await addItem(page, 'milk');
    await setFavourite(page, 'milk', true);
    await expect.poll(() => serverFavourites(page)).toEqual(['milk']);
    const [original] = await serverItemRecords(page);

    // When
    await deleteItem(page, 'milk');

    // Then
    await expect
      .poll(() => serverItemRecord(page, original!.id))
      .toEqual({ favorite: false, deletedAt: expect.any(String) });
    expect(await serverItems(page)).toEqual([]);

    // When
    await addItem(page, 'milk');

    // Then
    await expectFavourite(page, 'milk', false);
    await expect
      .poll(() => serverItems(page))
      .toEqual([{ name: 'milk', crossedOff: false }]);
    expect(await serverFavourites(page)).toEqual([]);

    // When
    await page.reload();

    // Then
    await expect(crossOffButton(page, 'milk')).toBeVisible();
    await expectFavourite(page, 'milk', false);
    expect(await serverFavourites(page)).toEqual([]);
  });
});

test.describe('Favourite items: keyboard @TEST', () => {
  for (const key of ['Enter', 'Space'] as const) {
    test(`${key} on the menu's favourite action toggles the star and focus stays on the menu button after the row moves`, async ({
      page,
    }) => {
      // Given
      await startWithList(page, sam, `Favourite keys ${key}`);
      for (const name of ['apples', 'bread', 'cheese']) {
        await addItem(page, name);
      }
      await expect
        .poll(() => activeNames(page))
        .toEqual(['apples', 'bread', 'cheese']);
      const trigger = itemActionsButton(page, 'cheese');
      await tabTo(page, trigger);

      // When
      await chooseFavouriteWithKeyboard(
        page,
        'cheese',
        'Mark as favourite',
        key,
      );

      // Then
      await expectFavourite(page, 'cheese', true);
      await expect
        .poll(() => activeNames(page))
        .toEqual(['cheese', 'apples', 'bread']);
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect.poll(() => serverFavourites(page)).toEqual(['cheese']);

      // When
      await chooseFavouriteWithKeyboard(
        page,
        'cheese',
        'Remove favourite',
        key,
      );

      // Then
      await expectFavourite(page, 'cheese', false);
      await expect
        .poll(() => activeNames(page))
        .toEqual(['apples', 'bread', 'cheese']);
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect.poll(() => serverFavourites(page)).toEqual([]);
    });
  }

  test('the list and the open menu have no axe violations with and without a favourite', async ({
    page,
  }) => {
    // Given
    await startWithList(page, sam, 'Favourite axe');
    await addItem(page, 'milk');
    await addItem(page, 'bread');
    await expectFavourite(page, 'milk', false);

    // When
    await itemActionsButton(page, 'milk').click();
    await expect(
      page.getByRole('menuitem', { name: 'Mark as favourite', exact: true }),
    ).toBeVisible();

    // Then
    await expectNoAxeViolations(page);

    // When
    await page
      .getByRole('menuitem', { name: 'Mark as favourite', exact: true })
      .click();
    await expectFavourite(page, 'milk', true);

    // Then
    await expectNoAxeViolations(page);

    // When
    await itemActionsButton(page, 'milk').click();
    await expect(
      page.getByRole('menuitem', { name: 'Remove favourite', exact: true }),
    ).toBeVisible();

    // Then
    await expectNoAxeViolations(page);

    // When
    await page
      .getByRole('menuitem', { name: 'Remove favourite', exact: true })
      .click();
    await expectFavourite(page, 'milk', false);

    // Then
    await expectNoAxeViolations(page);
  });
});
