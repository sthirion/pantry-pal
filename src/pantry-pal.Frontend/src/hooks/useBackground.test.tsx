import 'fake-indexeddb/auto';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_PREFERENCES_KEY,
  reloadDevicePreferences,
} from '../services/devicePreferences';
import { clearAllStores, db } from '../services/db';
import {
  IMAGE_ID,
  appearanceFetch,
  createAppearanceServer,
  installImageLoader,
  installObjectUrls,
  installViewport,
  removeObjectUrls,
  setOnline,
  type AppearanceServer,
} from '../test/appearanceBrowser';
import { useAppearance } from './useAppearance';
import { useBackground } from './useBackground';
import { BACKGROUND_ASSET_URLS } from '../services/backgroundAssets';

let server: AppearanceServer;
let fetchMock: ReturnType<typeof vi.fn>;

function Probe() {
  const appearance = useAppearance('u1');
  const { display, retry } = useBackground('u1', appearance);
  return (
    <>
      <output aria-label="kind">{display.kind}</output>
      <output aria-label="url">
        {display.kind === 'ready' ? display.url : ''}
      </output>
      <button type="button" onClick={retry}>
        retry
      </button>
    </>
  );
}

function renderProbe() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Probe />
    </QueryClientProvider>,
  );
}

const kind = () => screen.getByLabelText('kind').textContent;
const url = () => screen.getByLabelText('url').textContent;
const imageRequests = () =>
  server.requests.filter(({ path }) => path.includes('/images/'));
const at = (year: number, month: number, day: number, hour = 12, minute = 0) =>
  vi.setSystemTime(new Date(year, month - 1, day, hour, minute));

beforeEach(async () => {
  onlineManager.setOnline(true);
  await clearAllStores();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  at(2026, 6, 10);
  localStorage.clear();
  reloadDevicePreferences();
  server = createAppearanceServer();
  fetchMock = vi.fn(appearanceFetch(server));
  vi.stubGlobal('fetch', fetchMock);
  installViewport(375);
  installImageLoader();
  installObjectUrls();
});
afterEach(() => {
  onlineManager.setOnline(true);
  removeObjectUrls();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Plain and unknown states', () => {
  it('shows nothing for Plain', async () => {
    renderProbe();

    await waitFor(() => expect(server.requests).toHaveLength(1));
    expect(kind()).toBe('none');
  });

  it('shows nothing while the household appearance is not yet known', () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    renderProbe();

    expect(kind()).toBe('none');
  });

  it('shows nothing, and nothing protected, when the server answers 403', async () => {
    server.mode = 'seasonal';
    server.getStatus = 403;
    renderProbe();

    await waitFor(() => expect(server.requests).toHaveLength(1));
    expect(kind()).toBe('none');
  });
});

describe('Seasonal mode', () => {
  beforeEach(() => {
    server.mode = 'seasonal';
  });

  it('shows the climate background of the device’s hemisphere', async () => {
    renderProbe();

    await waitFor(() => expect(kind()).toBe('ready'));
    expect(url()).toBe(BACKGROUND_ASSET_URLS.spring);
  });

  it('shows the reversed season for the Southern Hemisphere, without changing the shared mode', async () => {
    localStorage.setItem(
      DEVICE_PREFERENCES_KEY,
      '{"hemisphere":"southern","hemisphereSource":"manual"}',
    );
    reloadDevicePreferences();
    renderProbe();

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.autumn));
    expect(server.mode).toBe('seasonal');
  });

  it('shows a shopping background during its window instead of the climate one', async () => {
    at(2026, 10, 28);
    renderProbe();

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.halloween));
  });

  it('shows the Christmas image during its window', async () => {
    at(2026, 11, 28);
    renderProbe();

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.christmas));
  });

  it('moves from one shopping window straight to the next at local midnight', async () => {
    at(2026, 10, 31, 23, 59);
    renderProbe();
    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.halloween));

    await act(() => vi.advanceTimersByTimeAsync(61_000));

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.thanksgiving));
  });

  it('returns to the climate background after a window with no successor', async () => {
    at(2026, 2, 14, 23, 59);
    renderProbe();
    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.valentines));

    await act(() => vi.advanceTimersByTimeAsync(61_000));

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.winter));
  });

  it('changes at the astronomical instant while the app stays open', async () => {
    vi.setSystemTime(Date.UTC(2026, 5, 21, 8, 24, 30));
    renderProbe();
    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.spring));

    await act(() => vi.advanceTimersByTimeAsync(31_000));

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.summer));
  });

  it('catches up on a boundary that passed while the app was hidden', async () => {
    at(2026, 10, 31);
    renderProbe();
    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.halloween));

    at(2026, 11, 2);
    act(() => document.dispatchEvent(new Event('visibilitychange')));

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.thanksgiving));
  });

  it('keeps working offline: seasonal images are bundled, so no image request is made', async () => {
    setOnline(false);
    onlineManager.setOnline(false);
    await db.appearance.put({
      userId: 'u1',
      background: { mode: 'seasonal', imageId: null },
      revision: 2,
    });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderProbe();

    await waitFor(() => expect(kind()).toBe('ready'));
    expect(url()).toBe(BACKGROUND_ASSET_URLS.spring);
  });

  it('is unavailable, not loaded, when the installed asset is missing', async () => {
    installImageLoader(() => 'failed');
    renderProbe();

    await waitFor(() => expect(kind()).toBe('unavailable'));
  });

  it('shows the plain fallback outside the calendar until a season is chosen', async () => {
    at(2101, 6, 10);
    renderProbe();

    await waitFor(() => expect(server.requests).toHaveLength(1));
    expect(kind()).toBe('none');
  });

  it('shows the manual season outside the calendar, and returns to the table when the clock is back in range', async () => {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, '{"manualSeason":"autumn"}');
    reloadDevicePreferences();
    at(2101, 6, 10);
    renderProbe();
    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.autumn));

    at(2026, 6, 10);
    act(() => document.dispatchEvent(new Event('visibilitychange')));

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.spring));
  });
});

