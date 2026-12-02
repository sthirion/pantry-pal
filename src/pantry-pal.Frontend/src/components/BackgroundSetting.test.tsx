import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { BackgroundSetting } from './BackgroundSetting';

const MAX_UPLOAD_BYTES = 10_485_760;

let server: AppearanceServer;
let fetchMock: ReturnType<typeof vi.fn>;

function renderSetting() {
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <BackgroundSetting userId="u1" />
    </QueryClientProvider>,
  );
  return { user, ...view };
}

const radio = (name: string) => screen.findByRole('radio', { name });
const writes = () => server.requests.filter(({ method }) => method === 'PUT');
const png = (name = 'kitchen.png') =>
  new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
const status = () => screen.getByRole('status');

beforeEach(async () => {
  await clearAllStores();
  server = createAppearanceServer();
  fetchMock = vi.fn(appearanceFetch(server));
  vi.stubGlobal('fetch', fetchMock);
  installViewport(375);
  installImageLoader();
  installObjectUrls();
});
afterEach(() => {
  removeObjectUrls();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loading the household appearance', () => {
  it('shows a busy status and keeps the choices disabled until the state is known', async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    renderSetting();

    expect(status()).toHaveTextContent('Loading the household background');
    expect(await radio('Plain')).toBeDisabled();
    expect(screen.getByLabelText('Upload an image')).toBeDisabled();
  });

  it('shows the household’s saved choice as selected', async () => {
    server.mode = 'seasonal';
    renderSetting();

    await waitFor(async () => expect(await radio('Seasonal')).toBeChecked());
    expect(await radio('Plain')).not.toBeChecked();
  });

  it('shows an error with a retry when the first load fails, and recovers on retry', async () => {
    server.getStatus = 500;
    const { user } = renderSetting();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the household background',
    );
    server.getStatus = 200;
    server.mode = 'seasonal';
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(async () => expect(await radio('Seasonal')).toBeChecked());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps showing the last state this device saw when the server cannot be reached', async () => {
    await db.appearance.put({
      userId: 'u1',
      background: { mode: 'seasonal', imageId: null },
      revision: 4,
    });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderSetting();

    await waitFor(async () => expect(await radio('Seasonal')).toBeChecked());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The last background this device saw is kept',
    );
  });

  it('shows an access-denied message and no choices when the server answers 403', async () => {
    server.getStatus = 403;
    renderSetting();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to this household',
    );
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('hides the household controls when the session has expired (401)', async () => {
    server.getStatus = 401;
    renderSetting();

    await waitFor(() =>
      expect(screen.queryByRole('radio')).not.toBeInTheDocument(),
    );
    expect(screen.queryByLabelText('Upload an image')).not.toBeInTheDocument();
  });
});

