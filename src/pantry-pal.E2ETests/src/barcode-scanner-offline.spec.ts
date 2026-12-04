/** Offline scanning with the real server and the service worker; the photo path runs in both engines. */
import type { Page } from '@playwright/test';
import { barcodePhoto } from './barcode-images.js';
import {
  DECODER_CHUNK,
  DECODER_WASM,
  expectReported,
  openScanner,
  openScannerScreen,
  scanner,
} from './barcode-scanner-page.js';
import { expect, sam, signIn, test, waitForOfflineShell } from './journeys.js';

const EAN13 = '4006381333931';

/** The paths of the decoder files any cache of this device holds. */
async function cachedDecoderFiles(page: Page): Promise<string[]> {
  const paths = await page.evaluate(async () => {
    const found: string[] = [];
    for (const name of await caches.keys()) {
      const requests = await (await caches.open(name)).keys();
      found.push(...requests.map((request) => new URL(request.url).pathname));
    }
    return found;
  });
  return paths.filter(
    (path) => DECODER_CHUNK.test(path) || DECODER_WASM.test(path),
  );
}

async function openControlledScannerScreen(page: Page): Promise<void> {
  await signIn(page, sam);
  await openScannerScreen(page);
  await waitForOfflineShell(page);
}

async function reloadOffline(page: Page): Promise<void> {
  await page.context().setOffline(true);
  await page.reload();
  await expect(scanner(page).test).toBeVisible();
}

test.describe('Barcode scanner: offline @TEST', () => {
  test('shopper can scan offline after using the scanner once online', async ({
    page,
  }) => {
    // Given
    await openControlledScannerScreen(page);
    const ui = scanner(page);
    await openScanner(page);
    await ui.photo.setInputFiles(barcodePhoto('ean_8', '96385074'));
    await expectReported(page, '96385074', 'photo');
    // The `.wasm` is fetched, not loaded as a script, so the offline shell wait does not cover it.
    await expect
      .poll(async () => (await cachedDecoderFiles(page)).sort())
      .toEqual([
        expect.stringMatching(DECODER_CHUNK),
        expect.stringMatching(DECODER_WASM),
      ]);

    // When
    await reloadOffline(page);
    await openScanner(page);
    await ui.photo.setInputFiles(barcodePhoto('ean_13', EAN13));

    // Then
    await expectReported(page, EAN13, 'photo');
  });

  test('an online visit drops files of earlier deployments and keeps the decoder', async ({
    page,
  }) => {
    // Given
    await openControlledScannerScreen(page);
    await openScanner(page);
    await scanner(page).photo.setInputFiles(barcodePhoto('ean_8', '96385074'));
    await expectReported(page, '96385074', 'photo');
    await expect
      .poll(async () => (await cachedDecoderFiles(page)).length)
      .toBe(2);
    const decoder = (await cachedDecoderFiles(page)).sort();
    const stale = '/assets/barcode-decoder-earlier1.js';
    await page.evaluate(async (path) => {
      const cache = await caches.open('pantry-pal-shell-v1');
      await cache.put(path, new Response('an earlier build'));
    }, stale);
    expect(await cachedDecoderFiles(page)).toContain(stale);

    // When
    await page.reload();

    // Then
    await expect
      .poll(async () => (await cachedDecoderFiles(page)).sort())
      .toEqual(decoder);
  });

  test('shopper who never used the scanner can only type the number offline', async ({
    page,
  }) => {
    // Given
    await openControlledScannerScreen(page);
    expect(await cachedDecoderFiles(page)).toEqual([]);
    await reloadOffline(page);
    const ui = scanner(page);

    // When
    await openScanner(page);

    // Then
    await expect(ui.error).toHaveText(/^The scanner is not available/);
    await expect(ui.photo).toBeDisabled();

    // When
    await ui.manualInput.fill(EAN13);
    await ui.manualSubmit.click();

    // Then
    await expectReported(page, EAN13, 'manual');
  });
});
