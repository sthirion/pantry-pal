import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page, Request } from '@playwright/test';
import {
  createList,
  crossOffButton,
  expect,
  expectVisibleFocus,
  itemActionsButton,
  jo,
  openList,
  restoreButton,
  seedItems,
  serverItemRecords,
  serverItems,
  startWithList,
  syncPair,
  tabTo,
  test,
  uniqueName,
  waitForOfflineShell,
  waitingToSync,
} from './journeys.js';

type Action = 'copy' | 'move';

const STAR = '\u2605';

const OFFLINE_DRAIN_TIMEOUT_MS = 30_000;

const label = (action: Action): string => (action === 'copy' ? 'Copy' : 'Move');

const offlineDetails = (page: Page): Locator =>
  page.getByRole('button', { name: 'Offline', exact: true });

const itemRow = (page: Page, name: string): Locator =>
  page.getByRole('listitem').filter({ has: itemActionsButton(page, name) });

const rowToggle = (page: Page, name: string): Locator =>
  itemRow(page, name).getByRole('button', { name: /^(Cross off|Restore) / });

const transferButton = (page: Page, name: string, action: Action): Locator =>
  page.getByRole('menuitem', {
    name: `${label(action)} to list: ${name}`,
    exact: true,
  });

const chooserOf = (page: Page, name: string, action: Action): Locator =>
  page.getByRole('group', {
    name: `${label(action)} ${name} to another list`,
  });

const destinationSelect = (chooser: Locator): Locator =>
  chooser.getByLabel('Destination list');

const submitButton = (chooser: Locator, action: Action): Locator =>
  chooser.getByRole('button', { name: label(action), exact: true });

const reviewPanel = (page: Page): Locator =>
  page.getByRole('region', { name: 'Copies and moves to review' });

interface SyncBody {
  lists: Array<{ id: string; name: string; deletedAt: string | null }>;
  items: Array<{
    listId: string;
    name: string;
    crossedOffAt: string | null;
    favorite: boolean;
    deletedAt: string | null;
  }>;
}

async function syncBody(page: Page): Promise<SyncBody> {
  const response = await page.request.get('/api/sync?since=0');
  expect(response.status()).toBe(200);
  return (await response.json()) as SyncBody;
}

async function serverListId(
  page: Page,
  listName: string,
): Promise<string | undefined> {
  const { lists } = await syncBody(page);
  return lists.find((list) => list.name === listName && !list.deletedAt)?.id;
}

/** The live items the server holds for the named list, read as the page's signed-in member. */
async function serverListItems(
  page: Page,
  listName: string,
): Promise<Array<{ name: string; crossedOff: boolean; favorite: boolean }>> {
  const { lists, items } = await syncBody(page);
  const list = lists.find((item) => item.name === listName && !item.deletedAt);
  return items
    .filter((item) => item.listId === list?.id && item.deletedAt === null)
    .map(({ name, crossedOffAt, favorite }) => ({
      name,
      crossedOff: crossedOffAt !== null,
      favorite,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function queuedMutations(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const opening = indexedDB.open('pantry-pal');
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const database = opening.result;
          const transaction = database.transaction('outbox', 'readonly');
          const query = transaction.objectStore('outbox').getAll();
          query.onerror = () => reject(query.error);
          query.onsuccess = () => {
            resolve(
              (
                query.result as Array<{
                  mutation: { kind: string; id: string };
                  blocked?: { reason: string };
                }>
              ).map(
                ({ mutation, blocked }) =>
                  `${mutation.kind}:${mutation.id}${blocked ? `:${blocked.reason}` : ''}`,
              ),
            );
            database.close();
          };
        };
      }),
  );
}

const backToLists = (page: Page): Promise<void> =>
  page.getByRole('link', { name: 'Back to lists' }).click();

/**
 * Signs in, then creates a source list (left open) and `destinationCount` other lists, and waits until the
 * server has every one of them, so a transfer to them can be sent.
 */
