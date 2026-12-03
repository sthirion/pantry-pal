import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contrastRatio, hexToRgb, THEME_SURFACES } from '../services/colorMath';
import type { PixelData, PixelReader } from '../services/imagePalette';
import { readCachedPalette } from '../services/paletteCache';
import { useImagePalette } from './useImagePalette';

const SIZE = 8;
const root = document.documentElement;
const variable = (name: string): string => root.style.getPropertyValue(name);

function solid(r: number, g: number, b: number): PixelData {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i);
  return { data, width: SIZE, height: SIZE };
}

const blueReader = (): PixelReader => vi.fn(async () => solid(30, 60, 220));
const IMAGE = '/generated/image-one';
const OTHER_IMAGE = '/generated/image-two';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  root.removeAttribute('data-theme');
  root.removeAttribute('style');
  vi.unstubAllGlobals();
});

describe('useImagePalette', () => {
  it('sets the frame and accent variables from the image', async () => {
    renderHook(() => useImagePalette(IMAGE, blueReader()));

    await waitFor(() => expect(variable('--color-frame-start')).not.toBe(''));
    expect(variable('--color-frame-end')).toMatch(/^#[0-9a-f]{6}$/);
    expect(variable('--color-accent')).toMatch(/^#[0-9a-f]{6}$/);
    expect(variable('--color-on-accent')).toMatch(/^#(000000|ffffff)$/);
  });

  it('keeps the accent readable against its text and the theme surfaces', async () => {
    renderHook(() => useImagePalette(IMAGE, blueReader()));

    await waitFor(() => expect(variable('--color-accent')).not.toBe(''));
    const accent = hexToRgb(variable('--color-accent'));
    expect(
      contrastRatio(accent, hexToRgb(variable('--color-on-accent'))),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(accent, hexToRgb(THEME_SURFACES.dark.row)),
    ).toBeGreaterThanOrEqual(3);
  });

  it('removes every variable when the picture goes away', async () => {
    const { rerender } = renderHook(
      ({ url }: { url: string | undefined }) =>
        useImagePalette(url, blueReader()),
      { initialProps: { url: IMAGE as string | undefined } },
    );
    await waitFor(() => expect(variable('--color-accent')).not.toBe(''));

    rerender({ url: undefined });

    expect(variable('--color-frame-start')).toBe('');
    expect(variable('--color-frame-end')).toBe('');
    expect(variable('--color-accent')).toBe('');
    expect(variable('--color-on-accent')).toBe('');
  });

  it('removes every variable on unmount', async () => {
    const { unmount } = renderHook(() => useImagePalette(IMAGE, blueReader()));
    await waitFor(() => expect(variable('--color-accent')).not.toBe(''));

    unmount();

    expect(variable('--color-frame-start')).toBe('');
    expect(variable('--color-accent')).toBe('');
  });

  it('recomputes the accent when the device theme changes', async () => {
    root.setAttribute('data-theme', 'dark');
    renderHook(() => useImagePalette(IMAGE, blueReader()));
    await waitFor(() => expect(variable('--color-accent')).not.toBe(''));
    const darkAccent = variable('--color-accent');

    act(() => root.setAttribute('data-theme', 'light'));

    await waitFor(() =>
      expect(variable('--color-accent')).not.toBe(darkAccent),
    );
    expect(
      contrastRatio(
        hexToRgb(variable('--color-accent')),
        hexToRgb(THEME_SURFACES.light.row),
      ),
    ).toBeGreaterThanOrEqual(3);
  });

  it('keeps the theme defaults when the image has no colour', async () => {
    const grey = vi.fn(async () => solid(128, 128, 128));
    renderHook(() => useImagePalette(IMAGE, grey));
    await waitFor(() => expect(grey).toHaveBeenCalled());

    expect(variable('--color-frame-start')).toBe('');
  });

  it('keeps the theme defaults when the pixels cannot be read', async () => {
    const unreadable = vi.fn(async () => null);
    renderHook(() => useImagePalette(IMAGE, unreadable));
    await waitFor(() => expect(unreadable).toHaveBeenCalled());

    expect(variable('--color-frame-start')).toBe('');
  });

  it('keeps the theme defaults when reading throws', async () => {
    const failing = vi.fn(async () => {
      throw new Error('tainted');
    });
    renderHook(() => useImagePalette(IMAGE, failing));
    await waitFor(() => expect(failing).toHaveBeenCalled());

    expect(variable('--color-frame-start')).toBe('');
  });

  it('leaves the accent to the theme primary in forced-colours mode', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('forced-colors'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    renderHook(() => useImagePalette(IMAGE, blueReader()));

    await waitFor(() => expect(variable('--color-frame-start')).not.toBe(''));
    expect(variable('--color-accent')).toBe('');
  });

  it('caches the palette and paints it at once on the next visit without reading pixels', async () => {
    const first = renderHook(() => useImagePalette(IMAGE, blueReader()));
    await waitFor(() => expect(readCachedPalette(IMAGE)).not.toBeNull());
    first.unmount();
    const reader = blueReader();

    renderHook(() => useImagePalette(IMAGE, reader));

    expect(variable('--color-frame-start')).toBe(
      readCachedPalette(IMAGE)!.frameStart,
    );
    expect(reader).not.toHaveBeenCalled();
  });

  it('does not cache blob urls', async () => {
    const reader = blueReader();
    renderHook(() => useImagePalette('blob:generated', reader));
    await waitFor(() => expect(variable('--color-frame-start')).not.toBe(''));

    expect(localStorage.length).toBe(0);
  });

  it('ignores a result that arrives after the image changed', async () => {
    let finish: (pixels: PixelData) => void = () => undefined;
    const slow: PixelReader = (url) =>
      url === IMAGE
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(null);
    const { rerender } = renderHook(
      ({ url }: { url: string }) => useImagePalette(url, slow),
      { initialProps: { url: IMAGE } },
    );
    rerender({ url: OTHER_IMAGE });

    await act(async () => finish(solid(30, 60, 220)));

    expect(variable('--color-frame-start')).toBe('');
  });
});
