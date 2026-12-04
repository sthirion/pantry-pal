/**
 * Barcode pictures drawn from the digits, so the scanner specs need no binary files and no barcode library: PNG
 * photos for the file input and a Y4M clip for Chromium's fake camera. The same input always gives the same bytes.
 */
import { crc32, deflateSync } from 'node:zlib';

/** Left-hand "odd" (L) patterns of the digits 0 to 9; the other two sets are derived from them. */
const L_CODES = [
  '0001101',
  '0011001',
  '0010011',
  '0111101',
  '0100011',
  '0110001',
  '0101111',
  '0111011',
  '0110111',
  '0001011',
] as const;

/** Which of the L and G sets encodes the left half of an EAN-13, chosen by its first digit. */
const EAN13_PARITY = [
  'LLLLLL',
  'LLGLGG',
  'LLGGLG',
  'LLGGGL',
  'LGLLGG',
  'LGGLLG',
  'LGGGLL',
  'LGLGLG',
  'LGLGGL',
  'LGGLGL',
] as const;

/** Parity of the six UPC-E digits for number system 0, chosen by the check digit; number system 1 is the inverse. */
const UPCE_PARITY = [
  'GGGLLL',
  'GGLGLL',
  'GGLLGL',
  'GGLLLG',
  'GLGGLL',
  'GLLGGL',
  'GLLLGG',
  'GLGLGL',
  'GLGLLG',
  'GLLGLG',
] as const;

type DigitSet = 'L' | 'G' | 'R';

function encodeDigit(digit: string, set: DigitSet): string {
  const odd = L_CODES[Number(digit)]!;
  if (set === 'L') return odd;
  const right = [...odd].map((bit) => (bit === '1' ? '0' : '1')).join('');
  return set === 'R' ? right : [...right].reverse().join('');
}

function encodeDigits(digits: string, sets: string): string {
  return [...digits]
    .map((digit, i) => encodeDigit(digit, sets[i] as DigitSet))
    .join('');
}

function ean13Modules(code: string): string {
  const left = encodeDigits(code.slice(1, 7), EAN13_PARITY[Number(code[0])]!);
  return `101${left}01010${encodeDigits(code.slice(7), 'RRRRRR')}101`;
}

function ean8Modules(code: string): string {
  return `101${encodeDigits(code.slice(0, 4), 'LLLL')}01010${encodeDigits(code.slice(4), 'RRRR')}101`;
}

function upcEModules(code: string): string {
  let parity: string = UPCE_PARITY[Number(code[7])]!;
  if (code[0] === '1') {
    parity = [...parity].map((set) => (set === 'L' ? 'G' : 'L')).join('');
  }
  return `101${encodeDigits(code.slice(1, 7), parity)}010101`;
}

export type Symbology = 'ean_13' | 'ean_8' | 'upc_a' | 'upc_e';

/** The bars of `code` as a string of modules, `1` for black. The digits are drawn as given, valid or not. */
function modules(symbology: Symbology, code: string): string {
  switch (symbology) {
    case 'ean_13':
      return ean13Modules(code);
    case 'upc_a':
      return ean13Modules(`0${code}`);
    case 'ean_8':
      return ean8Modules(code);
    case 'upc_e':
      return upcEModules(code);
  }
}

const WHITE = 235;
const BLACK = 16;

/** A grayscale picture with the bars centred on white; wide enough quiet zones come from the margins. */
function raster(
  bars: string,
  width: number,
  height: number,
  moduleWidth: number,
): Buffer {
  const row = Buffer.alloc(width, WHITE);
  const left = Math.floor((width - bars.length * moduleWidth) / 2);
  [...bars].forEach((bit, i) => {
    if (bit !== '1') return;
    const from = left + i * moduleWidth;
    row.fill(BLACK, from, from + moduleWidth);
  });
  const pixels = Buffer.alloc(width * height, WHITE);
  const top = Math.floor(height / 4);
  for (let y = top; y < height - top; y += 1) row.copy(pixels, y * width);
  return pixels;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** An 8-bit grayscale PNG. */
function png(pixels: Buffer, width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  // Each scan line starts with filter type 0 (none).
  const lines = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    pixels.copy(lines, y * (width + 1) + 1, y * width, (y + 1) * width);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(lines)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const PHOTO_WIDTH = 600;
const PHOTO_HEIGHT = 320;
const PHOTO_MODULE_WIDTH = 4;

export interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

function pngFile(name: string, bars: string): UploadFile {
  return {
    name,
    mimeType: 'image/png',
    buffer: png(
      raster(bars, PHOTO_WIDTH, PHOTO_HEIGHT, PHOTO_MODULE_WIDTH),
      PHOTO_WIDTH,
      PHOTO_HEIGHT,
    ),
  };
}

export const barcodePhoto = (symbology: Symbology, code: string): UploadFile =>
  pngFile(`${symbology}-${code}.png`, modules(symbology, code));

export const blankPhoto = (): UploadFile => pngFile('blank.png', '');

/** A file the browser accepts in the input but cannot open as an image. */
export const brokenPhoto = (): UploadFile => ({
  name: 'broken.png',
  mimeType: 'image/png',
  buffer: Buffer.from('this is not an image'),
});

const FRAME_WIDTH = 640;
const FRAME_HEIGHT = 480;
const FRAME_MODULE_WIDTH = 4;

/** A one-frame Y4M clip (Chromium loops it) showing the barcode, for `--use-file-for-fake-video-capture`. */
export function barcodeVideo(symbology: Symbology, code: string): Buffer {
  const chroma = Buffer.alloc((FRAME_WIDTH / 2) * (FRAME_HEIGHT / 2) * 2, 128);
  return Buffer.concat([
    Buffer.from(
      `YUV4MPEG2 W${FRAME_WIDTH} H${FRAME_HEIGHT} F10:1 Ip A1:1 C420jpeg\nFRAME\n`,
      'ascii',
    ),
    raster(
      modules(symbology, code),
      FRAME_WIDTH,
      FRAME_HEIGHT,
      FRAME_MODULE_WIDTH,
    ),
    chroma,
  ]);
}
