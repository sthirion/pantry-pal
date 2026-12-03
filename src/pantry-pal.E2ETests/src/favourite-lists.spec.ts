import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page, TestInfo } from '@playwright/test';
import type { Credentials } from './journeys.js';
import {
  chooseListAction,
  createList,
  expect,
  expectVisibleFocus,
  jo,
  openList,
  openSignedInPage,
  signIn,
  startWithList,
  syncPair,
  tabTo,
  test,
  uniqueName,
  waitForOfflineShell,
  waitingToSync,
} from './journeys.js';

const COLOURS = ['red', 'orange', 'green', 'teal', 'blue', 'purple'] as const;
type Colour = (typeof COLOURS)[number];
type Scheme = 'light' | 'dark';

const COLOUR_LABEL: Record<Colour, string> = {
  red: 'Red',
  orange: 'Orange',
  green: 'Green',
  teal: 'Teal',
  blue: 'Blue',
  purple: 'Purple',
};

// The tint, row and background tokens of src/pantry-pal.Frontend/src/styles/theme.css as computed colours.
const TINT: Record<Scheme, Record<Colour, string>> = {
  light: {
    red: 'rgb(246, 207, 207)',
    orange: 'rgb(244, 217, 172)',
    green: 'rgb(198, 228, 204)',
    teal: 'rgb(189, 227, 222)',
    blue: 'rgb(203, 220, 246)',
    purple: 'rgb(223, 210, 241)',
  },
  dark: {
    red: 'rgb(74, 41, 41)',
    orange: 'rgb(74, 57, 39)',
    green: 'rgb(41, 64, 47)',
    teal: 'rgb(41, 64, 62)',
    blue: 'rgb(41, 56, 74)',
    purple: 'rgb(60, 47, 74)',
  },
};
const PLAIN_ROW: Record<Scheme, string> = {
  light: 'rgb(232, 232, 232)',
  dark: 'rgb(38, 38, 38)',
};
const PLAIN_TITLE: Record<Scheme, string> = {
  light: 'rgb(255, 255, 255)',
  dark: 'rgb(18, 18, 18)',
};

const COMPACT_VIEWPORT = { width: 360, height: 740 };
// WebKit's first sends after reconnecting can fail; the outbox then backs off 1 s, 2 s, 4 s before resending.
const RECONNECT_DRAIN_TIMEOUT_MS = 15_000;
const MIN_TEXT_CONTRAST = 4.5;
const MIN_TOUCH_TARGET = 44;

interface ServerList {
  id: string;
  name: string;
  favorite: boolean;
  color: Colour | null;
  listRevision: number;
  deletedAt: string | null;
}

interface ListMutationReply {
  replayed: boolean;
  appliedFields: string[];
  listRevision: number;
}

type ListFields = { favorite?: boolean; color?: Colour | null };

const listIdOf = (page: Page): string =>
  new URL(page.url()).pathname.split('/').pop() ?? '';

const reviewPanel = (page: Page): Locator =>
  page.getByRole('region', { name: 'Changes to review' });

async function serverLists(page: Page): Promise<ServerList[]> {
  const response = await page.request.get('/api/sync?since=0');
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { lists: ServerList[] };
  return body.lists.filter((list) => list.deletedAt === null);
}

async function serverList(
  page: Page,
  id: string,
): Promise<ServerList | undefined> {
  return (await serverLists(page)).find((list) => list.id === id);
}

async function putListMutation(page: Page, id: string, body: unknown) {
  return page.request.put(`/api/lists/${id}`, {
    headers: { origin: new URL(page.url()).origin },
    data: body,
  });
}

/** Changes fields through the real API, as the page's signed-in user, from the revision the server holds. */
async function seedFields(
  page: Page,
  id: string,
  changes: ListFields,
): Promise<void> {
  const current = await serverList(page, id);
  const response = await putListMutation(page, id, {
    mutationId: randomUUID(),
    baseListRevision: current?.listRevision,
    changes,
  });
  expect(response.status()).toBe(200);
}

/** Signs in and creates lists named `<token> <word>`; resolves once the server holds all of them. */
async function startWithLists(
  page: Page,
  persona: Credentials,
  words: readonly string[],
) {
  const token = uniqueName('Fav');
  const name = (word: string) => `${token} ${word}`;
  await signIn(page, persona);
  for (const word of words) await createList(page, name(word));
  await expect
    .poll(
      async () =>
        (await serverLists(page)).filter((list) =>
          list.name.startsWith(`${token} `),
        ).length,
    )
    .toBe(words.length);
  const idOf = async (word: string): Promise<string> => {
    const list = (await serverLists(page)).find(
      (candidate) => candidate.name === name(word),
    );
    if (!list) throw new Error(`List "${name(word)}" is not on the server.`);
    return list.id;
  };
  return { token, name, idOf };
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

const listRow = (page: Page, name: string): Locator =>
  page
    .getByRole('list', { name: 'Lists' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name }) });

const titleBar = (page: Page, name: string): Locator =>
  page.getByRole('heading', { name, exact: true }).locator('..');

async function backToLists(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Back to lists' }).click();
  await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
}

const announcement = (page: Page, text: string): Locator =>
  page.getByRole('status').filter({ hasText: text });

async function openActions(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: `Actions for ${name}` }).click();
  await expect(page.getByRole('menu')).toBeVisible();
}

async function setFavourite(
  page: Page,
  name: string,
  favourite: boolean,
): Promise<void> {
  await openActions(page, name);
  await page
    .getByRole('menuitem', {
      name: favourite ? 'Add to favourites' : 'Remove from favourites',
    })
    .click();
  await expect(
    announcement(
      page,
      favourite ? 'Added to favourites' : 'Removed from favourites',
    ),
  ).toBeVisible();
}

