import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WIDE_LAYOUT_MIN_WIDTH, useWideLayout } from './useWideLayout';

let width = 0;
const listeners = new Set<() => void>();

const stubViewport = (initialWidth: number) => {
  width = initialWidth;
  listeners.clear();
  vi.stubGlobal('matchMedia', (query: string) => {
    const minWidth = Number(/min-width: (\d+)px/.exec(query)?.[1]);
    return {
      get matches() {
        return width >= minWidth;
      },
      addEventListener: (_type: string, listener: () => void) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        listeners.delete(listener),
    };
  });
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useWideLayout', () => {
  it('uses 1,024 CSS px as the inclusive breakpoint', () => {
    expect(WIDE_LAYOUT_MIN_WIDTH).toBe(1024);
  });

  it.each([
    [1023, false],
    [1024, true],
    [1025, true],
  ])('reports %i px as wide=%s', (viewport, expected) => {
    stubViewport(viewport);

    const { result } = renderHook(() => useWideLayout());

    expect(result.current).toBe(expected);
  });

  it('follows the viewport across the breakpoint in both directions', () => {
    stubViewport(1023);
    const { result } = renderHook(() => useWideLayout());

    act(() => {
      width = 1024;
      listeners.forEach((listener) => listener());
    });
    expect(result.current).toBe(true);
    act(() => {
      width = 1023;
      listeners.forEach((listener) => listener());
    });
    expect(result.current).toBe(false);
  });

  it('stops listening when unmounted', () => {
    stubViewport(1024);
    const { unmount } = renderHook(() => useWideLayout());
    expect(listeners.size).toBe(1);

    unmount();

    expect(listeners.size).toBe(0);
  });

  it('is narrow where media queries are unavailable', () => {
    vi.stubGlobal('matchMedia', undefined);

    const { result } = renderHook(() => useWideLayout());

    expect(result.current).toBe(false);
  });
});
