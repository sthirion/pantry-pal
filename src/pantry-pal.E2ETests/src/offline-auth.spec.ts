import AxeBuilder from '@axe-core/playwright';
import type { Page, Request, Route } from '@playwright/test';
import type { Credentials } from './journeys.js';
import {
  addItem,
  crossOff,
  crossOffButton,
  expect,
  jo,
  openList,
  startWithList,
  seedItems,
  syncPair,
  tabTo,
  test,
  waitForOfflineShell,
  waitingToSync,
} from './journeys.js';

const SESSION_ERROR =
  'We could not check your sign-in status. Please try again.';
const SESSION_EXPIRED =
  'Session expired. Please go online to renew your session.';
const OFFLINE_SIGN_IN = 'You are offline. Connect to the internet to sign in.';
const GENERIC_SIGN_IN_ERROR = 'Something went wrong. Please try again.';
const DAY_MS = 86_400_000;

const signInHeading = (page: Page) =>
  page.getByRole('heading', { name: 'Sign in' });
const offlineIcon = (page: Page) =>
  page.getByRole('button', { name: 'Offline', exact: true });

/** Reads every record of one IndexedDB store of the app, as the page sees it. */
async function idbRecords(
  page: Page,
  store: 'outbox' | 'sessions',
): Promise<unknown[]> {
  return page.evaluate(
    (name) =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('pantry-pal');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const database = open.result;
          const request = database.transaction(name).objectStore(name).getAll();
          request.onsuccess = () => {
            database.close();
            resolve(request.result);
          };
          request.onerror = () => reject(request.error);
        };
      }),
    store,
  );
}

async function deleteCachedSession(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('pantry-pal');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction('sessions', 'readwrite');
          transaction.objectStore('sessions').clear();
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
  );
}

async function sessionExpiry(page: Page): Promise<number> {
  const [record] = (await idbRecords(page, 'sessions')) as Array<{
    me: { sessionExpiresAt: string };
  }>;
  return Date.parse(record!.me.sessionExpiresAt);
}

const isMeRequest = (url: string) => new URL(url).pathname === '/api/me';

/** Resolves when a session check was answered, with any status or a network failure. Start it before the trigger. */
function sessionCheckAnswered(page: Page): Promise<unknown> {
  return Promise.race([
    page.waitForResponse((response) => isMeRequest(response.url())),
    page.waitForEvent('requestfailed', (request) => isMeRequest(request.url())),
  ]);
}

