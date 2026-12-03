import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import {
  emptyStatePersona,
  expect,
  signIn,
  syncPair,
  tabTo,
  test,
} from './journeys.js';

const BREAKPOINT = 1024;
const NARROW_WIDTH = BREAKPOINT - 1;
// The seasonal pictures are replaced over time, so their names and types are read from the files the app ships.
const BACKGROUNDS_DIR = fileURLToPath(
  new URL('../../pantry-pal.Frontend/public/backgrounds/', import.meta.url),
);
const BACKGROUND_ASSET_URLS = readdirSync(BACKGROUNDS_DIR)
  .filter((file) => /\.(svg|jpe?g|png|webp|avif)$/i.test(file))
  .sort()
  .map((file) => `/backgrounds/${file}`);
const wideContext = {
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  hasTouch: false,
};

const DEVICE_PREFERENCES_KEY = 'pantry-pal.device-preferences';

// A valid 1x1 PNG, so the server's real image processing accepts it.
const PNG_16X12 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGElEQVQokWOQ64kiCTGMaugZDSU5bGEAANRdwwHSQOEWAAAAAElFTkSuQmCC',
  'base64',
);

type Mode = 'plain' | 'seasonal' | 'uploaded';

interface ServerAppearance {
  background: { mode: Mode; imageId: string | null };
  revision: number;
}

const modeRadio = (page: Page, label: string): Locator =>
  page.getByRole('radio', { name: label, exact: true });
const plain = (page: Page): Locator => modeRadio(page, 'Plain');
const seasonal = (page: Page): Locator => modeRadio(page, 'Seasonal');
const uploaded = (page: Page): Locator => modeRadio(page, 'Uploaded image');
const themeRadio = (page: Page, label: 'System' | 'Light' | 'Dark'): Locator =>
  modeRadio(page, label);
const uploadInput = (page: Page): Locator =>
  page.getByLabel(/^(Upload an image|Replace image)$/);
const suppressedNotice = (page: Page): Locator =>
  page.getByText(/^Wide screens do not show background images/);
const offlineProblem = (page: Page): Locator =>
  page.getByText(
    'Changing the household background needs a connection. Nothing was changed.',
  );
// The picture is decorative (aria-hidden, no alt), so it has no role or name to select by.
const backgroundImage = (page: Page): Locator =>
  page.locator('.app-background__image');

async function openSettings(
  page: Page,
  screen: 'Themes' | 'Notifications' = 'Themes',
): Promise<void> {
  await page.getByRole('button', { name: /^Account menu for / }).click();
  await page.getByRole('menuitem', { name: screen, exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: screen }),
  ).toBeVisible();
}
async function readAppearance(page: Page): Promise<ServerAppearance> {
  const response = await page.request.get('/api/appearance');
  expect(response.status()).toBe(200);
  return (await response.json()) as ServerAppearance;
}

async function imageLoadsInBrowser(
  page: Page,
  source: string,
): Promise<{ width: number; height: number } | null> {
  return page.evaluate(
    (src) =>
      new Promise((resolve) => {
        const image = new Image();
        image.onload = () =>
          resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => resolve(null);
        image.src = src;
      }),
    source,
  );
}

async function expectUploadedImageLoadsInBrowser(
  page: Page,
  imageId: string,
): Promise<void> {
  const response = await page.request.get(`/api/appearance/images/${imageId}`);
  expect(response.status()).toBe(200);
  const bytes = Buffer.from(await response.body()).toString('base64');
  const contentType = response.headers()['content-type'] ?? '';
  const dimensions = await page.evaluate(
    ({ base64, type }) =>
      new Promise((resolve) => {
        const binary = atob(base64);
        const image = new Image();
        image.onload = () =>
          resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => resolve(null);
        image.src = URL.createObjectURL(
          new Blob(
            [Uint8Array.from(binary, (character) => character.charCodeAt(0))],
            { type },
          ),
        );
      }),
    { base64: bytes, type: contentType },
  );
  expect(dimensions).not.toBeNull();
}

