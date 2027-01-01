import { describe, expect, it } from 'vitest';
import {
  isImproved,
  isRegression,
  median,
  p95,
  range,
  verdict,
} from './stats.js';

/** 1 to 30 in a mixed order. */
const THIRTY = Array.from({ length: 30 }, (_, i) => ((i * 7) % 30) + 1);

describe('statistics', () => {
  it('takes the mean of the 15th and 16th of 30 samples as the median', () => {
    expect(median(THIRTY)).toBe(15.5);
    expect(median([3, 1, 2])).toBe(2);
  });

  it('takes the 29th of 30 samples as the p95', () => {
    expect(p95(THIRTY)).toBe(29);
    expect(p95([4])).toBe(4);
  });

  it('rejects an empty sample set', () => {
    expect(() => median([])).toThrow('No samples.');
    expect(() => p95([])).toThrow('No samples.');
  });

  it('reports the lowest and highest value', () => {
    expect(range([5, 2, 9])).toEqual({ min: 2, max: 9 });
  });

  it.each([
    [[51, 60, 70], 'bottleneck'],
    [[50, 20, 10], 'within threshold'],
    [[51, 20, 10], 'unstable'],
    [[51, 60, 50], 'unstable'],
    [[51, 60], 'no baseline'],
  ])('judges p95 values %j against 50 ms as %s', (values, expected) => {
    expect(verdict(values, 50)).toBe(expected);
  });

  it('claims an improvement only when every after value beats the lowest reference', () => {
    expect(isImproved([10, 11, 12], [9, 8, 9.9])).toBe(true);
    expect(isImproved([10, 11, 12], [9, 8, 10])).toBe(false);
    expect(isImproved([10, 11, 12], [9, 8])).toBe(false);
  });

  it('flags a regression only when every after value exceeds the highest reference', () => {
    expect(isRegression([10, 11, 12], [13, 14, 12.1])).toBe(true);
    expect(isRegression([10, 11, 12], [13, 14, 12])).toBe(false);
    expect(isRegression([10, 11], [13, 14, 15])).toBe(false);
  });
});
