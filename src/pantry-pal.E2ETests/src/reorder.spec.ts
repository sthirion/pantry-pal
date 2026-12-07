import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import {
  addItem,
  createList,
  crossOff,
  crossOffButton,
  expect,
  itemActionsButton,
  joinList,
  restoreButton,
  serverItems,
  signIn,
  startWithList,
  syncPair,
  test,
  uniqueName,
  waitForOfflineShell,
  waitingToSync,
} from './journeys.js';
import type { Credentials } from './journeys.js';

// WebKit's first sends after reconnecting can fail; the outbox then backs off 1 s, 2 s, 4 s before resending.
const RECONNECT_DRAIN_TIMEOUT_MS = 15_000;
// The touch gesture of src/pantry-pal.Frontend/src/hooks/useRowDrag.ts.
const HOLD_MS = 500;
const HOLD_TOLERANCE_PX = 10;

type Step = 'Move up' | 'Move down';
type Point = { x: number; y: number };

interface SyncList {
  id: string;
  name: string;
  favorite: boolean;
  position: string | null;
  listRevision: number;
  deletedAt: string | null;
}

interface SyncItem {
  id: string;
  listId: string;
  name: string;
  favorite: boolean;
  position: string | null;
  crossedOffAt: string | null;
  deletedAt: string | null;
}

interface Ordered {
  id: string;
  favorite: boolean;
  position: string | null;
}

/** The order the app shows: favourites first, then by key (an entry without one last), then by id. */
function inDisplayOrder<Entry extends Ordered>(entries: Entry[]): Entry[] {
  const byKey = (a: string | null, b: string | null) =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;
  return [...entries].sort(
    (a, b) =>
      Number(b.favorite) - Number(a.favorite) ||
      byKey(a.position, b.position) ||
      (a.id < b.id ? -1 : 1),
  );
}

const announcement = (page: Page, text: string): Locator =>
  page.getByRole('status').filter({ hasText: text });

const waitingChanges = (page: Page): Locator => waitingToSync(page);

async function goOffline(page: Page): Promise<void> {
  await page.context().setOffline(true);
  await expect(
    page.getByRole('button', { name: 'Offline', exact: true }),
  ).toBeVisible();
}

/** Reloads while offline, then reconnects once the page has finished its session check. */
async function reloadOfflineThenReconnect(
  page: Page,
  heading: string,
): Promise<void> {
  await page.reload();
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(
    page.getByRole('heading', { name: heading, exact: true }).or(retry),
  ).toBeVisible();
  await page.context().setOffline(false);
  // A cold start offline cannot resolve the session, so the app shows its retry screen; reconnecting does not clear it.
  if (await retry.isVisible()) await retry.click();
  await expect(
    page.getByRole('heading', { name: heading, exact: true }),
  ).toBeVisible();
  await expect(waitingChanges(page)).toHaveCount(0, {
    timeout: RECONNECT_DRAIN_TIMEOUT_MS,
  });
}

async function syncBody(page: Page) {
  const response = await page.request.get('/api/sync?since=0');
  expect(response.status()).toBe(200);
  return (await response.json()) as { lists: SyncList[]; items: SyncItem[] };
}

/** Moves focus to the control and activates it with the keyboard. */
async function pressWithKeyboard(
  page: Page,
  control: Locator,
  key: 'Enter' | 'Space' = 'Enter',
): Promise<void> {
  await control.focus();
  await expect(control).toBeFocused();
  await page.keyboard.press(key);
}

/**
 * Plays the events of a drag from `source` and a drop on `target` with one data transfer. Playwright's emulated
 * iPhone pointer starts no native drag in WebKit, so the events are dispatched in every browser.
 */
async function dragRow(source: Locator, target: Locator): Promise<void> {
  await expect(source).toHaveAttribute('draggable', 'true');
  const dataTransfer = await source
    .page()
    .evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent('dragstart', { dataTransfer });
  await target.dispatchEvent('dragover', { dataTransfer });
  await target.dispatchEvent('drop', { dataTransfer });
  await source.dispatchEvent('dragend', { dataTransfer });
}

