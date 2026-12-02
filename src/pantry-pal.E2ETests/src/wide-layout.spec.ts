import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { test as mockedTest } from './fixtures.js';
import {
  addItem,
  chooseListAction,
  createList,
  crossOff,
  emptyStatePersona,
  expect,
  joinList,
  openList,
  sam,
  seed,
  startWithList,
  syncPair,
  test,
  uniqueName,
} from './journeys.js';

const WIDE_VIEWPORT = { width: 1280, height: 800 };
const BREAKPOINT = 1024;
const NARROW_WIDTH = BREAKPOINT - 1;
const wideContext = {
  viewport: WIDE_VIEWPORT,
  isMobile: false,
  hasTouch: false,
};

const listsPane = (page: Page): Locator =>
  page.getByRole('region', { name: 'Lists', exact: true });
const openPane = (page: Page): Locator =>
  page.getByRole('region', { name: 'Open list', exact: true });
const listsHeading = (page: Page): Locator =>
  page.getByRole('heading', { name: 'Lists', exact: true });
const placeholder = (page: Page): Locator =>
  page.getByRole('heading', { name: 'Select a list', exact: true });
const backLink = (page: Page): Locator =>
  page.getByRole('link', { name: 'Back to lists' });
const listLink = (page: Page, name: string): Locator =>
  page.getByRole('link', { name });
const selectedLink = (page: Page): Locator =>
  page.locator('a[aria-current="page"]');
const announcement = (page: Page, name: string): Locator =>
  page.getByText(`Showing list ${name}`, { exact: true });

const pathOf = (page: Page): string => new URL(page.url()).pathname;

async function setWidth(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: WIDE_VIEWPORT.height });
}

async function expectSelected(page: Page, name: string): Promise<void> {
  await expect(openPane(page).getByRole('heading', { name })).toBeVisible();
  await expect(listLink(page, name)).toHaveAttribute('aria-current', 'page');
}

async function expectNothingSelected(page: Page): Promise<void> {
  await expect(page).toHaveURL((url) => url.pathname === '/lists');
  await expect(placeholder(page)).toBeVisible();
  await expect(page.getByText('Select a list to see its items.')).toBeVisible();
  await expect(selectedLink(page)).toHaveCount(0);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

async function addDemoItems(page: Page): Promise<void> {
  await addItem(page, 'milk');
  await addItem(page, 'bread');
  await crossOff(page, 'bread');
}

type ReadMode = 'hold' | 'fail';

/**
 * Before the page's scripts run, makes reads of the local lists and items wait for
 * `window.__releaseListReads()` ('hold') or fail ('fail'), so loading and error states can be observed.
 */
async function interceptListReads(page: Page, mode: ReadMode): Promise<void> {
  await page.addInitScript((readMode) => {
    const tracked = new Set(['lists', 'items']);
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    (
      window as unknown as { __releaseListReads: () => void }
    ).__releaseListReads = release;

    const guard = (request: IDBRequest): IDBRequest => {
      if (readMode === 'fail') {
        throw new DOMException('Reads are blocked.', 'UnknownError');
      }
      let handler: ((event: Event) => unknown) | null = null;
      Object.defineProperty(request, 'onsuccess', {
        configurable: true,
        get: () => handler,
        set: (next: ((event: Event) => unknown) | null) => {
          handler = next;
          request.addEventListener('success', (event) => {
            void released.then(() => handler?.call(request, event));
          });
        },
      });
      return request;
    };

    const storeGetAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...args) {
      const request = storeGetAll.apply(this, args);
      return tracked.has(this.name) ? guard(request) : request;
    };
    const indexGetAll = IDBIndex.prototype.getAll;
    IDBIndex.prototype.getAll = function (this: IDBIndex, ...args) {
      const request = indexGetAll.apply(this, args);
      return tracked.has(this.objectStore.name) ? guard(request) : request;
    };
  }, mode);
}

