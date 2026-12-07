import { describe, expect, it } from 'vitest';
import { displayName, isNameChange, nameKey, titleCaseName } from './names.js';

describe('isNameChange', () => {
  it.each([
    ['Milk', 'Milk', false],
    ['Milk', 'milk', false],
    ['Milk', 'MILK', true],
    ['milk', 'Milk', true],
    ['milk', 'milk', false],
    ['Oat Milk', '  Oat   Milk ', false],
    ['Oat Milk', 'oat  milk', false],
    ['Milk', 'Bread', true],
  ])('stored %j typed %j is %j', (stored, typed, expected) => {
    expect(isNameChange(stored, typed)).toBe(expected);
  });
});

describe('displayName', () => {
  it.each([
    ['  Ice   Cream ', 'Ice Cream'],
    ['ICE CREAM', 'ICE CREAM'],
    ['Ice\tCream\n', 'Ice Cream'],
    ['Ice\u00A0\u00A0Cream', 'Ice Cream'],
    ['ÄPFEL', 'ÄPFEL'],
    ['牛奶', '牛奶'],
    ['   ', ''],
    ['', ''],
  ])('normalizes %j to %j', (input, expected) => {
    expect(displayName(input)).toBe(expected);
  });

  it('keeps the decomposed form unchanged', () => {
    expect(displayName('Cafe\u0301')).toBe('Cafe\u0301');
  });
});

describe('titleCaseName', () => {
  const cases: [string, string][] = [
    ['whole milk', 'Whole Milk'],
    ['  whole   milk ', 'Whole Milk'],
    ['BBQ sauce', 'BBQ Sauce'],
    ['WHOLE MILK', 'WHOLE MILK'],
    ['semi-skimmed', 'Semi-skimmed'],
    ["ben's cookies", "Ben's Cookies"],
    ['2% milk', '2% Milk'],
    ['éclair', 'Éclair'],
    ['ßeta', 'ßeta'],
    ['ılık', 'ılık'],
    ['ſoup', 'ſoup'],
    ['ςa', 'ςa'],
    ['', ''],
    ['   ', ''],
    ['😀 smile', '😀 Smile'],
    ['𐐨ab cd', '𐐀ab Cd'],
  ];

  it.each(cases)('title-cases %j as %j', (input, expected) => {
    expect(titleCaseName(input)).toBe(expected);
  });

  it.each(cases)('keeps the name key of %j', (input) => {
    expect(nameKey(titleCaseName(input))).toBe(nameKey(input));
  });
});

describe('nameKey', () => {
  it.each([
    ['  Ice   Cream ', 'ice cream'],
    ['ICE CREAM', 'ice cream'],
    ['Ice\tCream\n', 'ice cream'],
    ['Ice\u00A0\u00A0Cream', 'ice cream'],
    ['ÄPFEL', 'äpfel'],
    ['牛奶', '牛奶'],
    ['   ', ''],
    ['', ''],
  ])('keys %j as %j', (input, expected) => {
    expect(nameKey(input)).toBe(expected);
  });

  it('gives composed and decomposed accents the same NFC key', () => {
    expect(nameKey('Cafe\u0301')).toBe('café');
    expect(nameKey('Cafe\u0301')).toBe(nameKey('Café'));
  });

  it('does not conflate different names or strip accents', () => {
    expect(nameKey('Ice Cream')).not.toBe(nameKey('Ice Creams'));
    expect(nameKey('Café')).not.toBe(nameKey('Cafe'));
  });
});