// ---- Touch ----

async function centreOf(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('The element has no box on the page.');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Scrolls each element into view in turn; neighbouring rows stay visible together. */
async function reveal(...locators: Locator[]): Promise<void> {
  for (const locator of locators) await locator.scrollIntoViewIfNeeded();
}

/** Dispatches a single-finger touch event on the drag handle, as the browser would for a finger at `at`. */
async function touch(
  handle: Locator,
  phase: 'touchstart' | 'touchmove' | 'touchend',
  at: Point,
): Promise<void> {
  await handle.evaluate(
    (element, { phase, x, y }) => {
      const finger = new Touch({
        identifier: 1,
        target: element,
        clientX: x,
        clientY: y,
      });
      element.dispatchEvent(
        new TouchEvent(phase, {
          bubbles: true,
          cancelable: true,
          touches: phase === 'touchend' ? [] : [finger],
          targetTouches: phase === 'touchend' ? [] : [finger],
          changedTouches: [finger],
        }),
      );
    },
    { phase, ...at },
  );
}

/** Takes over the page's timers so a hold can be measured to the millisecond without waiting. */
async function controlClock(page: Page): Promise<void> {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
}

// ---- Lists ----

/** Signs in and creates lists named `<token> <word>`; resolves once the server holds all of them. */
async function startWithLists(
  page: Page,
  persona: Credentials,
  words: readonly string[],
) {
  const token = uniqueName('Reorder');
  const name = (word: string) => `${token} ${word}`;
  await signIn(page, persona);
  for (const word of words) await createList(page, name(word));
  await expect
    .poll(
      async () =>
        (await syncBody(page)).lists.filter(
          (list) =>
            list.deletedAt === null && list.name.startsWith(`${token} `),
        ).length,
    )
    .toBe(words.length);
  return { token, name };
}

/** The lists screen's order of the lists made by `startWithLists`, as their words. */
async function listOrder(page: Page, token: string): Promise<string[]> {
  const texts = await page
    .getByRole('list', { name: 'Lists' })
    .getByRole('link')
    .allTextContents();
  return texts
    .filter((text) => text.startsWith(`${token} `))
    .map((text) => text.slice(token.length + 1).split(' ')[0]!);
}

/** The server's order of the lists made by `startWithLists`, as their words. */
async function serverListOrder(page: Page, token: string): Promise<string[]> {
  const { lists } = await syncBody(page);
  return inDisplayOrder(
    lists.filter(
      (list) => list.deletedAt === null && list.name.startsWith(`${token} `),
    ),
  ).map((list) => list.name.slice(token.length + 1));
}

const listRow = (page: Page, name: string): Locator =>
  page
    .getByRole('list', { name: 'Lists' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name, exact: false }) });

const reorderButton = (page: Page, name: string): Locator =>
  page.getByRole('button', { name: `Reorder ${name}`, exact: true });

const listMoved = (name: string): string => `${name} moved to position`;

async function moveList(page: Page, name: string, step: Step): Promise<void> {
  await reorderButton(page, name).click();
  await listRow(page, name).getByRole('menuitem', { name: step }).click();
}

async function expectListMoves(
  page: Page,
  name: string,
  expected: { up?: boolean; down?: boolean },
): Promise<void> {
  const trigger = reorderButton(page, name);
  await trigger.click();
  const row = listRow(page, name);
  for (const [step, enabled] of [
    ['Move up', expected.up],
    ['Move down', expected.down],
  ] as const) {
    if (enabled === undefined) continue;
    const button = row.getByRole('menuitem', { name: step });
    await (enabled
      ? expect(button).toBeEnabled()
      : expect(button).toBeDisabled());
  }
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
}

