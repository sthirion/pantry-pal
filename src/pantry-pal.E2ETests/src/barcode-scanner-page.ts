/** The Scanner settings screen and the browser-side recorders the barcode scanner specs share. */
import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { test as mockApiTest } from './fixtures.js';
import type { MockApi } from './fixtures.js';

/** The mocked-API test of `fixtures.ts`, with the mock installed even when a test does not name `api`. */
export const mockedTest = mockApiTest.extend<{ installedApi: MockApi }>({
  installedApi: [
    async ({ api }, use) => {
      await use(api);
    },
    { auto: true },
  ],
});

export const DECODER_CHUNK = /\/assets\/barcode-decoder-[\w-]+\.js$/;
export const DECODER_WASM = /\.wasm$/;
const MIN_TARGET = 44;

export const isDecoderRequest = (url: string): boolean => {
  const { pathname } = new URL(url);
  return DECODER_CHUNK.test(pathname) || DECODER_WASM.test(pathname);
};

export function scanner(page: Page) {
  return {
    test: page.getByTestId('scanner-test'),
    last: page.getByTestId('scanner-last'),
    dialog: page.getByTestId('scanner-dialog'),
    close: page.getByTestId('scanner-close'),
    video: page.getByTestId('scanner-video'),
    photo: page.getByTestId('scanner-photo'),
    photoError: page.getByTestId('scanner-photo-error'),
    error: page.getByTestId('scanner-error'),
    manualInput: page.getByTestId('scanner-manual-input'),
    manualSubmit: page.getByTestId('scanner-manual-submit'),
  };
}

export async function openScannerScreen(page: Page): Promise<void> {
  await page.goto('/settings/scanner');
  await expect(scanner(page).test).toBeVisible();
}

/**
 * Opens the scanner with the opener focused, so that focus has somewhere to return to: WebKit, like Safari, does not
 * focus a button that is clicked or tapped.
 */
export async function openScanner(page: Page): Promise<void> {
  await scanner(page).test.press('Enter');
  await expect(scanner(page).dialog).toBeVisible();
}

/** The screen's text after a result: the dialog is gone and the caller's live region announces the value. */
export async function expectReported(
  page: Page,
  value: string,
  source: 'camera' | 'photo' | 'manual',
): Promise<void> {
  const ui = scanner(page);
  await expect(ui.last).toHaveText(`Last scanned: ${value} (${source})`);
  await expect(ui.dialog).toHaveCount(0);
}

/** Replaces the camera before the app loads: every request fails with `errorName`, or the API is missing. */
export async function stubCamera(
  page: Page,
  errorName: string | null,
): Promise<void> {
  await page.addInitScript((name) => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value:
        name === null
          ? undefined
          : {
              getUserMedia: () =>
                Promise.reject(new DOMException('stubbed', name)),
            },
    });
  }, errorName);
}

/** Records every Content Security Policy violation of the page, from before the app's first script. */
export async function recordCspViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const violations: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = violations;
    document.addEventListener('securitypolicyviolation', (event) => {
      const { violatedDirective, blockedURI, sourceFile, lineNumber } = event;
      violations.push(
        `${violatedDirective} ${blockedURI} at ${sourceFile}:${lineNumber}:${event.columnNumber}`,
      );
    });
  });
}

export const cspViolations = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

/**
 * Waits for the screen to settle and returns a reader of the violations that fire from then on. Loading the app
 * already reports one: Zod probes `new Function` in the main bundle when it first parses, which is not the scanner's.
 */
export async function cspViolationsFromNow(
  page: Page,
): Promise<() => Promise<string[]>> {
  await page.waitForLoadState('networkidle');
  const earlier = (await cspViolations(page)).length;
  return async () => (await cspViolations(page)).slice(earlier);
}

/** Holds back the WebAssembly download until the returned function is called, so the decoder stays loading. */
export async function holdDecoder(page: Page): Promise<() => void> {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(DECODER_WASM, async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

export async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
}

/** Close, the photo input, the number field and "Use number" have a name and are at least 44 by 44 CSS pixels. */
export async function expectScannerControls(page: Page): Promise<void> {
  const ui = scanner(page);
  const controls: ReadonlyArray<[Locator, string]> = [
    [ui.close, 'Close'],
    [ui.photo, 'Take or choose a photo of a barcode'],
    [ui.manualInput, 'Barcode number'],
    [ui.manualSubmit, 'Use number'],
  ];
  for (const [control, name] of controls) {
    await expect(control).toHaveAccessibleName(name);
    const box = await control.boundingBox();
    expect(box?.height, `${name} height`).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(box?.width, `${name} width`).toBeGreaterThanOrEqual(MIN_TARGET);
  }
}
