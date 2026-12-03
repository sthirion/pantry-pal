import { useCallback, useEffect, useState } from 'react';

/** How long the offline notice stays under the header before it slides back up. */
export const OFFLINE_NOTICE_MS = 5000;

/**
 * Whether the offline notice is showing. It shows when the device goes offline (or loads offline), hides itself
 * after `OFFLINE_NOTICE_MS`, hides at once when back online or on Escape, and can be shown again with `show`.
 * While paused (pointer over it, focus in it) the countdown stops, and it restarts when released.
 */
export function useOfflineNotice(online: boolean) {
  const [shown, setShown] = useState(!online);
  const [paused, setPaused] = useState(false);
  // Changes whenever the notice is announced: on going offline and on an explicit show.
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (online) {
      setShown(false);
      setPaused(false);
    } else {
      setShown(true);
      setRound((value) => value + 1);
    }
  }, [online]);

  useEffect(() => {
    if (!shown || paused) return;
    const timer = setTimeout(() => setShown(false), OFFLINE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [shown, paused, round]);

  const hide = useCallback(() => {
    setShown(false);
    setPaused(false);
  }, []);

  useEffect(() => {
    if (!shown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [shown, hide]);

  const show = useCallback(() => {
    if (online) return;
    setShown(true);
    setRound((value) => value + 1);
  }, [online]);

  return { shown, round, show, hide, setPaused };
}

export type OfflineNotice = ReturnType<typeof useOfflineNotice>;