/** Favourites a list through the real API, as the page's signed-in user, then reloads the lists screen. */
async function favouriteListThroughApi(
  page: Page,
  name: string,
): Promise<void> {
  const list = (await syncBody(page)).lists.find(
    (candidate) => candidate.name === name && candidate.deletedAt === null,
  );
  if (!list) throw new Error(`List "${name}" is not on the server.`);
  const response = await page.request.put(`/api/lists/${list.id}`, {
    headers: { origin: new URL(page.url()).origin },
    data: {
      mutationId: randomUUID(),
      baseListRevision: list.listRevision,
      changes: { favorite: true },
    },
  });
  expect(response.status()).toBe(200);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
}

// ---- Items ----

const activeList = (page: Page): Locator =>
  page.getByRole('list', { name: 'Items to buy' });

const itemRow = (page: Page, name: string): Locator =>
  activeList(page)
    .getByRole('listitem')
    .filter({ has: itemActionsButton(page, name) });

/** Names of the active items in the order the list shows them. */
async function activeNames(page: Page): Promise<string[]> {
  const labels = await activeList(page)
    .getByRole('button', { name: /^Cross off / })
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('aria-label') ?? ''),
    );
  return labels.map((label) => label.replace(/^Cross off /, ''));
}

/** Names of the live active items the server holds for the open list, in the order the app shows them. */
async function serverActiveOrder(page: Page): Promise<string[]> {
  const listId = new URL(page.url()).pathname.split('/').pop() ?? '';
  const { items } = await syncBody(page);
  return inDisplayOrder(
    items.filter(
      (item) =>
        item.listId === listId &&
        item.deletedAt === null &&
        item.crossedOffAt === null,
    ),
  ).map((item) => item.name);
}

const itemMoved = (name: string, place: number, count: number): string =>
  `${name} moved to position ${place} of ${count}`;

async function moveItem(page: Page, name: string, step: Step): Promise<void> {
  await itemActionsButton(page, name).click();
  await itemRow(page, name).getByRole('menuitem', { name: step }).click();
}

async function expectItemMoves(
  page: Page,
  name: string,
  expected: { up: boolean; down: boolean },
): Promise<void> {
  const trigger = itemActionsButton(page, name);
  // A row that is still settling after a reorder can close the menu again, so reopen until it stays open.
  await expect(async () => {
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
      await trigger.click();
    }
    await expect(trigger).toHaveAttribute('aria-expanded', 'true', {
      timeout: 1000,
    });
  }).toPass();
  const row = itemRow(page, name);
  const up = row.getByRole('menuitem', { name: 'Move up' });
  const down = row.getByRole('menuitem', { name: 'Move down' });
  await (expected.up ? expect(up).toBeEnabled() : expect(up).toBeDisabled());
  await (expected.down
    ? expect(down).toBeEnabled()
    : expect(down).toBeDisabled());
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
}

async function favouriteItem(page: Page, name: string): Promise<void> {
  await itemActionsButton(page, name).click();
  await page
    .getByRole('menuitem', { name: 'Mark as favourite', exact: true })
    .click();
  await expect(crossOffButton(page, name)).toHaveAccessibleDescription(
    /Favourite/,
  );
}

/** Starts a fresh list holding `names` (added one by one, so in this order) and waits until the server has them. */
async function startWithItems(
  page: Page,
  persona: Credentials,
  prefix: string,
  names: readonly string[],
): Promise<string> {
  const listName = await startWithList(page, persona, prefix);
  for (const name of names) await addItem(page, name);
  await expect(waitingChanges(page)).toHaveCount(0);
  await expect.poll(() => serverActiveOrder(page)).toEqual([...names]);
  return listName;
}

/** Every item is on the server and on the screen exactly once. */
async function expectNoLossOrDuplication(
  page: Page,
  names: readonly string[],
): Promise<void> {
  const sorted = [...names].sort();
  await expect
    .poll(async () => (await serverItems(page)).map(({ name }) => name))
    .toEqual(sorted);
  expect([...(await activeNames(page))].sort()).toEqual(sorted);
}

