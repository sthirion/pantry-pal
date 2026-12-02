import type { Hemisphere } from './appearance.types';

export type LocationFailure =
  | 'unsupported'
  | 'denied'
  | 'timeout'
  | 'unavailable';

export class LocationLookupError extends Error {
  constructor(public readonly reason: LocationFailure) {
    super(`Location lookup failed: ${reason}`);
    this.name = 'LocationLookupError';
  }
}

export const LOCATION_TIMEOUT_MS = 10_000;
const COARSE_LOCATION_MAX_AGE_MS = 3_600_000;

/** The equator counts as Northern. */
export const hemisphereOfLatitude = (latitude: number): Hemisphere =>
  latitude >= 0 ? 'northern' : 'southern';

/**
 * Asks the browser for a coarse position once and keeps only the hemisphere; the coordinates are
 * never returned or stored. Call it only from a user action, since it may show a permission prompt.
 */
export function locateHemisphere(): Promise<Hemisphere> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new LocationLookupError('unsupported'));
      return;
    }
    // The browser's own timeout starts only after permission, so an unanswered prompt needs this one.
    const timer = setTimeout(
      () => reject(new LocationLookupError('timeout')),
      LOCATION_TIMEOUT_MS,
    );
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        clearTimeout(timer);
        if (Number.isFinite(coords.latitude)) {
          resolve(hemisphereOfLatitude(coords.latitude));
        } else {
          reject(new LocationLookupError('unavailable'));
        }
      },
      (error) => {
        clearTimeout(timer);
        reject(
          new LocationLookupError(
            error.code === error.PERMISSION_DENIED
              ? 'denied'
              : error.code === error.TIMEOUT
                ? 'timeout'
                : 'unavailable',
          ),
        );
      },
      {
        enableHighAccuracy: false,
        maximumAge: COARSE_LOCATION_MAX_AGE_MS,
        timeout: LOCATION_TIMEOUT_MS,
      },
    );
  });
}
