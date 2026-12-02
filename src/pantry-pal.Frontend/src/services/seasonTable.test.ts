import { describe, expect, it } from 'vitest';
import { SEASON_TABLE } from './seasonTable';

const MS_PER_DAY = 86_400_000;
const FIRST_YEAR = 2020;
const LAST_YEAR = 2100;
const FORMAT = /^\d{2}-\d{2}T\d{2}:\d{2}$/;

const instants = SEASON_TABLE.flatMap(([year, ...times]) =>
  times.map((time) => Date.parse(`${year}-${time}:00Z`)),
);

describe('SEASON_TABLE', () => {
  it('has one row per year from 2020 to 2100 inclusive', () => {
    expect(SEASON_TABLE.map(([year]) => year)).toEqual(
      Array.from(
        { length: LAST_YEAR - FIRST_YEAR + 1 },
        (_, i) => FIRST_YEAR + i,
      ),
    );
  });

  it('gives every row four minute-resolution UTC instants', () => {
    for (const [year, ...times] of SEASON_TABLE) {
      expect(times, String(year)).toHaveLength(4);
      for (const time of times) {
        expect(time, String(year)).toMatch(FORMAT);
        expect(Number.isNaN(Date.parse(`${year}-${time}:00Z`))).toBe(false);
      }
    }
  });

  it('lists the instants in strictly increasing order', () => {
    const increasing = instants.every(
      (at, i) => i === 0 || at > instants[i - 1]!,
    );

    expect(increasing).toBe(true);
  });

  it('puts each instant in the month the astronomical event falls in', () => {
    for (const [year, ...times] of SEASON_TABLE) {
      expect(
        times.map((time) => time.slice(0, 2)),
        String(year),
      ).toEqual(['03', '06', '09', '12']);
    }
  });

  it('spaces the seasons 88 to 94 days apart', () => {
    for (let i = 1; i < instants.length; i += 1) {
      const days = (instants[i]! - instants[i - 1]!) / MS_PER_DAY;
      expect(days).toBeGreaterThan(88);
      expect(days).toBeLessThan(94);
    }
  });
});