test.describe('Reorder lists @TEST', () => {
  test('sam moves lists up and down from the menu and the order reaches the server and survives a reload', async ({
    page,
  }, testInfo) => {
    // Given
    const { token, name } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
      'Bread',
      'Cheese',
    ]);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Bread', 'Cheese']);

    // When
    await moveList(page, name('Cheese'), 'Move up');

    // Then
    await expect(announcement(page, listMoved(name('Cheese')))).toBeVisible();
    await expect(reorderButton(page, name('Cheese'))).toBeFocused();
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Cheese', 'Bread']);

    // When
    await moveList(page, name('Apples'), 'Move down');
    // The moved row takes focus back once re-sorted; typing before that would lose the text.
    await expect(announcement(page, listMoved(name('Apples')))).toBeVisible();
    await expect(reorderButton(page, name('Apples'))).toBeFocused();
    await createList(page, name('Dates'));

    // Then
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Cheese', 'Apples', 'Bread', 'Dates']);
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => serverListOrder(page, token))
      .toEqual(['Cheese', 'Apples', 'Bread', 'Dates']);

    // When
    await page.reload();

    // Then
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Cheese', 'Apples', 'Bread', 'Dates']);
  });

  test('the last list cannot move down', async ({ page }, testInfo) => {
    // Given
    const { token, name } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
      'Bread',
    ]);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Bread']);

    // When / Then
    await expectListMoves(page, name('Bread'), { down: false });
    await expectListMoves(page, name('Apples'), { down: true });
  });

  test('a list moves by HTML drag and drop and favourite lists stay in their own group', async ({
    page,
  }, testInfo) => {
    // Given
    const { token, name } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
      'Bread',
      'Fruit',
    ]);
    await favouriteListThroughApi(page, name('Fruit'));
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Fruit', 'Apples', 'Bread']);

    // Then
    await expectListMoves(page, name('Fruit'), { down: false });

    // When
    await dragRow(listRow(page, name('Apples')), listRow(page, name('Fruit')));
    await dragRow(listRow(page, name('Fruit')), listRow(page, name('Apples')));
    await dragRow(listRow(page, name('Bread')), listRow(page, name('Apples')));

    // Then
    await expect(announcement(page, listMoved(name('Bread')))).toBeVisible();
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Fruit', 'Bread', 'Apples']);
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => serverListOrder(page, token))
      .toEqual(['Fruit', 'Bread', 'Apples']);
  });

  test('sam reorders lists offline, reloads while offline, and the order syncs once on reconnecting', async ({
    page,
  }, testInfo) => {
    // Given
    const { token, name } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
      'Bread',
      'Cheese',
    ]);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Bread', 'Cheese']);
    await waitForOfflineShell(page);
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Bread', 'Cheese']);
    await goOffline(page);

    // When
    await moveList(page, name('Cheese'), 'Move up');

    // Then
    await expect(waitingChanges(page)).toBeVisible();
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Cheese', 'Bread']);

    // When
    await reloadOfflineThenReconnect(page, 'Lists');

    // Then
    await expect
      .poll(() => serverListOrder(page, token))
      .toEqual(['Apples', 'Cheese', 'Bread']);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Cheese', 'Bread']);
  });
});

