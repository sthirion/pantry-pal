import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEME_SURFACES } from '../services/colorMath';

const css = readFileSync(join(import.meta.dirname, 'theme.css'), 'utf8');

type Tokens = Record<string, string>;

function parseTokens(block: string): Tokens {
  const tokens: Tokens = {};
  for (const [, name, value] of block.matchAll(
    /--([\w-]+):\s*(#[0-9a-f]{6});/gi,
  )) {
    tokens[name] = value;
  }
  return tokens;
}

const lightStart = css.indexOf('@media (prefers-color-scheme: light)');
const explicitDarkStart = css.indexOf(":root[data-theme='dark']");
const explicitLightStart = css.indexOf(":root[data-theme='light']");
const forcedStart = css.indexOf('@media (forced-colors: active)');
const dark = parseTokens(css.slice(0, lightStart));
const light = parseTokens(css.slice(lightStart, explicitDarkStart));
const explicitDark = parseTokens(
  css.slice(explicitDarkStart, explicitLightStart),
);
const explicitLight = parseTokens(css.slice(explicitLightStart, forcedStart));

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

// [foreground, background, minimum ratio]; 4.5 for text, 3 for UI borders and focus rings.
const PAIRS: ReadonlyArray<[string, string, number]> = [
  ['color-text', 'color-bg', 4.5],
  ['color-text', 'color-surface', 4.5],
  ['color-text-muted', 'color-surface', 4.5],
  ['color-text-muted', 'color-bg', 4.5],
  ['color-on-primary', 'color-primary', 4.5],
  ['color-primary', 'color-surface', 3],
  ['color-error', 'color-surface', 4.5],
  ['color-warning', 'color-bg', 3],
  ['color-warning', 'color-surface', 3],
  ['color-warning', 'color-row', 3],
  ['color-error', 'color-bg', 4.5],
  ['color-border', 'color-bg', 3],
  ['color-focus', 'color-bg', 3],
  ['color-focus', 'color-surface', 3],
  ['color-row', 'color-bg', 1.2],
  ['color-text', 'color-row', 4.5],
  ['color-text-muted', 'color-row', 4.5],
  ['color-error', 'color-row', 4.5],
  ['color-border', 'color-row', 3],
  ['color-focus', 'color-row', 3],
  ['color-primary', 'color-row', 3],
];

describe('theme tokens', () => {
  it('defines dark as the default and light only under the light preference', () => {
    expect(dark['color-bg']).toBe('#121212');
    expect(light['color-bg']).toBe('#ffffff');
    expect(css.slice(0, lightStart)).not.toContain('prefers-color-scheme');
    expect(css).not.toMatch(/prefers-color-scheme:\s*dark/);
  });

  it('defines the same tokens in both themes', () => {
    expect(Object.keys(light).sort()).toEqual(Object.keys(dark).sort());
  });

  it('gives an explicit Dark choice the default dark tokens, whatever the device prefers', () => {
    expect(explicitDark).toEqual(dark);
    expect(css).toMatch(
      /:root\[data-theme='dark'\]\s*\{\s*color-scheme:\s*dark;/,
    );
  });

  it('gives an explicit Light choice the light tokens, whatever the device prefers', () => {
    expect(explicitLight).toEqual(light);
    expect(css).toMatch(
      /:root\[data-theme='light'\]\s*\{\s*color-scheme:\s*light;/,
    );
  });

  it('declares the explicit choices after the device preference so they win', () => {
    expect(explicitDarkStart).toBeGreaterThan(lightStart);
    expect(explicitLightStart).toBeGreaterThan(explicitDarkStart);
  });

  it('keeps tint fills out of forced-colours mode for every theme', () => {
    expect(css.slice(forcedStart)).toMatch(
      /:root,\s*:root\[data-theme='dark'\],\s*:root\[data-theme='light'\]\s*\{[^}]*--tint-red:\s*Canvas/,
    );
  });

  it.each([
    ['the default block', css.slice(0, lightStart)],
    ['the light preference', css.slice(lightStart, explicitDarkStart)],
    [
      'an explicit Dark choice',
      css.slice(explicitDarkStart, explicitLightStart),
    ],
    ['an explicit Light choice', css.slice(explicitLightStart, forcedStart)],
    ['forced-colours mode', css.slice(forcedStart)],
  ])('defaults the accent to the primary colours in %s', (_name, block) => {
    expect(block).toContain('--color-accent: var(--color-primary);');
    expect(block).toContain('--color-on-accent: var(--color-on-primary);');
  });

  it.each([
    ['dark', dark],
    ['light', light],
  ] as const)(
    'matches the %s surfaces the accent contrast check assumes',
    (name, tokens) => {
      expect(THEME_SURFACES[name]).toEqual({
        bg: tokens['color-bg'],
        row: tokens['color-row'],
      });
    },
  );

  describe.each([
    ['dark', dark],
    ['light', light],
  ])('%s theme', (_name, tokens) => {
    it.each(PAIRS)('%s on %s meets %d:1', (fg, bg, min) => {
      expect(contrast(tokens[fg]!, tokens[bg]!)).toBeGreaterThanOrEqual(min);
    });
  });
});

const TINTS = ['red', 'orange', 'green', 'teal', 'blue', 'purple'] as const;

// What sits on a tinted row or title area; 4.5 for text, 3 for control boundaries and the focus ring.
const ON_TINT: ReadonlyArray<[string, number]> = [
  ['color-text', 4.5],
  ['color-text-muted', 4.5],
  ['color-error', 4.5],
  ['color-border', 3],
  ['color-focus', 3],
  ['color-primary', 3],
];

describe('list tints', () => {
  describe.each([
    ['dark', dark],
    ['light', light],
  ])('%s theme', (_name, tokens) => {
    it('defines exactly the six palette tints', () => {
      expect(
        Object.keys(tokens)
          .filter((name) => name.startsWith('tint-'))
          .sort(),
      ).toEqual(TINTS.map((color) => `tint-${color}`).sort());
    });

    it('gives every colour its own value', () => {
      const values = TINTS.map((color) => tokens[`tint-${color}`]);

      expect(new Set(values).size).toBe(TINTS.length);
    });

    describe.each(TINTS)('%s', (color) => {
      const tint = (): string => tokens[`tint-${color}`]!;

      it.each(ON_TINT)('%s on the tint meets %d:1', (fg, min) => {
        expect(contrast(tokens[fg]!, tint())).toBeGreaterThanOrEqual(min);
      });

      it('stands out from the row surface by at least 1.2:1', () => {
        expect(
          contrast(tint(), tokens['color-surface']!),
        ).toBeGreaterThanOrEqual(1.2);
      });

      it('stands out from the page background behind the title area by at least 1.2:1', () => {
        expect(contrast(tint(), tokens['color-bg']!)).toBeGreaterThanOrEqual(
          1.2,
        );
      });
    });
  });
});
