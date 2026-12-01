import { describe, expect, it } from 'vitest';
import {
  comparePositions,
  isPositionKey,
  MAX_POSITION_LENGTH,
  positionBetween,
  positionKeys,
  POSITION_DIGITS,
} from './positions.js';

const sorted = (keys: string[]) => [...keys].sort();

describe('isPositionKey', () => {
  it.each(['V', '1', 'z', '0V', 'A0z', '000001V'])('accepts %s', (key) => {
    expect(isPositionKey(key)).toBe(true);
  });

  it.each(['', '0', 'V0', '00', 'a-b', 'a b', 'é'])('rejects %j', (key) => {
    expect(isPositionKey(key)).toBe(false);
  });
});

describe('positionBetween', () => {
  it('returns a key for an empty group', () => {
    const key = positionBetween(null, null)!;
    expect(isPositionKey(key)).toBe(true);
  });

  it('places a key after the last one and before the first one', () => {
    const last = 'V';
    const after = positionBetween(last, null)!;
    const before = positionBetween(null, last)!;
    expect(after > last).toBe(true);
    expect(before < last).toBe(true);
    expect(isPositionKey(after)).toBe(true);
    expect(isPositionKey(before)).toBe(true);
  });

  it('returns a key strictly between two neighbours', () => {
    const key = positionBetween('A', 'C')!;
    expect(key > 'A' && key < 'C').toBe(true);
  });

  it('descends a level when the neighbours are adjacent digits', () => {
    const key = positionBetween('A', 'B')!;
    expect(key > 'A' && key < 'B').toBe(true);
    expect(key.length).toBeGreaterThan(1);
  });

  it('finds room under a shared prefix', () => {
    const key = positionBetween('V1', 'V2')!;
    expect(key > 'V1' && key < 'V2').toBe(true);
    const nested = positionBetween('Va', 'Vb')!;
    expect(nested > 'Va' && nested < 'Vb').toBe(true);
  });

  it('finds room between a key and its own extension', () => {
    const key = positionBetween('V', 'V1')!;
    expect(key > 'V' && key < 'V1').toBe(true);
    expect(isPositionKey(key)).toBe(true);
  });

  it('grows a key only once in many appends at the end', () => {
    let key: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      key = positionBetween(key, null)!;
      keys.push(key);
    }
    expect(keys).toEqual(sorted(keys));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => k.length <= 2)).toBe(true);
  });

  it('keeps ordering over many prepends at the start', () => {
    let key: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      key = positionBetween(null, key)!;
      keys.push(key);
    }
    expect(keys).toEqual(sorted(keys).reverse());
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every(isPositionKey)).toBe(true);
  });

  it('handles the largest digit when appending', () => {
    const top = POSITION_DIGITS.at(-1)!;
    const key = positionBetween(top, null)!;
    expect(key > top).toBe(true);
    expect(isPositionKey(key)).toBe(true);
  });

  it('never returns a key ending in the lowest digit', () => {
    let lower = 'V';
    for (let i = 0; i < 20; i += 1) {
      const key = positionBetween(lower, 'W')!;
      expect(key.endsWith('0')).toBe(false);
      lower = key;
    }
  });

  it.each([
    ['equal neighbours', 'V', 'V'],
    ['reversed neighbours', 'W', 'V'],
  ])('returns null for %s', (_label, before, after) => {
    expect(positionBetween(before, after)).toBeNull();
  });

  it.each([
    ['a before that is not a key', 'V0', 'W'],
    ['an after that is not a key', 'A', 'B0'],
    ['an empty before', '', 'W'],
  ])('returns null for %s', (_label, before, after) => {
    expect(positionBetween(before, after)).toBeNull();
  });

  it('returns null for a neighbour that is not a key at either end', () => {
    expect(positionBetween('V0', null)).toBeNull();
    expect(positionBetween(null, 'V0')).toBeNull();
  });

  it('keeps bisecting without crossing a neighbour until the length limit', () => {
    let upper = 'B';
    let steps = 0;
    for (;;) {
      const key = positionBetween('A', upper);
      if (key === null) break;
      expect(key > 'A' && key < upper).toBe(true);
      expect(key.length).toBeLessThanOrEqual(MAX_POSITION_LENGTH);
      upper = key;
      steps += 1;
      expect(steps).toBeLessThan(10_000);
    }
    expect(upper.length).toBeGreaterThan(1);
  });

  it('returns null rather than a key over the maximum length', () => {
    const longest = 'V'.repeat(MAX_POSITION_LENGTH);
    expect(positionBetween(longest, null)).not.toBeNull();
    const result = positionBetween(`${longest}1`, null);
    expect(result === null || result.length <= MAX_POSITION_LENGTH).toBe(true);
    expect(positionBetween(`${longest}V`, `${longest}W`)).toBeNull();
  });
});

describe('positionKeys', () => {
  it('returns nothing for zero entries', () => {
    expect(positionKeys(0)).toEqual([]);
  });

  it('returns one key ending in the middle digit for one entry', () => {
    expect(positionKeys(1)).toEqual(['0V']);
  });

  it.each([1, 2, 61, 62, 63, 500])(
    'returns %i strictly increasing, unique, valid keys',
    (count) => {
      const keys = positionKeys(count);
      expect(keys).toHaveLength(count);
      expect(keys).toEqual(sorted(keys));
      expect(new Set(keys).size).toBe(count);
      expect(keys.every(isPositionKey)).toBe(true);
      expect(keys.every((key) => key.length <= MAX_POSITION_LENGTH)).toBe(true);
    },
  );

  it('uses keys of one width that grows with the count', () => {
    expect(new Set(positionKeys(62).map((k) => k.length))).toEqual(
      new Set([2]),
    );
    expect(new Set(positionKeys(63).map((k) => k.length))).toEqual(
      new Set([3]),
    );
  });

  it('leaves room to insert between every adjacent pair', () => {
    const keys = positionKeys(130);
    for (let i = 1; i < keys.length; i += 1) {
      const key = positionBetween(keys[i - 1]!, keys[i]!)!;
      expect(key > keys[i - 1]! && key < keys[i]!).toBe(true);
    }
    expect(positionBetween(keys.at(-1)!, null)).not.toBeNull();
    expect(positionBetween(null, keys[0]!)).not.toBeNull();
  });
});

describe('comparePositions', () => {
  it('orders keys as plain strings', () => {
    expect(comparePositions('A', 'B')).toBe(-1);
    expect(comparePositions('B', 'A')).toBe(1);
    expect(comparePositions('V', 'V')).toBe(0);
    expect(comparePositions('V', 'V1')).toBe(-1);
    expect(comparePositions('Z', 'a')).toBe(-1);
  });

  it('sorts an entry without a key after every keyed one', () => {
    expect(comparePositions(null, 'A')).toBe(1);
    expect(comparePositions('z', null)).toBe(-1);
    expect(comparePositions(null, null)).toBe(0);
    expect(['b', null, 'a'].sort(comparePositions)).toEqual(['a', 'b', null]);
  });
});
