import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_PREFERENCES_KEY,
  getDevicePreferences,
  reloadDevicePreferences,
} from '../services/devicePreferences';
import { LOCATION_TIMEOUT_MS } from '../services/hemisphereLocation';
import { SeasonSetting } from './SeasonSetting';

type Success = (position: { coords: { latitude: number } }) => void;
type Failure = (error: {
  code: number;
  PERMISSION_DENIED: number;
  TIMEOUT: number;
}) => void;

const PERMISSION_DENIED = 1;
const TIMEOUT = 3;

let getCurrentPosition: ReturnType<typeof vi.fn>;

function installGeolocation(
  respond?: (success: Success, failure: Failure) => void,
) {
  getCurrentPosition = vi.fn(respond);
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  });
}

function setUp() {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  return { user, ...render(<SeasonSetting />) };
}

const stored = () =>
  JSON.parse(localStorage.getItem(DEVICE_PREFERENCES_KEY) ?? '{}');
const useLocation = () =>
  screen.getByRole('button', { name: 'Use my location' });
const status = () => screen.getByRole('status');

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 5, 10, 12));
  localStorage.clear();
  reloadDevicePreferences();
  installGeolocation();
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'geolocation');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('hemisphere', () => {
  it('starts on the Northern Hemisphere on first use', () => {
    setUp();

    expect(
      screen.getByRole('radio', { name: 'Northern Hemisphere' }),
    ).toBeChecked();
  });

  it('saves a manual choice on this device, as manual, and keeps it', async () => {
    const { user } = setUp();

    await user.click(
      screen.getByRole('radio', { name: 'Southern Hemisphere' }),
    );

    expect(stored()).toMatchObject({
      hemisphere: 'southern',
      hemisphereSource: 'manual',
    });
    expect(
      screen.getByRole('radio', { name: 'Southern Hemisphere' }),
    ).toBeChecked();
  });

  it('works without any location permission and never asks for it on its own', () => {
    setUp();

    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('shows a busy status and blocks a second lookup while locating', async () => {
    const { user } = setUp();

    await user.click(useLocation());

    expect(status()).toHaveTextContent('Finding your location');
    expect(useLocation()).toBeDisabled();
    expect(
      screen.getByRole('radio', { name: 'Northern Hemisphere' }),
    ).toBeEnabled();
  });

  it('uses the hemisphere from a granted lookup and says no exact location is saved', async () => {
    installGeolocation((success) => success({ coords: { latitude: -33.9 } }));
    const { user } = setUp();

    await user.click(useLocation());

    await waitFor(() =>
      expect(
        screen.getByRole('radio', { name: 'Southern Hemisphere' }),
      ).toBeChecked(),
    );
    expect(status()).toHaveTextContent('Your exact location is not saved');
    expect(stored()).toMatchObject({
      hemisphere: 'southern',
      hemisphereSource: 'location',
    });
  });

  it('stores only the hemisphere, never coordinates', async () => {
    installGeolocation((success) =>
      success({ coords: { latitude: -33.8688, longitude: 151.2093 } as never }),
    );
    const { user } = setUp();

    await user.click(useLocation());

    await waitFor(() => expect(stored().hemisphereSource).toBe('location'));
    expect(localStorage.getItem(DEVICE_PREFERENCES_KEY)).not.toMatch(
      /33\.8|151\.2/,
    );
    expect(Object.keys(stored()).sort()).toEqual([
      'hemisphere',
      'hemisphereSource',
      'manualSeason',
      'scannerEnabled',
      'theme',
    ]);
  });

  it('maps latitude zero to the Northern Hemisphere', async () => {
    installGeolocation((success) => success({ coords: { latitude: 0 } }));
    const { user } = setUp();
    await user.click(
      screen.getByRole('radio', { name: 'Southern Hemisphere' }),
    );

    await user.click(useLocation());

    await waitFor(() =>
      expect(
        screen.getByRole('radio', { name: 'Northern Hemisphere' }),
      ).toBeChecked(),
    );
  });

  it('keeps the last selected hemisphere and explains the manual choice when permission is denied', async () => {
    installGeolocation((_success, failure) =>
      failure({ code: PERMISSION_DENIED, PERMISSION_DENIED, TIMEOUT }),
    );
    const { user } = setUp();
    await user.click(
      screen.getByRole('radio', { name: 'Southern Hemisphere' }),
    );

    await user.click(useLocation());

    await waitFor(() =>
      expect(status()).toHaveTextContent('could not be used'),
    );
    expect(status()).toHaveTextContent('You can choose it above');
    expect(
      screen.getByRole('radio', { name: 'Southern Hemisphere' }),
    ).toBeChecked();
    expect(stored().hemisphereSource).toBe('manual');
  });

  it('stays on Northern on first use when the lookup is denied, and settings stay usable', async () => {
    installGeolocation((_success, failure) =>
      failure({ code: PERMISSION_DENIED, PERMISSION_DENIED, TIMEOUT }),
    );
    const { user } = setUp();

    await user.click(useLocation());

    await waitFor(() =>
      expect(status()).toHaveTextContent('could not be used'),
    );
    expect(
      screen.getByRole('radio', { name: 'Northern Hemisphere' }),
    ).toBeChecked();
    expect(
      screen.getByRole('radio', { name: 'Southern Hemisphere' }),
    ).toBeEnabled();
    expect(useLocation()).toBeEnabled();
  });

  it('fails the lookup after the timeout when the permission prompt is never answered', async () => {
    const { user } = setUp();
    await user.click(useLocation());

    await act(() => vi.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS));

    expect(status()).toHaveTextContent('could not be used');
    expect(
      screen.getByRole('radio', { name: 'Northern Hemisphere' }),
    ).toBeChecked();
  });

  it('fails the lookup in a browser without geolocation', async () => {
    Reflect.deleteProperty(navigator, 'geolocation');
    const { user } = setUp();

    await user.click(useLocation());

    await waitFor(() =>
      expect(status()).toHaveTextContent('could not be used'),
    );
  });

  it('lets a manual choice made during a lookup win over its result', async () => {
    let answer!: Success;
    installGeolocation((success) => {
      answer = success;
    });
    const { user } = setUp();
    await user.click(useLocation());

    await user.click(
      screen.getByRole('radio', { name: 'Southern Hemisphere' }),
    );
    act(() => answer({ coords: { latitude: 40 } }));

    expect(getDevicePreferences()).toMatchObject({
      hemisphere: 'southern',
      hemisphereSource: 'manual',
    });
    expect(
      screen.getByRole('radio', { name: 'Southern Hemisphere' }),
    ).toBeChecked();
  });
});

describe('manual season outside the calendar', () => {
  it('is not offered while the date is inside the seasonal calendar', () => {
    setUp();

    expect(
      screen.queryByLabelText('Season to show on this device'),
    ).not.toBeInTheDocument();
  });

  it.each([
    ['before it starts', new Date(2019, 5, 10, 12)],
    ['after it ends', new Date(2101, 5, 10, 12)],
  ])('is offered with an explanation %s', (_when, now) => {
    vi.setSystemTime(now);
    setUp();

    const select = screen.getByLabelText('Season to show on this device');

    expect(select).toHaveAccessibleDescription(
      /seasonal calendar covers March 2020/,
    );
    expect(select).toHaveValue('');
    expect(
      Array.from((select as HTMLSelectElement).options).map(({ text }) => text),
    ).toEqual(['Not chosen', 'Spring', 'Summer', 'Autumn', 'Winter']);
  });

  it('saves the chosen season on this device and keeps it across a reload', async () => {
    vi.setSystemTime(new Date(2101, 5, 10, 12));
    const { user } = setUp();

    await user.selectOptions(
      screen.getByLabelText('Season to show on this device'),
      'Autumn',
    );
    reloadDevicePreferences();

    expect(stored().manualSeason).toBe('autumn');
    expect(screen.getByLabelText('Season to show on this device')).toHaveValue(
      'autumn',
    );
  });

  it('can be cleared again', async () => {
    vi.setSystemTime(new Date(2101, 5, 10, 12));
    localStorage.setItem(DEVICE_PREFERENCES_KEY, '{"manualSeason":"winter"}');
    reloadDevicePreferences();
    const { user } = setUp();

    await user.selectOptions(
      screen.getByLabelText('Season to show on this device'),
      'Not chosen',
    );

    expect(stored().manualSeason).toBeNull();
  });
});

describe('accessibility', () => {
  it('has no violations and a named hemisphere group', async () => {
    vi.setSystemTime(new Date(2101, 5, 10, 12));
    const { container } = setUp();

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
    expect(
      screen.getByRole('group', {
        name: 'Hemisphere for seasonal backgrounds',
      }),
    ).toBeInTheDocument();
  });
});
