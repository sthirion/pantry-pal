import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_PREFERENCES_KEY,
  getDevicePreferences,
  reloadDevicePreferences,
  setScannerEnabled,
  subscribeDevicePreferences,
  updateDevicePreferences,
} from './devicePreferences';

const DEFAULTS = {
  theme: 'system',
  hemisphere: 'northern',
  hemisphereSource: 'default',
  manualSeason: null,
  scannerEnabled: false,
};

function loadStored(value: unknown) {
  localStorage.setItem(
    DEVICE_PREFERENCES_KEY,
    typeof value === 'string' ? value : JSON.stringify(value),
  );
  reloadDevicePreferences();
}

beforeEach(() => {
  localStorage.clear();
  reloadDevicePreferences();
});
afterEach(() => vi.restoreAllMocks());

describe('getDevicePreferences', () => {
  it('defaults to System, the Northern Hemisphere and no manual season', () => {
    expect(getDevicePreferences()).toEqual(DEFAULTS);
  });

  it('returns the same object until a preference changes', () => {
    expect(getDevicePreferences()).toBe(getDevicePreferences());
  });

  it.each([
    ['unparseable text', '{nope'],
    ['a non-object', '7'],
    ['null', 'null'],
  ])('falls back to the defaults for %s in storage', (_name, raw) => {
    loadStored(raw);

    expect(getDevicePreferences()).toEqual(DEFAULTS);
  });

  it('replaces unknown values one by one instead of rejecting the whole entry', () => {
    loadStored({
      theme: 'dark',
      hemisphere: 'sideways',
      hemisphereSource: 'location',
      manualSeason: 'monsoon',
    });

    expect(getDevicePreferences()).toEqual({ ...DEFAULTS, theme: 'dark' });
  });

  it('treats a stored hemisphere without a source as a manual choice', () => {
    loadStored({ hemisphere: 'southern' });

    expect(getDevicePreferences()).toMatchObject({
      hemisphere: 'southern',
      hemisphereSource: 'manual',
    });
  });

  it('keeps a stored theme, hemisphere, source and manual season', () => {
    loadStored({
      theme: 'light',
      hemisphere: 'southern',
      hemisphereSource: 'location',
      manualSeason: 'winter',
    });

    expect(getDevicePreferences()).toEqual({
      theme: 'light',
      hemisphere: 'southern',
      hemisphereSource: 'location',
      manualSeason: 'winter',
      scannerEnabled: false,
    });
  });

  it('uses the defaults when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    updateDevicePreferences({ theme: 'dark' });

    reloadDevicePreferences();

    expect(getDevicePreferences()).toEqual(DEFAULTS);
  });
});

describe('updateDevicePreferences', () => {
  it('saves a change so a freshly loaded app sees it', async () => {
    updateDevicePreferences({ theme: 'dark' });
    vi.resetModules();

    const fresh = await import('./devicePreferences');

    expect(fresh.getDevicePreferences().theme).toBe('dark');
  });

  it('changes only the supplied preferences', () => {
    updateDevicePreferences({
      hemisphere: 'southern',
      hemisphereSource: 'manual',
    });
    updateDevicePreferences({ theme: 'light' });

    expect(getDevicePreferences()).toEqual({
      theme: 'light',
      hemisphere: 'southern',
      hemisphereSource: 'manual',
      manualSeason: null,
      scannerEnabled: false,
    });
  });

  it('keeps the change for this session when storage is full or blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    updateDevicePreferences({ theme: 'dark' });

    expect(getDevicePreferences().theme).toBe('dark');
  });

  it('stores nothing but the five preferences', () => {
    updateDevicePreferences({
      hemisphere: 'southern',
      hemisphereSource: 'location',
    });

    expect(
      Object.keys(
        JSON.parse(localStorage.getItem(DEVICE_PREFERENCES_KEY)!),
      ).sort(),
    ).toEqual([
      'hemisphere',
      'hemisphereSource',
      'manualSeason',
      'scannerEnabled',
      'theme',
    ]);
  });
});

describe('subscribeDevicePreferences', () => {
  it('tells a listener about each change until it unsubscribes', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDevicePreferences(listener);

    updateDevicePreferences({ theme: 'dark' });
    unsubscribe();
    updateDevicePreferences({ theme: 'light' });

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('picks up a change made in another tab', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDevicePreferences(listener);
    localStorage.setItem(
      DEVICE_PREFERENCES_KEY,
      JSON.stringify({ ...DEFAULTS, theme: 'dark' }),
    );

    window.dispatchEvent(
      new StorageEvent('storage', { key: DEVICE_PREFERENCES_KEY }),
    );
    unsubscribe();

    expect(getDevicePreferences().theme).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('ignores a change to an unrelated storage key', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDevicePreferences(listener);

    window.dispatchEvent(
      new StorageEvent('storage', { key: 'something-else' }),
    );
    unsubscribe();

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('scannerEnabled', () => {
  it('is off by default', () => {
    expect(getDevicePreferences().scannerEnabled).toBe(false);
  });

  it.each([
    ['a string', '{"scannerEnabled":"true"}'],
    ['a number', '{"scannerEnabled":1}'],
    ['null', 'null'],
    ['corrupt text', '{nope'],
  ])('reads %s in storage as off', (_name, stored) => {
    loadStored(stored);

    expect(getDevicePreferences().scannerEnabled).toBe(false);
  });

  it('reads a stored true as on and keeps other preferences', () => {
    loadStored({ theme: 'dark', scannerEnabled: true });

    expect(getDevicePreferences()).toMatchObject({
      theme: 'dark',
      scannerEnabled: true,
    });
  });

  it('is saved on this device so a freshly loaded app sees it', async () => {
    expect(setScannerEnabled(true)).toBe(true);
    vi.resetModules();

    const fresh = await import('./devicePreferences');

    expect(fresh.getDevicePreferences().scannerEnabled).toBe(true);
  });

  it('stays off and reports failure when turning it on cannot be stored', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDevicePreferences(listener);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    expect(setScannerEnabled(true)).toBe(false);
    unsubscribe();

    expect(getDevicePreferences().scannerEnabled).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('turns off even when storage is blocked', () => {
    loadStored({ scannerEnabled: true });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    expect(setScannerEnabled(false)).toBe(true);

    expect(getDevicePreferences().scannerEnabled).toBe(false);
  });

  it('follows a change made in another tab without a reload', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDevicePreferences(listener);
    localStorage.setItem(
      DEVICE_PREFERENCES_KEY,
      JSON.stringify({ ...DEFAULTS, scannerEnabled: true }),
    );

    window.dispatchEvent(
      new StorageEvent('storage', { key: DEVICE_PREFERENCES_KEY }),
    );
    unsubscribe();

    expect(getDevicePreferences().scannerEnabled).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('is kept when another preference changes', () => {
    setScannerEnabled(true);

    updateDevicePreferences({ theme: 'dark' });

    expect(getDevicePreferences().scannerEnabled).toBe(true);
  });
});
