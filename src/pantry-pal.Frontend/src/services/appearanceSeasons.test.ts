import { describe, expect, it } from 'vitest';
import type { ShoppingSeason } from './appearance.types';
import {
  CLIMATE_RANGE_END,
  CLIMATE_RANGE_START,
  chooseSeasonalBackground,
  climateSeasonAt,
  isWithinClimateRange,
  nextSeasonBoundary,
  shoppingSeasonOn,
} from './appearanceSeasons';

const MINUTE_MS = 60_000;
const SECOND_MS = 1_000;

/** A local calendar day; the month is 1-based here for readability. */
const on = (year: number, month: number, day: number) =>
  shoppingSeasonOn(new Date(year, month - 1, day, 12));

const localNoon = (year: number, month: number, day: number) =>
  new Date(year, month - 1, day, 12).getTime();

describe('shoppingSeasonOn', () => {
  // [season, year, first day, last day, day before first, day after last], months 1-based.
  const windows: ReadonlyArray<
    [
      ShoppingSeason,
      number,
      [number, number],
      [number, number],
      [number, number],
      [number, number],
    ]
  > = [
    ['valentines', 2026, [2, 1], [2, 14], [1, 31], [2, 15]],
    ['easter', 2026, [3, 30], [4, 5], [3, 29], [4, 6]],
    ['easter', 2024, [3, 25], [3, 31], [3, 24], [4, 1]],
    ['easter', 2025, [4, 14], [4, 20], [4, 13], [4, 21]],
    ['memorialDay', 2026, [5, 19], [5, 25], [5, 18], [5, 26]],
    ['memorialDay', 2025, [5, 20], [5, 26], [5, 19], [5, 27]],
    ['independenceDay', 2026, [6, 28], [7, 4], [6, 27], [7, 5]],
    ['friendsDay', 2026, [7, 27], [8, 2], [7, 26], [8, 3]],
    ['friendsDay', 2025, [7, 28], [8, 3], [7, 27], [8, 4]],
    ['laborDay', 2026, [9, 1], [9, 7], [8, 31], [9, 8]],
    ['laborDay', 2025, [8, 26], [9, 1], [8, 25], [9, 2]],
    ['halloween', 2026, [10, 25], [10, 31], [10, 24], [11, 1]],
  ];

  it.each(windows)(
    '%s %i: both end days are inside and the days around it are not',
    (season, year, first, last, before, after) => {
      expect(on(year, ...first)).toBe(season);
      expect(on(year, ...last)).toBe(season);
      expect(on(year, ...before)).not.toBe(season);
      expect(on(year, ...after)).not.toBe(season);
    },
  );

  it('ends Thanksgiving on the fourth Thursday of November', () => {
    expect(on(2026, 11, 26)).toBe('thanksgiving');
    expect(on(2025, 11, 27)).toBe('thanksgiving');
    expect(on(2025, 11, 28)).toBe('christmas');
  });

  it('moves straight from Halloween to Thanksgiving on November 1', () => {
    expect(on(2026, 10, 31)).toBe('halloween');
    expect(on(2026, 11, 1)).toBe('thanksgiving');
  });

  it('moves straight from Thanksgiving to Christmas the next day', () => {
    expect(on(2026, 11, 26)).toBe('thanksgiving');
    expect(on(2026, 11, 27)).toBe('christmas');
  });

  it('moves straight from Christmas to New Year on December 26', () => {
    expect(on(2026, 12, 25)).toBe('christmas');
    expect(on(2026, 12, 26)).toBe('newYear');
  });

  it('keeps New Year across the year boundary and ends it on January 1', () => {
    expect(on(2026, 12, 31)).toBe('newYear');
    expect(on(2027, 1, 1)).toBe('newYear');
    expect(on(2027, 1, 2)).toBeNull();
  });

  it('applies the windows in a leap year', () => {
    expect(on(2024, 2, 14)).toBe('valentines');
    expect(on(2024, 2, 29)).toBeNull();
    expect(on(2024, 3, 31)).toBe('easter');
    expect(on(2024, 9, 2)).toBe('laborDay');
  });

  it('returns null on a day no window covers', () => {
    expect(on(2026, 3, 10)).toBeNull();
    expect(on(2026, 8, 20)).toBeNull();
  });

  it('uses the local calendar day, whatever the time of day', () => {
    expect(shoppingSeasonOn(new Date(2026, 9, 25, 0, 0, 0))).toBe('halloween');
    expect(shoppingSeasonOn(new Date(2026, 9, 31, 23, 59, 59))).toBe(
      'halloween',
    );
  });
});

