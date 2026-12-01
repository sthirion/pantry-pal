import { describe, expect, it } from 'vitest';
import { planRowDrop, planRowStep, type Movable } from './ordering';

const row = (id: string, favorite: boolean, position: string): Movable => ({
  id,
  name: id,
  favorite,
  position,
});

// Display order: favourites first, each group by position.
const rows = [
  row('f1', true, 'A1'),
  row('f2', true, 'B1'),
  row('f3', true, 'C1'),
  row('n1', false, 'A1'),
  row('n2', false, 'B1'),
  row('n3', false, 'C1'),
];

describe('planRowStep', () => {
  it('moves a favourite down one place and counts its place among all rows', () => {
    const move = planRowStep(rows, 'f1', 'down');

    expect(move?.place).toBe(2);
    expect(move?.position?.localeCompare('B1')).toBeGreaterThan(0);
    expect(move?.position?.localeCompare('C1')).toBeLessThan(0);
  });

  it('counts the favourites before a non-favourite when giving its new place', () => {
    const move = planRowStep(rows, 'n3', 'up');

    expect(move?.place).toBe(5);
    expect(move?.position?.localeCompare('A1')).toBeGreaterThan(0);
    expect(move?.position?.localeCompare('B1')).toBeLessThan(0);
  });

  it.each([
    ['the first favourite up', 'f1', 'up'],
    ['the last favourite down', 'f3', 'down'],
    ['the first non-favourite up', 'n1', 'up'],
    ['the last non-favourite down', 'n3', 'down'],
    ['an unknown row', 'missing', 'up'],
  ] as const)('does not move %s across the group edge', (_c, id, direction) => {
    expect(planRowStep(rows, id, direction)).toBeNull();
  });
});

describe('planRowDrop', () => {
  it('puts a row dragged down onto a later row at that row place', () => {
    const move = planRowDrop(rows, 'f1', 'f3');

    expect(move?.place).toBe(3);
    expect(move?.position?.localeCompare('C1')).toBeGreaterThan(0);
  });

  it('puts a row dragged up onto an earlier row at that row place', () => {
    const move = planRowDrop(rows, 'n3', 'n1');

    expect(move?.place).toBe(4);
    expect(move?.position?.localeCompare('A1')).toBeLessThan(0);
  });

  it.each([
    ['a favourite onto a non-favourite', 'f1', 'n2'],
    ['a non-favourite onto a favourite', 'n2', 'f1'],
  ])(
    'refuses to drop %s, which would cross the favourite boundary',
    (_c, source, target) => {
      expect(planRowDrop(rows, source, target)).toBeNull();
    },
  );

  it.each([
    ['a row onto itself', 'f2', 'f2'],
    ['onto an unknown row', 'f2', 'missing'],
    ['an unknown row', 'missing', 'f2'],
  ])('plans nothing for %s', (_c, source, target) => {
    expect(planRowDrop(rows, source, target)).toBeNull();
  });
});
