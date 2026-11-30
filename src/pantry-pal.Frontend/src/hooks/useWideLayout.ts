import { useSyncExternalStore } from 'react';

/** Viewport width, in CSS px, from which the lists and the open list show side by side. */
export const WIDE_LAYOUT_MIN_WIDTH = 1024;

const WIDE_LAYOUT_QUERY = `(min-width: ${WIDE_LAYOUT_MIN_WIDTH}px)`;

function subscribe(onChange: () => void) {
  const query = window.matchMedia?.(WIDE_LAYOUT_QUERY);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

const getSnapshot = () =>
  window.matchMedia?.(WIDE_LAYOUT_QUERY).matches ?? false;

/** True at or above the wide-layout breakpoint; follows viewport resizes. */
export function useWideLayout(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
