import { useEffect } from 'react';
import { flushPushRemovals } from '../services/pendingPushRemoval';

/** Sends the removals queued while offline: when the app opens and each time the browser comes back online. */
export function usePushRemovalFlush(): void {
  useEffect(() => {
    const flush = () => {
      if (navigator.onLine) void flushPushRemovals();
    };
    flush();
    window.addEventListener('online', flush);
    return () => window.removeEventListener('online', flush);
  }, []);
}