test.describe('Reorder lists: touch @TEST', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'Synthetic touch events are only dispatched in Chromium.',
  );

  test('a hold starts a drag at 500 ms, allows 10 px of movement, cancels beyond it, and a drop reorders', async ({
    page,
  }, testInfo) => {
    // Given
    const { token, name } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
      'Bread',
      'Cheese',
    ]);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Bread', 'Cheese']);
    const source = listRow(page, name('Cheese'));
    const handle = source.getByRole('link');
    const target = listRow(page, name('Apples'));
    await reveal(target, source);
    const start = await centreOf(handle);
    await controlClock(page);

    // When a finger rests 499 ms
    await touch(handle, 'touchstart', start);
    await page.clock.runFor(HOLD_MS - 1);

    // Then no drag is active until the 500th millisecond
    await expect(source).not.toHaveClass(/list-row--dragging/);
    await page.clock.runFor(1);
    await expect(source).toHaveClass(/list-row--dragging/);

    // When the finger lifts without reaching another row
    await touch(handle, 'touchend', start);

    // Then nothing moved and nothing is queued
    await expect(source).not.toHaveClass(/list-row--dragging/);
    await expect(waitingChanges(page)).toHaveCount(0);

    // When the finger moves exactly 10 px before the hold completes
    await touch(handle, 'touchstart', start);
    await touch(handle, 'touchmove', {
      x: start.x + HOLD_TOLERANCE_PX,
      y: start.y,
    });
    await page.clock.runFor(HOLD_MS);

    // Then the drag still starts
    await expect(source).toHaveClass(/list-row--dragging/);
    await touch(handle, 'touchend', start);
    await expect(source).not.toHaveClass(/list-row--dragging/);

    // When the finger moves 11 px before the hold completes
    await touch(handle, 'touchstart', start);
    await touch(handle, 'touchmove', {
      x: start.x + HOLD_TOLERANCE_PX + 1,
      y: start.y,
    });
    await page.clock.runFor(HOLD_MS);

    // Then the drag is cancelled and nothing is queued
    await expect(source).not.toHaveClass(/list-row--dragging/);
    await touch(handle, 'touchend', start);
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Bread', 'Cheese']);

    // When the hold completes and the finger drops on another row
    const over = await centreOf(target);
    await touch(handle, 'touchstart', start);
    await page.clock.runFor(HOLD_MS);
    await expect(source).toHaveClass(/list-row--dragging/);
    await touch(handle, 'touchmove', over);
    await expect(target).toHaveAttribute('data-drop-target', 'true');
    await touch(handle, 'touchend', over);
    await page.clock.resume();

    // Then the list moved, the drop did not open it, and the server agrees
    await expect(announcement(page, listMoved(name('Cheese')))).toBeVisible();
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Cheese', 'Apples', 'Bread']);
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => serverListOrder(page, token))
      .toEqual(['Cheese', 'Apples', 'Bread']);
  });
});

