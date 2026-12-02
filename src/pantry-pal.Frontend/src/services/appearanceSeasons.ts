import type {
  BackgroundAsset,
  ClimateSeason,
  DevicePreferences,
  Hemisphere,
  ShoppingSeason,
} from './appearance.types';
import { SEASON_TABLE } from './seasonTable';

const NORTHERN_ORDER: readonly ClimateSeason[] = [
  'spring',
  'summer',
  'autumn',
  'winter',
];

const OPPOSITE: Readonly<Record<ClimateSeason, ClimateSeason>> = {
  spring: 'autumn',
  summer: 'winter',
  autumn: 'spring',
  winter: 'summer',
};

interface Instant {
  readonly at: number;
  /** The season that begins at this instant in the Northern Hemisphere. */
  readonly northern: ClimateSeason;
}

const INSTANTS: readonly Instant[] = SEASON_TABLE.flatMap(([year, ...times]) =>
  times.map((time, index) => ({
    at: Date.parse(`${year}-${time}:00Z`),
    northern: NORTHERN_ORDER[index]!,
  })),
);

/** First table instant, inclusive: before it no automatic climate season is known. */
export const CLIMATE_RANGE_START = INSTANTS[0]!.at;

/** First UTC instant after the table's supported years, exclusive. */
export const CLIMATE_RANGE_END = Date.UTC(2101, 0, 1);

export function isWithinClimateRange(at: number): boolean {
  return at >= CLIMATE_RANGE_START && at < CLIMATE_RANGE_END;
}

/** The climate season at a UTC instant, or `null` outside the table's range. */
export function climateSeasonAt(
  at: number,
  hemisphere: Hemisphere,
): ClimateSeason | null {
  if (!isWithinClimateRange(at)) return null;
  let current = INSTANTS[0]!;
  for (const instant of INSTANTS) {
    if (instant.at > at) break;
    current = instant;
  }
  return hemisphere === 'northern'
    ? current.northern
    : OPPOSITE[current.northern];
}

const MS_PER_DAY = 86_400_000;
const SUNDAY = 0;
const MONDAY = 1;
const THURSDAY = 4;
const DAYS_IN_WEEK = 7;
const WINDOW_LEAD_DAYS = 6;

/** A calendar day as a whole number of days since 1970-01-01; month is zero-based. */
const dayNumber = (year: number, month: number, day: number): number =>
  Math.round(Date.UTC(year, month, day) / MS_PER_DAY);

/** 0 is Sunday; 1970-01-01 was a Thursday. */
const weekday = (day: number): number => (day + THURSDAY) % DAYS_IN_WEEK;

const firstWeekday = (year: number, month: number, wanted: number): number => {
  const first = dayNumber(year, month, 1);
  return first + ((wanted - weekday(first) + DAYS_IN_WEEK) % DAYS_IN_WEEK);
};

const lastWeekday = (year: number, month: number, wanted: number): number => {
  const last = dayNumber(year, month + 1, 0);
  return last - ((weekday(last) - wanted + DAYS_IN_WEEK) % DAYS_IN_WEEK);
};

/** Western (Gregorian) Easter Sunday: the anonymous Gregorian algorithm. */
function easterSunday(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dayNumber(year, month - 1, day);
}

interface ShoppingWindow {
  readonly season: ShoppingSeason;
  /** Inclusive day numbers. */
  readonly from: number;
  readonly to: number;
}

/** Every window that can include a day of `year`; the listed windows never overlap. */
function windowsFor(year: number): readonly ShoppingWindow[] {
  const easter = easterSunday(year);
  const memorial = lastWeekday(year, 4, MONDAY);
  const friends = firstWeekday(year, 7, SUNDAY);
  const labor = firstWeekday(year, 8, MONDAY);
  const thanksgiving = firstWeekday(year, 10, THURSDAY) + 3 * DAYS_IN_WEEK;
  return [
    {
      season: 'valentines',
      from: dayNumber(year, 1, 1),
      to: dayNumber(year, 1, 14),
    },
    { season: 'easter', from: easter - WINDOW_LEAD_DAYS, to: easter },
    { season: 'memorialDay', from: memorial - WINDOW_LEAD_DAYS, to: memorial },
    {
      season: 'independenceDay',
      from: dayNumber(year, 5, 28),
      to: dayNumber(year, 6, 4),
    },
    { season: 'friendsDay', from: friends - WINDOW_LEAD_DAYS, to: friends },
    { season: 'laborDay', from: labor - WINDOW_LEAD_DAYS, to: labor },
    {
      season: 'halloween',
      from: dayNumber(year, 9, 25),
      to: dayNumber(year, 9, 31),
    },
    { season: 'thanksgiving', from: dayNumber(year, 10, 1), to: thanksgiving },
    {
      season: 'christmas',
      from: thanksgiving + 1,
      to: dayNumber(year, 11, 25),
    },
    {
      season: 'newYear',
      from: dayNumber(year - 1, 11, 26),
      to: dayNumber(year, 0, 1),
    },
    {
      season: 'newYear',
      from: dayNumber(year, 11, 26),
      to: dayNumber(year + 1, 0, 1),
    },
  ];
}

/** The shopping season that applies on a local calendar day, or `null`. */
export function shoppingSeasonOn(date: Date): ShoppingSeason | null {
  const year = date.getFullYear();
  const day = dayNumber(year, date.getMonth(), date.getDate());
  return (
    windowsFor(year).find(({ from, to }) => day >= from && day <= to)?.season ??
    null
  );
}

export interface SeasonalChoice {
  /** The background to show, or `null` for the plain fallback. */
  readonly asset: BackgroundAsset | null;
  /** True while the climate calendar has no answer, so the member picks a season. */
  readonly outOfRange: boolean;
}

/**
 * The seasonal background at an instant: a shopping window of the local date wins, then the
 * table-driven climate season, and outside the table's range the manual season, if one was chosen.
 */
export function chooseSeasonalBackground(
  at: number,
  preferences: Pick<DevicePreferences, 'hemisphere' | 'manualSeason'>,
): SeasonalChoice {
  const outOfRange = !isWithinClimateRange(at);
  const shopping = shoppingSeasonOn(new Date(at));
  if (shopping) return { asset: shopping, outOfRange };
  const climate =
    climateSeasonAt(at, preferences.hemisphere) ??
    (outOfRange ? preferences.manualSeason : null);
  return { asset: climate, outOfRange };
}

function nextClimateBoundary(at: number): number | null {
  if (at < CLIMATE_RANGE_START) return CLIMATE_RANGE_START;
  const next = INSTANTS.find((instant) => instant.at > at);
  if (next) return next.at;
  return at < CLIMATE_RANGE_END ? CLIMATE_RANGE_END : null;
}

/** The earliest instant after `at` at which the seasonal choice can change: local midnight or a table instant. */
export function nextSeasonBoundary(at: number): number {
  const date = new Date(at);
  const midnight = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
  ).getTime();
  return Math.min(midnight, nextClimateBoundary(at) ?? Infinity);
}