describe('climateSeasonAt', () => {
  it('starts spring in the north at the March equinox instant, not a millisecond before', () => {
    const march = Date.UTC(2026, 2, 20, 14, 46);

    expect(climateSeasonAt(march - 1, 'northern')).toBe('winter');
    expect(climateSeasonAt(march, 'northern')).toBe('spring');
  });

  it('reverses every season in the south at the same instants', () => {
    const march = Date.UTC(2026, 2, 20, 14, 46);

    expect(climateSeasonAt(march - 1, 'southern')).toBe('summer');
    expect(climateSeasonAt(march, 'southern')).toBe('autumn');
  });

  it.each([
    ['June solstice', Date.UTC(2026, 5, 21, 8, 25), 'spring', 'summer'],
    ['September equinox', Date.UTC(2026, 8, 23, 0, 5), 'summer', 'autumn'],
    ['December solstice', Date.UTC(2026, 11, 21, 20, 50), 'autumn', 'winter'],
  ] as const)(
    'changes at the %s',
    (_name, instant, northBefore, northAfter) => {
      expect(climateSeasonAt(instant - 1, 'northern')).toBe(northBefore);
      expect(climateSeasonAt(instant, 'northern')).toBe(northAfter);
    },
  );

  it('is winter in the north and summer in the south in January', () => {
    const january = Date.UTC(2026, 0, 15);

    expect(climateSeasonAt(january, 'northern')).toBe('winter');
    expect(climateSeasonAt(january, 'southern')).toBe('summer');
  });

  it('has no answer a millisecond before the first table instant, and answers at it', () => {
    expect(climateSeasonAt(CLIMATE_RANGE_START - 1, 'northern')).toBeNull();
    expect(climateSeasonAt(CLIMATE_RANGE_START, 'northern')).toBe('spring');
    expect(CLIMATE_RANGE_START).toBe(Date.UTC(2020, 2, 20, 3, 50));
  });

  it('answers at the last millisecond of 2100 and has no answer from 2101', () => {
    const lastMoment = Date.UTC(2100, 11, 31, 23, 59, 59, 999);

    expect(climateSeasonAt(lastMoment, 'northern')).toBe('winter');
    expect(climateSeasonAt(CLIMATE_RANGE_END, 'northern')).toBeNull();
    expect(CLIMATE_RANGE_END).toBe(Date.UTC(2101, 0, 1));
  });
});

describe('isWithinClimateRange', () => {
  it('is true from the first instant up to, not including, 2101', () => {
    expect(isWithinClimateRange(CLIMATE_RANGE_START - 1)).toBe(false);
    expect(isWithinClimateRange(CLIMATE_RANGE_START)).toBe(true);
    expect(isWithinClimateRange(CLIMATE_RANGE_END - 1)).toBe(true);
    expect(isWithinClimateRange(CLIMATE_RANGE_END)).toBe(false);
  });
});

describe('chooseSeasonalBackground', () => {
  const north = { hemisphere: 'northern', manualSeason: null } as const;
  const south = { hemisphere: 'southern', manualSeason: null } as const;

  it('shows the climate season when no shopping window applies', () => {
    expect(chooseSeasonalBackground(localNoon(2026, 8, 20), north)).toEqual({
      asset: 'summer',
      outOfRange: false,
    });
    expect(chooseSeasonalBackground(localNoon(2026, 8, 20), south)).toEqual({
      asset: 'winter',
      outOfRange: false,
    });
  });

  it('lets a shopping window override the climate season in either hemisphere', () => {
    expect(chooseSeasonalBackground(localNoon(2026, 10, 28), north).asset).toBe(
      'halloween',
    );
    expect(chooseSeasonalBackground(localNoon(2026, 10, 28), south).asset).toBe(
      'halloween',
    );
  });

  it('returns to the climate season the day after a window ends', () => {
    expect(chooseSeasonalBackground(localNoon(2026, 2, 14), north).asset).toBe(
      'valentines',
    );
    expect(chooseSeasonalBackground(localNoon(2026, 2, 15), north).asset).toBe(
      'winter',
    );
  });

  it('shows the plain fallback outside the table until a season is chosen', () => {
    expect(chooseSeasonalBackground(localNoon(2019, 6, 10), north)).toEqual({
      asset: null,
      outOfRange: true,
    });
    expect(chooseSeasonalBackground(localNoon(2101, 6, 10), north)).toEqual({
      asset: null,
      outOfRange: true,
    });
  });

  it('uses the saved manual season outside the table', () => {
    const chosen = { hemisphere: 'northern', manualSeason: 'autumn' } as const;

    expect(chooseSeasonalBackground(localNoon(2101, 6, 10), chosen)).toEqual({
      asset: 'autumn',
      outOfRange: true,
    });
  });

  it('ignores the manual season while the table answers', () => {
    const chosen = { hemisphere: 'northern', manualSeason: 'autumn' } as const;

    expect(chooseSeasonalBackground(localNoon(2026, 8, 20), chosen)).toEqual({
      asset: 'summer',
      outOfRange: false,
    });
  });

  it('still shows a shopping background outside the table', () => {
    expect(chooseSeasonalBackground(localNoon(2101, 12, 25), north)).toEqual({
      asset: 'christmas',
      outOfRange: true,
    });
  });
});

describe('nextSeasonBoundary', () => {
  it('is the next local midnight on an ordinary day', () => {
    const noon = localNoon(2026, 8, 20);

    expect(nextSeasonBoundary(noon)).toBe(new Date(2026, 7, 21).getTime());
  });

  it('is the table instant when it comes before midnight', () => {
    const instant = Date.UTC(2026, 5, 21, 8, 25);

    expect(nextSeasonBoundary(instant - 30 * SECOND_MS)).toBe(instant);
  });

  it('is the first table instant before the table starts', () => {
    expect(nextSeasonBoundary(CLIMATE_RANGE_START - 30 * SECOND_MS)).toBe(
      CLIMATE_RANGE_START,
    );
  });

  it('is the end of the supported range just before it', () => {
    expect(nextSeasonBoundary(CLIMATE_RANGE_END - MINUTE_MS)).toBe(
      CLIMATE_RANGE_END,
    );
  });

  it('is the next local midnight once the table has ended', () => {
    const after = localNoon(2101, 6, 10);

    expect(nextSeasonBoundary(after)).toBe(new Date(2101, 5, 11).getTime());
  });
});