describe('choosing a background mode', () => {
  it('saves Seasonal with one PUT and shows it as selected', async () => {
    const { user } = renderSetting();
    const seasonal = await radio('Seasonal');
    await waitFor(() => expect(seasonal).toBeEnabled());

    await user.click(seasonal);

    await waitFor(() => expect(seasonal).toBeChecked());
    expect(writes()).toEqual([{ method: 'PUT', path: '/api/appearance' }]);
    const write = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'PUT',
    );
    expect(JSON.parse(String(write?.[1].body))).toEqual({ mode: 'seasonal' });
  });

  it('can be operated with the keyboard alone', async () => {
    const { user } = renderSetting();
    const seasonal = await radio('Seasonal');
    await waitFor(() => expect(seasonal).toBeEnabled());

    seasonal.focus();
    await user.keyboard(' ');

    await waitFor(() => expect(seasonal).toBeChecked());
    await waitFor(() => expect(document.activeElement).toBe(seasonal));
  });

  it('cannot select Uploaded image until an image is saved, and says why', async () => {
    renderSetting();

    const uploaded = await radio('Uploaded image');

    await waitFor(() => expect(uploaded).toBeDisabled());
    expect(uploaded).toHaveAccessibleDescription(
      'Upload an image to use the uploaded image option.',
    );
  });

  it('offers the retained image once the household has one, and labels the action Replace', async () => {
    server.imageId = IMAGE_ID;
    renderSetting();

    await waitFor(async () =>
      expect(await radio('Uploaded image')).toBeEnabled(),
    );
    expect(screen.getByLabelText('Replace image')).toBeInTheDocument();
  });

  it('goes back to the retained image after Plain, without uploading again', async () => {
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    const { user } = renderSetting();
    await waitFor(async () =>
      expect(await radio('Uploaded image')).toBeChecked(),
    );

    await user.click(await radio('Plain'));
    await waitFor(async () => expect(await radio('Plain')).toBeChecked());
    await user.click(await radio('Uploaded image'));

    await waitFor(async () =>
      expect(await radio('Uploaded image')).toBeChecked(),
    );
    expect(writes().map(({ path }) => path)).toEqual([
      '/api/appearance',
      '/api/appearance',
    ]);
  });

  it('shows the household’s shared choice and leaves this device’s theme alone', async () => {
    localStorage.setItem('pantry-pal.device-preferences', '{"theme":"dark"}');
    server.mode = 'seasonal';
    renderSetting();

    await waitFor(async () => expect(await radio('Seasonal')).toBeChecked());
    expect(localStorage.getItem('pantry-pal.device-preferences')).toBe(
      '{"theme":"dark"}',
    );
  });
});

describe('uploading an image', () => {
  it('shows progress, blocks a second submission, then selects Uploaded image', async () => {
    let finish!: () => void;
    const answer = appearanceFetch(server);
    fetchMock.mockImplementation(async (input, init) =>
      init?.method === 'PUT'
        ? new Promise((resolve) => {
            finish = () => resolve(answer(input, init));
          })
        : answer(input, init),
    );
    const { user } = renderSetting();
    const field = await screen.findByLabelText('Upload an image');
    await waitFor(() => expect(field).toBeEnabled());

    await user.upload(field, png());

    await waitFor(() =>
      expect(status()).toHaveTextContent('Uploading your image'),
    );
    expect(field).toBeDisabled();
    finish();
    await waitFor(async () =>
      expect(await radio('Uploaded image')).toBeChecked(),
    );
    expect(writes()).toHaveLength(1);
  });

  it('sends the file as a multipart field named file', async () => {
    const { user } = renderSetting();
    const field = await screen.findByLabelText('Upload an image');
    await waitFor(() => expect(field).toBeEnabled());

    await user.upload(field, png());

    await waitFor(() => expect(writes()).toHaveLength(1));
    const uploadCall = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === '/api/appearance/image' && init?.method === 'PUT',
    );
    expect(uploadCall).toBeDefined();
    const body = uploadCall![1]?.body as FormData;
    expect(body.get('file')).toBeInstanceOf(File);
  });

  it('shows the image problem and keeps the previous mode when the server rejects the image', async () => {
    server.mode = 'seasonal';
    server.writeStatus = 400;
    const { user } = renderSetting();
    const field = await screen.findByLabelText('Upload an image');
    await waitFor(async () => expect(await radio('Seasonal')).toBeChecked());

    await user.upload(field, png());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That image cannot be used',
    );
    expect(await radio('Seasonal')).toBeChecked();
  });

  it('refuses a file over 10 MiB without sending it', async () => {
    const { user } = renderSetting();
    const field = await screen.findByLabelText('Upload an image');
    await waitFor(() => expect(field).toBeEnabled());
    const tooBig = new File(
      [new ArrayBuffer(MAX_UPLOAD_BYTES + 1)],
      'huge.png',
      {
        type: 'image/png',
      },
    );

    await user.upload(field, tooBig);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That image cannot be used',
    );
    expect(writes()).toHaveLength(0);
  });

  it('sends a file of exactly 10 MiB', async () => {
    const { user } = renderSetting();
    const field = await screen.findByLabelText('Upload an image');
    await waitFor(() => expect(field).toBeEnabled());
    const exact = new File([new ArrayBuffer(MAX_UPLOAD_BYTES)], 'exact.png', {
      type: 'image/png',
    });

    await user.upload(field, exact);

    await waitFor(() => expect(writes()).toHaveLength(1));
  });

  it('lets the same file be chosen again after a rejection', async () => {
    server.writeStatus = 400;
    const { user } = renderSetting();
    const field = await screen.findByLabelText('Upload an image');
    await waitFor(() => expect(field).toBeEnabled());
    const file = png();
    await user.upload(field, file);
    await screen.findByRole('alert');
    server.writeStatus = 200;

    await user.upload(await screen.findByLabelText('Upload an image'), file);

    await waitFor(async () =>
      expect(await radio('Uploaded image')).toBeChecked(),
    );
  });
});