async function startWithLists(
  page: Page,
  persona: Parameters<typeof startWithList>[1],
  prefix: string,
  destinationCount = 1,
): Promise<{ source: string; destinations: string[] }> {
  const source = await startWithList(page, persona, `${prefix} from`);
  await backToLists(page);
  const destinations: string[] = [];
  for (let index = 0; index < destinationCount; index++) {
    const name = uniqueName(`${prefix} to`);
    await createList(page, name);
    destinations.push(name);
  }
  await openList(page, source);
  for (const name of destinations) {
    await expect.poll(() => serverListId(page, name)).toBeDefined();
  }
  await expect(waitingToSync(page)).toHaveCount(0);
  return { source, destinations };
}

/** Puts a crossed-off favourite item on the named list, then returns to the open source list. */
async function seedCrossedOffFavourite(
  page: Page,
  listName: string,
  name: string,
  returnTo: string,
): Promise<void> {
  await backToLists(page);
  await openList(page, listName);
  await seedItems(page, [{ name, crossedOff: true }]);
  await expect(restoreButton(page, name)).toBeVisible();
  await itemActionsButton(page, name).click();
  await page
    .getByRole('menuitem', { name: 'Mark as favourite', exact: true })
    .click();
  await expect(rowToggle(page, name)).toHaveAccessibleDescription(/Favourite/);
  await expect
    .poll(() => serverListItems(page, listName))
    .toEqual([{ name, crossedOff: true, favorite: true }]);
  await expect(waitingToSync(page)).toHaveCount(0);
  await backToLists(page);
  await openList(page, returnTo);
}

async function openChooser(
  page: Page,
  name: string,
  action: Action,
): Promise<Locator> {
  await itemActionsButton(page, name).click();
  await transferButton(page, name, action).click();
  const chooser = chooserOf(page, name, action);
  await expect(chooser).toBeVisible();
  return chooser;
}

/** Chooses the destination in the item's chooser and confirms; resolves once the chooser has closed. */
async function transfer(
  page: Page,
  name: string,
  action: Action,
  destination: string,
): Promise<void> {
  const chooser = await openChooser(page, name, action);
  await destinationSelect(chooser).selectOption({ label: destination });
  await submitButton(chooser, action).click();
  await expect(chooser).toHaveCount(0);
}

const isTransferRequest = (request: Request): boolean =>
  request.method() === 'POST' &&
  /\/items\/[^/]+\/transfer$/.test(new URL(request.url()).pathname);