async function setColour(
  page: Page,
  name: string,
  colour: Colour | null,
): Promise<void> {
  await openActions(page, name);
  await page
    .getByRole('menuitemradio', {
      name: colour ? COLOUR_LABEL[colour] : 'No colour',
      exact: true,
    })
    .click();
  await expect(
    announcement(
      page,
      colour ? `Colour set to ${COLOUR_LABEL[colour]}` : 'Colour removed',
    ),
  ).toBeVisible();
}

async function renameList(
  page: Page,
  name: string,
  renamed: string,
): Promise<void> {
  await chooseListAction(page, name, 'Rename');
  await page.getByLabel(`New name for ${name}`).fill(renamed);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: renamed, exact: true }),
  ).toBeVisible();
}

interface ItemsPageState {
  name: string;
  favorite: boolean;
  colour: Colour | null;
}

async function expectItemsPageState(
  page: Page,
  { name, favorite, colour }: ItemsPageState,
  scheme: Scheme = 'light',
): Promise<void> {
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(page.getByText('Favourite list', { exact: true })).toHaveCount(
    favorite ? 1 : 0,
  );
  await expect(titleBar(page, name)).toHaveCSS(
    'background-color',
    colour ? TINT[scheme][colour] : PLAIN_TITLE[scheme],
  );
}

async function goOffline(page: Page): Promise<void> {
  await page.context().setOffline(true);
  await expect(
    page.getByRole('button', { name: 'Offline', exact: true }),
  ).toBeVisible();
}

async function reconnect(page: Page): Promise<void> {
  await page.context().setOffline(false);
  await expect(waitingToSync(page)).toHaveCount(0, {
    timeout: RECONNECT_DRAIN_TIMEOUT_MS,
  });
}

/** Sam owns a fresh list that Alex has open too; both are on its items screen. */
async function sharedList(
  page: Page,
  openPersonaPage: (persona: Credentials) => Promise<Page>,
  testInfo: TestInfo,
  prefix: string,
) {
  const { sam, alex } = syncPair(testInfo);
  const listName = await startWithList(page, sam, prefix);
  const id = listIdOf(page);
  const alexPage = await openPersonaPage(alex);
  await openList(alexPage, listName);
  const initial = await serverList(page, id);
  if (!initial) throw new Error('The shared list is not on the server.');
  return { listName, id, alexPage, initial };
}

async function tapWithKeyboard(
  page: Page,
  control: Locator,
  key: 'Enter' | 'Space' = 'Enter',
): Promise<void> {
  await tabTo(page, control);
  await page.keyboard.press(key);
}

