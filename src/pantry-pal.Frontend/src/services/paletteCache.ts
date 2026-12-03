import { HEX_COLOR } from './colorMath';
import type { ImagePalette } from './imagePalette';

const KEY_PREFIX = 'pantry-pal:palette:';
export const MAX_CACHED_PALETTES = 5;

interface StoredPalette extends ImagePalette {
  readonly savedAt: number;
}

/** localStorage is untrusted: only a record of three strict hex colours and a timestamp is used. */
function parse(raw: string | null): StoredPalette | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;
    const { frameStart, frameEnd, accent, savedAt } = value as Record<
      string,
      unknown
    >;
    if (
      typeof frameStart !== 'string' ||
      typeof frameEnd !== 'string' ||
      typeof accent !== 'string' ||
      !HEX_COLOR.test(frameStart) ||
      !HEX_COLOR.test(frameEnd) ||
      !HEX_COLOR.test(accent)
    ) {
      return null;
    }
    return {
      frameStart,
      frameEnd,
      accent,
      savedAt:
        typeof savedAt === 'number' && Number.isFinite(savedAt) ? savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function readCachedPalette(url: string): ImagePalette | null {
  try {
    const stored = parse(localStorage.getItem(KEY_PREFIX + url));
    return stored
      ? {
          frameStart: stored.frameStart,
          frameEnd: stored.frameEnd,
          accent: stored.accent,
        }
      : null;
  } catch {
    return null;
  }
}

/** Saves the palette and drops the oldest entries beyond the last few. */
export function writeCachedPalette(
  url: string,
  palette: ImagePalette,
  now: number = Date.now(),
): void {
  try {
    localStorage.setItem(
      KEY_PREFIX + url,
      JSON.stringify({ ...palette, savedAt: now }),
    );
    const entries: { key: string; savedAt: number }[] = [];
    const invalid: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key === null || !key.startsWith(KEY_PREFIX)) continue;
      const stored = parse(localStorage.getItem(key));
      if (stored === null) invalid.push(key);
      else entries.push({ key, savedAt: stored.savedAt });
    }
    const evicted = entries
      .sort((a, b) => b.savedAt - a.savedAt)
      .slice(MAX_CACHED_PALETTES)
      .map(({ key }) => key);
    [...invalid, ...evicted].forEach((key) => localStorage.removeItem(key));
  } catch {
    // Storage may be full or blocked; the palette is just recomputed next time.
  }
}