describe('Uploaded mode', () => {
  beforeEach(() => {
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
  });

  it('downloads the image once, shows it from a local blob URL, and caches it for offline use', async () => {
    renderProbe();

    await waitFor(() => expect(kind()).toBe('ready'));
    expect(url()).toMatch(/^blob:/);
    expect(imageRequests()).toHaveLength(1);
    expect(await db.appearanceImages.get(`u1:${IMAGE_ID}`)).toBeDefined();
  });

  it('shows a cached image with no request when the server cannot be reached', async () => {
    setOnline(false);
    onlineManager.setOnline(false);
    await db.appearance.put({
      userId: 'u1',
      background: { mode: 'uploaded', imageId: IMAGE_ID },
      revision: 3,
    });
    await db.appearanceImages.put({
      key: `u1:${IMAGE_ID}`,
      userId: 'u1',
      imageId: IMAGE_ID,
      contentType: 'image/png',
      data: new Uint8Array([1]).buffer,
      cachedAt: '2026-12-01T00:00:00.000Z',
    });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderProbe();

    await waitFor(() => expect(kind()).toBe('ready'));
  });

  it('is unavailable, not a broken image, when it is neither cached nor reachable', async () => {
    fetchMock.mockImplementation(async (input) =>
      String(input).includes('/images/')
        ? Promise.reject(new TypeError('Failed to fetch'))
        : appearanceFetch(server)(input),
    );
    renderProbe();

    await waitFor(() => expect(kind()).toBe('unavailable'));
  });

  it('is unavailable when the image answers 404, and keeps the saved setting', async () => {
    server.imageStatus = 404;
    renderProbe();

    await waitFor(() => expect(kind()).toBe('unavailable'));
    expect(server.mode).toBe('uploaded');
    expect(server.imageId).toBe(IMAGE_ID);
  });

  it('is unavailable when the bytes cannot be decoded', async () => {
    installImageLoader(() => 'failed');
    renderProbe();

    await waitFor(() => expect(kind()).toBe('unavailable'));
  });

  it('reports forbidden, and shows no image, when the image answers 403', async () => {
    server.imageStatus = 403;
    renderProbe();

    await waitFor(() => expect(kind()).toBe('forbidden'));
    expect(url()).toBe('');
  });

  it('shows nothing when the image answers 401, leaving the sign-in flow to the session check', async () => {
    server.imageStatus = 401;
    renderProbe();

    await waitFor(() => expect(kind()).toBe('none'));
  });

  it('looks again at the image when asked to retry', async () => {
    server.imageStatus = 500;
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderProbe();
    await waitFor(() => expect(kind()).toBe('unavailable'));
    server.imageStatus = 200;

    await user.click(screen.getByRole('button', { name: 'retry' }));

    await waitFor(() => expect(kind()).toBe('ready'));
  });

  it('shows nothing when the household has no retained image', async () => {
    server.imageId = null;
    renderProbe();

    await waitFor(() => expect(server.requests).toHaveLength(1));
    expect(kind()).toBe('none');
  });

  it('revokes its blob URL when it goes away', async () => {
    const urls = installObjectUrls();
    const view = renderProbe();
    await waitFor(() => expect(kind()).toBe('ready'));

    view.unmount();

    expect(urls.revoked).toEqual(urls.created);
  });
});

describe('wide layout', () => {
  it('suppresses a seasonal image locally and restores it when the layout is narrow again', async () => {
    server.mode = 'seasonal';
    const viewport = installViewport(1280);
    renderProbe();
    await waitFor(() => expect(kind()).toBe('suppressed'));

    await viewport.resizeTo(600);

    await waitFor(() => expect(url()).toBe(BACKGROUND_ASSET_URLS.spring));
    await viewport.resizeTo(1024);
    expect(kind()).toBe('suppressed');
  });

  it('suppresses an uploaded image without downloading it, then shows it when narrow', async () => {
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    const viewport = installViewport(1280);
    renderProbe();
    await waitFor(() => expect(kind()).toBe('suppressed'));
    expect(imageRequests()).toHaveLength(0);

    await viewport.resizeTo(375);

    await waitFor(() => expect(kind()).toBe('ready'));
    expect(url()).toMatch(/^blob:/);
  });

  it('never changes the household’s choice, whatever the viewport does', async () => {
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    const viewport = installViewport(1280);
    renderProbe();
    await waitFor(() => expect(kind()).toBe('suppressed'));

    await viewport.resizeTo(375);
    await viewport.resizeTo(1280);

    expect(
      server.requests.filter(({ method }) => method === 'PUT'),
    ).toHaveLength(0);
    expect({
      mode: server.mode,
      imageId: server.imageId,
      revision: server.revision,
    }).toEqual({
      mode: 'uploaded',
      imageId: IMAGE_ID,
      revision: 0,
    });
  });

  it('shows nothing for Plain at any width', async () => {
    installViewport(1280);
    renderProbe();

    await waitFor(() => expect(server.requests).toHaveLength(1));
    expect(kind()).toBe('none');
  });
});