test.describe('Reorder items @TEST', () => {
  test('sam moves items from the menu with the keyboard, hears the new place, and new items join the end', async ({
    page,
  }, testInfo) => {
    // Given
    const names = ['Apples', 'Bread', 'Cheese'];
    await startWithItems(page, syncPair(testInfo).sam, 'Reorder items', names);
    await expectItemMoves(page, 'Apples', { up: false, down: true });
    await expectItemMoves(page, 'Bread', { up: true, down: true });
    await expectItemMoves(page, 'Cheese', { up: true, down: false });

    // When
    await itemActionsButton(page, 'Bread').focus();
    await page.keyboard.press('Enter');
    await pressWithKeyboard(
      page,
      itemRow(page, 'Bread').getByRole('menuitem', { name: 'Move down' }),
      'Space',
    );

    // Then
    await expect(announcement(page, itemMoved('Bread', 3, 3))).toBeVisible();
    await expect(itemActionsButton(page, 'Bread')).toBeFocused();
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Apples', 'Cheese', 'Bread']);
    await expectItemMoves(page, 'Bread', { up: true, down: false });

    // When
    await moveItem(page, 'Cheese', 'Move up');
    // The moved row takes focus back once re-sorted; typing before that would lose the text.
    await expect(announcement(page, itemMoved('Cheese', 1, 3))).toBeVisible();
    await expect(itemActionsButton(page, 'Cheese')).toBeFocused();
    await addItem(page, 'Dates');

    // Then
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Cheese', 'Apples', 'Bread', 'Dates']);
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => serverActiveOrder(page))
      .toEqual(['Cheese', 'Apples', 'Bread', 'Dates']);
    await expectNoLossOrDuplication(page, [...names, 'Dates']);

    // When
    await page.reload();

    // Then
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Cheese', 'Apples', 'Bread', 'Dates']);
  });

  test('an item moves by HTML drag and drop with no loss or duplication', async ({
    page,
  }, testInfo) => {
    // Given
    const names = ['Apples', 'Bread', 'Cheese', 'Dates'];
    await startWithItems(page, syncPair(testInfo).sam, 'Reorder drag', names);

    // When
    await dragRow(itemRow(page, 'Dates'), itemRow(page, 'Apples'));

    // Then
    await expect(announcement(page, itemMoved('Dates', 1, 4))).toBeVisible();
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Dates', 'Apples', 'Bread', 'Cheese']);

    // When
    await dragRow(itemRow(page, 'Apples'), itemRow(page, 'Cheese'));

    // Then
    await expect(announcement(page, itemMoved('Apples', 4, 4))).toBeVisible();
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Dates', 'Bread', 'Cheese', 'Apples']);
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => serverActiveOrder(page))
      .toEqual(['Dates', 'Bread', 'Cheese', 'Apples']);
    await expectNoLossOrDuplication(page, names);
  });

  test('favourite items stay above the others: steps and drops stop at the boundary', async ({
    page,
  }, testInfo) => {
    // Given
    await startWithItems(page, syncPair(testInfo).sam, 'Reorder favourite', [
      'Apples',
      'Bread',
      'Cheese',
    ]);

    // When
    await favouriteItem(page, 'Cheese');

    // Then
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Cheese', 'Apples', 'Bread']);
    await expectItemMoves(page, 'Cheese', { up: false, down: false });
    await expectItemMoves(page, 'Apples', { up: false, down: true });
    await expectItemMoves(page, 'Bread', { up: true, down: false });

    // When
    await dragRow(itemRow(page, 'Apples'), itemRow(page, 'Cheese'));
    await dragRow(itemRow(page, 'Cheese'), itemRow(page, 'Apples'));
    await dragRow(itemRow(page, 'Bread'), itemRow(page, 'Apples'));

    // Then
    await expect(announcement(page, itemMoved('Bread', 2, 3))).toBeVisible();
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Cheese', 'Bread', 'Apples']);
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => serverActiveOrder(page))
      .toEqual(['Cheese', 'Bread', 'Apples']);
  });

  test('a restored item returns to the top of its favourite group', async ({
    page,
  }, testInfo) => {
    // Given
    const names = ['Apples', 'Bread', 'Cheese', 'Dates'];
    await startWithItems(
      page,
      syncPair(testInfo).sam,
      'Reorder restore',
      names,
    );
    await favouriteItem(page, 'Bread');
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Bread', 'Apples', 'Cheese', 'Dates']);
    await crossOff(page, 'Dates');

    // When
    await restoreButton(page, 'Dates').click();

    // Then
    await expect(crossOffButton(page, 'Dates')).toBeVisible();
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Bread', 'Dates', 'Apples', 'Cheese']);
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => serverActiveOrder(page))
      .toEqual(['Bread', 'Dates', 'Apples', 'Cheese']);
    await expectNoLossOrDuplication(page, names);
  });

  test('sam reorders items offline, reloads while offline, and the order syncs once on reconnecting', async ({
    page,
  }, testInfo) => {
    // Given
    const names = ['Apples', 'Bread', 'Cheese'];
    const listName = await startWithItems(
      page,
      syncPair(testInfo).sam,
      'Reorder offline',
      names,
    );
    await waitForOfflineShell(page);
    // The helper reloads; going offline before the app has rendered the list would cut its session check short.
    await expect.poll(() => activeNames(page)).toEqual(names);
    await goOffline(page);

    // When
    await moveItem(page, 'Cheese', 'Move up');

    // Then
    await expect(waitingChanges(page)).toBeVisible();
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Apples', 'Cheese', 'Bread']);

    // When
    await reloadOfflineThenReconnect(page, listName);

    // Then
    await expect
      .poll(() => serverActiveOrder(page))
      .toEqual(['Apples', 'Cheese', 'Bread']);
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Apples', 'Cheese', 'Bread']);
    await expectNoLossOrDuplication(page, names);
  });

  test('moves of different items made on two devices converge without losing or duplicating an item', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { sam, alex } = syncPair(testInfo);
    const names = ['Apples', 'Bread', 'Cheese', 'Dates'];
    const listName = await startWithItems(page, sam, 'Reorder converge', names);
    const alexPage = await joinList(
      () => openPersonaPage(alex),
      listName,
      names,
    );
    await expect.poll(() => activeNames(alexPage)).toEqual(names);
    await goOffline(page);

    // When both move an item into the same gap between bread and cheese
    await moveItem(page, 'Dates', 'Move up');
    await expect(waitingChanges(page)).toBeVisible();
    await moveItem(alexPage, 'Apples', 'Move down');
    await expect
      .poll(() => serverActiveOrder(alexPage))
      .toEqual(['Bread', 'Apples', 'Cheese', 'Dates']);
    await page.context().setOffline(false);
    await expect(waitingChanges(page)).toHaveCount(0, {
      timeout: RECONNECT_DRAIN_TIMEOUT_MS,
    });

    // Then the server holds both moves, and both devices show the server's order
    const merged = await serverActiveOrder(page);
    expect(merged[0]).toBe('Bread');
    expect(merged[3]).toBe('Cheese');
    expect(merged.slice(1, 3).sort()).toEqual(['Apples', 'Dates']);
    await expect
      .poll(() => activeNames(page), { timeout: RECONNECT_DRAIN_TIMEOUT_MS })
      .toEqual(merged);
    await expect
      .poll(() => activeNames(alexPage), {
        timeout: RECONNECT_DRAIN_TIMEOUT_MS,
      })
      .toEqual(merged);
    await expectNoLossOrDuplication(page, names);
    await expectNoLossOrDuplication(alexPage, names);
  });
});