/** Presses ArrowDown inside an open menu until the target has focus. */
async function arrowTo(page: Page, target: Locator): Promise<void> {
  const MAX_PRESSES = 15;
  for (let presses = 0; presses <= MAX_PRESSES; presses++) {
    const focused = await target.evaluate(
      (element) => element === document.activeElement,
    );
    if (focused) {
      await expectVisibleFocus(target);
      return;
    }
    await page.keyboard.press('ArrowDown');
  }
  throw new Error(`ArrowDown did not reach the item within ${MAX_PRESSES}`);
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const parts = color.match(
      /^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/,
    );
    if (!parts || (parts[4] !== undefined && Number(parts[4]) !== 1)) {
      throw new Error(`Unexpected color: ${color}`);
    }
    const [red, green, blue] = parts.slice(1, 4).map((value) => {
      const channel = Number(value) / 255;
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const [high, low] = [luminance(foreground), luminance(background)].sort(
    (a, b) => b - a,
  );
  return (high! + 0.05) / (low! + 0.05);
}

async function contrastOf(text: Locator, surface: Locator): Promise<number> {
  const foreground = await text.evaluate(
    (element) => getComputedStyle(element).color,
  );
  const background = await surface.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  return contrastRatio(foreground, background);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(COMPACT_VIEWPORT.width);
}

async function expectTouchTarget(control: Locator): Promise<void> {
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
  expect(box!.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
}

/** Rewrites the list row the device stores, as an older app version or a damaged store would leave it. */
async function rewriteStoredList(
  page: Page,
  id: string,
  rewrite: { set?: Record<string, unknown>; remove?: readonly string[] },
): Promise<void> {
  await page.evaluate(
    ({ listId, set, remove }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('pantry-pal');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction('lists', 'readwrite');
          const store = transaction.objectStore('lists');
          const read = store.get(listId);
          read.onsuccess = () => {
            const row = { ...(read.result as Record<string, unknown>), ...set };
            for (const key of remove) delete row[key];
            store.put(row);
          };
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
    { listId: id, set: rewrite.set ?? {}, remove: rewrite.remove ?? [] },
  );
}

test.describe('Favourite lists on the lists screen @TEST', () => {
  test('sam adds favourites and they move to the end of the favourite group', async ({
    page,
  }, testInfo) => {
    // Given
    const { token, name } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
      'Bread',
      'Citrus',
    ]);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Bread', 'Citrus']);

    // When
    await openList(page, name('Citrus'));
    await setFavourite(page, name('Citrus'), true);
    await backToLists(page);
    await openList(page, name('Bread'));
    await setFavourite(page, name('Bread'), true);
    await backToLists(page);

    // Then
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Citrus', 'Bread', 'Apples']);
    await expect(
      listRow(page, name('Bread')).getByText('Favourite', { exact: true }),
    ).toHaveCount(1);
    await expect(
      listRow(page, name('Citrus')).getByText('Favourite', { exact: true }),
    ).toHaveCount(1);
    await expect(
      listRow(page, name('Apples')).getByText('Favourite', { exact: true }),
    ).toHaveCount(0);
    await page.reload();
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Citrus', 'Bread', 'Apples']);
  });

  test('sam removes a favourite and the list returns to its place in name order', async ({
    page,
  }, testInfo) => {
    // Given
    const { token, name, idOf } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      ['Apples', 'Bread', 'Citrus'],
    );
    await openList(page, name('Citrus'));
    await setFavourite(page, name('Citrus'), true);
    await backToLists(page);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Citrus', 'Apples', 'Bread']);
    await openList(page, name('Citrus'));

    // When
    await setFavourite(page, name('Citrus'), false);
    await backToLists(page);

    // Then
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Apples', 'Bread', 'Citrus']);
    await expect(
      listRow(page, name('Citrus')).getByText('Favourite', { exact: true }),
    ).toHaveCount(0);
    const id = await idOf('Citrus');
    await expect
      .poll(async () => (await serverList(page, id))?.favorite)
      .toBe(false);
  });

  test('sam sees every list starred in the order they were favourited', async ({
    page,
  }, testInfo) => {
    // Given
    const { token, name } = await startWithLists(page, syncPair(testInfo).sam, [
      'Citrus',
      'Apples',
      'Bread',
    ]);

    // When
    for (const word of ['Citrus', 'Apples', 'Bread']) {
      await openList(page, name(word));
      await setFavourite(page, name(word), true);
      await backToLists(page);
    }

    // Then
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Citrus', 'Apples', 'Bread']);
    for (const word of ['Apples', 'Bread', 'Citrus']) {
      await expect(
        listRow(page, name(word)).getByText('Favourite', { exact: true }),
      ).toHaveCount(1);
    }
  });

  test('sam sees no star and creation order when no list is a favourite', async ({
    page,
  }, testInfo) => {
    // Given / When
    const { token, name } = await startWithLists(page, syncPair(testInfo).sam, [
      'Citrus',
      'Apples',
      'Bread',
    ]);

    // Then
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Citrus', 'Apples', 'Bread']);
    for (const word of ['Apples', 'Bread', 'Citrus']) {
      await expect(
        listRow(page, name(word)).getByText('Favourite', { exact: true }),
      ).toHaveCount(0);
    }
  });

  test('alex sees the list sam favourites move to the top without reloading', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { sam, alex } = syncPair(testInfo);
    const { token, name } = await startWithLists(page, sam, [
      'Apples',
      'Bread',
    ]);
    const alexPage = await openPersonaPage(alex);
    await expect
      .poll(() => listOrder(alexPage, token))
      .toEqual(['Apples', 'Bread']);

    // When
    await openList(page, name('Bread'));
    await setFavourite(page, name('Bread'), true);

    // Then
    await expect
      .poll(() => listOrder(alexPage, token))
      .toEqual(['Bread', 'Apples']);
    await expect(
      listRow(alexPage, name('Bread')).getByText('Favourite', { exact: true }),
    ).toHaveCount(1);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`List colours in ${scheme} mode @TEST`, () => {
    test.use({ colorScheme: scheme });

    test('every palette colour tints the row and the title, and no colour removes it', async ({
      page,
    }, testInfo) => {
      // Given
      const { token, name, idOf } = await startWithLists(
        page,
        syncPair(testInfo).sam,
        Object.values(COLOUR_LABEL),
      );

      // When
      for (const colour of COLOURS) {
        const listName = name(COLOUR_LABEL[colour]);
        await openList(page, listName);
        await expect(titleBar(page, listName)).toHaveCSS(
          'background-color',
          PLAIN_TITLE[scheme],
        );
        await setColour(page, listName, colour);
        await expect(titleBar(page, listName)).toHaveCSS(
          'background-color',
          TINT[scheme][colour],
        );
        await backToLists(page);
      }

      // Then
      for (const colour of COLOURS) {
        await expect(listRow(page, name(COLOUR_LABEL[colour]))).toHaveCSS(
          'background-color',
          TINT[scheme][colour],
        );
        const id = await idOf(COLOUR_LABEL[colour]);
        await expect
          .poll(async () => (await serverList(page, id))?.color)
          .toBe(colour);
      }
      expect(await listOrder(page, token)).toEqual(
        COLOURS.map((colour) => COLOUR_LABEL[colour]),
      );

      const cleared = name(COLOUR_LABEL.teal);
      await openList(page, cleared);
      await setColour(page, cleared, null);
      await expect(titleBar(page, cleared)).toHaveCSS(
        'background-color',
        PLAIN_TITLE[scheme],
      );
      await backToLists(page);
      await expect(listRow(page, cleared)).toHaveCSS(
        'background-color',
        PLAIN_ROW[scheme],
      );
      await expect(listRow(page, name(COLOUR_LABEL.red))).toHaveCSS(
        'background-color',
        TINT[scheme].red,
      );
    });

    test('text on every palette colour keeps at least 4.5:1 contrast', async ({
      page,
    }, testInfo) => {
      // Given
      const { name, idOf } = await startWithLists(
        page,
        syncPair(testInfo).sam,
        Object.values(COLOUR_LABEL),
      );
      for (const colour of COLOURS) {
        await seedFields(page, await idOf(COLOUR_LABEL[colour]), {
          color: colour,
          favorite: true,
        });
      }

      // When
      await page.reload();
      const ratios: Record<string, number> = {};
      for (const colour of COLOURS) {
        const row = listRow(page, name(COLOUR_LABEL[colour]));
        await expect(row).toHaveCSS('background-color', TINT[scheme][colour]);
        ratios[`row ${colour}`] = await contrastOf(row.getByRole('link'), row);
        ratios[`row star ${colour}`] = await contrastOf(
          row.getByText('★'),
          row,
        );
      }
      for (const colour of COLOURS) {
        const listName = name(COLOUR_LABEL[colour]);
        await page.goto(`/lists/${await idOf(COLOUR_LABEL[colour])}`);
        const bar = titleBar(page, listName);
        await expect(bar).toHaveCSS('background-color', TINT[scheme][colour]);
        ratios[`title ${colour}`] = await contrastOf(
          page.getByRole('heading', { name: listName, exact: true }),
          bar,
        );
        ratios[`title star ${colour}`] = await contrastOf(
          bar.getByText('★'),
          bar,
        );
      }

      // Then
      expect(
        Object.entries(ratios).filter(([, ratio]) => ratio < MIN_TEXT_CONTRAST),
      ).toEqual([]);
    });

    test('the lists screen and the open actions menu have no axe violations at 360px', async ({
      page,
    }, testInfo) => {
      // Given
      await page.setViewportSize(COMPACT_VIEWPORT);
      const { name, idOf } = await startWithLists(
        page,
        syncPair(testInfo).sam,
        ['Apples', 'Bread', 'Citrus'],
      );
      await seedFields(page, await idOf('Apples'), {
        color: 'red',
        favorite: true,
      });
      await seedFields(page, await idOf('Bread'), { color: 'purple' });
      await page.reload();
      await expect(listRow(page, name('Apples'))).toHaveCSS(
        'background-color',
        TINT[scheme].red,
      );
      await expect(listRow(page, name('Bread'))).toHaveCSS(
        'background-color',
        TINT[scheme].purple,
      );

      // When
      await expectNoAxeViolations(page);
      await openList(page, name('Apples'));
      await openActions(page, name('Apples'));

      // Then
      await expect(
        page.getByRole('menuitemradio', { name: 'Red', exact: true }),
      ).toHaveAttribute('aria-checked', 'true');
      await expectNoAxeViolations(page);
      await expectNoHorizontalOverflow(page);
    });
  });
}

test.describe('List colours with forced colours @TEST', () => {
  test('fills give way to system colours while borders, stars and the checked colour remain', async ({
    page,
  }, testInfo) => {
    // Given
    const { name, idOf } = await startWithLists(page, syncPair(testInfo).sam, [
      'Plain',
      'Starred',
    ]);
    const starredId = await idOf('Starred');
    await seedFields(page, starredId, { color: 'red', favorite: true });
    await page.emulateMedia({ forcedColors: 'active' });

    // When
    await page.reload();
    const starred = listRow(page, name('Starred'));
    const plain = listRow(page, name('Plain'));
    await expect(starred.getByText('Favourite', { exact: true })).toHaveCount(
      1,
    );

    // Then
    await expect(starred.getByText('★')).toBeVisible();
    const plainBackground = await plain.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    await expect(starred).toHaveCSS('background-color', plainBackground);
    await expect(starred).toHaveCSS('border-top-style', 'solid');
    await expect(starred).toHaveCSS('border-top-width', '1px');
    expect(
      await contrastOf(starred.getByRole('link'), starred),
    ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);

    await page.goto(`/lists/${starredId}`);
    const bar = titleBar(page, name('Starred'));
    await expect(bar).toHaveCSS('border-top-style', 'solid');
    await expect(bar).toHaveCSS('border-top-width', '1px');
    await expect(page.getByText('Favourite list', { exact: true })).toHaveCount(
      1,
    );
    await openActions(page, name('Starred'));
    const checked = page.getByRole('menuitemradio', {
      name: 'Red',
      exact: true,
    });
    await expect(checked).toHaveAttribute('aria-checked', 'true');
    await expect(checked).toContainText('✓');
  });
});

test.describe('List actions from the keyboard at 360px @TEST', () => {
  test('a keyboard user favourites a list and picks a colour from the actions menu', async ({
    page,
  }, testInfo) => {
    // Given
    await page.setViewportSize(COMPACT_VIEWPORT);
    const listName = await startWithList(
      page,
      syncPair(testInfo).sam,
      'Keyboard',
    );
    await expectNoHorizontalOverflow(page);
    const actions = page.getByRole('button', {
      name: `Actions for ${listName}`,
    });
    await expectTouchTarget(actions);

    // When
    await tapWithKeyboard(page, actions);
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
    const menuItems = page.getByRole('menu').getByRole('menuitem');
    for (const item of await menuItems.all()) await expectTouchTarget(item);
    for (const item of await page.getByRole('menuitemradio').all()) {
      await expectTouchTarget(item);
    }
    const panel = await page.getByRole('menu').boundingBox();
    expect(panel!.x).toBeGreaterThanOrEqual(0);
    expect(panel!.x + panel!.width).toBeLessThanOrEqual(COMPACT_VIEWPORT.width);
    await arrowTo(
      page,
      page.getByRole('menuitem', { name: 'Add to favourites' }),
    );
    await page.keyboard.press('Enter');

    // Then
    await expect(announcement(page, 'Added to favourites')).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expectVisibleFocus(actions);
    await expectItemsPageState(page, {
      name: listName,
      favorite: true,
      colour: null,
    });

    await page.keyboard.press('Space');
    await expect(page.getByRole('menu')).toBeVisible();
    await arrowTo(
      page,
      page.getByRole('menuitemradio', { name: 'Teal', exact: true }),
    );
    await page.keyboard.press('Space');
    await expect(announcement(page, 'Colour set to Teal')).toBeVisible();
    await expectVisibleFocus(actions);
    await expectItemsPageState(page, {
      name: listName,
      favorite: true,
      colour: 'teal',
    });

    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('menuitemradio', { name: 'Teal', exact: true }),
    ).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expectVisibleFocus(actions);
    const id = listIdOf(page);
    await expect
      .poll(() => serverList(page, id))
      .toMatchObject({ favorite: true, color: 'teal' });
  });

  test('keyboard users can reach list links and their reorder controls', async ({
    page,
  }, testInfo) => {
    // Given
    await page.setViewportSize(COMPACT_VIEWPORT);
    const { token, name, idOf } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      ['Apples', 'Bread'],
    );
    await seedFields(page, await idOf('Bread'), {
      color: 'blue',
      favorite: true,
    });
    await page.reload();
    const bread = page.getByRole('link', { name: name('Bread') });
    await expect(bread).toContainText('Favourite');
    // The household's other lists may sit between the two, so the next row is the one after bread.
    const links = page.getByRole('list', { name: 'Lists' }).getByRole('link');
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Bread', 'Apples']);
    const texts = await links.allTextContents();
    const next = links.nth(
      texts.findIndex((text) => text.startsWith(name('Bread'))) + 1,
    );
    const nextHref = await next.getAttribute('href');
    const reorder = page.getByRole('button', {
      name: `Reorder ${name('Bread')}`,
      exact: true,
    });

    // When
    await tabTo(page, bread);
    await page.keyboard.press('Tab');

    // Then
    await expectVisibleFocus(reorder);
    await page.keyboard.press('Tab');
    await expectVisibleFocus(next);
    await expectNoHorizontalOverflow(page);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${nextHref}$`));
  });
});

test.describe('Favourite and colour changes made offline @TEST', () => {
  test('sam sets both offline, reloads while offline, and they sync once on reconnecting', async ({
    page,
  }, testInfo) => {
    // Given
    const { token, name, idOf } = await startWithLists(
      page,
      syncPair(testInfo).sam,
      ['Apples', 'Bread'],
    );
    const bread = name('Bread');
    const id = await idOf('Bread');
    const initial = await serverList(page, id);
    await openList(page, bread);
    await waitForOfflineShell(page);
    await expect(page.getByRole('heading', { name: bread })).toBeVisible();
    await goOffline(page);

    // When
    await setFavourite(page, bread, true);
    await setColour(page, bread, 'blue');

    // Then
    await expect(page.getByText('2 changes waiting to sync')).toBeVisible();
    await backToLists(page);
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Bread', 'Apples']);
    await expect(listRow(page, bread)).toHaveCSS(
      'background-color',
      TINT.light.blue,
    );
    await page.reload();
    const retry = page.getByRole('button', { name: 'Try again' });
    await expect(
      page.getByRole('heading', { name: 'Lists' }).or(retry),
    ).toBeVisible();
    await page.context().setOffline(false);
    if (await retry.isVisible()) await retry.click();

    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect
      .poll(() => serverList(page, id))
      .toMatchObject({
        favorite: true,
        color: 'blue',
        listRevision: initial!.listRevision + 2,
      });
    await expect
      .poll(() => listOrder(page, token))
      .toEqual(['Bread', 'Apples']);
    await expect(listRow(page, bread)).toHaveCSS(
      'background-color',
      TINT.light.blue,
    );
    await expect(reviewPanel(page)).toHaveCount(0);
  });

  test("alex sees sam's offline favourite after sam reconnects", async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { sam, alex } = syncPair(testInfo);
    const { token, name } = await startWithLists(page, sam, [
      'Apples',
      'Bread',
    ]);
    const alexPage = await openPersonaPage(alex);
    await openList(page, name('Bread'));
    await goOffline(page);
    await setFavourite(page, name('Bread'), true);
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();
    await expect
      .poll(() => listOrder(alexPage, token))
      .toEqual(['Apples', 'Bread']);

    // When
    await reconnect(page);

    // Then
    await expect
      .poll(() => listOrder(alexPage, token))
      .toEqual(['Bread', 'Apples']);
  });

  test.describe('with the service worker blocked', () => {
    // Request interception does not see requests of a page a service worker controls in every browser.
    test.use({ serviceWorkers: 'block' });

    test("sam's favourite whose reply is lost is retried with the same mutation and applied once", async ({
      page,
    }, testInfo) => {
      // Given
      const { name, idOf } = await startWithLists(
        page,
        syncPair(testInfo).sam,
        ['Apples'],
      );
      const id = await idOf('Apples');
      const initial = await serverList(page, id);
      await openList(page, name('Apples'));
      const attempts: Array<{ body: string; reply?: ListMutationReply }> = [];
      await page.route('**/api/lists/*', async (route) => {
        const request = route.request();
        const body = request.postData() ?? '';
        if (request.method() !== 'PUT' || !body.includes('mutationId')) {
          return route.continue();
        }
        const attempt: (typeof attempts)[number] = { body };
        attempts.push(attempt);
        // The server handles the first attempt, but its reply never reaches the page.
        const response = await route.fetch();
        if (attempts.length === 1) return route.abort('failed');
        attempt.reply = (await response.json()) as ListMutationReply;
        return route.fulfill({ response });
      });

      // When
      await setFavourite(page, name('Apples'), true);

      // Then
      await expect
        .poll(() => attempts[1]?.reply?.replayed, { timeout: 15_000 })
        .toBe(true);
      expect(attempts).toHaveLength(2);
      expect(JSON.parse(attempts[0]!.body)).toMatchObject({
        changes: { favorite: true },
      });
      expect(attempts[1]!.body).toBe(attempts[0]!.body);
      expect(attempts[1]!.reply).toMatchObject({
        replayed: true,
        appliedFields: ['favorite'],
        listRevision: initial!.listRevision + 1,
      });
      await expect(waitingToSync(page)).toHaveCount(0);
      await expect(reviewPanel(page)).toHaveCount(0);
      expect(await serverList(page, id)).toMatchObject({
        favorite: true,
        listRevision: initial!.listRevision + 1,
      });
    });
  });
});

type Edit = 'rename' | 'favourite' | 'colour';
const MERGED_COLOUR: Colour = 'purple';

async function applyEdit(
  page: Page,
  edit: Edit,
  listName: string,
): Promise<void> {
  if (edit === 'rename') await renameList(page, listName, `${listName} new`);
  else if (edit === 'favourite') await setFavourite(page, listName, true);
  else await setColour(page, listName, MERGED_COLOUR);
}

const EDIT_PAIRS: ReadonlyArray<readonly [Edit, Edit]> = [
  ['rename', 'favourite'],
  ['rename', 'colour'],
  ['favourite', 'colour'],
];

test.describe('Edits of different fields made offline are merged @TEST', () => {
  for (const [samEdit, alexEdit] of EDIT_PAIRS) {
    for (const first of ['sam', 'alex'] as const) {
      test(`sam's offline ${samEdit} and alex's offline ${alexEdit} are both kept when ${first} reconnects first`, async ({
        page,
        openPersonaPage,
      }, testInfo) => {
        // Given
        const { listName, id, alexPage, initial } = await sharedList(
          page,
          openPersonaPage,
          testInfo,
          'Merge',
        );
        await goOffline(page);
        await goOffline(alexPage);
        await applyEdit(page, samEdit, listName);
        await applyEdit(alexPage, alexEdit, listName);
        const [firstPage, secondPage] =
          first === 'sam' ? [page, alexPage] : [alexPage, page];

        // When
        await reconnect(firstPage);
        await expect
          .poll(() => serverList(firstPage, id))
          .toMatchObject({ listRevision: initial.listRevision + 1 });
        await reconnect(secondPage);

        // Then
        const edits = [samEdit, alexEdit];
        const expected: ItemsPageState = {
          name: edits.includes('rename') ? `${listName} new` : listName,
          favorite: edits.includes('favourite'),
          colour: edits.includes('colour') ? MERGED_COLOUR : null,
        };
        await expect
          .poll(() => serverList(page, id))
          .toMatchObject({
            name: expected.name,
            favorite: expected.favorite,
            color: expected.colour,
            listRevision: initial.listRevision + 2,
          });
        for (const member of [page, alexPage]) {
          await expectItemsPageState(member, expected);
          await expect(reviewPanel(member)).toHaveCount(0);
          await expect(waitingToSync(member)).toHaveCount(0);
        }
      });
    }
  }
});

/**
 * Sam and Alex both set the colour of a shared list while offline, to different colours; `winner`
 * reconnects first, so the other member's colour meets a newer change to the same field.
 */
async function offlineColourDisagreement(
  page: Page,
  openPersonaPage: (persona: Credentials) => Promise<Page>,
  testInfo: TestInfo,
  winner: 'sam' | 'alex',
) {
  const setup = await sharedList(page, openPersonaPage, testInfo, 'Same field');
  const { listName, id, alexPage, initial } = setup;
  await goOffline(page);
  await goOffline(alexPage);
  await setColour(page, listName, 'red');
  await setColour(alexPage, listName, 'blue');
  const samWins = winner === 'sam';
  const winnerPage = samWins ? page : alexPage;
  const loserPage = samWins ? alexPage : page;
  const winnerColour: Colour = samWins ? 'red' : 'blue';
  const loserColour: Colour = samWins ? 'blue' : 'red';

  await reconnect(winnerPage);
  await expect
    .poll(() => serverList(winnerPage, id))
    .toMatchObject({
      color: winnerColour,
      listRevision: initial.listRevision + 1,
    });
  await reconnect(loserPage);

  const review = reviewPanel(loserPage);
  return {
    ...setup,
    winnerPage,
    loserPage,
    winnerColour,
    loserColour,
    review,
  };
}

test.describe('Same-field conflict after an offline edit @TEST', () => {
  for (const winner of ['sam', 'alex'] as const) {
    test(`when ${winner} reconnects first, the other colour waits in a review that survives a reload`, async ({
      page,
      openPersonaPage,
    }, testInfo) => {
      // Given
      const {
        listName,
        id,
        initial,
        loserPage,
        winnerPage,
        winnerColour,
        loserColour,
        review,
      } = await offlineColourDisagreement(
        page,
        openPersonaPage,
        testInfo,
        winner,
      );

      // When
      await loserPage.reload();

      // Then
      await expect(
        loserPage.getByRole('heading', { name: listName, exact: true }),
      ).toBeVisible();
      await expect(
        review.getByText(
          `Someone else changed the colour of "${listName}" while you were offline. The current value was kept.`,
        ),
      ).toBeVisible();
      await expect(
        review.getByText(`Current value: ${COLOUR_LABEL[winnerColour]}`),
      ).toBeVisible();
      await expect(
        review.getByText(`Your value: ${COLOUR_LABEL[loserColour]}`),
      ).toBeVisible();
      await expect(waitingToSync(loserPage)).toHaveCount(0);
      for (const member of [winnerPage, loserPage]) {
        await expectItemsPageState(member, {
          name: listName,
          favorite: false,
          colour: winnerColour,
        });
      }
      await expect(reviewPanel(winnerPage)).toHaveCount(0);
      expect(await serverList(winnerPage, id)).toMatchObject({
        color: winnerColour,
        listRevision: initial.listRevision + 1,
      });
    });
  }

  test("sam's colour losing to alex's can be dropped from the keyboard and stays dropped", async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const {
      listName,
      id,
      initial,
      winnerPage,
      loserPage,
      winnerColour,
      review,
    } = await offlineColourDisagreement(
      page,
      openPersonaPage,
      testInfo,
      'alex',
    );
    await expect(review).toBeVisible();

    // When
    await tapWithKeyboard(
      loserPage,
      review.getByRole('button', {
        name: `Keep current colour of ${listName}`,
        exact: true,
      }),
    );

    // Then
    await expect(review).toHaveCount(0);
    await loserPage.reload();
    await expectItemsPageState(loserPage, {
      name: listName,
      favorite: false,
      colour: winnerColour,
    });
    await expect(review).toHaveCount(0);
    await expect(waitingToSync(loserPage)).toHaveCount(0);
    expect(await serverList(winnerPage, id)).toMatchObject({
      color: winnerColour,
      listRevision: initial.listRevision + 1,
    });
  });

  test("alex's colour losing to sam's can be applied again from the keyboard", async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const {
      listName,
      id,
      initial,
      winnerPage,
      loserPage,
      loserColour,
      review,
    } = await offlineColourDisagreement(page, openPersonaPage, testInfo, 'sam');
    await expect(review).toBeVisible();

    // When
    await tapWithKeyboard(
      loserPage,
      review.getByRole('button', {
        name: `Use my value for the colour of ${listName}`,
        exact: true,
      }),
    );

    // Then
    await expect(review).toHaveCount(0);
    await expect
      .poll(() => serverList(winnerPage, id))
      .toMatchObject({
        color: loserColour,
        listRevision: initial.listRevision + 2,
      });
    for (const member of [winnerPage, loserPage]) {
      await expectItemsPageState(member, {
        name: listName,
        favorite: false,
        colour: loserColour,
      });
    }
  });

  test('the colour conflict review has no axe violations in light and dark mode', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { loserPage, review } = await offlineColourDisagreement(
      page,
      openPersonaPage,
      testInfo,
      'sam',
    );
    await expect(review).toBeVisible();

    // When / Then
    for (const colorScheme of ['light', 'dark'] as const) {
      await loserPage.emulateMedia({ colorScheme });
      await expectNoAxeViolations(loserPage);
    }
  });
});

/**
 * Sam goes offline and renames the shared list to a name Alex then gives a new list, and also
 * favourites and colours it. Reconnecting Sam is left to the test.
 */
async function offlineRenameToTakenName(
  page: Page,
  openPersonaPage: (persona: Credentials) => Promise<Page>,
  testInfo: TestInfo,
) {
  const setup = await sharedList(page, openPersonaPage, testInfo, 'Taken');
  const { listName, alexPage } = setup;
  const taken = `${listName} again`;
  await goOffline(page);
  await renameList(page, listName, taken);
  await setFavourite(page, taken, true);
  await setColour(page, taken, 'green');
  await expect(page.getByText('3 changes waiting to sync')).toBeVisible();
  await backToLists(alexPage);
  await createList(alexPage, taken);
  await expect
    .poll(async () =>
      (await serverLists(alexPage)).some((list) => list.name === taken),
    )
    .toBe(true);
  return { ...setup, taken };
}

test.describe('Rejected rename of a list @TEST', () => {
  test("sam's rename to a taken name is held for review while his favourite and colour are applied", async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { listName, id, initial, taken } = await offlineRenameToTakenName(
      page,
      openPersonaPage,
      testInfo,
    );

    // When
    await reconnect(page);

    // Then
    const review = reviewPanel(page);
    await expect(
      review.getByText(
        `The new name for "${listName}" is already used by another list. Nothing was applied.`,
      ),
    ).toBeVisible();
    await expect(review.getByText(`Your value: ${taken}`)).toBeVisible();
    await expectItemsPageState(page, {
      name: listName,
      favorite: true,
      colour: 'green',
    });
    await expect
      .poll(() => serverList(page, id))
      .toMatchObject({
        name: listName,
        favorite: true,
        color: 'green',
        listRevision: initial.listRevision + 2,
      });
    await page.reload();
    await expect(review.getByText(`Your value: ${taken}`)).toBeVisible();
    await expect(waitingToSync(page)).toHaveCount(0);
  });

  test('sam can discard the rejected rename from the keyboard and the other fields stay', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const { listName, id, initial } = await offlineRenameToTakenName(
      page,
      openPersonaPage,
      testInfo,
    );
    await reconnect(page);
    const review = reviewPanel(page);
    await expect(review).toBeVisible();

    // When
    await tapWithKeyboard(
      page,
      review.getByRole('button', {
        name: `Discard my change to the name of ${listName}`,
        exact: true,
      }),
    );

    // Then
    await expect(review).toHaveCount(0);
    await page.reload();
    await expectItemsPageState(page, {
      name: listName,
      favorite: true,
      colour: 'green',
    });
    await expect(review).toHaveCount(0);
    expect(await serverList(page, id)).toMatchObject({
      name: listName,
      favorite: true,
      color: 'green',
      listRevision: initial.listRevision + 2,
    });
  });
});

test.describe('Invalid favourite and colour values @TEST', () => {
  test('the API rejects invalid values with 400 and leaves the list unchanged', async ({
    page,
  }, testInfo) => {
    // Given
    const { idOf } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
    ]);
    const id = await idOf('Apples');
    const before = await serverList(page, id);
    const patch = (changes: unknown) => ({
      mutationId: randomUUID(),
      baseListRevision: before!.listRevision,
      changes,
    });
    const upsert = (extra: Record<string, unknown>) => ({
      name: before!.name,
      changedAt: new Date().toISOString(),
      ...extra,
    });
    const invalid: Array<[string, unknown]> = [
      ['a text favourite', patch({ favorite: 'yes' })],
      ['an unknown colour', patch({ color: 'magenta' })],
      ['an upper-case colour', patch({ color: 'RED' })],
      ['a numeric colour', patch({ color: 1 })],
      ['an empty patch', patch({})],
      ['an unknown field', patch({ favorite: true, owner: 'jo' })],
      [
        'a zero base revision',
        { ...patch({ favorite: true }), baseListRevision: 0 },
      ],
      ['an unknown colour in an upsert', upsert({ color: 'magenta' })],
      ['a text favourite in an upsert', upsert({ favorite: 'yes' })],
    ];

    // When
    const statuses: Array<[string, number]> = [];
    for (const [label, body] of invalid) {
      statuses.push([label, (await putListMutation(page, id, body)).status()]);
    }

    // Then
    expect(statuses).toEqual(invalid.map(([label]) => [label, 400]));
    expect(await serverList(page, id)).toEqual(before);
  });

  test('a stored favourite and colour the app does not know show as an untinted, unstarred list', async ({
    page,
  }, testInfo) => {
    // Given
    const { name, idOf } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
    ]);
    const id = await idOf('Apples');
    await rewriteStoredList(page, id, {
      set: { favorite: 'yes', color: 'magenta' },
    });

    // When
    await page.reload();

    // Then
    const row = listRow(page, name('Apples'));
    await expect(row).toHaveCSS('background-color', PLAIN_ROW.light);
    await expect(row.getByText('Favourite', { exact: true })).toHaveCount(0);
    await openList(page, name('Apples'));
    await expectItemsPageState(page, {
      name: name('Apples'),
      favorite: false,
      colour: null,
    });
    await openActions(page, name('Apples'));
    await expect(
      page.getByRole('menuitem', { name: 'Add to favourites' }),
    ).toBeVisible();
    await expect(
      page.getByRole('menuitemradio', { name: 'No colour', exact: true }),
    ).toHaveAttribute('aria-checked', 'true');
  });

  test('a list stored without a favourite, colour or revision can still be favourited and coloured', async ({
    page,
  }, testInfo) => {
    // Given
    const { name, idOf } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
    ]);
    const id = await idOf('Apples');
    await rewriteStoredList(page, id, {
      remove: ['favorite', 'color', 'listRevision'],
    });
    await page.reload();
    await expect(
      listRow(page, name('Apples')).getByText('Favourite', { exact: true }),
    ).toHaveCount(0);
    await openList(page, name('Apples'));

    // When
    await setFavourite(page, name('Apples'), true);
    await setColour(page, name('Apples'), 'blue');

    // Then
    await expectItemsPageState(page, {
      name: name('Apples'),
      favorite: true,
      colour: 'blue',
    });
    await expect
      .poll(() => serverList(page, id))
      .toMatchObject({ favorite: true, color: 'blue' });
  });
});

test.describe('Access to favourite and colour changes @TEST', () => {
  test("household B cannot change the favourite or colour of household A's list", async ({
    page,
    browser,
  }, testInfo) => {
    // Given
    const { idOf } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
    ]);
    const id = await idOf('Apples');
    const before = await serverList(page, id);
    const joPage = await openSignedInPage(browser, jo, testInfo.project.use);

    // When
    const favourite = await putListMutation(joPage, id, {
      mutationId: randomUUID(),
      baseListRevision: before!.listRevision,
      changes: { favorite: true },
    });
    const colour = await putListMutation(joPage, id, {
      mutationId: randomUUID(),
      baseListRevision: before!.listRevision,
      changes: { color: 'red' },
    });

    // Then
    expect(favourite.status()).toBe(403);
    expect(colour.status()).toBe(403);
    expect(await serverList(page, id)).toEqual(before);
    await joPage.context().close();
  });

  test('an anonymous caller cannot change the favourite or colour of a list', async ({
    page,
    playwright,
  }, testInfo) => {
    // Given
    const { idOf } = await startWithLists(page, syncPair(testInfo).sam, [
      'Apples',
    ]);
    const id = await idOf('Apples');
    const before = await serverList(page, id);
    const anonymous = await playwright.request.newContext({
      baseURL: testInfo.project.use.baseURL,
    });

    // When
    const response = await anonymous.put(`/api/lists/${id}`, {
      headers: { origin: new URL(page.url()).origin },
      data: {
        mutationId: randomUUID(),
        baseListRevision: before!.listRevision,
        changes: { favorite: true },
      },
    });

    // Then
    expect(response.status()).toBe(401);
    expect(await serverList(page, id)).toEqual(before);
    await anonymous.dispose();
  });

  test.describe('with the service worker blocked', () => {
    // Request interception does not see requests of a page a service worker controls in every browser.
    test.use({ serviceWorkers: 'block' });

    test("a 403 on sam's favourite is held for review and the list returns to the server value", async ({
      page,
    }, testInfo) => {
      // Given
      const { name, idOf } = await startWithLists(
        page,
        syncPair(testInfo).sam,
        ['Apples'],
      );
      const id = await idOf('Apples');
      const before = await serverList(page, id);
      await openList(page, name('Apples'));
      await page.route('**/api/lists/*', (route) => {
        const request = route.request();
        if (
          request.method() !== 'PUT' ||
          !(request.postData() ?? '').includes('mutationId')
        ) {
          return route.continue();
        }
        return route.fulfill({
          status: 403,
          json: { error: { code: 'forbidden', message: 'Forbidden.' } },
        });
      });

      // When
      await setFavourite(page, name('Apples'), true);

      // Then
      await expect(
        reviewPanel(page).getByText(
          `You do not have access to "${name('Apples')}" for your change to its favourite status. Nothing was applied.`,
        ),
      ).toBeVisible();
      await expect(waitingToSync(page)).toHaveCount(0);
      await expectItemsPageState(page, {
        name: name('Apples'),
        favorite: false,
        colour: null,
      });
      expect(await serverList(page, id)).toEqual(before);
    });

    test("a 401 on sam's colour keeps it queued and sends it after the session is restored", async ({
      page,
    }, testInfo) => {
      // Given
      const { name, idOf } = await startWithLists(
        page,
        syncPair(testInfo).sam,
        ['Apples'],
      );
      const id = await idOf('Apples');
      const before = await serverList(page, id);
      await openList(page, name('Apples'));
      await page.route('**/api/lists/*', (route) => {
        const request = route.request();
        if (
          request.method() !== 'PUT' ||
          !(request.postData() ?? '').includes('mutationId')
        ) {
          return route.continue();
        }
        return route.fulfill({
          status: 401,
          json: { error: { code: 'unauthorized', message: 'Unauthorized.' } },
        });
      });

      // When
      await setColour(page, name('Apples'), 'orange');

      // Then
      await expect(
        page.getByRole('alert').filter({
          hasText: 'Your session has expired. Sign in to keep syncing.',
        }),
      ).toBeVisible();
      await expect(page.getByText('1 change waiting to sync')).toBeVisible();
      await expectItemsPageState(page, {
        name: name('Apples'),
        favorite: false,
        colour: 'orange',
      });
      expect(await serverList(page, id)).toEqual(before);

      await page.unroute('**/api/lists/*');
      await page.reload();
      await expect
        .poll(() => serverList(page, id))
        .toMatchObject({
          color: 'orange',
          listRevision: before!.listRevision + 1,
        });
      await expect(waitingToSync(page)).toHaveCount(0);
      await expectItemsPageState(page, {
        name: name('Apples'),
        favorite: false,
        colour: 'orange',
      });
    });
  });
});