/** The live items the server holds for a list, read as the page's signed-in user. */
async function serverListItems(
  page: Page,
  listId: string,
): Promise<Array<{ name: string; crossedOff: boolean }>> {
  const response = await page.request.get('/api/sync?since=0');
  const body = (await response.json()) as {
    items: Array<{
      listId: string;
      name: string;
      crossedOffAt: string | null;
      deletedAt: string | null;
    }>;
  };
  return body.items
    .filter((item) => item.listId === listId && item.deletedAt === null)
    .map((item) => ({
      name: item.name,
      crossedOff: item.crossedOffAt !== null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Signs in, creates a list with one item (`milk`) and leaves the page on it. */
async function startWithMilk(
  page: Page,
  persona: Credentials,
  prefix: string,
): Promise<{ listName: string; listId: string }> {
  const listName = await startWithList(page, persona, prefix);
  const listId = new URL(page.url()).pathname.split('/').pop() ?? '';
  await seedItems(page, [{ name: 'milk' }]);
  await expect(crossOffButton(page, 'milk')).toBeVisible();
  return { listName, listId };
}

async function goOffline(page: Page): Promise<void> {
  await page.context().setOffline(true);
  await expect(offlineIcon(page)).toBeVisible();
}

/** Fires the browser's offline and online events, which the app answers with a session check and a sync. */
async function cycleConnection(page: Page): Promise<void> {
  await page.context().setOffline(true);
  await page.context().setOffline(false);
}

/**
 * Persona goes offline and queues two changes (milk crossed off, eggs added), then the server session
 * is lost (cookies cleared, as after a revocation). Reconnecting is left to the test.
 */
async function queueChangesThenLoseSession(
  page: Page,
  persona: Credentials,
  prefix: string,
) {
  const list = await startWithMilk(page, persona, prefix);
  await goOffline(page);
  await crossOff(page, 'milk');
  await addItem(page, 'eggs');
  await expect(page.getByText('2 changes waiting to sync')).toBeVisible();
  await page.context().clearCookies();
  return list;
}

async function signInInPlace(
  page: Page,
  persona: Credentials,
  password = persona.password,
): Promise<void> {
  await page.getByLabel('Email').fill(persona.email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test.describe('Offline launch with a verified session @TEST', () => {
  test('sam sees the cached lists when reloading protected routes offline', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    const { listName } = await startWithMilk(page, sam, 'Offline launch');
    await waitForOfflineShell(page);
    await page.context().setOffline(true);

    // When
    await page.reload();

    // Then
    await expect(crossOffButton(page, 'milk')).toBeVisible();
    await expect(offlineIcon(page)).toBeVisible();
    await expect(signInHeading(page)).toHaveCount(0);
    await expect(page.getByText(SESSION_ERROR)).toHaveCount(0);

    // When
    await page.goto('/lists');

    // Then
    await expect(page.getByRole('link', { name: listName })).toBeVisible();
    await expect(offlineIcon(page)).toBeVisible();
    await expect(signInHeading(page)).toHaveCount(0);

    // When
    await page.goto('/manage-items');

    // Then
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(signInHeading(page)).toHaveCount(0);
    await expect(page.getByText(SESSION_ERROR)).toHaveCount(0);

    // When
    await page.goto('/settings/themes');

    // Then
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(offlineIcon(page)).toBeVisible();
    await expect(signInHeading(page)).toHaveCount(0);
    await expect(page.getByText(SESSION_ERROR)).toHaveCount(0);
  });

  test('a session that expires tomorrow does not block offline use', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    await startWithMilk(page, sam, 'Expires tomorrow');
    await waitForOfflineShell(page);
    const expiresAt = await sessionExpiry(page);
    await page.context().setOffline(true);
    await page.clock.install({ time: new Date(expiresAt - DAY_MS) });

    // When
    await page.reload();
    await page.clock.fastForward('03:00:00');

    // Then
    await expect(crossOffButton(page, 'milk')).toBeVisible();
    await expect(page.getByText(SESSION_EXPIRED)).toHaveCount(0);
    await expect(signInHeading(page)).toHaveCount(0);
  });
});

test.describe('Offline expiry @TEST', () => {
  test('the expiry screen replaces the app when the session ends offline and queued changes stay', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    await startWithMilk(page, sam, 'Offline expiry');
    await waitForOfflineShell(page);
    const expiresAt = await sessionExpiry(page);
    await goOffline(page);
    await crossOff(page, 'milk');
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();
    await page.clock.install({ time: new Date(expiresAt - 60_000) });
    await page.reload();
    await expect(
      crossOffButton(page, 'milk').or(
        page.getByRole('button', { name: 'Restore milk' }),
      ),
    ).toBeVisible();
    await expect(page.getByText(SESSION_EXPIRED)).toHaveCount(0);

    // When
    await page.clock.fastForward(61_000);

    // Then
    await expect(page.getByText(SESSION_EXPIRED)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Restore milk' }),
    ).toHaveCount(0);
    expect(await idbRecords(page, 'outbox')).toHaveLength(1);
    await tabTo(page, page.getByRole('button', { name: 'Try again' }));
  });
});

test.describe('Server unavailable is not a sign-in failure @TEST', () => {
  // Request interception does not see requests of a page a service worker controls in every browser.
  test.use({ serviceWorkers: 'block' });

  const outcomes: ReadonlyArray<{
    name: string;
    respond: (route: Route) => Promise<void>;
  }> = [
    { name: 'a network error', respond: (route) => route.abort('failed') },
    {
      name: 'HTTP 502',
      respond: (route) => route.fulfill({ status: 502, body: 'Bad Gateway' }),
    },
    {
      name: 'HTTP 503',
      respond: (route) => route.fulfill({ status: 503, body: 'Unavailable' }),
    },
    {
      name: 'HTTP 404',
      respond: (route) => route.fulfill({ status: 404, body: 'Not found' }),
    },
    {
      name: 'HTTP 200 with an HTML page body',
      respond: (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<html><body>Sign in to the Wi-Fi</body></html>',
        }),
    },
  ];

  for (const outcome of outcomes) {
    test(`sam keeps using the cached session when /api/me answers ${outcome.name}`, async ({
      page,
    }, testInfo) => {
      // Given
      const sam = syncPair(testInfo).sam;
      await startWithMilk(page, sam, 'Unavailable');
      const cachedBefore = await idbRecords(page, 'sessions');
      await page.route('**/api/me', (route) => outcome.respond(route));

      // When
      const answered = sessionCheckAnswered(page);
      await page.reload();
      await answered;

      // Then
      await expect(crossOffButton(page, 'milk')).toBeVisible();
      await expect(signInHeading(page)).toHaveCount(0);
      await expect(page.getByText(SESSION_ERROR)).toHaveCount(0);
      expect(await idbRecords(page, 'sessions')).toEqual(cachedBefore);
    });
  }

  test('without a cached session the could-not-check screen is shown instead of a redirect', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    await startWithMilk(page, sam, 'No cache');
    await deleteCachedSession(page);
    await page.route('**/api/me', (route) =>
      route.fulfill({ status: 503, body: 'Unavailable' }),
    );

    // When
    await page.reload();

    // Then
    await expect(page.getByText(SESSION_ERROR)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(signInHeading(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Cross off/ })).toHaveCount(
      0,
    );
  });

  test('a 403 from /api/me clears the cached session and stops every queued write', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    await startWithMilk(page, sam, 'No household');
    await goOffline(page);
    await crossOff(page, 'milk');
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();
    let writes = 0;
    await page.route('**/api/lists/**', (route) => {
      if (route.request().method() !== 'GET') writes += 1;
      return route.fulfill({ status: 503, body: 'Unavailable' });
    });
    await page.route('**/api/me', (route) =>
      route.fulfill({ status: 403, json: { error: 'forbidden' } }),
    );

    // When
    await page.context().setOffline(false);
    await expect(page.getByText(SESSION_ERROR)).toBeVisible();
    await expect.poll(() => idbRecords(page, 'sessions')).toHaveLength(0);
    const writesWhenBlocked = writes;
    const answered = sessionCheckAnswered(page);
    await cycleConnection(page);
    await answered;

    // Then
    expect(writes).toBe(writesWhenBlocked);
    expect(await idbRecords(page, 'sessions')).toHaveLength(0);
    expect(await idbRecords(page, 'outbox')).toHaveLength(1);
    await expect(signInHeading(page)).toHaveCount(0);
  });

  test('queued changes stay queued while the server answers 503 and sync once it recovers, without a prompt', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    const { listId } = await startWithMilk(page, sam, 'Reconnect 503');
    await goOffline(page);
    await crossOff(page, 'milk');
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();
    await page.route('**/api/**', (route) =>
      route.fulfill({ status: 503, body: 'Unavailable' }),
    );

    // When
    const answered = sessionCheckAnswered(page);
    await page.context().setOffline(false);
    await cycleConnection(page);
    await answered;

    // Then
    await expect(signInHeading(page)).toHaveCount(0);
    await expect(waitingToSync(page)).toBeVisible();
    expect(await idbRecords(page, 'outbox')).toHaveLength(1);

    // When
    await page.unroute('**/api/**');
    const checkedAgain = page.waitForResponse(
      (response) => isMeRequest(response.url()) && response.status() === 200,
    );
    await cycleConnection(page);

    // Then
    await checkedAgain;
    await expect
      .poll(() => serverListItems(page, listId), { timeout: 10_000 })
      .toEqual([{ name: 'milk', crossedOff: true }]);
    await expect(waitingToSync(page)).toHaveCount(0, { timeout: 10_000 });
    await expect(signInHeading(page)).toHaveCount(0);
  });
});

