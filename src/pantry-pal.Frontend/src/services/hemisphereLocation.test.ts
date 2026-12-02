import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOCATION_TIMEOUT_MS,
  LocationLookupError,
  hemisphereOfLatitude,
  locateHemisphere,
} from './hemisphereLocation';

type Success = (position: { coords: { latitude: number } }) => void;
type Failure = (error: {
  code: number;
  PERMISSION_DENIED: number;
  TIMEOUT: number;
}) => void;

const PERMISSION_DENIED = 1;
const POSITION_UNAVAILABLE = 2;
const TIMEOUT = 3;

let getCurrentPosition: ReturnType<typeof vi.fn>;

function installGeolocation(
  respond: (success: Success, failure: Failure) => void = () => undefined,
) {
  getCurrentPosition = vi.fn(respond);
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
}

const fail =
  (code: number): ((s: Success, f: Failure) => void) =>
  (_s, f) =>
    f({ code, PERMISSION_DENIED, TIMEOUT });

const reasonOf = async (lookup: Promise<unknown>) => {
  try {
    await lookup;
  } catch (error) {
    return (error as LocationLookupError).reason;
  }
  return 'resolved';
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('hemisphereOfLatitude', () => {
  it.each([
    [51.5, 'northern'],
    [0, 'northern'],
    [-0.0001, 'southern'],
    [-33.9, 'southern'],
  ] as const)('maps latitude %f to the %s hemisphere', (latitude, expected) => {
    expect(hemisphereOfLatitude(latitude)).toBe(expected);
  });
});

describe('locateHemisphere', () => {
  it('resolves with the hemisphere and nothing else', async () => {
    installGeolocation((success) =>
      success({ coords: { latitude: -33.9, longitude: 151.2 } as never }),
    );

    const result = await locateHemisphere();

    expect(result).toBe('southern');
  });

  it('asks for a coarse position, never a high-accuracy one', async () => {
    installGeolocation((success) => success({ coords: { latitude: 10 } }));

    await locateHemisphere();

    expect(getCurrentPosition.mock.calls[0]![2]).toMatchObject({
      enableHighAccuracy: false,
      timeout: LOCATION_TIMEOUT_MS,
    });
  });

  it('rejects as unsupported without asking when the browser has no geolocation', async () => {
    vi.stubGlobal('navigator', {});

    expect(await reasonOf(locateHemisphere())).toBe('unsupported');
  });

  it('rejects as denied when the member refuses permission', async () => {
    installGeolocation(fail(PERMISSION_DENIED));

    expect(await reasonOf(locateHemisphere())).toBe('denied');
  });

  it('rejects as timeout when the browser reports a timeout', async () => {
    installGeolocation(fail(TIMEOUT));

    expect(await reasonOf(locateHemisphere())).toBe('timeout');
  });

  it('rejects as unavailable when no position can be found', async () => {
    installGeolocation(fail(POSITION_UNAVAILABLE));

    expect(await reasonOf(locateHemisphere())).toBe('unavailable');
  });

  it('rejects as unavailable when the position has no usable latitude', async () => {
    installGeolocation((success) =>
      success({ coords: { latitude: Number.NaN } }),
    );

    expect(await reasonOf(locateHemisphere())).toBe('unavailable');
  });

  it('times out by itself when the permission prompt is never answered', async () => {
    installGeolocation();
    const outcome = reasonOf(locateHemisphere());

    await vi.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS);

    expect(await outcome).toBe('timeout');
  });

  it('does not time out once an answer has arrived', async () => {
    installGeolocation((success) => success({ coords: { latitude: 10 } }));
    const result = await locateHemisphere();

    await vi.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS * 2);

    expect(result).toBe('northern');
    expect(vi.getTimerCount()).toBe(0);
  });
});
