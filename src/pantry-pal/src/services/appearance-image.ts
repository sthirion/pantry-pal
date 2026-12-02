import sharp from 'sharp';
import type { Sharp } from 'sharp';
import { ValidationError } from '../errors.js';

export const MAX_IMAGE_BYTES = 10_485_760;
export const MAX_IMAGE_DIMENSION = 8_192;
export const MAX_IMAGE_PIXELS = 32_000_000;
const JPEG_QUALITY = 90;
const WEBP_QUALITY = 90;

export type ImageContentType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface ProcessedImage {
  contentType: ImageContentType;
  width: number;
  height: number;
  /** Re-encoded pixels: upright, without EXIF, GPS, XMP or ICC data. */
  data: Buffer;
}

interface Format {
  contentType: ImageContentType;
  /** The decoder name libvips reports for this type. */
  decoder: string;
  encode: (image: Sharp) => Sharp;
}

const FORMATS: Record<ImageContentType, Format> = {
  'image/jpeg': {
    contentType: 'image/jpeg',
    decoder: 'jpeg',
    encode: (image) => image.jpeg({ quality: JPEG_QUALITY }),
  },
  'image/png': {
    contentType: 'image/png',
    decoder: 'png',
    encode: (image) => image.png(),
  },
  'image/webp': {
    contentType: 'image/webp',
    decoder: 'webp',
    encode: (image) => image.webp({ quality: WEBP_QUALITY }),
  },
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const startsWith = (bytes: Uint8Array, offset: number, text: number[]) =>
  text.every((byte, index) => bytes[offset + index] === byte);

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

/** Identifies JPEG, PNG and WebP by magic bytes so no other format ever reaches the decoder. */
export function sniffImageType(
  bytes: Uint8Array,
): ImageContentType | undefined {
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, 0, PNG_SIGNATURE)) return 'image/png';
  if (
    startsWith(bytes, 0, ascii('RIFF')) &&
    startsWith(bytes, 8, ascii('WEBP'))
  ) {
    return 'image/webp';
  }
  return undefined;
}

const invalid = (message: string) =>
  new ValidationError([{ path: 'file', message }]);

/** Decodes one image at a time: a 32-megapixel decode holds well over 100 MiB. */
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Validates the actual image content and returns it re-encoded, upright and stripped of metadata.
 * The header is read and the dimension limits are checked before any pixel is decoded.
 * Throws `ValidationError` for unsupported, corrupt or over-limit content.
 */
export function processImage(bytes: Buffer): Promise<ProcessedImage> {
  if (bytes.length === 0) {
    return Promise.reject(invalid('The file is empty.'));
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    return Promise.reject(invalid('The file is larger than 10 MiB.'));
  }
  const contentType = sniffImageType(bytes);
  if (!contentType) {
    return Promise.reject(
      invalid('The file must be a JPEG, PNG or WebP image.'),
    );
  }
  return serialized(() => decode(bytes, FORMATS[contentType]));
}

async function decode(bytes: Buffer, format: Format): Promise<ProcessedImage> {
  const open = () =>
    sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'warning' });
  try {
    const header = await open().metadata();
    if (header.format !== format.decoder) {
      throw invalid('The file content does not match a supported image.');
    }
    const { width, height } = header;
    if (!width || !height) throw invalid('The image has no dimensions.');
    // An EXIF turn swaps the axes, so each axis is checked against the same limit.
    if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
      throw invalid('The image is wider or taller than 8,192 pixels.');
    }
    if (width * height > MAX_IMAGE_PIXELS) {
      throw invalid('The image has more than 32,000,000 pixels.');
    }
    const { data, info } = await format
      .encode(open().autoOrient())
      .toBuffer({ resolveWithObject: true });
    return {
      contentType: format.contentType,
      width: info.width,
      height: info.height,
      data,
    };
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw invalid('The image content is corrupt or unreadable.');
  }
}