/** Records the transfer id of every transfer request the page sends (failed attempts included) and the answers. */
function recordTransfers(page: Page): {
  sent: string[];
  statuses: number[];
} {
  const recorded = { sent: [] as string[], statuses: [] as number[] };
  page.on('request', (request) => {
    if (isTransferRequest(request)) {
      recorded.sent.push(
        (request.postDataJSON() as { transferId: string }).transferId,
      );
    }
  });
  page.on('response', (response) => {
    if (isTransferRequest(response.request())) {
      recorded.statuses.push(response.status());
    }
  });
  return recorded;
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

test.describe('Copy and move items between lists @TEST', () => {
  test('a member copies an item to another list of the household and it stays on the source', async ({
    page,
  }, testInfo) => {
    // Given
    const { source, destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Copy',
    );
    const [destination] = destinations as [string];
    const name = uniqueName('Oat milk');
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();

    // When
    const requestPromise = page.waitForRequest((request) =>
      isTransferRequest(request),
    );
    const responsePromise = page.waitForResponse((response) =>
      isTransferRequest(response.request()),
    );
    await transfer(page, name, 'copy', destination);
    const request = await requestPromise;
    const requestBody = request.postDataJSON() as {
      transferId: string;
      destinationListId: string;
      destinationItemId: string;
    };
    const response = await responsePromise;
    const responseBody = (await response.json()) as {
      transferId: string;
      action: string;
      source: {
        id: string;
        listId: string;
        name: string;
        crossedOffAt: string | null;
        favorite: boolean;
        position: string | null;
        itemRevision: number;
        version: number;
        updatedAt: string;
        deletedAt: string | null;
      };
      destination: {
        id: string;
        listId: string;
        name: string;
        crossedOffAt: string | null;
        favorite: boolean;
        position: string | null;
        itemRevision: number;
        version: number;
        updatedAt: string;
        deletedAt: string | null;
      };
      destinationOutcome: string;
      version: number;
      replayed: boolean;
    };
    expect(response.status(), JSON.stringify(responseBody)).toBe(200);
    expect(responseBody).toMatchObject({
      transferId: requestBody.transferId,
      action: 'copy',
      source: {
        id: new URL(request.url()).pathname.split('/').at(-2),
        listId: await serverListId(page, source),
        name,
        crossedOffAt: null,
        favorite: false,
        version: expect.any(Number),
        itemRevision: expect.any(Number),
        updatedAt: expect.any(String),
        deletedAt: null,
      },
      destination: {
        id: requestBody.destinationItemId,
        listId: requestBody.destinationListId,
        name,
        crossedOffAt: null,
        favorite: false,
        version: expect.any(Number),
        itemRevision: expect.any(Number),
        updatedAt: expect.any(String),
        deletedAt: null,
      },
      destinationOutcome: 'created',
      version: expect.any(Number),
      replayed: false,
    });
    expect(Number.isSafeInteger(responseBody.version)).toBe(true);

    // Then
    await expect
      .poll(() => serverListItems(page, destination))
      .toEqual([{ name, crossedOff: false, favorite: false }]);
    expect(await queuedMutations(page)).toEqual([]);
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect(crossOffButton(page, name)).toBeVisible();
    await expect(rowToggle(page, name)).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(await serverItems(page)).toEqual([{ name, crossedOff: false }]);

    // When
    await backToLists(page);
    await openList(page, destination);

    // Then
    await expect(crossOffButton(page, name)).toBeVisible();
    await backToLists(page);
    await openList(page, source);
    await expect(crossOffButton(page, name)).toBeVisible();
  });

  test('copying a favourite source to a new list creates a non-favourite item', async ({
    page,
  }, testInfo) => {
    // Given
    const { source, destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Copy star',
    );
    const [destination] = destinations as [string];
    const name = uniqueName('Tea');
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();
    await itemActionsButton(page, name).click();
    await page
      .getByRole('menuitem', { name: 'Mark as favourite', exact: true })
      .click();
    await expect(rowToggle(page, name)).toHaveAccessibleDescription(
      /Favourite/,
    );
    await expect(waitingToSync(page)).toHaveCount(0);

    // When
    await transfer(page, name, 'copy', destination);

    // Then
    await expect
      .poll(() => serverListItems(page, destination))
      .toEqual([{ name, crossedOff: false, favorite: false }]);
    await backToLists(page);
    await openList(page, source);
    await expect(rowToggle(page, name)).toHaveAccessibleDescription(
      /Favourite/,
    );
    await backToLists(page);
    await openList(page, destination);
    await expect(rowToggle(page, name)).not.toHaveAccessibleDescription(
      /Favourite/,
    );
  });
});

test.describe('Move items between lists: server answer @TEST', () => {
  // A service worker can bypass page.route in WebKit, so the held request would never be held.
  test.use({ serviceWorkers: 'block' });

  test('a member sees the local Move before the server accepts the destination', async ({
    page,
  }, testInfo) => {
    // Given
    const { source, destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Move',
    );
    const [destination] = destinations as [string];
    const name = uniqueName('Bread');
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();
    // Holds the request so the moment before the server answers can be observed.
    let release: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await page.route('**/api/lists/*/items/*/transfer', async (route) => {
      held += 1;
      await answered;
      await route.continue();
    });

    // When
    const chooser = await openChooser(page, name, 'move');
    await destinationSelect(chooser).selectOption({ label: destination });

    // Then
    await expect(chooser.getByRole('status')).toHaveText(
      `${name} will be added to ${destination}. It will be removed from this list.`,
    );

    // When
    await submitButton(chooser, 'move').click();
    await expect.poll(() => held).toBe(1);

    // Then the source is removed locally, and the destination is visible before server acceptance
    await expect(chooser).toHaveCount(0);
    await expect(crossOffButton(page, name)).toHaveCount(0);
    await expect(await rowToggle(page, name)).toHaveCount(0);
    expect(await serverListItems(page, destination)).toEqual([]);
    expect(await serverItems(page)).toEqual([{ name, crossedOff: false }]);
    await backToLists(page);
    await openList(page, destination);
    await expect(crossOffButton(page, name)).toBeVisible();
    await backToLists(page);
    await openList(page, source);

    // When
    release();

    // Then
    await expect(crossOffButton(page, name)).toHaveCount(0);
    await expect
      .poll(() => serverListItems(page, destination))
      .toEqual([{ name, crossedOff: false, favorite: false }]);
    expect(await serverItems(page)).toEqual([]);
    await backToLists(page);
    await openList(page, destination);
    await expect(crossOffButton(page, name)).toBeVisible();
    await backToLists(page);
    await openList(page, source);
    await expect(crossOffButton(page, name)).toHaveCount(0);
  });
});

test.describe('Copy items between lists: matching destination item @TEST', () => {
  test('copying an item that a crossed-off favourite of the destination matches puts that item back and keeps its star', async ({
    page,
  }, testInfo) => {
    // Given
    const { source, destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Restore',
    );
    const [destination] = destinations as [string];
    const name = uniqueName('Coffee');
    await seedCrossedOffFavourite(page, destination, name, source);
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();
    await expect(waitingToSync(page)).toHaveCount(0);

    // When
    const chooser = await openChooser(page, name, 'copy');
    await destinationSelect(chooser).selectOption({ label: destination });

    // Then
    await expect(chooser.getByRole('status')).toHaveText(
      `${destination} has ${name} crossed off. It will be put back on the list.`,
    );

    // When
    await submitButton(chooser, 'copy').click();
    await expect(chooser).toHaveCount(0);

    // Then
    await expect
      .poll(() => serverListItems(page, destination))
      .toEqual([{ name, crossedOff: false, favorite: true }]);
    await expect(crossOffButton(page, name)).toBeVisible();
    await backToLists(page);
    await openList(page, destination);
    await expect(crossOffButton(page, name)).toBeVisible();
    await expect(rowToggle(page, name)).toHaveAccessibleDescription(
      /Favourite/,
    );
    await expect(itemRow(page, name)).toContainText(STAR);
    await expect(restoreButton(page, name)).toHaveCount(0);
  });
});

test.describe('Copy and move items between lists: offline @TEST', () => {
  for (const action of ['copy', 'move'] as const) {
    test(`a ${action} chosen offline survives a reload and is sent once the device is online`, async ({
      page,
    }, testInfo) => {
      // Given
      const { source, destinations } = await startWithLists(
        page,
        syncPair(testInfo).sam,
        `Offline ${action}`,
      );
      const [destination] = destinations as [string];
      const name = uniqueName('Rice');
      await seedItems(page, [{ name }]);
      await expect(crossOffButton(page, name)).toBeVisible();
      await waitForOfflineShell(page);
      // The helper reloads; going offline before the app has rendered the list would cut its session check short.
      await expect(crossOffButton(page, name)).toBeVisible();
      await page.context().setOffline(true);
      await expect(offlineDetails(page)).toBeVisible();
      const sent = recordTransfers(page);

      // When
      await transfer(page, name, action, destination);

      // Then the local operation is applied immediately and still waits to sync
      await expect(page.getByText('1 change waiting to sync')).toBeVisible();
      if (action === 'copy') {
        await expect(crossOffButton(page, name)).toBeVisible();
        await itemActionsButton(page, name).click();
        await expect(
          page.getByRole('menuitem', { name: 'Rename' }),
        ).toBeVisible();
        await expect(
          page.getByRole('menuitem', { name: `Copy to list: ${name}` }),
        ).toHaveCount(0);
        await itemActionsButton(page, name).click();
      } else {
        await expect(crossOffButton(page, name)).toHaveCount(0);
        await backToLists(page);
        await openList(page, destination);
        await expect(crossOffButton(page, name)).toBeVisible();
        await backToLists(page);
        await openList(page, source);
      }

      // When
      await page.reload();
      // The offline page must finish its session check before reconnecting; reconnecting mid-check races it.
      const retry = page.getByRole('button', { name: 'Try again' });
      await expect(
        page.getByRole('heading', { name: source }).or(retry),
      ).toBeVisible();
      await page.context().setOffline(false);
      // A cold start offline cannot resolve the session, so the app shows its retry screen; reconnecting does not clear it.
      if (await retry.isVisible()) await retry.click();

      // Then
      await expect(page.getByRole('heading', { name: source })).toBeVisible();
      await expect
        .poll(() => serverListItems(page, destination), {
          timeout: OFFLINE_DRAIN_TIMEOUT_MS,
        })
        .toEqual([{ name, crossedOff: false, favorite: false }]);
      await expect(waitingToSync(page)).toHaveCount(0);
      await expect(reviewPanel(page)).toHaveCount(0);
      expect(sent.statuses.filter((status) => status === 200)).toHaveLength(1);
      expect(new Set(sent.sent).size).toBe(1);
      if (action === 'copy') {
        await expect(crossOffButton(page, name)).toBeVisible();
        expect(await serverItems(page)).toEqual([{ name, crossedOff: false }]);
      } else {
        await expect(crossOffButton(page, name)).toHaveCount(0);
        expect(await serverItems(page)).toEqual([]);
      }
    });
  }
});

test.describe('Copy and move items between lists: access @TEST', () => {
  test('a list of another household is not offered as a destination and the server refuses it', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const joPage = await openPersonaPage(jo);
    const foreignList = uniqueName('Jones private');
    await createList(joPage, foreignList);
    await expect.poll(() => serverListId(joPage, foreignList)).toBeDefined();
    const foreignListId = (await serverListId(joPage, foreignList)) ?? '';
    const { destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Foreign',
    );
    const [ownDestination] = destinations as [string];
    const name = uniqueName('Cheese');
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();

    // When
    const chooser = await openChooser(page, name, 'copy');

    // Then
    await expect(
      chooser.getByRole('option', { name: ownDestination, exact: true }),
    ).toHaveCount(1);
    await expect(
      chooser.getByRole('option', { name: foreignList, exact: true }),
    ).toHaveCount(0);

    // When
    const [record] = await serverItemRecords(page);
    const { origin, pathname } = new URL(page.url());
    const response = await page.request.post(
      `/api/lists/${pathname.split('/').pop()}/items/${record?.id}/transfer`,
      {
        headers: { origin },
        data: {
          transferId: randomUUID(),
          action: 'copy',
          destinationListId: foreignListId,
          destinationItemId: randomUUID(),
          sourceItemRevision: record?.itemRevision,
          destinationMatch: null,
        },
      },
    );

    // Then
    expect(response.status()).toBe(403);
    expect(await serverListItems(joPage, foreignList)).toEqual([]);
    expect(await serverItems(page)).toEqual([{ name, crossedOff: false }]);
  });

  test('a request without a signed-in member is refused', async ({
    page,
    request,
  }, testInfo) => {
    // Given
    const { destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Anonymous',
    );
    const [destination] = destinations as [string];
    const name = uniqueName('Salt');
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();
    const [record] = await serverItemRecords(page);
    const destinationId = (await serverListId(page, destination)) ?? '';
    const { origin, pathname } = new URL(page.url());

    // When
    const response = await request.post(
      `/api/lists/${pathname.split('/').pop()}/items/${record?.id}/transfer`,
      {
        headers: { origin },
        data: {
          transferId: randomUUID(),
          action: 'move',
          destinationListId: destinationId,
          destinationItemId: randomUUID(),
          sourceItemRevision: record?.itemRevision,
          destinationMatch: null,
        },
      },
    );

    // Then
    expect(response.status()).toBe(401);
    expect(await serverListItems(page, destination)).toEqual([]);
    expect(await serverItems(page)).toEqual([{ name, crossedOff: false }]);
  });
});