describe('failures of a write', () => {
  it('shows access denied and changes nothing when the server answers 403', async () => {
    server.writeStatus = 403;
    const { user } = renderSetting();
    await waitFor(async () => expect(await radio('Seasonal')).toBeEnabled());

    await user.click(await radio('Seasonal'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to change this household',
    );
  });

  it('shows a validation message and keeps the mode when the server answers 400', async () => {
    server.writeStatus = 400;
    const { user } = renderSetting();
    await waitFor(async () => expect(await radio('Seasonal')).toBeEnabled());

    await user.click(await radio('Seasonal'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That choice could not be saved',
    );
    expect(await radio('Plain')).toBeChecked();
  });

  it('treats a lost response as uncertain: pending status, the server is asked again, and the write is not repeated', async () => {
    server.loseNextWrite = true;
    const { user } = renderSetting();
    await waitFor(async () => expect(await radio('Seasonal')).toBeEnabled());

    await user.click(await radio('Seasonal'));

    await waitFor(async () => expect(await radio('Seasonal')).toBeChecked());
    expect(writes()).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the latest committed choice when another member changed it meanwhile', async () => {
    server.loseNextWrite = true;
    const { user } = renderSetting();
    await waitFor(async () => expect(await radio('Seasonal')).toBeEnabled());
    const answer = appearanceFetch(server);
    fetchMock.mockImplementation(async (input, init) => {
      const result = await answer(input, init).catch((error) => {
        // The other member's newer change commits before the first member reconciles.
        server.mode = 'plain';
        server.revision += 1;
        throw error;
      });
      return result;
    });

    await user.click(await radio('Seasonal'));

    await waitFor(async () => expect(await radio('Plain')).toBeChecked());
    expect(writes()).toHaveLength(1);
  });

  it('keeps the pending status and offers a retry of the check when it cannot be confirmed, never replaying the write', async () => {
    server.writeStatus = 500;
    const { user } = renderSetting();
    await waitFor(async () => expect(await radio('Seasonal')).toBeEnabled());
    server.getStatus = 500;

    await user.click(await radio('Seasonal'));

    await waitFor(() =>
      expect(status()).toHaveTextContent('may not have been saved'),
    );
    const check = await screen.findByRole('button', { name: 'Check again' });
    server.getStatus = 200;
    server.writeStatus = 200;
    server.mode = 'seasonal';
    server.revision = 1;
    await user.click(check);

    await waitFor(async () => expect(await radio('Seasonal')).toBeChecked());
    expect(
      screen.queryByRole('button', { name: 'Check again' }),
    ).not.toBeInTheDocument();
    expect(writes()).toHaveLength(1);
  });
});

describe('offline', () => {
  it('queues nothing and explains that a connection is needed when choosing a mode', async () => {
    const { user } = renderSetting();
    await waitFor(async () => expect(await radio('Seasonal')).toBeEnabled());
    setOnline(false);

    await user.click(await radio('Seasonal'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Changing the household background needs a connection',
    );
    expect(writes()).toHaveLength(0);
    expect(await radio('Plain')).toBeChecked();
  });

  it('queues nothing and explains that a connection is needed when uploading', async () => {
    const { user } = renderSetting();
    const field = await screen.findByLabelText('Upload an image');
    await waitFor(() => expect(field).toBeEnabled());
    setOnline(false);

    await user.upload(field, png());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'needs a connection',
    );
    expect(writes()).toHaveLength(0);
  });

  it('clears the message when the next attempt is made online', async () => {
    const { user } = renderSetting();
    await waitFor(async () => expect(await radio('Seasonal')).toBeEnabled());
    const offline = setOnline(false);
    await user.click(await radio('Seasonal'));
    await screen.findByRole('alert');
    offline.mockReturnValue(true);
    setOnline(true);

    await user.click(await radio('Seasonal'));

    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    );
    expect(writes()).toHaveLength(1);
  });
});

describe('the uploaded image on this device', () => {
  it('says the image is unavailable and offers a retry when the server has no such image (404)', async () => {
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    server.imageStatus = 404;
    renderSetting();

    await waitFor(() =>
      expect(status()).toHaveTextContent('background image is not available'),
    );
    expect(
      screen.getByRole('button', { name: 'Try again' }),
    ).toBeInTheDocument();
    expect(await radio('Uploaded image')).toBeChecked();
  });

  it('says the image is unavailable when it cannot be decoded', async () => {
    installImageLoader(() => 'failed');
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    renderSetting();

    await waitFor(() =>
      expect(status()).toHaveTextContent('background image is not available'),
    );
  });

  it('shows an access-denied message when the image answers 403', async () => {
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    server.imageStatus = 403;
    renderSetting();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to this household',
    );
  });

  it('reads the image from this device when it was cached, even offline', async () => {
    setOnline(false);
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    await db.appearanceImages.put({
      key: `u1:${IMAGE_ID}`,
      userId: 'u1',
      imageId: IMAGE_ID,
      contentType: 'image/png',
      data: new Uint8Array([1]).buffer,
      cachedAt: '2026-12-01T00:00:00.000Z',
    });
    server.imageStatus = 500;
    renderSetting();

    await waitFor(async () =>
      expect(await radio('Uploaded image')).toBeChecked(),
    );
    expect(status()).not.toHaveTextContent('not available');
    expect(server.requests.some(({ path }) => path.includes('/images/'))).toBe(
      false,
    );
  });
});

