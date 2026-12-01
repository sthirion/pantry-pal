import { useEffect } from 'react';
import { liveQuery } from 'dexie';
import { countBadgeItems, updateAppBadge } from '../services/appBadge';

/** Keeps the app-icon badge equal to the open-item count while the app is open; it is left alone on close. */
export function useAppBadge(): void {
  useEffect(() => {
    const subscription = liveQuery(countBadgeItems).subscribe({
      next: (count) => void updateAppBadge(count),
      error: () => undefined,
    });
    return () => subscription.unsubscribe();
  }, []);
}
