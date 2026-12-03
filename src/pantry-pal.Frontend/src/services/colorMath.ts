export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface Hsl {
  /** Degrees, 0 up to but not including 360. */
  readonly h: number;
  /** 0 to 1. */
  readonly s: number;
  /** 0 to 1. */
  readonly l: number;
}

export type ThemeName = 'light' | 'dark';

/** `--color-bg` and `--color-row` per theme; theme.test.ts keeps these equal to theme.css. */
export const THEME_SURFACES: Readonly<
  Record<ThemeName, { readonly bg: string; readonly row: string }>
> = {
  dark: { bg: '#121212', row: '#262626' },
  light: { bg: '#ffffff', row: '#e8e8e8' },
};

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const TEXT_CONTRAST = 4.5;
const NON_TEXT_CONTRAST = 3;
const LIGHTNESS_STEP = 0.02;
const START_LIGHTNESS = 0.5;
const MIN_LIGHTNESS = 0.04;
const MAX_LIGHTNESS = 0.96;
const BLACK = '#000000';
const WHITE = '#ffffff';

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const l = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { h: 0, s: 0, l };
  const s = delta / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === red) h = ((green - blue) / delta) % 6;
  else if (max === green) h = (blue - red) / delta + 2;
  else h = (red - green) / delta + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

export function hslToRgb({ h, s, l }: Hsl): Rgb {
  const hue = (((h % 360) + 360) % 360) / 60;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs((hue % 2) - 1));
  const sector = Math.floor(hue);
  const [r1, g1, b1] = (
    [
      [chroma, x, 0],
      [x, chroma, 0],
      [0, chroma, x],
      [0, x, chroma],
      [x, 0, chroma],
      [chroma, 0, x],
    ] as const
  )[sector % 6]!;
  const m = l - chroma / 2;
  const channel = (value: number): number => Math.round((value + m) * 255);
  return { r: channel(r1), g: channel(g1), b: channel(b1) };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const part = (value: number): string =>
    clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** Throws on anything but `#rrggbb`; callers validate untrusted text with HEX_COLOR first. */
export function hexToRgb(hex: string): Rgb {
  if (!HEX_COLOR.test(hex)) throw new Error('Not a #rrggbb colour');
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

/** WCAG 2.x relative luminance. */
export function relativeLuminance({ r, g, b }: Rgb): number {
  const [red, green, blue] = [r, g, b].map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Black or white text, whichever reads better on the colour. */
export function bestOnColor(background: Rgb): string {
  return contrastRatio(background, hexToRgb(BLACK)) >=
    contrastRatio(background, hexToRgb(WHITE))
    ? BLACK
    : WHITE;
}

export interface Accent {
  readonly accent: string;
  readonly onAccent: string;
}

/**
 * The accent for a hue and saturation, with the lightness nearest the middle that keeps its text
 * at 4.5:1 and the accent itself at 3:1 against the theme's row and page background (WCAG 1.4.11).
 * Null when no lightness passes, so the caller keeps the theme's primary colours.
 */
export function pickAccent(
  hue: number,
  saturation: number,
  theme: ThemeName,
  themeSurfaces: { readonly bg: string; readonly row: string } = THEME_SURFACES[
    theme
  ],
): Accent | null {
  const surfaces = [hexToRgb(themeSurfaces.row), hexToRgb(themeSurfaces.bg)];
  const sat = clamp(saturation, 0, 1);
  const steps = Math.ceil(1 / LIGHTNESS_STEP);
  for (let step = 0; step <= steps; step += 1) {
    for (const direction of step === 0 ? [1] : [-1, 1]) {
      const l = START_LIGHTNESS + direction * step * LIGHTNESS_STEP;
      if (l < MIN_LIGHTNESS || l > MAX_LIGHTNESS) continue;
      const rgb = hslToRgb({ h: hue, s: sat, l });
      const onAccent = bestOnColor(rgb);
      if (
        contrastRatio(rgb, hexToRgb(onAccent)) >= TEXT_CONTRAST &&
        surfaces.every(
          (surface) => contrastRatio(rgb, surface) >= NON_TEXT_CONTRAST,
        )
      ) {
        return { accent: rgbToHex(rgb), onAccent };
      }
    }
  }
  return null;
}