test.describe('Reconnecting @TEST', () => {
  test('changes made offline sync within 10 seconds of reconnecting, with no sign-in prompt', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    const { listId } = await startWithMilk(page, sam, 'Reconnect ok');
    await goOffline(page);
    await crossOff(page, 'milk');
    await addItem(page, 'eggs');
    await expect(page.getByText('2 changes waiting to sync')).toBeVisible();

    const sessionRefreshed = page.waitForResponse(
      (response) => isMeRequest(response.url()) && response.status() === 200,
    );

    // When
    await page.context().setOffline(false);

    // Then
    await sessionRefreshed;
    await expect
      .poll(() => serverListItems(page, listId), { timeout: 10_000 })
      .toEqual([
        { name: 'eggs', crossedOff: false },
        { name: 'milk', crossedOff: true },
      ]);
    await expect.poll(() => idbRecords(page, 'sessions')).toHaveLength(1);
    await expect(waitingToSync(page)).toHaveCount(0, { timeout: 10_000 });
    await expect(signInHeading(page)).toHaveCount(0);
    await expect(offlineIcon(page)).toHaveCount(0);
  });

  test('a lost session on reconnect asks the same user to sign in, keeps the changes, and syncs them after sign-in', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    const { listId } = await queueChangesThenLoseSession(page, sam, 'Revoked');

    // When
    await page.context().setOffline(false);

    // Then
    await expect(signInHeading(page)).toBeVisible();
    expect(await idbRecords(page, 'sessions')).toHaveLength(0);
    expect(await idbRecords(page, 'outbox')).toHaveLength(2);

    // When
    await signInInPlace(page, sam);

    // Then
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect
      .poll(() => serverListItems(page, listId), { timeout: 10_000 })
      .toEqual([
        { name: 'eggs', crossedOff: false },
        { name: 'milk', crossedOff: true },
      ]);
  });

  test('a wrong password after a lost session keeps the changes on the device unsent', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    const { listId } = await queueChangesThenLoseSession(
      page,
      sam,
      'Wrong password',
    );
    await page.context().setOffline(false);
    await expect(signInHeading(page)).toBeVisible();

    // When
    await signInInPlace(page, sam, 'not-the-password');

    // Then
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'Email or password is incorrect' }),
    ).toBeVisible();
    expect(await idbRecords(page, 'outbox')).toHaveLength(2);
    const samElsewhere = await openPersonaPage(sam);
    expect(await serverListItems(samElsewhere, listId)).toEqual([
      { name: 'milk', crossedOff: false },
    ]);
  });
});