test.describe('Wide layout @TEST', () => {
  test.use(wideContext);

  test.describe('breakpoint', () => {
    for (const { width, wide } of [
      { width: NARROW_WIDTH, wide: false },
      { width: BREAKPOINT, wide: true },
    ]) {
      test(`at ${width}px an open list is shown ${wide ? 'beside the lists' : 'on its own screen'}`, async ({
        page,
      }) => {
        // Given
        const name = await startWithList(page, sam, 'Edge');
        const listUrl = page.url();
        await setWidth(page, width);

        // When
        await page.goto(listUrl);

        // Then
        await expect(page.getByRole('heading', { name })).toBeVisible();
        if (wide) {
          await expect(listsHeading(page)).toBeVisible();
          await expect(openPane(page)).toBeVisible();
          await expect(backLink(page)).toHaveCount(0);
          await expectSelected(page, name);
        } else {
          await expect(backLink(page)).toBeVisible();
          await expect(listsHeading(page)).toHaveCount(0);
          await expect(listsPane(page)).toHaveCount(0);
          await expect(openPane(page)).toHaveCount(0);
        }

        // When
        await page.goto('/lists');

        // Then
        await expect(listsHeading(page)).toBeVisible();
        await expect(placeholder(page)).toHaveCount(wide ? 1 : 0);
        await expect(listLink(page, name)).toBeVisible();
      });
    }

    test('resizing across the breakpoint keeps the open list and the address', async ({
      page,
    }) => {
      // Given
      const name = await startWithList(page, sam, 'Resize');
      await addDemoItems(page);
      const path = pathOf(page);

      // When
      await setWidth(page, NARROW_WIDTH);

      // Then
      await expect(backLink(page)).toBeVisible();
      await expect(listsHeading(page)).toHaveCount(0);
      await expect(page.getByRole('heading', { name })).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Cross off milk' }),
      ).toBeVisible();
      expect(pathOf(page)).toBe(path);

      // When
      await setWidth(page, BREAKPOINT);

      // Then
      await expect(backLink(page)).toHaveCount(0);
      await expect(listsHeading(page)).toBeVisible();
      await expectSelected(page, name);
      await expect(
        page.getByRole('button', { name: 'Restore bread' }),
      ).toBeVisible();
      expect(pathOf(page)).toBe(path);
    });

    test('the Back link is hidden beside the lists and returns on a narrow screen', async ({
      page,
    }) => {
      // Given
      const name = await startWithList(page, sam, 'Back');
      await expect(backLink(page)).toHaveCount(0);

      // When
      await setWidth(page, NARROW_WIDTH);
      await backLink(page).click();

      // Then
      await expect(listsHeading(page)).toBeVisible();
      await expect(listLink(page, name)).toBeVisible();
      await expect(openPane(page)).toHaveCount(0);
      expect(pathOf(page)).toBe('/lists');
    });
  });

  test.describe('selection and history', () => {
    test('the lists screen does not open a list by itself', async ({
      page,
    }) => {
      // Given
      const name = await startWithList(page, sam, 'Idle');

      // When
      await page.goto('/lists');

      // Then
      await expect(listLink(page, name)).toBeVisible();
      await expectNothingSelected(page);
      await expect(openPane(page).getByRole('textbox')).toHaveCount(0);
      expect(pathOf(page)).toBe('/lists');
    });

    test('the root address lands on the lists with nothing selected', async ({
      page,
    }) => {
      // Given
      await startWithList(page, sam, 'Root');

      // When
      await page.goto('/');

      // Then
      await expectNothingSelected(page);
    });

    test('a direct address and a refresh show the list beside the lists', async ({
      page,
    }) => {
      // Given
      const name = await startWithList(page, sam, 'Direct');
      await addDemoItems(page);
      const listUrl = page.url();

      // When
      await page.goto('/lists');
      await page.goto(listUrl);

      // Then
      await expectSelected(page, name);
      await expect(
        page.getByRole('button', { name: 'Cross off milk' }),
      ).toBeVisible();
      await expect(page.getByText(/^Showing list /)).toHaveCount(0);

      // When
      await page.reload();

      // Then
      await expectSelected(page, name);
      await expect(
        page.getByRole('button', { name: 'Restore bread' }),
      ).toBeVisible();
      await expect(page.getByText(/^Showing list /)).toHaveCount(0);
    });

    test('Back and Forward move between lists and the unselected state', async ({
      page,
    }) => {
      // Given
      const first = await startWithList(page, sam, 'History A');
      const firstPath = pathOf(page);
      const second = uniqueName('History B');
      await createList(page, second);
      await openList(page, second);
      const secondPath = pathOf(page);
      await expectSelected(page, second);

      // When
      await page.goBack();

      // Then
      await expect(page).toHaveURL((url) => url.pathname === firstPath);
      await expectSelected(page, first);
      await expect(listLink(page, second)).not.toHaveAttribute('aria-current');

      // When
      await page.goBack();

      // Then
      await expectNothingSelected(page);

      // When
      await page.goForward();

      // Then
      await expect(page).toHaveURL((url) => url.pathname === firstPath);
      await expectSelected(page, first);

      // When
      await page.goForward();

      // Then
      await expect(page).toHaveURL((url) => url.pathname === secondPath);
      await expectSelected(page, second);
    });
  });

  test.describe('keyboard, focus and live text', () => {
    test('Enter on a focused list opens it, keeps focus on the row and announces it', async ({
      page,
    }, testInfo) => {
      // Given
      const { sam: member } = syncPair(testInfo);
      await startWithList(page, member, 'Keys A');
      const second = uniqueName('Keys B');
      await createList(page, second);
      await listsHeading(page).focus();
      const link = listLink(page, second);

      // When
      await expect(link).toBeVisible();
      await link.focus();
      await expect(link).toBeFocused();
      await page.keyboard.press('Enter');

      // Then
      await expectSelected(page, second);
      await expect(link).toBeFocused();
      await expect(announcement(page, second)).toBeVisible();
    });

    test('deleting the open list returns focus to the Lists heading and clears the announcement', async ({
      page,
    }, testInfo) => {
      // Given
      const { sam: member } = syncPair(testInfo);
      const kept = await startWithList(page, member, 'Kept');
      const removed = uniqueName('Removed');
      await createList(page, removed);
      await openList(page, removed);
      await expect(announcement(page, removed)).toBeVisible();

      // When
      await chooseListAction(page, removed, 'Delete');
      await page
        .getByRole('group', { name: `Confirm deleting ${removed}` })
        .getByRole('button', { name: 'Delete list' })
        .click();

      // Then
      await expectNothingSelected(page);
      await expect(listLink(page, removed)).toHaveCount(0);
      await expect(listLink(page, kept)).toBeVisible();
      await expect(listsHeading(page)).toBeFocused();
      await expect(page.getByText(/^Showing list /)).toHaveCount(0);
    });
  });

  test.describe('deleted lists', () => {
    test('a list deleted by another member shows as gone in the open pane and leaves the lists', async ({
      page,
      openPersonaPage,
    }, testInfo) => {
      // Given
      const { sam: member, alex } = syncPair(testInfo);
      const name = await startWithList(page, member, 'Remote gone');
      const path = pathOf(page);
      const alexPage = await joinList(() => openPersonaPage(alex), name, []);

      // When
      await chooseListAction(alexPage, name, 'Delete');
      await alexPage
        .getByRole('group', { name: `Confirm deleting ${name}` })
        .getByRole('button', { name: 'Delete list' })
        .click();

      // Then
      await expect(
        openPane(page).getByText('This list no longer exists.'),
      ).toBeVisible();
      await expect(listLink(page, name)).toHaveCount(0);
      await expect(listsHeading(page)).toBeVisible();
      await expect(backLink(page)).toHaveCount(0);
      expect(pathOf(page)).toBe(path);
    });

    test('another list deleted by another member leaves the open list untouched', async ({
      page,
      openPersonaPage,
    }, testInfo) => {
      // Given
      const { sam: member, alex } = syncPair(testInfo);
      const open = await startWithList(page, member, 'Remote open');
      const other = uniqueName('Remote other');
      await createList(page, other);
      const alexPage = await joinList(() => openPersonaPage(alex), other, []);

      // When
      await chooseListAction(alexPage, other, 'Delete');
      await alexPage
        .getByRole('group', { name: `Confirm deleting ${other}` })
        .getByRole('button', { name: 'Delete list' })
        .click();

      // Then
      await expect(listLink(page, other)).toHaveCount(0);
      await expectSelected(page, open);
      await expect(
        openPane(page).getByText('This list no longer exists.'),
      ).toHaveCount(0);
    });
  });

  test.describe('loading, error, empty and missing states', () => {
    test('both panes show loading until the local data is read', async ({
      page,
    }) => {
      // Given
      const name = await startWithList(page, sam, 'Loading');
      const listUrl = page.url();
      await interceptListReads(page, 'hold');

      // When
      await page.goto(listUrl);

      // Then
      await expect(listsPane(page).getByText('Loading…')).toBeVisible();
      await expect(openPane(page).getByText('Loading…')).toBeVisible();
      await expect(page.getByRole('link', { name })).toHaveCount(0);

      // When
      await page.evaluate(() =>
        (
          window as unknown as { __releaseListReads: () => void }
        ).__releaseListReads(),
      );

      // Then
      await expectSelected(page, name);
      await expect(page.getByText('Loading…')).toHaveCount(0);
    });

    test('a failed read shows one lists error and one list error', async ({
      page,
    }) => {
      // Given
      await startWithList(page, sam, 'Failing');
      const listUrl = page.url();
      await interceptListReads(page, 'fail');

      // When
      await page.goto(listUrl);

      // Then
      await expect(
        page.getByText('Could not load your lists. Please reload the page.'),
      ).toHaveCount(1);
      await expect(
        openPane(page).getByText(
          'Could not load this list. Please reload the page.',
        ),
      ).toBeVisible();
      await expect(listsHeading(page)).toBeVisible();
      await expect(backLink(page)).toHaveCount(0);
    });

    test('a household without lists sees the empty message and the select prompt', async ({
      openPersonaPage,
    }, testInfo) => {
      // Given
      const emptyPage = await openPersonaPage(emptyStatePersona(testInfo));

      // When
      await emptyPage.setViewportSize(WIDE_VIEWPORT);

      // Then
      await expect(
        listsPane(emptyPage).getByText(
          'No lists yet. Use Add new list to create your first list.',
        ),
      ).toBeVisible();
      await expectNothingSelected(emptyPage);
    });

    test('an address of a list that does not exist shows the missing message beside the lists', async ({
      page,
    }) => {
      // Given
      const name = await startWithList(page, sam, 'Missing');

      // When
      await page.goto(`/lists/${randomUUID()}`);

      // Then
      await expect(
        openPane(page).getByText('This list no longer exists.'),
      ).toBeVisible();
      await expect(listLink(page, name)).toBeVisible();
      await expect(selectedLink(page)).toHaveCount(0);
      await expect(backLink(page)).toHaveCount(0);
    });
  });

  test.describe('landmarks and accessibility', () => {
    test('wide shows one main landmark with a Lists and an Open list region', async ({
      page,
    }) => {
      // Given
      const name = await startWithList(page, sam, 'Landmarks');

      // Then
      await expect(page.getByRole('banner')).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveCount(1);
      await expect(listsPane(page)).toBeVisible();
      await expect(openPane(page)).toBeVisible();
      await expect(
        listsPane(page).getByRole('heading', { name: 'Lists', exact: true }),
      ).toBeVisible();
      await expect(listsPane(page).getByRole('link', { name })).toBeVisible();
      await expect(openPane(page).getByRole('heading', { name })).toBeVisible();
      await expect(
        page.getByRole('main').getByRole('region', { name: 'Open list' }),
      ).toBeVisible();
    });

    test('narrow keeps one main landmark and no panes', async ({ page }) => {
      // Given
      await startWithList(page, sam, 'Landmarks narrow');

      // When
      await setWidth(page, NARROW_WIDTH);

      // Then
      await expect(page.getByRole('banner')).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveCount(1);
      await expect(listsPane(page)).toHaveCount(0);
      await expect(openPane(page)).toHaveCount(0);
    });

    test('wide with an open list has no axe violations', async ({ page }) => {
      // Given
      await startWithList(page, sam, 'Axe wide');
      await addDemoItems(page);

      // Then
      await expectNoAxeViolations(page);
    });

    test('wide with nothing selected has no axe violations', async ({
      page,
    }) => {
      // Given
      await startWithList(page, sam, 'Axe idle');
      await page.goto('/lists');

      // Then
      await expectNothingSelected(page);
      await expectNoAxeViolations(page);
    });

    test('narrow with an open list has no axe violations', async ({
      page,
    }, testInfo) => {
      // Given
      await startWithList(page, syncPair(testInfo).sam, 'Axe narrow');
      await addDemoItems(page);

      // When
      await setWidth(page, NARROW_WIDTH);
      await expect(backLink(page)).toBeVisible();

      // Then
      await expectNoAxeViolations(page);
    });

    test.describe('in dark mode', () => {
      test.use({ colorScheme: 'dark' });

      test('wide with an open list has no axe violations', async ({ page }) => {
        // Given
        await startWithList(page, sam, 'Axe dark');
        await addDemoItems(page);
        expect(
          await page.evaluate(
            () => matchMedia('(prefers-color-scheme: dark)').matches,
          ),
        ).toBe(true);

        // Then
        await expectNoAxeViolations(page);
      });

      test('narrow with an open list has no axe violations', async ({
        page,
      }) => {
        // Given
        await startWithList(page, sam, 'Axe dark narrow');
        await addDemoItems(page);

        // When
        await setWidth(page, NARROW_WIDTH);
        await expect(backLink(page)).toBeVisible();

        // Then
        await expectNoAxeViolations(page);
      });
    });
  });
});