describe('wide screens', () => {
  it('explains that images are hidden there, and keeps the household’s choice', async () => {
    installViewport(1280);
    server.mode = 'seasonal';
    renderSetting();

    await waitFor(() =>
      expect(status()).toHaveTextContent(
        'Wide screens do not show background images',
      ),
    );
    expect(await radio('Seasonal')).toBeChecked();
  });

  it('does not write Plain, or any change, because of the viewport', async () => {
    const viewport = installViewport(1280);
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    renderSetting();
    await waitFor(async () =>
      expect(await radio('Uploaded image')).toBeChecked(),
    );

    await viewport.resizeTo(375);
    await viewport.resizeTo(1280);

    expect(writes()).toHaveLength(0);
    expect(await radio('Uploaded image')).toBeChecked();
  });

  it('does not download the uploaded image while the wide layout suppresses it', async () => {
    installViewport(1280);
    server.mode = 'uploaded';
    server.imageId = IMAGE_ID;
    renderSetting();
    await waitFor(async () =>
      expect(await radio('Uploaded image')).toBeChecked(),
    );

    expect(server.requests.some(({ path }) => path.includes('/images/'))).toBe(
      false,
    );
  });
});

describe('accessibility', () => {
  it('has no violations and names every control', async () => {
    server.imageId = IMAGE_ID;
    const { container } = renderSetting();
    await waitFor(async () => expect(await radio('Plain')).toBeEnabled());

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
    expect(
      screen.getByRole('group', { name: 'Household background' }),
    ).toBeInTheDocument();
  });

  it('announces the progress and results through live regions', async () => {
    server.writeStatus = 400;
    const { user } = renderSetting();
    await waitFor(async () => expect(await radio('Seasonal')).toBeEnabled());

    await user.click(await radio('Seasonal'));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});