async function putMode(
  page: Page,
  origin: string,
  mode: 'plain' | 'seasonal',
): Promise<void> {
  const response = await page.request.put('/api/appearance', {
    headers: { origin },
    data: { mode },
  });
  expect(response.status()).toBe(200);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

test.describe('Offline background persistence @TEST', () => {
  test.afterEach(async ({ page, baseURL }) => {
    await page.context().setOffline(false);
    await putMode(page, baseURL!, 'plain');
  });

  for (const mode of ['seasonal', 'uploaded'] as const) {
    test(`saved ${mode} background remains visible after reopening offline`, async ({
      page,
      baseURL,
    }, testInfo) => {
      await signIn(page, syncPair(testInfo).sam);
      await putMode(page, baseURL!, 'plain');
      await openSettings(page);
      if (mode === 'seasonal') {
        await seasonal(page).click();
        await expect(seasonal(page)).toBeChecked();
      } else {
        await uploadInput(page).setInputFiles({
          name: 'background.png',
          mimeType: 'image/png',
          buffer: PNG_16X12,
        });
        await expect(uploaded(page)).toBeChecked();
      }
      await expect(backgroundImage(page)).toBeVisible();
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => null));
      await expect
        .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
        .toBe(true);
      await page.reload();
      await expect(backgroundImage(page)).toBeVisible();

      await page.context().setOffline(true);
      await page.reload();

      await expect(backgroundImage(page)).toBeVisible();
      await expect
        .poll(() =>
          backgroundImage(page).evaluate(
            (image: HTMLImageElement) =>
              image.complete && image.naturalWidth > 0,
          ),
        )
        .toBe(true);
      await page.getByRole('button', { name: 'Offline', exact: true }).click();
      await expect(page.locator('#offline-notice')).toBeVisible();
      await expect(
        page.locator('.app-header').getByRole('tooltip'),
      ).toHaveCount(0);
    });
  }
});

