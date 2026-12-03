import { describe, expect, it } from 'vitest';
import { hexToRgb, rgbToHsl, type Rgb } from './colorMath';
import { extractPalette, type PixelData } from './imagePalette';

const SIZE = 32;
const RED: Rgb = { r: 220, g: 30, b: 30 };
const BLUE: Rgb = { r: 30, g: 60, b: 220 };
const GREY: Rgb = { r: 128, g: 128, b: 128 };
const WHITE: Rgb = { r: 250, g: 250, b: 250 };
const BLACK: Rgb = { r: 5, g: 5, b: 5 };

function image(
  colourAt: (x: number, y: number) => Rgb | null,
  size = SIZE,
): PixelData {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const colour = colourAt(x, y);
      const i = (y * size + x) * 4;
      data.set(colour ? [colour.r, colour.g, colour.b, 255] : [0, 0, 0, 0], i);
    }
  }
  return { data, width: size, height: size };
}

const hueOf = (hex: string): number => rgbToHsl(hexToRgb(hex)).h;
const hueDistance = (a: number, b: number): number =>
  Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

describe('extractPalette', () => {
  it('takes the frame start from the top-left and the end from the bottom-right', () => {
    const pixels = image((x, y) => (x + y < SIZE ? RED : BLUE));

    const palette = extractPalette(pixels)!;

    expect(
      hueDistance(hueOf(palette.frameStart), rgbToHsl(RED).h),
    ).toBeLessThan(8);
    expect(hueDistance(hueOf(palette.frameEnd), rgbToHsl(BLUE).h)).toBeLessThan(
      8,
    );
  });

  it('boosts frame colours to at least 55% saturation and 45–65% lightness', () => {
    const muted: Rgb = { r: 150, g: 70, b: 70 };
    const pixels = image(() => muted);

    const { frameStart, frameEnd } = extractPalette(pixels)!;

    for (const hex of [frameStart, frameEnd]) {
      const { s, l } = rgbToHsl(hexToRgb(hex));
      expect(s).toBeGreaterThanOrEqual(0.54);
      expect(l).toBeGreaterThanOrEqual(0.44);
      expect(l).toBeLessThanOrEqual(0.66);
    }
  });

  it('uses the dominant hue of the whole image for the accent', () => {
    const pixels = image((x) => (x < 22 ? BLUE : RED));

    const { accent } = extractPalette(pixels)!;

    expect(hueDistance(hueOf(accent), rgbToHsl(BLUE).h)).toBeLessThan(8);
  });

  it('returns null for a grey image so the theme defaults stay', () => {
    expect(extractPalette(image(() => GREY))).toBeNull();
  });

  it('ignores near-black and near-white pixels', () => {
    const pixels = image((x) => (x % 2 === 0 ? BLACK : WHITE));

    expect(extractPalette(pixels)).toBeNull();
  });

  it('ignores near-transparent pixels', () => {
    expect(extractPalette(image(() => null))).toBeNull();
  });

  it('picks the blue in a mostly white snow image with a little blue', () => {
    const pixels = image((x, y) => (x < 6 && y < 12 ? BLUE : WHITE));

    const { accent, frameStart, frameEnd } = extractPalette(pixels)!;

    expect(hueDistance(hueOf(accent), rgbToHsl(BLUE).h)).toBeLessThan(8);
    expect(hueDistance(hueOf(frameStart), rgbToHsl(BLUE).h)).toBeLessThan(8);
    expect(hueDistance(hueOf(frameEnd), rgbToHsl(BLUE).h)).toBeLessThan(8);
  });

  it('returns null when vivid pixels are too rare', () => {
    const pixels = image((x, y) => (x === 0 && y < 3 ? BLUE : WHITE));

    expect(extractPalette(pixels)).toBeNull();
  });

  it('averages a hue bucket that straddles red without drifting to green', () => {
    const slightlyPink: Rgb = { r: 220, g: 30, b: 60 };
    const slightlyOrange: Rgb = { r: 220, g: 60, b: 30 };
    const pixels = image((x) => (x % 2 === 0 ? slightlyPink : slightlyOrange));

    const { accent } = extractPalette(pixels)!;

    expect(hueDistance(hueOf(accent), 0)).toBeLessThan(15);
  });
});
