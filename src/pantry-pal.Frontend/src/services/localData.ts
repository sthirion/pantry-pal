import { invalidateAppearanceCache } from './appearanceCache';
import { clearUserStores, db } from './db';
import { DEVICE_PREFERENCES_KEY } from './devicePreferences';

/** Removes user data while retaining household-bound names awaiting preservation and this device's own preferences. */
export async function clearLocalData(): Promise<void> {
  invalidateAppearanceCache();
  await clearUserStores();
  const preferences = localStorage.getItem(DEVICE_PREFERENCES_KEY);
  localStorage.clear();
  if (preferences !== null)
    localStorage.setItem(DEVICE_PREFERENCES_KEY, preferences);
  sessionStorage.clear();
  // `indexedDB.databases()` is missing in some browsers; skip rather than fail there.
  if (typeof indexedDB.databases === 'function') {
    const databases = await indexedDB.databases();
    await Promise.all(
      databases
        .filter(
          (entry): entry is IDBDatabaseInfo & { name: string } =>
            !!entry.name && entry.name !== db.name,
        )
        .map(
          (db) =>
            new Promise<void>((resolve, reject) => {
              const request = indexedDB.deleteDatabase(db.name);
              request.onsuccess = () => resolve();
              request.onerror = () => reject(request.error);
              request.onblocked = () =>
                reject(new Error(`Database ${db.name} is in use`));
            }),
        ),
    );
  }
}
