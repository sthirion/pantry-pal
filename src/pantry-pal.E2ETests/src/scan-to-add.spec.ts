/**
 * Story 84: the header scanner. A scan adds, crosses off or restores an item on the open list, or saves the name to
 * Manage items; an unknown barcode asks for a name first. The camera is replaced by one that always fails, so the
 * scanner is driven through its typed-number field, and everything talks to the real API.
 */
import { randomInt } from 'node:crypto';
import type { Page, TestInfo } from '@playwright/test';
import {
  expectNoAxeViolations,
  expectReported,
  openScanner,
  scanner,
} from './barcode-scanner-page.js';
import {
  addItem,
  crossOffButton,
  deleteItem,
  expect,
  openSignedInPage,
  restoreButton,
  serverItems,
  startWithList,
  syncPair,
  test,
  uniqueName,
  waitingToSync,
} from './journeys.js';

const SWITCH_LABEL = 'Scan with the header button';

const header = (page: Page) => page.getByTestId('header-scanner');
const hint = (page: Page) => page.getByTestId('scanner-hint');
const outcome = (page: Page) => page.getByTestId('scan-outcome');
const failure = (page: Page) => page.getByTestId('scan-failure');
const prompt = (page: Page) => page.getByTestId('scan-name-prompt');
const scannerSwitch = (page: Page) =>
  page.getByRole('switch', { name: SWITCH_LABEL });

/** A valid EAN-13 that no other test or run uses, so a pairing is always new to the household. */
function newBarcode(): string {
  const body = `4${String(randomInt(0, 1e11)).padStart(11, '0')}`;
  const sum = [...body].reduce(
    (total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3),
    0,
  );
  return `${body}${(10 - (sum % 10)) % 10}`;
}

/** Every camera request fails like a missing camera, and the requests are counted. */
async function stubCountingCamera(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = window as unknown as { __cameraRequests: number };
    state.__cameraRequests = 0;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => {
          state.__cameraRequests += 1;
          return Promise.reject(new DOMException('stubbed', 'NotFoundError'));
        },
      },
    });
  });
}

const cameraRequests = (page: Page): Promise<number> =>
  page.evaluate(
    () => (window as unknown as { __cameraRequests: number }).__cameraRequests,
  );

async function setScannerSwitch(page: Page): Promise<void> {
  await page.goto('/settings/scanner');
  await scannerSwitch(page).check();
  await expect(header(page)).toHaveAttribute('aria-disabled', 'false');
}

/** Signs in as the worker's own household member, opens a fresh list and (by default) turns the scanner on. */
async function startScanning(
  page: Page,
  testInfo: TestInfo,
  enabled = true,
): Promise<{ listName: string; listUrl: string }> {
  await stubCountingCamera(page);
  const listName = await startWithList(page, syncPair(testInfo).sam, 'Scan');
  const listUrl = page.url();
  if (enabled) {
    await setScannerSwitch(page);
    await page.goto(listUrl);
    await expect(page.getByRole('heading', { name: listName })).toBeVisible();
  }
  return { listName, listUrl };
}

/** Playwright treats `aria-disabled` as not actionable, so the (focusable, clickable) greyed icon needs a forced click. */
async function pressDisabledIcon(page: Page): Promise<void> {
  await header(page).click({ force: true });
}

async function openHeaderScanner(page: Page): Promise<void> {
  await header(page).click();
  await expect(scanner(page).dialog).toBeVisible();
  // The stubbed camera always fails; once that is shown the scanner has finished starting and keeps typed digits.
  await expect(scanner(page).error).toBeVisible();
}

async function scanCode(page: Page, code: string): Promise<void> {
  await scanner(page).manualInput.fill(code);
  await scanner(page).manualSubmit.click();
}