test.describe('Live updates after an outage @TEST', () => {
  // Request interception does not see requests of a page a service worker controls in every browser.
  test.use({ serviceWorkers: 'block' });

  test('live updates resume through the event stream after the device comes back online', async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    // Playwright cannot close a stream that is already open, so the stream is routed from the start:
    // it ends at once while the page loads (the browser keeps retrying), fails during the outage,
    // and is passed through to the server once the device is back.
    let stream: 'ending' | 'failing' | 'live' = 'ending';
    await page.route('**/api/events', (route) => {
      if (stream === 'live') return route.continue();
      if (stream === 'failing') return route.abort('failed');
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'retry: 200\n\n',
      });
    });
    const { listName, listId } = await startWithMilk(page, sam, 'Live updates');
    const housemate = await openPersonaPage(sam);
    await openList(housemate, listName);
    await expect(crossOffButton(housemate, 'milk')).toBeVisible();
    const isEvents = (url: string) => new URL(url).pathname === '/api/events';
    const isSync = (url: string) => new URL(url).pathname === '/api/sync';

    // When the stream breaks while the device is offline
    stream = 'failing';
    const streamFailed = page.waitForEvent('requestfailed', (request) =>
      isEvents(request.url()),
    );
    await page.context().setOffline(true);
    await expect(offlineIcon(page)).toBeVisible();

    // Then the app's stream is down, and its retries fail
    await streamFailed;

    // When the device comes back online
    stream = 'live';
    let streamRequests = 0;
    let syncsInFlight = 0;
    let syncsStarted = 0;
    // WebKit reports no response for an open stream, so the new stream is recognised by its request.
    page.on('request', (request) => {
      if (isEvents(request.url())) streamRequests += 1;
      if (isSync(request.url())) {
        syncsInFlight += 1;
        syncsStarted += 1;
      }
    });
    const syncEnded = (request: Request) => {
      if (isSync(request.url())) syncsInFlight -= 1;
    };
    page.on('requestfinished', syncEnded);
    page.on('requestfailed', syncEnded);
    await page.context().setOffline(false);

    // Then a new stream request is opened and the reconnect pulls have finished
    await expect.poll(() => streamRequests).toBeGreaterThan(0);
    await expect.poll(() => syncsStarted).toBeGreaterThan(0);
    await expect.poll(() => syncsInFlight).toBe(0);
    await expect(offlineIcon(page)).toHaveCount(0);
    await expect(waitingToSync(page)).toHaveCount(0);

    // When a housemate changes the list, and this page is neither reloaded nor reconnected again
    let reloaded = false;
    page.on('framenavigated', () => (reloaded = true));
    const startedBeforePush = syncsStarted;
    await addItem(housemate, 'eggs');
    await expect
      .poll(() => serverListItems(housemate, listId))
      .toContainEqual({ name: 'eggs', crossedOff: false });

    // Then a pull that started after the push, which only the stream can trigger, shows the change
    await expect.poll(() => syncsStarted).toBeGreaterThan(startedBeforePush);
    await expect(crossOffButton(page, 'eggs')).toBeVisible();
    expect(reloaded).toBe(false);
  });
});

