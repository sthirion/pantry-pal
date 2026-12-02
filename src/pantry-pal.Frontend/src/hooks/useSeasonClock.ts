import { useEffect, useState } from 'react';
import { nextSeasonBoundary } from '../services/appearanceSeasons';

/** The longest delay `setTimeout` accepts. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * The current time, refreshed at each moment the seasonal choice can change (local midnight or a
 * table instant) and when the app becomes visible again, in case a boundary passed meanwhile.
 */
export function useSeasonClock(): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      timer = setTimeout(
        refresh,
        Math.min(nextSeasonBoundary(current) - current, MAX_TIMEOUT_MS),
      );
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return now;
}