test.describe('Copy and move items between lists: keyboard and touch @TEST', () => {
  test('a keyboard user opens the chooser, cancels with Escape and then completes a copy', async ({
    page,
  }, testInfo) => {
    // Given
    const { destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Keyboard',
    );
    const [destination] = destinations as [string];
    const name = uniqueName('Pasta');
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();
    const actions = itemActionsButton(page, name);
    const chooser = chooserOf(page, name, 'copy');

    // When
    await tabTo(page, actions);
    await page.keyboard.press('Enter');
    await expect(actions).toHaveAttribute('aria-expanded', 'true');
    await tabTo(page, transferButton(page, name, 'copy'));
    await page.keyboard.press('Enter');

    // Then
    await expect(chooser).toBeVisible();
    await expect(destinationSelect(chooser)).toBeFocused();
    await expect(submitButton(chooser, 'copy')).toBeDisabled();

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(chooser).toHaveCount(0);
    await expect(actions).toBeFocused();
    expect(await serverListItems(page, destination)).toEqual([]);

    // When
    await page.keyboard.press('Enter');
    await tabTo(page, transferButton(page, name, 'copy'));
    await page.keyboard.press('Enter');
    await expect(destinationSelect(chooser)).toBeFocused();
    await destinationSelect(chooser).selectOption({ label: destination });
    await page.keyboard.press('Tab');
    await expectVisibleFocus(submitButton(chooser, 'copy'));
    await page.keyboard.press('Enter');

    // Then
    await expect(chooser).toHaveCount(0);
    await expect(actions).toBeFocused();
    await expect
      .poll(() => serverListItems(page, destination))
      .toEqual([{ name, crossedOff: false, favorite: false }]);
  });

  test('a touch user moves an item with taps', async ({ page }, testInfo) => {
    // Given
    const { destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Touch',
    );
    const [destination] = destinations as [string];
    const name = uniqueName('Eggs');
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();

    // When
    await itemActionsButton(page, name).tap();
    await transferButton(page, name, 'move').tap();
    const chooser = chooserOf(page, name, 'move');
    await destinationSelect(chooser).selectOption({ label: destination });
    await submitButton(chooser, 'move').tap();

    // Then
    await expect(chooser).toHaveCount(0);
    await expect
      .poll(() => serverListItems(page, destination))
      .toEqual([{ name, crossedOff: false, favorite: false }]);
    await expect(crossOffButton(page, name)).toHaveCount(0);
  });

  test('the chooser has accessible names, describes the outcome and has no axe violations', async ({
    page,
  }, testInfo) => {
    // Given
    const { destinations } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      'Accessible',
    );
    const [destination] = destinations as [string];
    const name = uniqueName('Honey');
    await seedItems(page, [{ name }]);
    await expect(crossOffButton(page, name)).toBeVisible();

    // When
    const chooser = await openChooser(page, name, 'move');
    await destinationSelect(chooser).selectOption({ label: destination });

    // Then
    await expect(destinationSelect(chooser)).toHaveAccessibleDescription(
      `${name} will be added to ${destination}. It will be removed from this list.`,
    );
    await expect(
      chooser.getByRole('button', { name: 'Cancel', exact: true }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