test.describe('A different user on the same device (online) @TEST', () => {
  test("jo sees only their own household and sam's queued changes are never sent", async ({
    page,
    openPersonaPage,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    const { listName, listId } = await queueChangesThenLoseSession(
      page,
      sam,
      'Hand over',
    );
    await page.context().setOffline(false);
    await expect(signInHeading(page)).toBeVisible();

    const samListWrites: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() !== 'GET' &&
        new URL(request.url()).pathname.startsWith(`/api/lists/${listId}`)
      ) {
        samListWrites.push(`${request.method()} ${request.url()}`);
      }
    });

    // When
    const joSynced = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/sync',
    );
    await signInInPlace(page, jo);
    await joSynced;
    const rechecked = sessionCheckAnswered(page);
    await cycleConnection(page);
    await rechecked;

    // Then
    await expect(page.getByRole('heading', { name: 'Lists' })).toBeVisible();
    await expect(page.getByRole('link', { name: listName })).toHaveCount(0);
    expect(samListWrites).toEqual([]);
    expect(
      (await idbRecords(page, 'outbox')).filter((entry) =>
        JSON.stringify(entry).includes(listId),
      ),
    ).toEqual([]);
    const samElsewhere = await openPersonaPage(sam);
    expect(await serverListItems(samElsewhere, listId)).toEqual([
      { name: 'milk', crossedOff: false },
    ]);
  });
});

test.describe('Signing out @TEST', () => {
  test('after signing out, launching the app offline shows the could-not-check screen and no lists', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    const { listName } = await startWithMilk(page, sam, 'Signed out');
    await waitForOfflineShell(page);
    await page
      .getByRole('button', { name: `Account menu for ${sam.name}` })
      .click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(signInHeading(page)).toBeVisible();
    await page.context().setOffline(true);

    // When
    await page.goto('/lists');

    // Then
    await expect(page.getByText(SESSION_ERROR)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByRole('link', { name: listName })).toHaveCount(0);
    await expect(signInHeading(page)).toHaveCount(0);
  });

  test('signing out while offline is refused and nothing is cleared', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    await startWithMilk(page, sam, 'Offline sign-out');
    await goOffline(page);
    await crossOff(page, 'milk');
    await expect(page.getByText('1 change waiting to sync')).toBeVisible();

    // When
    await page
      .getByRole('button', { name: `Account menu for ${sam.name}` })
      .click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();

    // Then
    await expect(
      page.getByRole('alert').filter({
        hasText:
          'Could not sign out. Local data was not cleared. Please try again.',
      }),
    ).toBeVisible();
    await expect(signInHeading(page)).toHaveCount(0);
    expect(await idbRecords(page, 'sessions')).toHaveLength(1);
    expect(await idbRecords(page, 'outbox')).toHaveLength(1);
  });
});

test.describe('Sign-in screen while offline @TEST', () => {
  test.use({ serviceWorkers: 'block' });

  test('submitting offline shows the offline alert, keeps the email and re-enables the button', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    await page.goto('/sign-in');
    await expect(signInHeading(page)).toBeVisible();
    await page.context().setOffline(true);

    // When
    await signInInPlace(page, sam);

    // Then
    await expect(
      page.getByRole('alert').filter({ hasText: OFFLINE_SIGN_IN }),
    ).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveValue(sam.email);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  test('sam can reach the fields and submit from the keyboard, and the alert passes axe', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    await page.goto('/sign-in');
    await expect(signInHeading(page)).toBeVisible();
    await page.context().setOffline(true);

    // When
    await tabTo(page, page.getByLabel('Email'));
    await page.keyboard.type(sam.email);
    await tabTo(page, page.getByLabel('Password'));
    await page.keyboard.type(sam.password);
    await page.keyboard.press('Enter');

    // Then
    const alert = page.getByRole('alert').filter({ hasText: OFFLINE_SIGN_IN });
    await expect(alert).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveValue(sam.email);
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test('a 502 while online shows the generic message, not the offline one', async ({
    page,
  }, testInfo) => {
    // Given
    const sam = syncPair(testInfo).sam;
    await page.goto('/sign-in');
    await page.route('**/api/auth/sign-in/email', (route) =>
      route.fulfill({ status: 502, body: 'Bad Gateway' }),
    );

    // When
    await signInInPlace(page, sam);

    // Then
    await expect(
      page.getByRole('alert').filter({ hasText: GENERIC_SIGN_IN_ERROR }),
    ).toBeVisible();
    await expect(page.getByText(OFFLINE_SIGN_IN)).toHaveCount(0);
    await expect(page.getByLabel('Email')).toHaveValue(sam.email);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });
});
