import { useEffect, useRef, useState } from 'react';

/**
 * Whether a sticky bar is stuck, i.e. its content has scrolled under it. Render the returned `sentinelRef` on a
 * 1px element just before the bar: once that element scrolls out of the top of the scroll area, the bar is stuck.
 */
export function useStuck<T extends HTMLElement>() {
  const sentinelRef = useRef<T>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const top = entry.rootBounds?.top ?? 0;
        setStuck(!entry.isIntersecting && entry.boundingClientRect.top < top);
      },
      { root: sentinel.closest<HTMLElement>('.app-scroll, .split-pane') },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  return { sentinelRef, stuck };
}