test.describe('Reorder items: touch @TEST', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'Synthetic touch events are only dispatched in Chromium.',
  );

  test('a held item drops on another to reorder, without crossing it off', async ({
    page,
  }, testInfo) => {
    // Given
    const names = ['Apples', 'Bread', 'Cheese'];
    await startWithItems(page, syncPair(testInfo).sam, 'Reorder touch', names);
    const handle = crossOffButton(page, 'Cheese');
    const source = itemRow(page, 'Cheese');
    const target = itemRow(page, 'Apples');
    await reveal(target, source);
    const start = await centreOf(handle);
    const over = await centreOf(target);
    await controlClock(page);

    // When the hold is one millisecond short, nothing is dragged
    await touch(handle, 'touchstart', start);
    await page.clock.runFor(HOLD_MS - 1);

    // Then
    await expect(source).not.toHaveClass(/list-row--dragging/);

    // When the hold completes and the finger drops on another item
    await page.clock.runFor(1);
    await expect(source).toHaveClass(/list-row--dragging/);
    await touch(handle, 'touchmove', over);
    await expect(target).toHaveAttribute('data-drop-target', 'true');
    await touch(handle, 'touchend', over);
    await page.clock.resume();

    // Then
    await expect(announcement(page, itemMoved('Cheese', 1, 3))).toBeVisible();
    await expect
      .poll(() => activeNames(page))
      .toEqual(['Cheese', 'Apples', 'Bread']);
    await expect(crossOffButton(page, 'Cheese')).toBeVisible();
    await expect(waitingChanges(page)).toHaveCount(0);
    await expect
      .poll(() => serverActiveOrder(page))
      .toEqual(['Cheese', 'Apples', 'Bread']);
    await expectNoLossOrDuplication(page, names);
  });
});
