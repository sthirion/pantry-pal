import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_PREFERENCES_KEY,
  getDevicePreferences,
  reloadDevicePreferences,
} from '../services/devicePreferences';
import { en } from '../i18n/en';
import { i18n } from '../i18n';
import { ScannerSetting } from './ScannerSetting';

beforeEach(() => {
  localStorage.clear();
  reloadDevicePreferences();
});
afterEach(() => vi.restoreAllMocks());

const switchControl = () =>
  screen.getByRole('switch', { name: 'Scan with the header button' });

describe('ScannerSetting', () => {
  it('is off by default', () => {
    render(<ScannerSetting />);

    expect(switchControl()).not.toBeChecked();
  });

  it('turns on and saves it on this device only', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    render(<ScannerSetting />);

    await user.click(switchControl());

    expect(switchControl()).toBeChecked();
    expect(getDevicePreferences().scannerEnabled).toBe(true);
    expect(
      JSON.parse(localStorage.getItem(DEVICE_PREFERENCES_KEY) ?? '{}'),
    ).toMatchObject({ scannerEnabled: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('turns off again', async () => {
    const user = userEvent.setup();
    render(<ScannerSetting />);
    await user.click(switchControl());

    await user.click(switchControl());

    expect(switchControl()).not.toBeChecked();
    expect(getDevicePreferences().scannerEnabled).toBe(false);
  });

  it('stays off and shows an alert when the browser will not store the setting', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(<ScannerSetting />);

    await user.click(switchControl());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This browser would not save the setting, so the scanner stays off.',
    );
    expect(switchControl()).not.toBeChecked();
    expect(getDevicePreferences().scannerEnabled).toBe(false);
  });

  it('clears the alert once the setting can be stored', async () => {
    const user = userEvent.setup();
    const blocked = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('blocked');
      });
    render(<ScannerSetting />);
    await user.click(switchControl());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    blocked.mockRestore();

    await user.click(switchControl());

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(switchControl()).toBeChecked();
  });

  it('describes the switch for assistive technology', () => {
    render(<ScannerSetting />);

    expect(switchControl()).toHaveAccessibleDescription(
      /Turns on the scan button in the header/,
    );
  });

  it('never shows a raw translation key', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { container } = render(<ScannerSetting />);
    await user.click(switchControl());
    await screen.findByRole('alert');

    expect(container.textContent).not.toMatch(/settings\.scanner\.\w+/);
    expect(switchControl().getAttribute('aria-describedby')).toBeTruthy();
  });
});

const flatten = (value: unknown, path: string): [string, string][] =>
  typeof value === 'string'
    ? [[path, value]]
    : Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
        flatten(child, `${path}.${key}`),
      );

describe('scanner translation keys', () => {
  it.each([
    ...flatten(en.scanner, 'scanner'),
    ...flatten(en.settings.scanner, 'settings.scanner'),
    ['nav.scanner', en.nav.scanner] as [string, string],
  ])('%s resolves to its text, not to the key', (key) => {
    const resolved = i18n.t(key, {
      defaultValue: '',
      name: 'N',
      list: 'L',
      barcode: 'B',
      status: 400,
      max: 200,
      value: 'V',
      source: 'S',
    });

    expect(resolved).not.toBe('');
    expect(resolved).not.toBe(key);
    expect(resolved).not.toMatch(/\{\{/);
  });
});
