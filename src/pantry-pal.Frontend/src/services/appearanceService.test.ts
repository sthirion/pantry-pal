import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  InvalidAppearanceResponseError,
  MAX_UPLOAD_BYTES,
  appearanceService,
  parseAppearance,
} from './appearanceService';

const IMAGE_ID = '3f2a9c1e-5b7d-4e8a-9c3d-1a2b3c4d5e6f';

const appearance = (
  mode: string,
  imageId: string | null = null,
  revision = 0,
) => ({ background: { mode, imageId }, revision });

function stubFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe('parseAppearance', () => {
  it('accepts the documented shape', () => {
    expect(parseAppearance(appearance('uploaded', IMAGE_ID, 4))).toEqual(
      appearance('uploaded', IMAGE_ID, 4),
    );
  });

  it('drops fields it does not know', () => {
    expect(
      parseAppearance({ ...appearance('plain'), extra: 'x' }),
    ).toStrictEqual(appearance('plain'));
  });

  it.each([
    ['null', null],
    ['an unknown mode', appearance('rainbow')],
    ['a missing background', { revision: 1 }],
    ['an imageId that is not a UUID', appearance('uploaded', 'not-a-uuid')],
    [
      'a numeric imageId',
      { background: { mode: 'plain', imageId: 3 }, revision: 0 },
    ],
    ['a negative revision', appearance('plain', null, -1)],
    ['a fractional revision', appearance('plain', null, 1.5)],
    ['a revision that is text', { ...appearance('plain'), revision: '1' }],
  ])('rejects %s', (_name, body) => {
    expect(() => parseAppearance(body)).toThrow(InvalidAppearanceResponseError);
  });
});

describe('appearanceService', () => {
  it('reads the household appearance', async () => {
    const fetchMock = stubFetch(jsonResponse(appearance('seasonal', null, 2)));

    const result = await appearanceService.get();

    expect(result).toEqual(appearance('seasonal', null, 2));
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/appearance');
  });

  it('treats a 2xx answer that is not an appearance as invalid', async () => {
    stubFetch(jsonResponse({ ok: true }));

    await expect(appearanceService.get()).rejects.toBeInstanceOf(
      InvalidAppearanceResponseError,
    );
  });

  it('selects a mode with a JSON PUT', async () => {
    const fetchMock = stubFetch(jsonResponse(appearance('plain', null, 3)));

    const result = await appearanceService.setMode('plain');

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe('PUT');
    expect(init.body).toBe(JSON.stringify({ mode: 'plain' }));
    expect(result.revision).toBe(3);
  });

  it('uploads the file as a multipart field named file', async () => {
    const fetchMock = stubFetch(
      jsonResponse(appearance('uploaded', IMAGE_ID, 5)),
    );
    const file = new File(['bytes'], 'sky.png', { type: 'image/png' });

    await appearanceService.uploadImage(file);

    const [path, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(path).toBe('/api/appearance/image');
    expect(init.method).toBe('PUT');
    expect((init.body as FormData).get('file')).toBeInstanceOf(File);
    expect((init.body as FormData).getAll('file')).toHaveLength(1);
  });

  it('fetches an image by its encoded id and returns its bytes and bare content type', async () => {
    const fetchMock = stubFetch(
      new Response(new Uint8Array([9, 8]), {
        headers: { 'Content-Type': 'Image/WebP; charset=binary' },
      }),
    );

    const image = await appearanceService.getImage(IMAGE_ID);

    expect(fetchMock.mock.calls[0]![0]).toBe(
      `/api/appearance/images/${IMAGE_ID}`,
    );
    expect(image.contentType).toBe('image/webp');
    expect([...new Uint8Array(image.data)]).toEqual([9, 8]);
  });

  it.each(['text/html', 'image/svg+xml', ''])(
    'refuses an image answer typed %j, so it is never shown',
    async (type) => {
      stubFetch(new Response('x', { headers: { 'Content-Type': type } }));

      await expect(appearanceService.getImage(IMAGE_ID)).rejects.toBeInstanceOf(
        InvalidAppearanceResponseError,
      );
    },
  );

  it('keeps the upload limit at 10 MiB', () => {
    expect(MAX_UPLOAD_BYTES).toBe(10_485_760);
  });
});