test.describe('Appearance settings @TEST', () => {
  test.use({ serviceWorkers: 'block' });

  // The sync pair's household belongs to this worker alone; every test starts from, and returns to, Plain.
  test.beforeEach(async ({ page, baseURL }, testInfo) => {
    await signIn(page, syncPair(testInfo).sam);
    await putMode(page, baseURL!, 'plain');
  });

  test.afterEach(async ({ page, baseURL }) => {
    await page.context().setOffline(false);
    await putMode(page, baseURL!, 'plain');
  });

  test('all bundled background images decode in the browser', async ({
    page,
  }) => {
    expect(BACKGROUND_ASSET_URLS.length).toBeGreaterThan(0);
    for (const url of BACKGROUND_ASSET_URLS) {
      expect(await imageLoadsInBrowser(page, url), url).not.toBeNull();
    }
  });

  test('member sees the notification switch on the Notifications screen', async ({
    page,
  }) => {
    // When
    await openSettings(page, 'Notifications');

    // Then
    await expect(
      page.getByRole('switch', { name: 'Notify me about list changes' }),
    ).toBeVisible();
  });

  test('member sees the appearance settings on the Themes screen', async ({
    page,
  }) => {
    // When
    await openSettings(page);

    // Then
    await expect(
      page.getByRole('group', { name: 'Color theme on this device' }),
    ).toBeVisible();
    await expect(
      page.getByRole('group', { name: 'Household background' }),
    ).toBeVisible();
    await expect(
      page.getByRole('group', {
        name: 'Hemisphere for seasonal backgrounds',
      }),
    ).toBeVisible();
  });
  test('member chooses a device theme that applies at once and persists across reloads without touching the household', async ({
    page,
  }) => {
    // Given
    await openSettings(page);
    await expect(plain(page)).toBeChecked();
    const before = await readAppearance(page);
    const appearanceWrites: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() !== 'GET' &&
        new URL(request.url()).pathname.startsWith('/api/appearance')
      ) {
        appearanceWrites.push(request.url());
      }
    });

    // When
    await themeRadio(page, 'Dark').check();

    // Then
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(
      await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? '{}') as unknown,
        DEVICE_PREFERENCES_KEY,
      ),
    ).toMatchObject({ theme: 'dark' });

    // When
    await page.reload();

    // Then
    await expect(themeRadio(page, 'Dark')).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // When
    await themeRadio(page, 'Light').check();

    // Then
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // When
    await themeRadio(page, 'System').check();

    // Then
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    expect(appearanceWrites).toEqual([]);
    expect(await readAppearance(page)).toEqual(before);
  });

  test('a device theme stays on that device while the household background is shared', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    await openSettings(page);
    const housemate = await openPersonaPage(syncPair(testInfo).alex);
    await openSettings(housemate);

    // When
    await themeRadio(page, 'Dark').check();
    await seasonal(page).click();

    // Then
    await expect(seasonal(page)).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await housemate.reload();
    await expect(seasonal(housemate)).toBeChecked();
    await expect(themeRadio(housemate, 'System')).toBeChecked();
    await expect(housemate.locator('html')).not.toHaveAttribute('data-theme');
  });

  test('device theme can be changed while offline', async ({ page }) => {
    // Given
    await openSettings(page);
    await expect(plain(page)).toBeChecked();
    await page.context().setOffline(true);

    // When
    await themeRadio(page, 'Dark').check();

    // Then
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(themeRadio(page, 'Dark')).toBeChecked();
    await expect(offlineProblem(page)).toHaveCount(0);
  });

  test('member saves Seasonal and Plain for the household and a housemate sees them', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    await openSettings(page);
    await expect(plain(page)).toBeChecked();
    const housemate = await openPersonaPage(syncPair(testInfo).alex);
    await openSettings(housemate);
    await expect(plain(housemate)).toBeChecked();

    // When
    await seasonal(page).click();

    // Then
    await expect(seasonal(page)).toBeChecked();
    expect((await readAppearance(page)).background.mode).toBe('seasonal');
    await page.reload();
    await expect(seasonal(page)).toBeChecked();
    await housemate.reload();
    await expect(seasonal(housemate)).toBeChecked();

    // When
    await plain(page).click();

    // Then
    await expect(plain(page)).toBeChecked();
    expect((await readAppearance(page)).background.mode).toBe('plain');
    await housemate.reload();
    await expect(plain(housemate)).toBeChecked();
  });

  test('member uploads an image, which selects Uploaded and stays available after switching away', async ({
    page,
  }) => {
    // Given
    await openSettings(page);
    await expect(plain(page)).toBeChecked();

    // When
    const uploadResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/appearance/image' &&
        response.request().method() === 'PUT',
    );
    await uploadInput(page).setInputFiles({
      name: 'background.png',
      mimeType: 'image/png',
      buffer: PNG_16X12,
    });
    const uploadedResponse = await uploadResponse;
    const uploadedBody = (await uploadedResponse.json()) as ServerAppearance;
    expect(uploadedResponse.status()).toBe(200);
    expect(uploadedBody.background.mode).toBe('uploaded');
    expect(uploadedBody.background.imageId).not.toBeNull();

    // Then
    const saved = await readAppearance(page);
    expect(saved.background.mode).toBe('uploaded');
    expect(saved.background.imageId).not.toBeNull();
    await expect(uploaded(page)).toBeChecked();
    await expect(uploaded(page)).toBeEnabled();
    if (saved.background.imageId !== null) {
      await expectUploadedImageLoadsInBrowser(page, saved.background.imageId);
    }
    await expect(backgroundImage(page)).toHaveCount(1);

    // When
    await plain(page).click();
    await expect(plain(page)).toBeChecked();
    await uploaded(page).click();

    // Then
    await expect(uploaded(page)).toBeChecked();
    const reselected = await readAppearance(page);
    expect(reselected.background).toEqual(saved.background);
    await page.reload();
    await expect(uploaded(page)).toBeChecked();
  });

  test('member offline is refused a household change, and nothing is queued or sent on reconnect', async ({
    page,
  }) => {
    // Given
    await openSettings(page);
    await plain(page).check();
    await seasonal(page).click();
    await expect(seasonal(page)).toBeChecked();
    const before = await readAppearance(page);
    expect(before.background.mode).toBe('seasonal');
    await page.context().setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(page.locator('.sync-status__summary')).toContainText(
      'You are offline',
    );

    // When
    await plain(page).click();

    // Then
    await expect(offlineProblem(page)).toBeVisible();
    await expect(seasonal(page)).toBeChecked();
    await expect(page.getByText(/waiting to sync/)).toHaveCount(0);

    // When
    await uploadInput(page).setInputFiles({
      name: 'background.png',
      mimeType: 'image/png',
      buffer: PNG_16X12,
    });

    // Then
    await expect(offlineProblem(page)).toBeVisible();
    await expect(seasonal(page)).toBeChecked();

    // When
    await page.context().setOffline(false);
    await page.reload();

    // Then
    await expect(seasonal(page)).toBeChecked();
    await expect(offlineProblem(page)).toHaveCount(0);
    expect(await readAppearance(page)).toEqual(before);
  });

  test('member can reach and change the settings with the keyboard', async ({
    page,
  }) => {
    // Given
    await openSettings(page);
    await expect(plain(page)).toBeChecked();

    // When
    await tabTo(page, themeRadio(page, 'System'));
    await page.keyboard.press('ArrowDown');

    // Then
    await expect(themeRadio(page, 'Light')).toBeChecked();
    await expect(themeRadio(page, 'Light')).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // When
    await tabTo(page, plain(page));
    await page.keyboard.press('ArrowDown');

    // Then
    await expect(seasonal(page)).toBeChecked();
    await expect(seasonal(page)).toBeFocused();
    expect((await readAppearance(page)).background.mode).toBe('seasonal');
  });

  test('Settings page has no axe violations with the appearance controls', async ({
    page,
  }) => {
    // Given
    await openSettings(page);
    await expect(plain(page)).toBeChecked();

    // When
    // Then
    await expectNoAxeViolations(page);
  });

  for (const mode of ['uploaded', 'seasonal'] as const) {
    test.describe(`wide layout with ${mode} background`, () => {
      test.use({ ...wideContext, serviceWorkers: 'block' });

      test('hides the image on the wide layout, keeps the household choice, and shows it again when narrow', async ({
        page,
      }) => {
        // Given
        await openSettings(page);
        await expect(plain(page)).toBeEnabled();
        if (mode === 'uploaded') {
          await uploadInput(page).setInputFiles({
            name: 'background.png',
            mimeType: 'image/png',
            buffer: PNG_16X12,
          });
        } else {
          await seasonal(page).click();
        }
        const chosen = mode === 'uploaded' ? uploaded(page) : seasonal(page);
        await expect(chosen).toBeChecked();
        const saved = await readAppearance(page);
        expect(saved.background.mode).toBe(mode);
        const imageId = saved.background.imageId;
        if (mode === 'seasonal') {
          expect(
            await imageLoadsInBrowser(page, BACKGROUND_ASSET_URLS[0]!),
          ).not.toBeNull();
        } else if (imageId !== null) {
          await expectUploadedImageLoadsInBrowser(page, imageId);
        }

        // Then
        await expect(suppressedNotice(page)).toBeVisible();
        await expect(backgroundImage(page)).toHaveCount(0);

        // When
        const imageResponse =
          mode === 'uploaded' && imageId !== null
            ? page.waitForResponse(
                (response) =>
                  new URL(response.url()).pathname ===
                  `/api/appearance/images/${imageId}`,
              )
            : undefined;
        await page.setViewportSize({ width: NARROW_WIDTH, height: 800 });

        // Then
        expect(
          await page.evaluate(() => matchMedia('(min-width: 1024px)').matches),
        ).toBe(false);
        await expect(suppressedNotice(page)).toHaveCount(0);
        if (imageResponse) expect((await imageResponse).status()).toBe(200);
        expect((await readAppearance(page)).background.mode).toBe(mode);
        await expect(backgroundImage(page)).toHaveCount(1);
        await expect(suppressedNotice(page)).toHaveCount(0);
        await expect(chosen).toBeChecked();
        await expect(page.locator('.app-shell')).toHaveClass(
          /app-shell--decorated/,
        );

        // When
        await page.setViewportSize({ width: BREAKPOINT, height: 800 });

        // Then
        await expect(suppressedNotice(page)).toBeVisible();
        await expect(backgroundImage(page)).toHaveCount(0);
        await expect(chosen).toBeChecked();
        expect((await readAppearance(page)).background.mode).toBe(mode);
      });

      test('hides the image in the two-pane lists layout and restores it at narrow width', async ({
        page,
      }) => {
        // Given
        await openSettings(page);
        await expect(plain(page)).toBeEnabled();
        if (mode === 'uploaded') {
          await uploadInput(page).setInputFiles({
            name: 'background.png',
            mimeType: 'image/png',
            buffer: PNG_16X12,
          });
        } else {
          await seasonal(page).click();
        }
        const chosen = mode === 'uploaded' ? uploaded(page) : seasonal(page);
        await expect(chosen).toBeChecked();
        const saved = await readAppearance(page);
        expect(saved.background.mode).toBe(mode);
        const imageId = saved.background.imageId;
        if (mode === 'seasonal') {
          expect(
            await imageLoadsInBrowser(page, BACKGROUND_ASSET_URLS[0]!),
          ).not.toBeNull();
        } else if (imageId !== null) {
          await expectUploadedImageLoadsInBrowser(page, imageId);
        }

        // When
        await page.goto('/lists');

        // Then
        await expect(
          page.getByRole('heading', { level: 1, name: 'Select a list' }),
        ).toBeVisible();
        await expect(backgroundImage(page)).toHaveCount(0);

        // When
        const imageResponse =
          mode === 'uploaded' && imageId !== null
            ? page.waitForResponse(
                (response) =>
                  new URL(response.url()).pathname ===
                  `/api/appearance/images/${imageId}`,
              )
            : undefined;
        await page.setViewportSize({ width: NARROW_WIDTH, height: 800 });

        // Then
        expect(
          await page.evaluate(() => matchMedia('(min-width: 1024px)').matches),
        ).toBe(false);
        await expect(suppressedNotice(page)).toHaveCount(0);
        if (imageResponse) expect((await imageResponse).status()).toBe(200);
        await expect(backgroundImage(page)).toHaveCount(1);
        expect((await readAppearance(page)).background.mode).toBe(mode);
      });
    });
  }
});

test.describe('Appearance settings of a household with no uploaded image @TEST', () => {
  // This household is never written to, so it never retains an image.
  test('member cannot choose Uploaded image until an image is uploaded', async ({
    page,
  }, testInfo) => {
    // Given
    await signIn(page, emptyStatePersona(testInfo));

    // When
    await openSettings(page);

    // Then
    await expect(plain(page)).toBeChecked();
    await expect(uploaded(page)).toBeDisabled();
    await expect(uploaded(page)).toHaveAccessibleDescription(
      'Upload an image to use the uploaded image option.',
    );
    await expect(page.getByLabel('Upload an image')).toBeEnabled();
    await expect(seasonal(page)).toBeEnabled();
    expect((await readAppearance(page)).background.imageId).toBeNull();
  });
});
