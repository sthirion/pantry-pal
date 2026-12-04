/** The live camera, fed by Chromium's fake capture device with a generated picture of an EAN-13 barcode. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { barcodeVideo } from './barcode-images.js';
import {
  cspViolationsFromNow,
  expectNoAxeViolations,
  expectReported,
  expectScannerControls,
  holdDecoder,
  mockedTest as base,
  openScanner,
  openScannerScreen,
  recordCspViolations,
  scanner,
} from './barcode-scanner-page.js';
import { expect } from './fixtures.js';

const EAN13 = '4006381333931';

// Overriding the worker's launch options gives this file its own browser, so the fake camera stays out of other specs.
const test = base.extend<object, object>({
  launchOptions: [
    async ({ launchOptions }, use, workerInfo) => {
      if (workerInfo.project.name !== 'chromium') {
        await use(launchOptions);
        return;
      }
      const folder = await mkdtemp(join(tmpdir(), 'pantry-pal-camera-'));
      const video = join(folder, 'ean13.y4m');
      await writeFile(video, barcodeVideo('ean_13', EAN13));
      await use({
        ...launchOptions,
        args: [
          ...(launchOptions.args ?? []),
          '--use-fake-device-for-media-stream',
          '--use-fake-ui-for-media-stream',
          `--use-file-for-fake-video-capture=${video}`,
        ],
      });
      await rm(folder, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
});

/** Keeps every stream the app gets from the camera, so the specs can check that its tracks were stopped. */
async function recordCameraStreams(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const streams: MediaStream[] = [];
    (window as unknown as { __streams: MediaStream[] }).__streams = streams;
    const devices = navigator.mediaDevices;
    const original = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      const stream = await original(constraints);
      streams.push(stream);
      return stream;
    };
  });
}

/** The state of every video track of every stream, in the order the app opened them. */
const trackStates = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (window as unknown as { __streams: MediaStream[] }).__streams.flatMap(
      (stream) => stream.getTracks().map((track) => track.readyState),
    ),
  );

test.describe('Barcode scanner: live camera @TEST', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'Only Chromium can feed its fake camera from a video file',
  );

  test.beforeEach(async ({ page }) => {
    await recordCameraStreams(page);
  });

  test('shopper scans a barcode with the camera, which is reported once and stops the camera', async ({
    page,
    baseURL,
  }) => {
    // Given
    await recordCspViolations(page);
    const requests: string[] = [];
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url());
    });
    await openScannerScreen(page);
    const ui = scanner(page);
    await expect(ui.last).toHaveText('');
    // Every text the caller's live region gets.
    await ui.last.evaluate((region) => {
      const texts: string[] = [];
      (window as unknown as { __texts: string[] }).__texts = texts;
      new MutationObserver(() => texts.push(region.textContent ?? '')).observe(
        region,
        { childList: true, characterData: true, subtree: true },
      );
    });

    const violations = await cspViolationsFromNow(page);

    // When
    await ui.test.click();

    // Then
    await expectReported(page, EAN13, 'camera');
    await expect(ui.test).toBeFocused();
    expect(await trackStates(page)).toEqual(['ended']);
    expect(
      await page.evaluate(
        () => (window as unknown as { __texts: string[] }).__texts,
      ),
    ).toEqual([`Last scanned: ${EAN13} (camera)`]);
    const origin = new URL(baseURL!).origin;
    expect(requests.filter((url) => new URL(url).origin !== origin)).toEqual(
      [],
    );
    expect(await violations()).toEqual([]);
    await expectNoAxeViolations(page);
  });

  test('closing the running camera with Close or Escape stops it and returns focus', async ({
    page,
  }) => {
    // Given: the decoder is held back, so the camera runs without detecting anything
    await holdDecoder(page);
    await openScannerScreen(page);
    const ui = scanner(page);
    await openScanner(page);
    await expect.poll(() => trackStates(page)).toEqual(['live']);
    await expect(ui.video).toHaveAttribute('aria-hidden', 'true');
    await expect
      .poll(() =>
        ui.video.evaluate((video) => (video as HTMLVideoElement).videoWidth),
      )
      .toBeGreaterThan(0);
    await expect(ui.error).toHaveCount(0);
    await expectScannerControls(page);
    await expectNoAxeViolations(page);

    // When
    await ui.close.click();

    // Then
    await expect(ui.dialog).toHaveCount(0);
    await expect(ui.test).toBeFocused();
    expect(await trackStates(page)).toEqual(['ended']);

    // When
    await openScanner(page);
    await expect.poll(() => trackStates(page)).toEqual(['ended', 'live']);
    await page.keyboard.press('Escape');

    // Then
    await expect(ui.dialog).toHaveCount(0);
    await expect(ui.test).toBeFocused();
    expect(await trackStates(page)).toEqual(['ended', 'ended']);
    await expect(ui.last).toHaveText('');
  });
});