const updatedAt = '2026-01-01T00:00:00.000Z';
const SCROLL_VIEWPORT = { width: 1280, height: 600 };
const COUNT = 30;
const pad = (index: number): string => String(index).padStart(2, '0');

mockedTest.describe('Wide layout scrolling @TEST', () => {
  mockedTest.use({ ...wideContext, viewport: SCROLL_VIEWPORT });

  mockedTest(
    'each pane scrolls on its own while the page and header stay put',
    async ({ page, api }) => {
      // Given
      void api;
      await page.route('**/api/sync**', (route) =>
        route.fulfill({
          json: {
            version: 1,
            full: true,
            lists: Array.from({ length: COUNT }, (_, index) => ({
              id: `list-${index}`,
              name: `List ${pad(index)}`,
              version: 1,
              updatedAt,
              deletedAt: null,
            })),
            items: Array.from({ length: COUNT }, (_, index) => ({
              id: `item-${pad(index)}`,
              listId: 'list-0',
              name: `Item ${pad(index)}`,
              crossedOffAt: null,
              version: 1,
              itemRevision: 1,
              updatedAt,
              deletedAt: null,
            })),
          },
        }),
      );
      await page.goto('/lists/list-0');
      const lists = listsPane(page);
      const items = openPane(page);
      const header = page.getByRole('banner');
      const lastList = page.getByRole('link', { name: /List 29/ });
      const lastItem = page.getByRole('button', { name: 'Cross off Item 29' });
      await expect(
        items.getByRole('heading', { name: 'List 00' }),
      ).toBeVisible();
      await expect(lastItem).toBeAttached();
      await expect(lastList).toBeAttached();
      // The first status region is the sync summary, which precedes the main landmark.
      const summary = page.getByRole('status').first();
      const headerBefore = await header.boundingBox();
      const summaryBefore = await summary.boundingBox();
      expect(headerBefore).not.toBeNull();
      expect(summaryBefore).not.toBeNull();
      const scrollTop = (pane: Locator) => pane.evaluate((el) => el.scrollTop);
      const atBottom = (pane: Locator) =>
        pane.evaluate(
          (el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
        );
      const overflows = (pane: Locator) =>
        pane.evaluate((el) => el.scrollHeight > el.clientHeight);
      // The shell is the main landmark's grandparent (shell > scroll area > main).
      const frame = () =>
        page.getByRole('main').evaluate((main) => {
          const scroll = main.parentElement!;
          const shell = scroll.parentElement!;
          return {
            mainHeight: main.getBoundingClientRect().height,
            scrollAreaTop: scroll.scrollTop,
            scrollAreaOverflows: scroll.scrollHeight > scroll.clientHeight,
            shellTop: shell.scrollTop,
            shellOverflows: shell.scrollHeight > shell.clientHeight,
            pageTop: document.documentElement.scrollTop,
          };
        });
      const frameBefore = await frame();

      // Then
      expect(frameBefore).toMatchObject({
        scrollAreaTop: 0,
        scrollAreaOverflows: false,
        shellTop: 0,
        shellOverflows: false,
        pageTop: 0,
      });
      expect(await overflows(lists)).toBe(true);
      expect(await overflows(items)).toBe(true);

      // When
      await lists.hover();
      await page.mouse.wheel(0, 5000);

      // Then
      await expect.poll(() => atBottom(lists)).toBe(true);
      const listsOffset = await scrollTop(lists);
      expect(listsOffset).toBeGreaterThan(0);
      expect(await scrollTop(items)).toBe(0);
      await expect(
        lists.getByRole('heading', { name: 'Lists', exact: true }),
      ).toBeInViewport();
      await expect(lastList).toBeInViewport();
      expect(await frame()).toEqual(frameBefore);
      expect(await header.boundingBox()).toEqual(headerBefore);
      expect(await summary.boundingBox()).toEqual(summaryBefore);

      // When
      await items.hover();
      await page.mouse.wheel(0, 5000);

      // Then
      await expect.poll(() => atBottom(items)).toBe(true);
      expect(await scrollTop(items)).toBeGreaterThan(0);
      expect(await scrollTop(lists)).toBe(listsOffset);
      await expect(
        items.getByRole('heading', { name: 'List 00' }),
      ).toBeInViewport();
      await expect(lastItem).toBeInViewport();
      expect(await frame()).toEqual(frameBefore);
      expect(await header.boundingBox()).toEqual(headerBefore);
      expect(await summary.boundingBox()).toEqual(summaryBefore);
    },
  );
});

test.describe('Wide layout sign-in @TEST', () => {
  test.use(wideContext);

  test('resizing across the breakpoint keeps the typed sign-in and its error', async ({
    page,
  }) => {
    // Given
    await page.goto('/sign-in');
    const email = page.getByLabel('Email');
    const password = page.getByLabel('Password');
    const heading = page.getByRole('heading', { name: 'Sign in' });
    const alert = page
      .getByRole('alert')
      .filter({ hasText: 'Email or password is incorrect' });
    await email.fill(sam.email);
    await password.fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alert).toBeVisible();
    await password.focus();

    for (const width of [NARROW_WIDTH, BREAKPOINT, NARROW_WIDTH]) {
      // When
      await setWidth(page, width);

      // Then
      await expect(heading).toBeVisible();
      await expect(email).toHaveValue(sam.email);
      await expect(password).toHaveValue('not-the-password');
      await expect(password).toBeFocused();
      await expect(alert).toBeVisible();
      await expect(page.getByRole('banner')).toHaveCount(0);
      expect(pathOf(page)).toBe('/sign-in');
    }

    // When
    await setWidth(page, BREAKPOINT);
    await password.fill(sam.password);
    await password.press('Enter');

    // Then
    await expect(listsHeading(page)).toBeVisible();
    await expect(
      page.getByRole('button', { name: `Sam (${seed.households.a})` }),
    ).toBeVisible();
    await expect(placeholder(page)).toBeVisible();
    expect(pathOf(page)).toBe('/lists');
  });
});
