import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyTheme, initDeviceTheme, THEME_COLORS } from './deviceTheme';
import {
  reloadDevicePreferences,
  updateDevicePreferences,
} from './devicePreferences';

const root = () => document.documentElement;
const overrideMeta = () =>
  document.head.querySelector<HTMLMetaElement>('meta[data-device-theme]');

function resetDocument() {
  root().removeAttribute('data-theme');
  overrideMeta()?.remove();
}

beforeEach(() => {
  localStorage.clear();
  reloadDevicePreferences();
  resetDocument();
});
afterEach(resetDocument);

describe('applyTheme', () => {
  it.each(['dark', 'light'] as const)(
    'sets the %s choice on the root and in the browser chrome colour',
    (theme) => {
      applyTheme(theme);

      expect(root()).toHaveAttribute('data-theme', theme);
      expect(overrideMeta()?.content).toBe(THEME_COLORS[theme]);
    },
  );

  it('removes every override for System so the device setting decides', () => {
    applyTheme('dark');

    applyTheme('system');

    expect(root()).not.toHaveAttribute('data-theme');
    expect(overrideMeta()).toBeNull();
  });

  it('keeps a single theme-color override when the choice changes', () => {
    applyTheme('dark');
    applyTheme('light');

    expect(
      document.head.querySelectorAll('meta[data-device-theme]'),
    ).toHaveLength(1);
    expect(overrideMeta()?.content).toBe(THEME_COLORS.light);
  });

  it('puts the override before the other theme-color tags so it wins', () => {
    const device = document.createElement('meta');
    device.name = 'theme-color';
    document.head.append(device);

    applyTheme('dark');

    expect(document.head.querySelector('meta[name="theme-color"]')).toBe(
      overrideMeta(),
    );
    device.remove();
  });
});

describe('initDeviceTheme', () => {
  it('applies the saved choice before anything renders', () => {
    updateDevicePreferences({ theme: 'light' });

    const stop = initDeviceTheme();

    expect(root()).toHaveAttribute('data-theme', 'light');
    stop();
  });

  it('leaves the document alone for a device with no saved choice', () => {
    const stop = initDeviceTheme();

    expect(root()).not.toHaveAttribute('data-theme');
    stop();
  });

  it('follows later changes', () => {
    const stop = initDeviceTheme();

    updateDevicePreferences({ theme: 'dark' });

    expect(root()).toHaveAttribute('data-theme', 'dark');
    stop();
  });

  it('does not react to a hemisphere change', () => {
    const stop = initDeviceTheme();
    updateDevicePreferences({ theme: 'dark' });
    overrideMeta()?.remove();

    updateDevicePreferences({
      hemisphere: 'southern',
      hemisphereSource: 'manual',
    });

    expect(overrideMeta()).toBeNull();
    stop();
  });

  it('stops following once stopped', () => {
    const stop = initDeviceTheme();
    stop();

    updateDevicePreferences({ theme: 'dark' });

    expect(root()).not.toHaveAttribute('data-theme');
  });
});
