import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_PREFERENCES_KEY,
  getDevicePreferences,
  reloadDevicePreferences,
} from '../services/devicePreferences';
import { initDeviceTheme } from '../services/deviceTheme';
import { ThemeSetting } from './ThemeSetting';

const option = (name: string) => screen.getByRole('radio', { name });

beforeEach(() => {
  localStorage.clear();
  reloadDevicePreferences();
  document.documentElement.removeAttribute('data-theme');
});
afterEach(() => {
  document.documentElement.removeAttribute('data-theme');
  document.head.querySelector('meta[data-device-theme]')?.remove();
  vi.restoreAllMocks();
});

describe('ThemeSetting', () => {
  it('offers System, Light and Dark, with System selected for a device with no preference', () => {
    render(<ThemeSetting />);

    expect(
      screen.getAllByRole('radio').map((radio) => radio.getAttribute('value')),
    ).toEqual(['system', 'light', 'dark']);
    expect(option('System')).toBeChecked();
  });

  it('saves an explicit Dark choice on this device and applies it', async () => {
    const stop = initDeviceTheme();
    const user = userEvent.setup();
    render(<ThemeSetting />);

    await user.click(option('Dark'));

    expect(getDevicePreferences().theme).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    stop();
  });

  it('overrides the device setting with an explicit Light choice', async () => {
    const stop = initDeviceTheme();
    const user = userEvent.setup();
    render(<ThemeSetting />);

    await user.click(option('Light'));

    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    stop();
  });

  it('removes the override when System is chosen again, so the device decides', async () => {
    const stop = initDeviceTheme();
    const user = userEvent.setup();
    render(<ThemeSetting />);
    await user.click(option('Dark'));

    await user.click(option('System'));

    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(getDevicePreferences().theme).toBe('system');
    stop();
  });

  it('shows the saved preference after a reload', () => {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, '{"theme":"light"}');
    reloadDevicePreferences();

    render(<ThemeSetting />);

    expect(option('Light')).toBeChecked();
  });

  it('leaves the hemisphere and the manual season untouched', async () => {
    localStorage.setItem(
      DEVICE_PREFERENCES_KEY,
      '{"hemisphere":"southern","hemisphereSource":"manual","manualSeason":"winter"}',
    );
    reloadDevicePreferences();
    const user = userEvent.setup();
    render(<ThemeSetting />);

    await user.click(option('Dark'));

    expect(getDevicePreferences()).toEqual({
      theme: 'dark',
      hemisphere: 'southern',
      hemisphereSource: 'manual',
      manualSeason: 'winter',
      scannerEnabled: false,
    });
  });

  it('keeps working while offline, as it never calls the server', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<ThemeSetting />);

    await user.click(option('Dark'));

    expect(getDevicePreferences().theme).toBe('dark');
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('can be operated with the keyboard', async () => {
    const user = userEvent.setup();
    render(<ThemeSetting />);

    option('Dark').focus();
    await user.keyboard(' ');

    expect(option('Dark')).toBeChecked();
  });

  it('has a named group and no accessibility violations', async () => {
    const { container } = render(<ThemeSetting />);

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
    expect(
      screen.getByRole('group', { name: 'Color theme on this device' }),
    ).toHaveAccessibleDescription(/System follows the light or dark setting/);
  });
});
