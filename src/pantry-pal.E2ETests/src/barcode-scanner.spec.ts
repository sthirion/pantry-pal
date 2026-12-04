import { barcodePhoto, blankPhoto, brokenPhoto } from './barcode-images.js';
import type { Symbology } from './barcode-images.js';
import {
  DECODER_CHUNK,
  DECODER_WASM,
  cspViolationsFromNow,
  expectNoAxeViolations,
  expectReported,
  expectScannerControls,
  holdDecoder,
  isDecoderRequest,
  mockedTest as test,
  openScanner,
  openScannerScreen,
  recordCspViolations,
  scanner,
  stubCamera,
} from './barcode-scanner-page.js';
import { expect, openMarketList } from './fixtures.js';
import { expectVisibleFocus, tabTo } from './journeys.js';

const EAN13 = '4006381333931';
const EAN8 = '96385074';

// The live camera is covered in barcode-scanner-camera.spec.ts; here it is stubbed so both engines behave alike.
test.describe('Barcode scanner: settings screen and keyboard @TEST', () => {
  test('keyboard user can open the scanner, tab through it and close it with Escape', async ({
    page,
  }) => {
    // Given
    await stubCamera(page, 'NotFoundError');
    await openScannerScreen(page);
    const ui = scanner(page);
    await expect(page.getByRole('heading', { name: 'Scanner' })).toBeVisible();
    await expect(ui.last).toHaveRole('status');
    await expect(ui.last).toHaveText('');

    // When
    await tabTo(page, ui.test);
    await page.keyboard.press('Enter');

    // Then
    await expect(ui.dialog).toHaveAccessibleName('Scan a barcode');
    await expect(ui.close).toBeFocused();
    await page.keyboard.press('Tab');
    await expectVisibleFocus(ui.photo);
    await page.keyboard.press('Tab');
    await expectVisibleFocus(ui.manualInput);
    await page.keyboard.press('Tab');
    await expectVisibleFocus(ui.manualSubmit);
    await page.keyboard.press('Tab');
    await expect(ui.test).not.toBeFocused();
    expect(
      await ui.dialog.evaluate(
        (dialog) =>
          document.activeElement === document.body ||
          dialog.contains(document.activeElement),
      ),
      'focus stays out of the page behind the modal dialog',
    ).toBe(true);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(ui.dialog).toHaveCount(0);
    await expectVisibleFocus(ui.test);
    await expect(ui.last).toHaveText('');
  });

  test('keyboard user sees inline errors and then reports a typed number', async ({
    page,
  }) => {
    // Given
    await stubCamera(page, 'NotAllowedError');
    await openScannerScreen(page);
    const ui = scanner(page);
    await tabTo(page, ui.test);
    await page.keyboard.press('Enter');
    await tabTo(page, ui.manualInput);

    // When
    await page.keyboard.press('Enter');

    // Then
    await expect(ui.manualInput).toHaveAttribute('aria-invalid', 'true');
    await expect(ui.manualInput).toHaveAccessibleDescription(
      'Enter a barcode number.',
    );

    // When
    await page.keyboard.type('4006381333932');
    await page.keyboard.press('Enter');

    // Then
    await expect(ui.manualInput).toHaveAccessibleDescription(
      'That is not a valid barcode number. Check the digits under the bars.',
    );
    await expect(ui.dialog.getByRole('alert')).toHaveCount(2);
    await expect(ui.last).toHaveText('');
    await expectNoAxeViolations(page);

    // When
    await ui.manualInput.press('ControlOrMeta+a');
    await page.keyboard.type(` ${EAN13} `);
    await page.keyboard.press('Enter');

    // Then
    await expectReported(page, EAN13, 'manual');
    await expect(ui.test).toBeFocused();
    await expectNoAxeViolations(page);
  });

  test('closing without a result keeps the previously reported number', async ({
    page,
  }) => {
    // Given
    await stubCamera(page, 'NotFoundError');
    await openScannerScreen(page);
    const ui = scanner(page);
    await openScanner(page);
    await ui.manualInput.fill(EAN8);
    await ui.manualSubmit.click();
    await expectReported(page, EAN8, 'manual');

    // When
    await openScanner(page);
    await ui.close.click();

    // Then
    await expect(ui.dialog).toHaveCount(0);
    await expect(ui.test).toBeFocused();
    await expect(ui.last).toHaveText(`Last scanned: ${EAN8} (manual)`);
  });

  test('signed-out visitor is redirected to sign in', async ({ page, api }) => {
    // Given
    api.signedIn = false;

    // When
    await page.goto('/settings/scanner');

    // Then
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
});

test.describe('Barcode scanner: camera problems @TEST', () => {
  const problems: ReadonlyArray<{
    condition: string;
    errorName: string | null;
    message: RegExp;
  }> = [
    {
      condition: 'permission is denied',
      errorName: 'NotAllowedError',
      message: /^Camera access was denied/,
    },
    {
      condition: 'there is no camera',
      errorName: 'NotFoundError',
      message: /^No camera was found/,
    },
    {
      condition: 'the camera is in use',
      errorName: 'NotReadableError',
      message: /^The camera could not be started/,
    },
    {
      condition: 'the browser has no camera API',
      errorName: null,
      message: /^This browser cannot open the camera here/,
    },
  ];

  for (const { condition, errorName, message } of problems) {
    test(`shopper gets a message and both fallbacks when ${condition}`, async ({
      page,
    }) => {
      // Given
      await stubCamera(page, errorName);
      await openScannerScreen(page);
      const ui = scanner(page);

      // When
      await openScanner(page);

      // Then
      await expect(ui.error).toHaveRole('alert');
      await expect(ui.error).toHaveText(message);
      await expect(ui.video).toHaveCount(0);
      await expect(ui.photo).toBeEnabled();
      await expect(ui.manualInput).toBeEnabled();
      await expectScannerControls(page);
      await expectNoAxeViolations(page);
    });
  }
});

test.describe('Barcode scanner: photos and the decoder @TEST', () => {
  test.beforeEach(async ({ page }) => {
    await stubCamera(page, 'NotFoundError');
  });

  const photos: ReadonlyArray<{
    label: string;
    symbology: Symbology;
    code: string;
    value: string;
  }> = [
    { label: 'EAN-13', symbology: 'ean_13', code: EAN13, value: EAN13 },
    { label: 'EAN-8', symbology: 'ean_8', code: EAN8, value: EAN8 },
    {
      label: 'UPC-A',
      symbology: 'upc_a',
      code: '036000291452',
      value: '0036000291452',
    },
    // The decoder returns the expanded form; the app reports the 8 digits printed under the bars.
    { label: 'UPC-E', symbology: 'upc_e', code: '04252614', value: '04252614' },
  ];

  for (const { label, symbology, code, value } of photos) {
    test(`shopper can scan a ${label} barcode from a photo`, async ({
      page,
    }) => {
      // Given
      await openScannerScreen(page);
      await openScanner(page);

      // When
      await scanner(page).photo.setInputFiles(barcodePhoto(symbology, code));

      // Then
      await expectReported(page, value, 'photo');
      await expect(scanner(page).test).toBeFocused();
    });
  }

  test('shopper can retry after photos that cannot be read', async ({
    page,
  }) => {
    // Given
    await openScannerScreen(page);
    await openScanner(page);
    const ui = scanner(page);
    const unreadable = [
      blankPhoto(),
      blankPhoto(),
      brokenPhoto(),
      barcodePhoto('ean_13', '4006381333932'),
    ];

    for (const file of unreadable) {
      // When
      await ui.photo.setInputFiles(file);

      // Then
      await expect(ui.photoError).toHaveText(
        /^No barcode could be read from that photo/,
      );
      await expect(ui.photo).toHaveValue('');
      await expect(ui.last).toHaveText('');
    }

    // When
    await ui.photo.setInputFiles(barcodePhoto('ean_13', EAN13));

    // Then
    await expectReported(page, EAN13, 'photo');
  });

  test('photo chosen while the decoder loads is read once it is ready', async ({
    page,
  }) => {
    // Given
    const release = await holdDecoder(page);
    await openScannerScreen(page);
    await openScanner(page);
    const ui = scanner(page);

    // When
    await ui.photo.setInputFiles(barcodePhoto('ean_13', EAN13));

    // Then
    await expect(
      ui.dialog.getByText('Preparing the scanner to read your photo…'),
    ).toBeVisible();

    // When
    release();

    // Then
    await expectReported(page, EAN13, 'photo');
  });

  test('shopper can still type the number when the decoder cannot be downloaded', async ({
    page,
  }) => {
    // Given
    await page.route(DECODER_WASM, (route) =>
      route.abort('internetdisconnected'),
    );
    await openScannerScreen(page);
    const ui = scanner(page);

    // When
    await openScanner(page);

    // Then
    await expect(ui.error).toHaveText(/^The scanner is not available/);
    await expect(ui.photo).toBeDisabled();
    await expect(ui.photoError).toHaveCount(0);
    await expectNoAxeViolations(page);

    // When
    await ui.manualInput.fill(EAN13);
    await ui.manualInput.press('Enter');

    // Then
    await expectReported(page, EAN13, 'manual');
  });

  test('decoder is downloaded only when the scanner opens, from the app itself and within the security policy', async ({
    page,
    baseURL,
  }) => {
    // Given
    await recordCspViolations(page);
    const requests: string[] = [];
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    await openMarketList(page);
    await openScannerScreen(page);
    const violations = await cspViolationsFromNow(page);
    expect(requests.filter(isDecoderRequest)).toEqual([]);
    const native = await page.evaluate(() => 'BarcodeDetector' in window);
    const wasm = native
      ? null
      : page.waitForResponse((response) =>
          DECODER_WASM.test(new URL(response.url()).pathname),
        );

    // When
    await openScanner(page);
    const wasmResponse = await wasm;
    await scanner(page).photo.setInputFiles(barcodePhoto('ean_13', EAN13));

    // Then
    await expectReported(page, EAN13, 'photo');
    if (wasmResponse) {
      const paths = requests.map((url) => new URL(url).pathname);
      expect(paths.filter((path) => DECODER_CHUNK.test(path))).toHaveLength(1);
      expect(wasmResponse.status()).toBe(200);
      expect(wasmResponse.headers()['content-type']).toBe('application/wasm');
      expect(wasmResponse.headers()['content-security-policy']).toContain(
        "script-src 'self' 'wasm-unsafe-eval'",
      );
    }
    const origin = new URL(baseURL!).origin;
    expect(requests.filter((url) => new URL(url).origin !== origin)).toEqual(
      [],
    );
    expect(await violations()).toEqual([]);

    // Control: the recorder does see a violation, so the empty list above means something.
    await page.evaluate(() => {
      new Image().src = 'https://blocked.invalid/pixel.png';
    });
    await expect.poll(violations).toEqual([expect.stringMatching(/^img-src/)]);
  });
});
