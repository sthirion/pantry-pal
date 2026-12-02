import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';

export const MAX_FILE_BYTES = 10_485_760;
/** Planted in every metadata block of the metadata fixtures; it must never reach storage. */
export const CANARY = 'CANARY-PRIVATE-METADATA';

export type Format = 'jpeg' | 'png' | 'webp';

export const CONTENT_TYPES: Record<Format, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

export interface Fixture {
  bytes: Buffer;
  contentType: string;
  filename: string;
}

const canvas = (width: number, height: number) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 30, g: 140, b: 90 },
    },
  });

export async function makeImage(
  format: Format,
  width = 16,
  height = 12,
): Promise<Fixture> {
  const image = canvas(width, height);
  const bytes = await (
    format === 'jpeg'
      ? image.jpeg()
      : format === 'png'
        ? image.png()
        : image.webp()
  ).toBuffer();
  return {
    bytes,
    contentType: CONTENT_TYPES[format],
    filename: `background.${format}`,
  };
}

export const makePng = async (width = 16, height = 12) =>
  (await makeImage('png', width, height)).bytes;

/** Left half red, right half blue; EXIF orientation 6 displays it as 20 wide, 40 tall with red on top. */
export async function makeRotatedJpegWithMetadata(): Promise<Buffer> {
  const [width, height] = [40, 20];
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      raw[(y * width + x) * 3 + (x < width / 2 ? 0 : 2)] = 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { ImageDescription: CANARY },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '51/1 30/1 0/1',
        GPSLongitudeRef: 'W',
        GPSLongitude: '0/1 7/1 0/1',
      },
    })
    .withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/">${CANARY}</x:xmpmeta>`)
    .withIccProfile('p3')
    .toBuffer();
}

export function makeWebpWithMetadata(): Promise<Buffer> {
  return canvas(16, 12)
    .webp()
    .withExif({ IFD0: { ImageDescription: CANARY } })
    .toBuffer();
}

export const makeGif = () => canvas(16, 12).gif().toBuffer();
export const makeTiff = () => canvas(16, 12).tiff().toBuffer();
export const makeAvif = () => canvas(16, 12).avif().toBuffer();

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A valid PNG padded with one tEXt chunk so the file is exactly `size` bytes. */
export function padPngTo(png: Buffer, size: number): Buffer {
  const iend = png.subarray(png.length - 12);
  const filler = size - png.length - 12;
  if (filler < 'Comment\0'.length) throw new Error('PNG is too large to pad.');
  const text = Buffer.concat([
    Buffer.from('Comment\0', 'latin1'),
    Buffer.alloc(filler - 'Comment\0'.length, 'x'),
  ]);
  const padded = Buffer.concat([
    png.subarray(0, png.length - 12),
    pngChunk('tEXt', text),
    iend,
  ]);
  if (padded.length !== size)
    throw new Error('Padding missed the target size.');
  return padded;
}

/** A PNG whose header claims `width` x `height` but whose pixel data is a few bytes; decoding it would be absurd. */
export function makePngClaiming(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.alloc(16))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface Part {
  name: string;
  data: Buffer | string;
  filename?: string;
  type?: string;
}

const BOUNDARY = 'appearance-test-boundary';

/** A hand-built multipart body, for shapes that `FormData` will not produce. */
export function multipartBody(parts: Part[], boundary = BOUNDARY) {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const filename =
      part.filename === undefined ? '' : `; filename="${part.filename}"`;
    const type = part.type ? `Content-Type: ${part.type}\r\n` : '';
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"${filename}\r\n${type}\r\n`,
      ),
      Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data),
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