async function nameProduct(page: Page, name: string): Promise<void> {
  await prompt(page).getByLabel('Item name').fill(name);
  await prompt(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(prompt(page)).toHaveCount(0);
}

/** Scans an unknown barcode and names it; the scanner must be open. */
async function pairProduct(
  page: Page,
  code: string,
  name: string,
  expected: string,
): Promise<void> {
  await scanCode(page, code);
  await expect(prompt(page)).toBeVisible();
  await nameProduct(page, name);
  await expect(outcome(page)).toHaveText(expected);
}

async function closeScanner(page: Page): Promise<void> {
  await scanner(page).close.click();
  await expect(scanner(page).dialog).toHaveCount(0);
}

/** The name the server holds for `code` in the signed-in household, or null. */
async function serverPairing(page: Page, code: string): Promise<string | null> {
  const me = (await (await page.request.get('/api/me')).json()) as {
    household: { id: string };
  };
  const response = await page.request.get(`/api/barcodes/${code}`, {
    headers: { 'X-Pantry-Household': me.household.id },
  });
  if (response.status() !== 200) return null;
  return ((await response.json()) as { pairing: { name: string } }).pairing
    .name;
}

async function savedSuggestionNames(page: Page): Promise<string[]> {
  const response = await page.request.get('/api/suggestions');
  const body = (await response.json()) as {
    suggestions: Array<{ name: string }>;
  };
  return body.suggestions.map((suggestion) => suggestion.name);
}

test.describe('Header scanner: the setting @TEST', () => {
  test('scanner is off by default, explains how to turn it on, and asks for no camera', async ({
    page,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo, false);

    // When
    await expect(header(page)).toHaveAttribute('aria-disabled', 'true');
    await pressDisabledIcon(page);

    // Then
    await expect(hint(page)).toBeVisible();
    await expect(hint(page)).toContainText(
      'The scanner can be enabled in settings.',
    );
    await expect(
      hint(page).getByRole('link', { name: 'Open scanner settings' }),
    ).toHaveAttribute('href', '/settings/scanner');
    await expect(scanner(page).dialog).toHaveCount(0);
    expect(await cameraRequests(page)).toBe(0);
  });

  test('message closes by itself, never stacks, and Escape returns focus to the icon', async ({
    page,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo, false);
    await pressDisabledIcon(page);
    await expect(hint(page)).toBeVisible();

    // When
    await pressDisabledIcon(page);

    // Then
    await expect(hint(page)).toHaveCount(1);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(hint(page)).toHaveCount(0);
    await expect(header(page)).toBeFocused();

    // When
    await pressDisabledIcon(page);
    await expect(hint(page)).toBeVisible();

    // Then
    await expect(hint(page)).toHaveCount(0, { timeout: 9000 });
  });

  test('shopper follows the message to Settings, turns the scanner on without a reload, and it stays on after one', async ({
    page,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo, false);
    await pressDisabledIcon(page);

    // When
    await hint(page)
      .getByRole('link', { name: 'Open scanner settings' })
      .click();

    // Then
    await expect(page).toHaveURL(/\/settings\/scanner$/);
    await expect(hint(page)).toHaveCount(0);
    await expect(scannerSwitch(page)).not.toBeChecked();

    // When
    await scannerSwitch(page).check();

    // Then
    await expect(header(page)).toHaveAttribute('aria-disabled', 'false');

    // When
    await page.reload();

    // Then
    await expect(scannerSwitch(page)).toBeChecked();
    await expect(header(page)).toHaveAttribute('aria-disabled', 'false');
    await header(page).click();
    await expect(scanner(page).dialog).toBeVisible();
  });

  test('the setting belongs to the device: a second browser profile still has the scanner off', async ({
    page,
    browser,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo);

    // When
    const other = await openSignedInPage(
      browser,
      syncPair(testInfo).sam,
      testInfo.project.use,
    );

    // Then
    await expect(header(other)).toHaveAttribute('aria-disabled', 'true');
    await other.context().close();
  });

  test('Test the scanner still reports a number and changes nothing while the setting is off', async ({
    page,
  }, testInfo) => {
    // Given
    const code = newBarcode();
    const { listName } = await startScanning(page, testInfo, false);
    await page.goto('/settings/scanner');

    // When
    await openScanner(page);
    await scanner(page).manualInput.fill(code);
    await scanner(page).manualSubmit.click();

    // Then
    await expectReported(page, code, 'manual');
    await expect(prompt(page)).toHaveCount(0);
    await page.goto('/lists');
    await expect(page.getByRole('link', { name: listName })).toBeVisible();
    expect(await serverPairing(page, code)).toBeNull();
  });
});

test.describe('Header scanner: scanning with a list open @TEST', () => {
  test('shopper cancels naming an unknown barcode, then names it and it is added to the list', async ({
    page,
  }, testInfo) => {
    // Given
    const { listName } = await startScanning(page, testInfo);
    const code = newBarcode();
    const name = uniqueName('Oat milk');
    await openHeaderScanner(page);

    // When
    await scanCode(page, code);

    // Then
    await expect(prompt(page)).toBeVisible();
    await expect(prompt(page).getByLabel('Item name')).toBeFocused();
    await expect(
      prompt(page).getByText(`Barcode ${code} is not paired with an item yet.`),
    ).toBeVisible();

    // When
    await prompt(page)
      .getByRole('button', { name: 'Cancel', exact: true })
      .click();

    // Then
    await expect(prompt(page)).toHaveCount(0);
    await expect(scanner(page).dialog).toBeVisible();
    await expect(outcome(page)).toHaveText('');
    expect(await serverPairing(page, code)).toBeNull();

    // When
    await scanCode(page, code);
    await expect(prompt(page)).toBeVisible();
    await nameProduct(page, name);

    // Then
    await expect(outcome(page)).toHaveText(`Added "${name}" to ${listName}.`);
    await expect(scanner(page).dialog).toBeVisible();
    await closeScanner(page);
    await expect(crossOffButton(page, name)).toBeVisible();
    await expect.poll(() => serverPairing(page, code)).toBe(name);
    await expect
      .poll(() => serverItems(page))
      .toContainEqual({ name, crossedOff: false });
  });

  test('shopper scans paired products in a row: each is crossed off or restored and confirmed in order', async ({
    page,
  }, testInfo) => {
    // Given
    const { listName } = await startScanning(page, testInfo);
    const [codeA, codeB] = [newBarcode(), newBarcode()];
    const [nameA, nameB] = [uniqueName('Apples'), uniqueName('Bananas')];
    await openHeaderScanner(page);
    await pairProduct(page, codeA, nameA, `Added "${nameA}" to ${listName}.`);
    await pairProduct(page, codeB, nameB, `Added "${nameB}" to ${listName}.`);

    // When
    await scanCode(page, codeA);

    // Then
    await expect(outcome(page)).toHaveText(
      `Crossed off "${nameA}" on ${listName}.`,
    );

    // When
    await scanCode(page, codeB);

    // Then
    await expect(outcome(page)).toHaveText(
      `Crossed off "${nameB}" on ${listName}.`,
    );

    // When
    await scanCode(page, codeA);

    // Then
    await expect(outcome(page)).toHaveText(
      `Restored "${nameA}" on ${listName}.`,
    );
    await expect(scanner(page).dialog).toBeVisible();
    await expect(prompt(page)).toHaveCount(0);
    await closeScanner(page);
    await expect(crossOffButton(page, nameA)).toBeVisible();
    await expect(restoreButton(page, nameB)).toBeVisible();
  });

  test('a paired product that is not on the list is added and no other item changes', async ({
    page,
  }, testInfo) => {
    // Given
    const { listName } = await startScanning(page, testInfo);
    const code = newBarcode();
    const name = uniqueName('Rice');
    const other = uniqueName('Salt');
    await addItem(page, other);
    await openHeaderScanner(page);
    await pairProduct(page, code, name, `Added "${name}" to ${listName}.`);
    await closeScanner(page);
    await deleteItem(page, name);
    await openHeaderScanner(page);

    // When
    await scanCode(page, code);

    // Then
    await expect(outcome(page)).toHaveText(`Added "${name}" to ${listName}.`);
    await closeScanner(page);
    await expect(crossOffButton(page, name)).toBeVisible();
    await expect(crossOffButton(page, other)).toBeVisible();
  });

  test('a blank or over-long name is rejected in the prompt and nothing is saved', async ({
    page,
  }, testInfo) => {
    // Given
    const { listName } = await startScanning(page, testInfo);
    const code = newBarcode();
    const name = uniqueName('Tea');
    await openHeaderScanner(page);
    await scanCode(page, code);
    await expect(prompt(page)).toBeVisible();
    const save = prompt(page).getByRole('button', {
      name: 'Save',
      exact: true,
    });

    // When
    await prompt(page).getByLabel('Item name').fill('   ');
    await save.click();

    // Then
    await expect(prompt(page).getByRole('alert')).toHaveText(
      'Enter a name of 1 to 200 characters.',
    );
    await expect(prompt(page)).toBeVisible();

    // When
    await prompt(page).getByLabel('Item name').fill('x'.repeat(201));
    await save.click();

    // Then
    await expect(prompt(page).getByRole('alert')).toBeVisible();
    await expect(prompt(page)).toBeVisible();
    expect(await serverPairing(page, code)).toBeNull();

    // When
    await nameProduct(page, name);

    // Then
    await expect(outcome(page)).toHaveText(`Added "${name}" to ${listName}.`);
  });

  test('typing an item in the add form works with the scanner on and the form has no scan button', async ({
    page,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo);
    const name = uniqueName('Pasta');

    // When
    await addItem(page, name);

    // Then
    await expect(crossOffButton(page, name)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Scan a product' }),
    ).toHaveCount(1);
    await expect(header(page)).toBeVisible();
  });
});

test.describe('Header scanner: no list open @TEST', () => {
  test('a scan on the Lists screen saves the name to Manage items and changes no list', async ({
    page,
  }, testInfo) => {
    // Given
    const { listName } = await startScanning(page, testInfo);
    const code = newBarcode();
    const name = uniqueName('Honey');
    await page.goto('/lists');
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await openHeaderScanner(page);

    // When
    await pairProduct(page, code, name, `Saved "${name}" to Manage items.`);
    await closeScanner(page);

    // Then
    await expect.poll(() => savedSuggestionNames(page)).toContain(name);
    await page.goto('/manage-items');
    await expect(
      page.getByRole('button', { name: `Delete ${name}`, exact: true }),
    ).toBeVisible();
    await page.goto('/lists');
    await page.getByRole('link', { name: listName }).click();
    await expect(crossOffButton(page, name)).toHaveCount(0);
  });

  test('scanning a saved product again in the same session says it is already saved and Manage items holds it once', async ({
    page,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo);
    const code = newBarcode();
    const name = uniqueName('Jam');
    await page.goto('/lists');
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await openHeaderScanner(page);
    await pairProduct(page, code, name, `Saved "${name}" to Manage items.`);
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect.poll(() => savedSuggestionNames(page)).toContain(name);

    // When
    await scanCode(page, code);

    // Then
    await expect(outcome(page)).toHaveText(`"${name}" is already saved.`);
    await expect(prompt(page)).toHaveCount(0);
    await expect(failure(page)).toHaveCount(0);
    await closeScanner(page);
    expect(
      (await savedSuggestionNames(page)).filter((saved) => saved === name),
    ).toHaveLength(1);
    await page.goto('/manage-items');
    await expect(
      page.getByRole('button', { name: `Delete ${name}`, exact: true }),
    ).toHaveCount(1);
  });

  test('a scan of a name that Manage items already knows says it is already saved', async ({
    page,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo);
    const name = uniqueName('Butter');
    await addItem(page, name);
    await page.goto('/lists');
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await openHeaderScanner(page);

    // When
    await pairProduct(page, newBarcode(), name, `"${name}" is already saved.`);

    // Then
    await expect(scanner(page).dialog).toBeVisible();
    await expect(failure(page)).toHaveCount(0);
  });
});

test.describe('Header scanner: offline @TEST', () => {
  test('shopper scans an unknown product offline and the pairing and item sync when back online', async ({
    page,
  }, testInfo) => {
    // Given
    const { listName } = await startScanning(page, testInfo);
    const code = newBarcode();
    const name = uniqueName('Yoghurt');
    await page.context().setOffline(true);
    await expect(
      page.getByRole('button', { name: 'Offline', exact: true }),
    ).toBeVisible();

    // When
    await openHeaderScanner(page);
    await pairProduct(page, code, name, `Added "${name}" to ${listName}.`);
    await closeScanner(page);

    // Then
    await expect(crossOffButton(page, name)).toBeVisible();
    await expect(waitingToSync(page)).toBeVisible();

    // When
    await page.context().setOffline(false);

    // Then
    await expect(waitingToSync(page)).toHaveCount(0);
    await expect.poll(() => serverPairing(page, code)).toBe(name);
    await expect
      .poll(() => serverItems(page))
      .toContainEqual({ name, crossedOff: false });
  });
});

test.describe('Header scanner: keyboard @TEST', () => {
  test('the name prompt keeps focus inside and Escape cancels it while the scanner stays open', async ({
    page,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo);
    await openHeaderScanner(page);
    await scanCode(page, newBarcode());
    await expect(prompt(page)).toBeVisible();
    await expect(prompt(page).getByLabel('Item name')).toBeFocused();

    // When
    for (let presses = 0; presses < 6; presses++) {
      await page.keyboard.press('Tab');
    }

    // Then
    expect(
      await prompt(page).evaluate((dialog) =>
        dialog.contains(document.activeElement),
      ),
    ).toBe(true);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(prompt(page)).toHaveCount(0);
    await expect(scanner(page).dialog).toBeVisible();
    await expect(failure(page)).toHaveCount(0);
  });

  test('keyboard user opens the disabled message with Enter and Space', async ({
    page,
  }, testInfo) => {
    // Given
    await startScanning(page, testInfo, false);
    await header(page).focus();

    // When
    await page.keyboard.press('Enter');

    // Then
    await expect(hint(page)).toBeVisible();
    await expect(scanner(page).dialog).toHaveCount(0);

    // When
    await page.keyboard.press('Escape');
    await expect(hint(page)).toHaveCount(0);
    await page.keyboard.press('Space');

    // Then
    await expect(hint(page)).toBeVisible();
    await expect(scanner(page).dialog).toHaveCount(0);
  });
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`Header scanner: accessibility in the ${colorScheme} theme @TEST`, () => {
    test.use({ colorScheme });

    test('Settings, the open message, the scanner and the name prompt have no axe violations', async ({
      page,
    }, testInfo) => {
      // Given
      await startScanning(page, testInfo, false);
      await page.goto('/settings/scanner');
      await expect(scannerSwitch(page)).toBeVisible();

      // Then
      await expectNoAxeViolations(page);

      // When
      await pressDisabledIcon(page);
      await expect(hint(page)).toBeVisible();
      // Focus inside the message pauses its 5-second timer while axe runs.
      await hint(page).getByRole('link').focus();

      // Then
      await expectNoAxeViolations(page);

      // When
      await scannerSwitch(page).check();
      await openHeaderScanner(page);

      // Then
      await expectNoAxeViolations(page);

      // When
      await scanCode(page, newBarcode());
      await expect(prompt(page)).toBeVisible();

      // Then
      await expectNoAxeViolations(page);

      // When
      await prompt(page)
        .getByRole('button', { name: 'Save', exact: true })
        .click();

      // Then
      await expect(prompt(page).getByRole('alert')).toBeVisible();
      await expectNoAxeViolations(page);
    });
  });
}
