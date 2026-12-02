import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import {
  CANARY,
  CONTENT_TYPES,
  makeAvif,
  makeGif,
  makeImage,
  makePng,
  makePngClaiming,
  makeRotatedJpegWithMetadata,
  makeTiff,
  makeWebpWithMetadata,
  MAX_FILE_BYTES,
  multipartBody,
  padPngTo,
  type Format,
} from './api.appearance.fixtures.js';
import {
  appearanceBody,
  FORBIDDEN,
  INTERNAL,
  NOT_FOUND,
  UNAUTHENTICATED,
  UNKNOWN_IMAGE_ID,
  UUID,
  useAppearanceApi,
  validation,
  type AppearanceBody,
} from './api.appearance.harness.js';

const FORMATS: Format[] = ['jpeg', 'png', 'webp'];
const SLOW = { timeout: 60_000 };

async function invalidFiles(): Promise<Array<[string, Buffer]>> {
  const png = await makePng();
  const jpeg = (await makeImage('jpeg')).bytes;
  const webp = (await makeImage('webp')).bytes;
  const junk = Buffer.from('garbage garbage garbage');
  return [
    ['an empty file', Buffer.alloc(0)],
    ['a text file', Buffer.from('just some text')],
    ['an HTML file', Buffer.from('<html><script>alert(1)</script></html>')],
    ['an SVG image', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['a GIF', await makeGif()],
    ['a TIFF', await makeTiff()],
    ['an AVIF', await makeAvif()],
    ['a BMP', Buffer.concat([Buffer.from('BM'), Buffer.alloc(60)])],
    [
      'a RIFF file that is not WebP',
      Buffer.from('RIFF\x24\0\0\0WAVEfmt ' + '\0'.repeat(30), 'latin1'),
    ],
    [
      'a PNG signature followed by garbage',
      Buffer.concat([png.subarray(0, 8), junk]),
    ],
    [
      'a JPEG signature followed by garbage',
      Buffer.concat([jpeg.subarray(0, 3), junk]),
    ],
    [
      'a WebP header followed by garbage',
      Buffer.concat([webp.subarray(0, 12), junk]),
    ],
    ['a truncated PNG', png.subarray(0, Math.floor(png.length / 2))],
    ['a truncated JPEG', jpeg.subarray(0, Math.floor(jpeg.length / 2))],
    ['a truncated WebP', webp.subarray(0, Math.floor(webp.length / 2))],
  ];
}

const INVALID_FILES = await invalidFiles();

describe('Appearance image API', () => {
  const api = useAppearanceApi();
  const { ctx } = api;

  /** A household that already retains an image and has chosen another mode. */
  async function seedRetained(mode: 'uploaded' | 'seasonal' = 'uploaded') {
    const seeded = await api.seedUpload(api.cookieA, await makePng(10, 10));
    if (mode !== 'uploaded') await api.putMode(api.cookieA, mode);
    const events = api.watch(api.h1);
    return { seeded, before: api.state(api.h1), events };
  }

  async function expectRejectedUpload(res: Response, message?: string) {
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual(validation('file'));
    if (message) expect(body.error.details[0].message).toContain(message);
  }

  describe('PUT /api/appearance/image', () => {
    it.each(FORMATS)(
      'with a valid %s returns 200, stores it for the household and announces the change',
      async (format) => {
        // Given a household on the default appearance, a subscriber and a valid image
        const events = api.watch(api.h1);
        const { bytes, contentType, filename } = await makeImage(
          format,
          24,
          16,
        );

        // When a member uploads it
        const res = await api.upload(api.cookieA, bytes, {
          type: contentType,
          filename,
        });

        // Then the uploaded mode, a new image id and revision 1 are returned
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('application/json');
        const body = (await res.json()) as AppearanceBody;
        expect(body).toEqual(
          appearanceBody('uploaded', expect.stringMatching(UUID), 1),
        );
        const stored = api.state(api.h1);
        expect(stored.appearance).toMatchObject({
          mode: 'uploaded',
          imageId: body.background.imageId,
          revision: 1,
        });
        expect(stored.images).toHaveLength(1);
        expect(stored.images[0]).toMatchObject({
          imageId: body.background.imageId,
          householdId: api.h1,
          contentType,
          width: 24,
          height: 16,
          byteSize: stored.images[0]!.data.length,
        });
        expect(events).toEqual([api.counter()]);
        expect(api.counter()).toBe(1);
      },
    );

    it('stores the sniffed type, not the declared one, when the media type is spoofed', async () => {
      // Given PNG bytes labelled JPEG and JPEG bytes labelled PNG
      const png = await makeImage('png');
      const jpeg = await makeImage('jpeg');

      // When each is uploaded with the wrong declared type and file name
      const asJpeg = await api.upload(api.cookieA, png.bytes, {
        type: 'image/jpeg',
        filename: 'photo.jpg',
      });
      const first = api.state(api.h1).images[0]!.contentType;
      const asPng = await api.upload(api.cookieA, jpeg.bytes, {
        type: 'image/png',
        filename: 'photo.png',
      });

      // Then the content decides the stored type
      expect(asJpeg.status).toBe(200);
      expect(first).toBe('image/png');
      expect(asPng.status).toBe(200);
      expect(api.state(api.h1).images.map((i) => i.contentType)).toEqual([
        'image/jpeg',
      ]);
    });

    it('with no declared media type still accepts a valid image', async () => {
      // Given a valid image in a part with no Content-Type
      const png = await makePng();

      // When it is uploaded
      const res = await api.uploadParts(api.cookieA, [
        { name: 'file', filename: 'x', data: png },
      ]);

      // Then it is accepted
      expect(res.status).toBe(200);
    });

    it('replaces the retained image with a new id and removes the old bytes', async () => {
      // Given a household with an uploaded PNG
      const first = await api.seedUpload(api.cookieA, await makePng());
      const oldId = first.background.imageId!;
      const events = api.watch(api.h1);
      const webp = await makeImage('webp', 20, 10);

      // When a member uploads a WebP
      const res = await api.upload(api.cookieA, webp.bytes, {
        type: webp.contentType,
      });

      // Then a new id and the next revision are returned and the old image is gone
      const body = (await res.json()) as AppearanceBody;
      expect(res.status).toBe(200);
      expect(body.revision).toBe(2);
      expect(body.background.imageId).toMatch(UUID);
      expect(body.background.imageId).not.toBe(oldId);
      expect(api.state(api.h1).images.map((i) => i.imageId)).toEqual([
        body.background.imageId,
      ]);
      expect((await api.getImage(api.cookieA, oldId)).status).toBe(404);
      expect(
        (await api.getImage(api.cookieA, body.background.imageId!)).status,
      ).toBe(200);
      expect(events).toEqual([api.counter()]);
    });

    it('selects uploaded again when a replacement arrives while another mode is selected', async () => {
      // Given a household that retains an image but is on seasonal (revision 2)
      await seedRetained('seasonal');

      // When a member uploads a new image
      const res = await api.upload(api.cookieA, await makePng(12, 12));

      // Then the mode is uploaded and the revision is 3
      const body = (await res.json()) as AppearanceBody;
      expect(body.background.mode).toBe('uploaded');
      expect(body.revision).toBe(3);
    });

    it("never touches another household's retained image when replacing", async () => {
      // Given both households retain an image
      const other = await api.seedUpload(api.cookieB, await makePng(9, 9));
      await api.seedUpload(api.cookieA, await makePng());
      const otherBefore = api.state(api.h2);

      // When household one replaces its image
      await api.seedUpload(api.cookieA, await makePng(11, 11));

      // Then household two keeps its image, mode and revision
      const { appearance, images } = api.state(api.h2);
      expect({ appearance, images }).toEqual({
        appearance: otherBefore.appearance,
        images: otherBefore.images,
      });
      expect(
        (await api.getImage(api.cookieB, other.background.imageId!)).status,
      ).toBe(200);
    });

    it('strips EXIF, GPS, XMP and ICC data and applies the orientation from a JPEG', async () => {
      // Given a JPEG tagged "rotate 90 degrees" with a GPS position and private text
      const source = await makeRotatedJpegWithMetadata();
      const sourceMeta = await sharp(source).metadata();
      expect(sourceMeta).toMatchObject({
        width: 40,
        height: 20,
        orientation: 6,
      });

      // When a member uploads it
      const res = await api.upload(api.cookieA, source, { type: 'image/jpeg' });
      const body = (await res.json()) as AppearanceBody;
      const served = Buffer.from(
        await (
          await api.getImage(api.cookieA, body.background.imageId!)
        ).arrayBuffer(),
      );

      // Then the stored and served bytes are the same upright, metadata-free image
      expect(res.status).toBe(200);
      const row = api.state(api.h1).images[0]!;
      expect(Buffer.compare(served, row.data)).toBe(0);
      expect(row).toMatchObject({ width: 20, height: 40 });
      const meta = await sharp(served).metadata();
      expect(meta).toMatchObject({ width: 20, height: 40 });
      expect(meta.orientation).toBeUndefined();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.icc).toBeUndefined();
      expect(served.includes(CANARY)).toBe(false);
      expect(served.includes('GPS')).toBe(false);
      const { data, info } = await sharp(served)
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(data[0]).toBeGreaterThan(200); // top is the red half
      expect(data[data.length - 1]).toBeGreaterThan(200); // bottom is the blue half
      expect(data[data.length - 3]).toBeLessThan(50);
      expect(info.channels).toBe(3);
    });

    it('strips EXIF from a WebP', async () => {
      // Given a WebP carrying private EXIF text
      const source = await makeWebpWithMetadata();
      expect((await sharp(source).metadata()).exif).toBeDefined();

      // When a member uploads it
      const res = await api.upload(api.cookieA, source, { type: 'image/webp' });

      // Then no metadata is stored
      expect(res.status).toBe(200);
      const stored = api.state(api.h1).images[0]!.data;
      expect((await sharp(stored).metadata()).exif).toBeUndefined();
      expect(stored.includes(CANARY)).toBe(false);
    });

    it('does not log image contents', async () => {
      // Given console output is captured while a member uploads an image with private metadata
      const logged: string[] = [];
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
        (method) =>
          vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
            logged.push(args.join(' '));
          }),
      );
      try {
        // When valid and corrupt uploads carrying the canary are processed
        const source = await makeRotatedJpegWithMetadata();
        await api.upload(api.cookieA, source, { type: 'image/jpeg' });
        const corrupt = Buffer.from(`\x89PNG\r\n\x1a\n${CANARY}`, 'latin1');
        await api.upload(api.cookieA, corrupt);
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }

      // Then nothing about the image reached the log
      expect(logged.join('\n')).not.toContain(CANARY);
    });

    describe('size limit', () => {
      it('accepts a file of exactly 10,485,760 bytes', SLOW, async () => {
        // Given a valid PNG padded to the limit
        const png = padPngTo(await makePng(), MAX_FILE_BYTES);
        expect(png.length).toBe(10_485_760);

        // When a member uploads it
        const res = await api.upload(api.cookieA, png);

        // Then it is accepted and stored re-encoded
        expect(res.status).toBe(200);
        expect(api.state(api.h1).images[0]!.byteSize).toBeLessThan(
          MAX_FILE_BYTES,
        );
      });

      it(
        'rejects a file of 10,485,761 bytes with 400 and preserves the saved image, mode and revision',
        SLOW,
        async () => {
          // Given a household with a saved image and a PNG one byte over the limit
          const { before, events } = await seedRetained();
          const png = padPngTo(await makePng(), MAX_FILE_BYTES + 1);

          // When a member uploads it
          const res = await api.upload(api.cookieA, png);

          // Then it is rejected and nothing changed
          await expectRejectedUpload(res, '10 MiB');
          expect(api.state(api.h1)).toEqual(before);
          expect(events).toEqual([]);
        },
      );

      it(
        'rejects a body larger than any valid upload with 400 without reading it all',
        SLOW,
        async () => {
          // Given a household with a saved image and a body beyond the 10 MiB file plus multipart overhead
          const { before } = await seedRetained();
          const body = multipartBody([
            {
              name: 'file',
              filename: 'big.png',
              data: Buffer.alloc(MAX_FILE_BYTES + 128 * 1024),
            },
          ]);

          // When a member uploads it
          const res = await api.uploadRaw(
            api.cookieA,
            body.body,
            body.contentType,
          );

          // Then it is rejected as too large and nothing changed
          await expectRejectedUpload(res, '10 MiB');
          expect(api.state(api.h1)).toEqual(before);
        },
      );

      it(
        'rejects an oversize streamed body that declares no length with 400',
        SLOW,
        async () => {
          // Given a household with a saved image and a chunked body that never ends in time
          const { before } = await seedRetained();
          const chunk = new Uint8Array(1024 * 1024);
          let sent = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent >= 12) controller.close();
              else controller.enqueue(chunk);
              sent += 1;
            },
          });

          // When a member uploads it
          const res = await api.call('PUT', '/api/appearance/image', {
            cookie: api.cookieA,
            body: stream as unknown as Buffer,
            duplex: 'half',
            contentType: 'multipart/form-data; boundary=xyz',
          });

          // Then it is rejected as too large and nothing changed
          await expectRejectedUpload(res, '10 MiB');
          expect(api.state(api.h1)).toEqual(before);
        },
      );

      it(
        'rejects a large body with 401 before any of it is processed when signed out',
        SLOW,
        async () => {
          // Given an anonymous caller with a body over the limit
          const body = multipartBody([
            {
              name: 'file',
              filename: 'big.png',
              data: Buffer.alloc(MAX_FILE_BYTES + 128 * 1024),
            },
          ]);

          // When it is uploaded
          const res = await api.uploadRaw('', body.body, body.contentType);

          // Then authentication fails first
          expect(res.status).toBe(401);
          expect(await res.text()).toBe(UNAUTHENTICATED);
        },
      );
    });

    describe('dimension and pixel limits', () => {
      it.each(FORMATS)(
        'accepts a %s that is 8,192 pixels wide and 1 tall',
        SLOW,
        async (format) => {
          // Given an image exactly at the width limit
          const { bytes, contentType } = await makeImage(format, 8192, 1);

          // When it is uploaded
          const res = await api.upload(api.cookieA, bytes, {
            type: contentType,
          });

          // Then it is accepted with its dimensions kept
          expect(res.status).toBe(200);
          expect(api.state(api.h1).images[0]).toMatchObject({
            width: 8192,
            height: 1,
          });
        },
      );

      it.each(FORMATS)(
        'accepts a %s that is 1 pixel wide and 8,192 tall',
        SLOW,
        async (format) => {
          // Given an image exactly at the height limit
          const { bytes, contentType } = await makeImage(format, 1, 8192);

          // When it is uploaded
          const res = await api.upload(api.cookieA, bytes, {
            type: contentType,
          });

          // Then it is accepted
          expect(res.status).toBe(200);
          expect(api.state(api.h1).images[0]).toMatchObject({
            width: 1,
            height: 8192,
          });
        },
      );

      it.each(
        FORMATS.flatMap(
          (format) =>
            [
              [format, 8193, 1],
              [format, 1, 8193],
            ] as const,
        ),
      )(
        'rejects a %s of %i x %i with 400 and preserves the saved image, mode and revision',
        SLOW,
        async (format, width, height) => {
          // Given a household with a saved image and an image past one dimension limit
          const { before, events } = await seedRetained();
          const { bytes, contentType } = await makeImage(format, width, height);

          // When a member uploads it
          const res = await api.upload(api.cookieA, bytes, {
            type: contentType,
          });

          // Then it is rejected and nothing changed
          await expectRejectedUpload(res, '8,192');
          expect(api.state(api.h1)).toEqual(before);
          expect(events).toEqual([]);
        },
      );

      it(
        'accepts a PNG of exactly 32,000,000 pixels (8,000 x 4,000)',
        SLOW,
        async () => {
          // Given an image at the pixel limit with both sides within the dimension limit
          const png = await makePng(8000, 4000);

          // When it is uploaded
          const res = await api.upload(api.cookieA, png);

          // Then it is accepted
          expect(res.status).toBe(200);
          expect(api.state(api.h1).images[0]).toMatchObject({
            width: 8000,
            height: 4000,
          });
        },
      );

      it(
        'rejects a PNG of 32,008,000 pixels (8,000 x 4,001) with 400 and preserves the saved image, mode and revision',
        SLOW,
        async () => {
          // Given a household with a saved image and an image one row past the pixel limit
          const { before, events } = await seedRetained();
          const png = await makePng(8000, 4001);

          // When a member uploads it
          const res = await api.upload(api.cookieA, png);

          // Then it is rejected and nothing changed
          await expectRejectedUpload(res);
          expect(api.state(api.h1)).toEqual(before);
          expect(events).toEqual([]);
        },
      );

      it(
        'rejects a tiny PNG that claims 65,535 x 65,535 pixels without decoding it and keeps serving',
        SLOW,
        async () => {
          // Given a household with a saved image and a decompression-bomb header
          const { before } = await seedRetained();
          const bomb = makePngClaiming(65_535, 65_535);
          expect(bomb.length).toBeLessThan(200);

          // When a member uploads it
          const res = await api.upload(api.cookieA, bomb);

          // Then it is rejected, nothing changed and the server still answers
          await expectRejectedUpload(res);
          expect(api.state(api.h1)).toEqual(before);
          expect((await api.getAppearance(api.cookieA)).status).toBe(200);
        },
      );
    });

    describe('invalid content', () => {
      it.each(INVALID_FILES)(
        '%s labelled image/png returns 400 and preserves the saved image, mode and revision',
        async (_name, file) => {
          // Given a household with a saved image on seasonal mode
          const { before, events } = await seedRetained('seasonal');

          // When a member uploads the content declaring an allowed type
          const res = await api.upload(api.cookieA, file, {
            type: 'image/png',
          });

          // Then it is rejected and nothing changed
          await expectRejectedUpload(res);
          expect(api.state(api.h1)).toEqual(before);
          expect(events).toEqual([]);
        },
      );
    });

    describe('malformed multipart', () => {
      const png = () => makePng();

      it('with a non-multipart content type returns 400 and preserves the saved image', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();

        // When the raw image bytes are sent as image/png
        const res = await api.uploadRaw(api.cookieA, await png(), 'image/png');

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res, 'multipart/form-data');
        expect(api.state(api.h1)).toEqual(before);
      });

      it('with a JSON content type returns 400', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();

        // When JSON is sent to the upload endpoint
        const res = await api.call('PUT', '/api/appearance/image', {
          cookie: api.cookieA,
          json: { mode: 'uploaded' },
        });

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res, 'multipart/form-data');
        expect(api.state(api.h1)).toEqual(before);
      });

      it('without a boundary returns 400', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();

        // When multipart is declared without a boundary
        const res = await api.uploadRaw(
          api.cookieA,
          await png(),
          'multipart/form-data',
        );

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res);
        expect(api.state(api.h1)).toEqual(before);
      });

      it('with an empty body returns 400', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();

        // When a multipart request has no body
        const res = await api.call('PUT', '/api/appearance/image', {
          cookie: api.cookieA,
          contentType: 'multipart/form-data; boundary=xyz',
        });

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res);
        expect(api.state(api.h1)).toEqual(before);
      });

      it('with a body that never closes its boundary returns 400', async () => {
        // Given a household with a saved image and a cut-off multipart body
        const { before } = await seedRetained();
        const whole = multipartBody([
          {
            name: 'file',
            filename: 'a.png',
            type: 'image/png',
            data: await png(),
          },
        ]);
        const cut = whole.body.subarray(0, whole.body.length - 40);

        // When it is uploaded
        const res = await api.uploadRaw(api.cookieA, cut, whole.contentType);

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res);
        expect(api.state(api.h1)).toEqual(before);
      });

      it('with a boundary that does not match the body returns 400', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();
        const whole = multipartBody(
          [
            {
              name: 'file',
              filename: 'a.png',
              type: 'image/png',
              data: await png(),
            },
          ],
          'one-boundary',
        );

        // When the header names a different boundary
        const res = await api.uploadRaw(
          api.cookieA,
          whole.body,
          'multipart/form-data; boundary=another-boundary',
        );

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res);
        expect(api.state(api.h1)).toEqual(before);
      });

      it.each([
        ['the field is not named file', 'image'],
        ['the field name has different casing', 'File'],
        ['the field name is empty', ''],
      ])(
        'when %s returns 400 and preserves the saved image',
        async (_n, field) => {
          // Given a household with a saved image
          const { before } = await seedRetained();

          // When a valid image is sent under the wrong field name
          const res = await api.upload(api.cookieA, await png(), { field });

          // Then it is rejected and nothing changed
          await expectRejectedUpload(res, '"file"');
          expect(api.state(api.h1)).toEqual(before);
        },
      );

      it('with two files returns 400 and preserves the saved image', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();

        // When two file fields are sent
        const res = await api.uploadParts(api.cookieA, [
          {
            name: 'file',
            filename: 'a.png',
            type: 'image/png',
            data: await png(),
          },
          {
            name: 'file',
            filename: 'b.png',
            type: 'image/png',
            data: await png(),
          },
        ]);

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res, 'exactly one');
        expect(api.state(api.h1)).toEqual(before);
      });

      it('with an extra field returns 400 and preserves the saved image', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();

        // When a valid file travels with a household id field
        const res = await api.uploadParts(api.cookieA, [
          {
            name: 'file',
            filename: 'a.png',
            type: 'image/png',
            data: await png(),
          },
          { name: 'householdId', data: api.h2 },
        ]);

        // Then it is rejected and nothing changed in either household
        await expectRejectedUpload(res, 'exactly one');
        expect(api.state(api.h1)).toEqual(before);
        expect(api.state(api.h2).images).toEqual([]);
      });

      it('with a text field named file returns 400 and preserves the saved image', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();

        // When "file" is a plain text value instead of a file
        const res = await api.uploadParts(api.cookieA, [
          { name: 'file', data: 'not a file' },
        ]);

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res, 'must be a file');
        expect(api.state(api.h1)).toEqual(before);
      });

      it('with no parts returns 400 and preserves the saved image', async () => {
        // Given a household with a saved image
        const { before } = await seedRetained();

        // When a multipart body has no parts
        const res = await api.uploadParts(api.cookieA, []);

        // Then it is rejected and nothing changed
        await expectRejectedUpload(res);
        expect(api.state(api.h1)).toEqual(before);
      });

      it(
        'with a valid image and a large extra field returns 400 and stays responsive',
        SLOW,
        async () => {
          // Given a household with a saved image and a 5 MiB padding field beside a valid file
          const { before } = await seedRetained();

          // When it is uploaded
          const res = await api.uploadParts(api.cookieA, [
            {
              name: 'file',
              filename: 'a.png',
              type: 'image/png',
              data: await png(),
            },
            { name: 'padding', data: Buffer.alloc(5 * 1024 * 1024, 'x') },
          ]);

          // Then it is rejected, nothing changed and the server still answers
          await expectRejectedUpload(res, 'exactly one');
          expect(api.state(api.h1)).toEqual(before);
          expect((await api.getAppearance(api.cookieA)).status).toBe(200);
        },
      );

      it(
        'with tens of thousands of tiny parts inside the size bound returns 400 promptly and stays responsive',
        SLOW,
        async () => {
          // Given a household with a saved image and a body of 40,000 empty fields, well under the byte limit
          const { before } = await seedRetained();
          const parts = Array.from({ length: 40_000 }, (_, i) => ({
            name: `f${i}`,
            data: 'x',
          }));
          const body = multipartBody(parts);
          expect(body.body.length).toBeLessThan(MAX_FILE_BYTES);

          // When it is uploaded
          const started = Date.now();
          const res = await api.uploadRaw(
            api.cookieA,
            body.body,
            body.contentType,
          );

          // Then it is rejected within seconds, nothing changed and the server still answers
          await expectRejectedUpload(res);
          expect(Date.now() - started).toBeLessThan(10_000);
          expect(api.state(api.h1)).toEqual(before);
          expect((await api.getAppearance(api.cookieA)).status).toBe(200);
        },
      );
    });

    describe('concurrency and authorization', () => {
      it('commits two simultaneous uploads in order and keeps exactly the later image', async () => {
        // Given two members of one household
        const cookieA2 = await api.addMember('a2@test.com', api.h1);
        const [one, two] = [await makePng(10, 10), await makePng(20, 20)];

        // When both upload at once
        const [first, second] = await Promise.all([
          api.upload(api.cookieA, one),
          api.upload(cookieA2, two),
        ]);

        // Then both succeed with revisions 1 and 2, and only the revision-2 image remains
        const bodies = [
          (await first.json()) as AppearanceBody,
          (await second.json()) as AppearanceBody,
        ];
        expect([first.status, second.status]).toEqual([200, 200]);
        expect(bodies.map((b) => b.revision).sort()).toEqual([1, 2]);
        const latest = bodies.find((b) => b.revision === 2)!;
        const stored = api.state(api.h1);
        expect(stored.images.map((i) => i.imageId)).toEqual([
          latest.background.imageId,
        ]);
        const read = await api.getAppearance(api.cookieA);
        expect(await read.json()).toEqual(latest);
      });

      it('for a user without membership returns 403 and stores nothing', async () => {
        // Given a signed-in user without a household
        const orphan = await api.addMember('orphan@test.com', null);
        const before = [api.state(api.h1), api.state(api.h2)];

        // When they upload a valid image
        const res = await api.upload(orphan, await makePng());

        // Then it is forbidden and no household stored anything
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect([api.state(api.h1), api.state(api.h2)]).toEqual(before);
      });
    });

    describe('failure preservation', () => {
      it('when storing the image fails returns the safe 500 and keeps the saved image, mode, revision and counter', async () => {
        // Given a saved image and storage that rejects new images
        const { seeded, before, events } = await seedRetained();
        const syncBefore = api.synchronousPragma();
        ctx.h.sqlite.exec(
          `CREATE TRIGGER fail_image BEFORE INSERT ON household_appearance_image
           BEGIN SELECT RAISE(ABORT, 'disk-detail-xyz'); END`,
        );

        // When a member uploads a valid replacement
        const res = await api.upload(api.cookieA, await makePng(30, 30));

        // Then the safe error is returned and the committed state is preserved
        expect(res.status).toBe(500);
        expect(await res.text()).toBe(INTERNAL);
        expect(api.state(api.h1)).toEqual(before);
        expect(events).toEqual([]);
        expect(api.synchronousPragma()).toBe(syncBefore);
        const image = await api.getImage(
          api.cookieA,
          seeded.background.imageId!,
        );
        expect(image.status).toBe(200);

        // And once storage recovers the upload succeeds with the next revision
        ctx.h.sqlite.exec('DROP TRIGGER fail_image');
        const retry = await api.upload(api.cookieA, await makePng(30, 30));
        expect(((await retry.json()) as AppearanceBody).revision).toBe(2);
      });

      it('when removing the superseded image fails rolls back the whole replacement', async () => {
        // Given a saved image and storage that refuses to delete images
        const { seeded, before, events } = await seedRetained();
        ctx.h.sqlite.exec(
          `CREATE TRIGGER fail_cleanup BEFORE DELETE ON household_appearance_image
           BEGIN SELECT RAISE(ABORT, 'disk-detail-xyz'); END`,
        );

        // When a member uploads a replacement, which inserts before it cleans up
        const res = await api.upload(api.cookieA, await makePng(30, 30));

        // Then neither the new image nor the new pointer survives
        expect(res.status).toBe(500);
        expect(await res.text()).toBe(INTERNAL);
        expect(api.state(api.h1)).toEqual(before);
        expect(events).toEqual([]);
        const read = await api.getAppearance(api.cookieA);
        expect(await read.json()).toEqual(seeded);
      });

      it('when the first upload fails leaves the household on the default appearance', async () => {
        // Given storage that rejects the appearance row
        ctx.h.sqlite.exec(
          `CREATE TRIGGER fail_save BEFORE INSERT ON household_appearance
           BEGIN SELECT RAISE(ABORT, 'disk-detail-xyz'); END`,
        );

        // When a member uploads a valid image
        const res = await api.upload(api.cookieA, await makePng());

        // Then no orphan image and no counter change remain
        expect(res.status).toBe(500);
        expect(api.state(api.h1)).toEqual({
          appearance: undefined,
          images: [],
          counter: 0,
        });
        const read = await api.getAppearance(api.cookieA);
        expect(await read.json()).toEqual(appearanceBody('plain', null, 0));
      });
    });
  });

  describe('GET /api/appearance/images/:imageId', () => {
    async function seedBoth() {
      const png = await makePng(14, 9);
      const own = await api.seedUpload(api.cookieA, png);
      const foreign = await api.seedUpload(api.cookieB, await makePng(7, 7));
      return {
        png,
        ownId: own.background.imageId!,
        foreignId: foreign.background.imageId!,
      };
    }

    it('returns the household image with its validated type and private headers', async () => {
      // Given a household with an uploaded image
      const { ownId } = await seedBoth();
      const stored = api.state(api.h1).images[0]!;

      // When a member requests it
      const res = await api.getImage(api.cookieA, ownId);

      // Then the stored bytes are served with a private, non-cacheable, non-sniffable response
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(res.headers.get('content-length')).toBe(
        String(stored.data.length),
      );
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('etag')).toBeNull();
      expect(res.headers.get('last-modified')).toBeNull();
      const body = Buffer.from(await res.arrayBuffer());
      expect(Buffer.compare(body, stored.data)).toBe(0);
      expect(await sharp(body).metadata()).toMatchObject({
        format: 'png',
        width: 14,
        height: 9,
      });
    });

    it.each(FORMATS)(
      'serves a %s upload with its own content type',
      async (format) => {
        // Given an uploaded image of that format
        const { bytes, contentType } = await makeImage(format);
        const uploaded = await api.seedUpload(api.cookieA, bytes, contentType);

        // When a member requests it
        const res = await api.getImage(
          api.cookieA,
          uploaded.background.imageId!,
        );

        // Then the content type is the validated one
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe(CONTENT_TYPES[format]);
      },
    );

    it('serves another member of the same household and accepts an upper-case id', async () => {
      // Given a second member of household one
      const { ownId } = await seedBoth();
      const cookieA2 = await api.addMember('a2@test.com', api.h1);

      // When they request the image by its upper-case id
      const res = await api.getImage(cookieA2, ownId.toUpperCase());

      // Then it is served
      expect(res.status).toBe(200);
    });

    it('keeps serving the retained image while another mode is selected', async () => {
      // Given a household on plain with a retained image
      const { ownId } = await seedBoth();
      await api.putMode(api.cookieA, 'plain');

      // When a member requests it
      const res = await api.getImage(api.cookieA, ownId);

      // Then it is still served
      expect(res.status).toBe(200);
    });

    it("returns 403 for another household's image without reading its bytes", async () => {
      // Given each household has an image and the queries are traced
      const { foreignId } = await seedBoth();
      const trace = ctx.h.traceQueries();

      // When a member of household one requests household two's image
      const res = await api.getImage(api.cookieA, foreignId);
      trace.stop();

      // Then it is forbidden, carries no image data and the blob column was never selected
      expect(res.status).toBe(403);
      expect(await res.text()).toBe(FORBIDDEN);
      expect(res.headers.get('content-type')).not.toContain('image/');
      expect(
        trace.queries.some((q) => q.sql.includes('household_appearance_image')),
      ).toBe(true);
      expect(trace.queries.filter((q) => q.sql.includes('"data"'))).toEqual([]);
    });

    it('does read the bytes for the owning household, proving the query probe works', async () => {
      // Given a household with an image and traced queries
      const { ownId } = await seedBoth();
      const trace = ctx.h.traceQueries();

      // When a member of that household requests it
      const res = await api.getImage(api.cookieA, ownId);
      trace.stop();

      // Then the blob column was selected
      expect(res.status).toBe(200);
      expect(trace.queries.some((q) => q.sql.includes('"data"'))).toBe(true);
    });

    it('returns 401 and 403 before touching any image row', async () => {
      // Given an image and a membership-less user, with traced queries
      const { ownId } = await seedBoth();
      const orphan = await api.addMember('orphan@test.com', null);
      const trace = ctx.h.traceQueries();

      // When a signed-out caller and the orphan request it
      const anonymous = await api.getImage(undefined, ownId);
      const forbidden = await api.getImage(orphan, ownId);
      trace.stop();

      // Then neither learns anything and no image table was queried
      expect(anonymous.status).toBe(401);
      expect(await anonymous.text()).toBe(UNAUTHENTICATED);
      expect(forbidden.status).toBe(403);
      expect(await forbidden.text()).toBe(FORBIDDEN);
      expect(
        trace.queries.filter((q) =>
          q.sql.includes('household_appearance_image'),
        ),
      ).toEqual([]);
    });

    it('returns 404 for an image that does not exist', async () => {
      // Given a household and an id that was never issued
      await seedBoth();
      const trace = ctx.h.traceQueries();

      // When a member requests it
      const res = await api.getImage(api.cookieA, UNKNOWN_IMAGE_ID);
      trace.stop();

      // Then it is not found and no bytes were read
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
      expect(trace.queries.filter((q) => q.sql.includes('"data"'))).toEqual([]);
    });

    it('returns 404 for an image that a replacement removed', async () => {
      // Given a household whose first image was replaced
      const { ownId } = await seedBoth();
      await api.seedUpload(api.cookieA, await makePng(20, 20));

      // When a member requests the superseded id
      const res = await api.getImage(api.cookieA, ownId);

      // Then it is not found
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
    });

    it.each([
      ['text', 'not-a-uuid'],
      ['a number', '12345'],
      ['a truncated uuid', '0192f0c2-0000-7000-8000-0000000000f'],
      ['a uuid with a suffix', `${UNKNOWN_IMAGE_ID}-extra`],
      ['an encoded path traversal', '..%2F..%2Fsecret'],
    ])('with %s as the id returns 400', async (_name, id) => {
      // Given a signed-in member

      // When they request an invalid id
      const res = await api.getImage(api.cookieA, id);

      // Then it is rejected as invalid before any lookup
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(validation('imageId'));
    });

    it('returns 401 for an invalid id when signed out', async () => {
      // Given an anonymous caller

      // When it requests an invalid id
      const res = await api.getImage(undefined, 'not-a-uuid');

      // Then authentication is decided first
      expect(res.status).toBe(401);
    });
  });
});
