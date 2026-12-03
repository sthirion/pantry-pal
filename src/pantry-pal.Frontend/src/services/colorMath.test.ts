import { describe, expect, it } from 'vitest';
import {
  THEME_SURFACES,
  bestOnColor,
  contrastRatio,
  hexToRgb,
  hslToRgb,
  pickAccent,
  relativeLuminance,
  rgbToHex,
  rgbToHsl,
  type ThemeName,
} from './colorMath';

const THEMES: readonly ThemeName[] = ['dark', 'light'];

describe('rgb and hsl conversion', () => {
  it.each([
    [
      { r: 255, g: 0, b: 0 },
      { h: 0, s: 1, l: 0.5 },
    ],
    [
      { r: 0, g: 255, b: 0 },
      { h: 120, s: 1, l: 0.5 },
    ],
    [
      { r: 0, g: 0, b: 255 },
      { h: 240, s: 1, l: 0.5 },
    ],
    [
      { r: 255, g: 255, b: 255 },
      { h: 0, s: 0, l: 1 },
    ],
  ])('rgbToHsl converts %j', (rgb, hsl) => {
    const result = rgbToHsl(rgb);

    expect(result.h).toBeCloseTo(hsl.h);
    expect(result.s).toBeCloseTo(hsl.s);
    expect(result.l).toBeCloseTo(hsl.l);
  });

  it('hslToRgb inverts rgbToHsl for arbitrary colours', () => {
    const rgb = { r: 200, g: 120, b: 40 };

    expect(hslToRgb(rgbToHsl(rgb))).toEqual(rgb);
  });

  it('hslToRgb wraps negative and over-full hues', () => {
    expect(hslToRgb({ h: -120, s: 1, l: 0.5 })).toEqual(
      hslToRgb({ h: 240, s: 1, l: 0.5 }),
    );
  });

  it('hex helpers round-trip and reject anything but #rrggbb', () => {
    expect(rgbToHex(hexToRgb('#1a56c4'))).toBe('#1a56c4');
    expect(() => hexToRgb('red')).toThrow();
  });
});

describe('contrast', () => {
  it('gives black on white the maximum ratio of 21', () => {
    const ratio = contrastRatio(hexToRgb('#000000'), hexToRgb('#ffffff'));

    expect(ratio).toBeCloseTo(21);
  });

  it('is symmetric', () => {
    const a = hexToRgb('#1a56c4');
    const b = hexToRgb('#e8e8e8');

    expect(contrastRatio(a, b)).toBe(contrastRatio(b, a));
  });

  it('computes relative luminance of white as 1 and black as 0', () => {
    expect(relativeLuminance(hexToRgb('#ffffff'))).toBeCloseTo(1);
    expect(relativeLuminance(hexToRgb('#000000'))).toBe(0);
  });

  it('picks white text on dark colours and black text on light colours', () => {
    expect(bestOnColor(hexToRgb('#10204a'))).toBe('#ffffff');
    expect(bestOnColor(hexToRgb('#f5d76e'))).toBe('#000000');
  });
});

describe('pickAccent', () => {
  describe.each(THEMES)('%s theme', (theme) => {
    it.each([0, 45, 120, 180, 240, 300])(
      'meets 4.5:1 for its text and 3:1 against the row and background at hue %d',
      (hue) => {
        const picked = pickAccent(hue, 0.7, theme)!;
        const accent = hexToRgb(picked.accent);

        expect(picked).not.toBeNull();
        expect(
          contrastRatio(accent, hexToRgb(picked.onAccent)),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(accent, hexToRgb(THEME_SURFACES[theme].row)),
        ).toBeGreaterThanOrEqual(3);
        expect(
          contrastRatio(accent, hexToRgb(THEME_SURFACES[theme].bg)),
        ).toBeGreaterThanOrEqual(3);
      },
    );
  });

  it('chooses a lighter accent in the dark theme than in the light theme', () => {
    const dark = rgbToHsl(hexToRgb(pickAccent(240, 0.7, 'dark')!.accent));
    const light = rgbToHsl(hexToRgb(pickAccent(240, 0.7, 'light')!.accent));

    expect(dark.l).toBeGreaterThan(light.l);
  });

  it('keeps the hue it was given', () => {
    const picked = pickAccent(200, 0.8, 'dark')!;

    expect(rgbToHsl(hexToRgb(picked.accent)).h).toBeCloseTo(200, -1);
  });

  it('returns null when no lightness satisfies every contrast rule', () => {
    // A dark row and a light page leave no accent that is 3:1 against both.
    const squeezed = { row: '#4d4d4d', bg: '#d0d0d0' };

    expect(pickAccent(0, 0, 'dark', squeezed)).toBeNull();
  });
});
