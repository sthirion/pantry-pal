import { beforeEach, describe, expect, it } from 'vitest';
import type { ImagePalette } from './imagePalette';
import {
  MAX_CACHED_PALETTES,
  readCachedPalette,
  writeCachedPalette,
} from './paletteCache';

const PREFIX = 'pantry-pal:palette:';
const PALETTE: ImagePalette = {
  frameStart: '#112233',
  frameEnd: '#aabbcc',
  accent: '#445566',
};
const urlOf = (n: number): string => `/images/test-${n}`;

beforeEach(() => {
  localStorage.clear();
});

describe('palette cache', () => {
  it('returns a palette that was written', () => {
    writeCachedPalette(urlOf(1), PALETTE);

    expect(readCachedPalette(urlOf(1))).toEqual(PALETTE);
  });

  it('returns null for an unknown url', () => {
    expect(readCachedPalette(urlOf(1))).toBeNull();
  });

  it('stores under a namespaced key', () => {
    writeCachedPalette(urlOf(1), PALETTE);

    expect(localStorage.getItem(PREFIX + urlOf(1))).not.toBeNull();
  });

  it.each([
    ['not json', 'not json'],
    ['a non-object', '"#112233"'],
    ['null', 'null'],
    [
      'a colour that is not hex',
      JSON.stringify({ ...PALETTE, frameStart: 'url(javascript:alert(1))' }),
    ],
    ['a short hex', JSON.stringify({ ...PALETTE, accent: '#123' })],
    [
      'a hex with trailing text',
      JSON.stringify({ ...PALETTE, frameEnd: '#112233; x' }),
    ],
    [
      'a missing field',
      JSON.stringify({ frameStart: '#112233', frameEnd: '#112233' }),
    ],
    ['a non-string field', JSON.stringify({ ...PALETTE, accent: 5 })],
  ])('ignores a tampered entry: %s', (_name, raw) => {
    localStorage.setItem(PREFIX + urlOf(1), raw);

    expect(readCachedPalette(urlOf(1))).toBeNull();
  });

  it('keeps only the most recent entries', () => {
    for (let n = 1; n <= MAX_CACHED_PALETTES + 2; n += 1) {
      writeCachedPalette(urlOf(n), PALETTE, n);
    }

    const kept = Array.from({ length: MAX_CACHED_PALETTES + 2 }, (_, i) =>
      readCachedPalette(urlOf(i + 1)),
    ).filter(Boolean);
    expect(kept).toHaveLength(MAX_CACHED_PALETTES);
    expect(readCachedPalette(urlOf(1))).toBeNull();
    expect(readCachedPalette(urlOf(MAX_CACHED_PALETTES + 2))).toEqual(PALETTE);
  });

  it('removes invalid entries it finds while trimming', () => {
    localStorage.setItem(PREFIX + 'broken', '{');

    writeCachedPalette(urlOf(1), PALETTE);

    expect(localStorage.getItem(PREFIX + 'broken')).toBeNull();
  });

  it('leaves unrelated storage alone', () => {
    localStorage.setItem('other', 'value');

    writeCachedPalette(urlOf(1), PALETTE);

    expect(localStorage.getItem('other')).toBe('value');
  });
});
