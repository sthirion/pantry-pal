import {
  CLIMATE_SEASONS,
  THEME_PREFERENCES,
  type ClimateSeason,
  type DevicePreferences,
  type Hemisphere,
  type HemisphereSource,
  type ThemePreference,
} from './appearance.types';

/** The one local-storage entry holding this device's appearance preferences. */
export const DEVICE_PREFERENCES_KEY = 'pantry-pal.device-preferences';

const DEFAULTS: DevicePreferences = {
  theme: 'system',
  hemisphere: 'northern',
  hemisphereSource: 'default',
  manualSeason: null,
  scannerEnabled: false,
};

const HEMISPHERES: readonly Hemisphere[] = ['northern', 'southern'];
const SOURCES: readonly HemisphereSource[] = ['default', 'manual', 'location'];

function pick<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

function parse(raw: string | null): DevicePreferences {
  if (!raw) return DEFAULTS;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof value !== 'object' || value === null) return DEFAULTS;
    const hemisphere = pick(value['hemisphere'], HEMISPHERES);
    return {
      theme:
        pick<ThemePreference>(value['theme'], THEME_PREFERENCES) ?? 'system',
      hemisphere: hemisphere ?? DEFAULTS.hemisphere,
      hemisphereSource: hemisphere
        ? (pick(value['hemisphereSource'], SOURCES) ?? 'manual')
        : 'default',
      manualSeason:
        pick<ClimateSeason>(value['manualSeason'], CLIMATE_SEASONS) ?? null,
      scannerEnabled: value['scannerEnabled'] === true,
    };
  } catch {
    return DEFAULTS;
  }
}

function readStorage(): DevicePreferences {
  try {
    return parse(localStorage.getItem(DEVICE_PREFERENCES_KEY));
  } catch {
    return DEFAULTS;
  }
}

let current: DevicePreferences | undefined;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

/** This device's preferences; the same object until they change. */
export function getDevicePreferences(): DevicePreferences {
  current ??= readStorage();
  return current;
}

/** Saves a change on this device. Storage that is full or blocked still applies the change until reload. */
export function updateDevicePreferences(
  patch: Partial<DevicePreferences>,
): void {
  current = { ...getDevicePreferences(), ...patch };
  try {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify(current));
  } catch {
    // The preference stays in memory for this session.
  }
  notify();
}

/**
 * Turns the scanner on or off for this device. Returns `false` when turning it on could not be stored (blocked or
 * full storage): the setting then stays off, so it never looks on for one session only. Turning it off always applies.
 */
export function setScannerEnabled(enabled: boolean): boolean {
  const next = { ...getDevicePreferences(), scannerEnabled: enabled };
  try {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify(next));
  } catch {
    if (enabled) return false;
  }
  current = next;
  notify();
  return true;
}

/** Reads storage again, for example after another tab changed it. */
export function reloadDevicePreferences(): void {
  const next = readStorage();
  if (JSON.stringify(next) === JSON.stringify(getDevicePreferences())) return;
  current = next;
  notify();
}

export function subscribeDevicePreferences(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === DEVICE_PREFERENCES_KEY || event.key === null) {
      reloadDevicePreferences();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}
