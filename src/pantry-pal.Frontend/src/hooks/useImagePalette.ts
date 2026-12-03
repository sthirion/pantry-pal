import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  pickAccent,
  hexToRgb,
  rgbToHsl,
  type ThemeName,
} from '../services/colorMath';
import {
  extractPalette,
  readImagePixels,
  type ImagePalette,
  type PixelReader,
} from '../services/imagePalette';
import {
  readCachedPalette,
  writeCachedPalette,
} from '../services/paletteCache';

const FRAME_START = '--color-frame-start';
const FRAME_END = '--color-frame-end';
const ACCENT = '--color-accent';
const ON_ACCENT = '--color-on-accent';
const THEME_ATTRIBUTE = 'data-theme';
const LIGHT_QUERY = '(prefers-color-scheme: light)';
const FORCED_COLORS_QUERY = '(forced-colors: active)';

const matches = (query: string): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia(query).matches;

function currentTheme(): ThemeName {
  const explicit = document.documentElement.getAttribute(THEME_ATTRIBUTE);
  if (explicit === 'light' || explicit === 'dark') return explicit;
  return matches(LIGHT_QUERY) ? 'light' : 'dark';
}

/** The theme in effect: the device's explicit choice on the root, else the system preference. */
function useEffectiveTheme(): ThemeName {
  const [theme, setTheme] = useState(currentTheme);
  useEffect(() => {
    const update = () => setTheme(currentTheme());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [THEME_ATTRIBUTE],
    });
    const query =
      typeof window.matchMedia === 'function'
        ? window.matchMedia(LIGHT_QUERY)
        : null;
    query?.addEventListener?.('change', update);
    return () => {
      observer.disconnect();
      query?.removeEventListener?.('change', update);
    };
  }, []);
  return theme;
}

/**
 * Colours the frame gradient and the accent from the picture while one is shown. A cached palette
 * paints at once; otherwise the picture is sampled off the critical path. The variables are
 * removed when the picture goes away, so the theme's own colours return.
 */
export function useImagePalette(
  url: string | undefined,
  readPixels: PixelReader = readImagePixels,
): void {
  const theme = useEffectiveTheme();
  // Blob URLs change every session, so they would only crowd real entries out of the cache.
  const cacheable = url !== undefined && !url.startsWith('blob:');
  const cached = useMemo(
    () => (url !== undefined && cacheable ? readCachedPalette(url) : null),
    [url, cacheable],
  );
  const [computed, setComputed] = useState<{
    url: string;
    palette: ImagePalette;
  }>();
  const palette = computed && computed.url === url ? computed.palette : cached;

  // The reader is read through a ref so a new function each render cannot restart the sampling.
  const reader = useRef(readPixels);
  useEffect(() => {
    reader.current = readPixels;
  });

  useEffect(() => {
    if (url === undefined || cached) return;
    let active = true;
    void reader
      .current(url)
      .then((pixels) => {
        const extracted = pixels ? extractPalette(pixels) : null;
        if (!active || !extracted) return;
        if (cacheable) writeCachedPalette(url, extracted);
        setComputed({ url, palette: extracted });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [url, cached, cacheable]);

  useLayoutEffect(() => {
    if (!palette) return;
    const style = document.documentElement.style;
    style.setProperty(FRAME_START, palette.frameStart);
    style.setProperty(FRAME_END, palette.frameEnd);
    // System colours rule in forced-colours mode, and a failed contrast check keeps the primary.
    const accent = matches(FORCED_COLORS_QUERY)
      ? null
      : pickAccent(...hueAndSaturation(palette.accent), theme);
    if (accent) {
      style.setProperty(ACCENT, accent.accent);
      style.setProperty(ON_ACCENT, accent.onAccent);
    }
    return () => {
      for (const name of [FRAME_START, FRAME_END, ACCENT, ON_ACCENT]) {
        style.removeProperty(name);
      }
    };
  }, [palette, theme]);
}

function hueAndSaturation(hex: string): [number, number] {
  const { h, s } = rgbToHsl(hexToRgb(hex));
  return [h, s];
}
