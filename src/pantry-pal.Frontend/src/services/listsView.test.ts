import { describe, expect, it } from 'vitest';
import { LIST_COLORS } from '@pantry-pal/shared';
import type { ShoppingList } from '@pantry-pal/shared';
import {
  compareListNames,
  compareLists,
  compareWithinGroup,
  isListColor,
  tintClasses,
  validateListName,
  withListDefaults,
} from './listsView';

const list = (
  id: string,
  name: string,
  deletedAt: string | null = null,
  over: Partial<ShoppingList> = {},
): ShoppingList => ({
  id,
  name,
  favorite: false,
  color: null,
  version: 1,
  listRevision: 1,
  updatedAt: '',
  deletedAt,
  ...over,
});

describe('compareListNames', () => {
  it('sorts case-insensitively', () => {
    expect(
      ['pharmacy', 'Garden Center', 'Market'].sort(compareListNames),
    ).toEqual(['Garden Center', 'Market', 'pharmacy']);
  });
});

describe('compareLists', () => {
  const names = (lists: ShoppingList[]) =>
    [...lists].sort(compareLists).map((entry) => entry.name);
  const favorite = (name: string) => list(name, name, null, { favorite: true });

  it('puts favourites first and keeps the case-insensitive name order in each group', () => {
    const lists = [
      list('1', 'Costco'),
      favorite('Pharmacy'),
      list('2', 'aldi'),
      favorite('bakery'),
    ];

    expect(names(lists)).toEqual(['bakery', 'Pharmacy', 'aldi', 'Costco']);
  });

  it('sorts case-insensitively inside the favourite group', () => {
    expect(
      names([favorite('Aldi'), favorite('aaron'), favorite('Zoo')]),
    ).toEqual(['aaron', 'Aldi', 'Zoo']);
  });

  it('yields a single name-ordered group when no list is a favourite', () => {
    expect(names([list('1', 'pharmacy'), list('2', 'Aldi')])).toEqual([
      'Aldi',
      'pharmacy',
    ]);
  });

  it('yields a single name-ordered group when every list is a favourite', () => {
    expect(names([favorite('pharmacy'), favorite('Aldi')])).toEqual([
      'Aldi',
      'pharmacy',
    ]);
  });

  it('ranks a favourite ahead of a non-favourite whatever their names', () => {
    expect(compareLists(favorite('Zulu'), list('2', 'Alpha'))).toBeLessThan(0);
    expect(compareLists(list('2', 'Alpha'), favorite('Zulu'))).toBeGreaterThan(
      0,
    );
  });

  it('orders by the in-group comparator alone, without looking at favourites', () => {
    expect(compareWithinGroup(list('1', 'Zulu'), favorite('Alpha'))).toBe(
      compareListNames('Zulu', 'Alpha'),
    );
  });
});

describe('isListColor', () => {
  it.each(LIST_COLORS)('accepts the palette key %s', (color) => {
    expect(isListColor(color)).toBe(true);
  });

  it.each([['mauve'], ['Red'], [''], [3], [null], [undefined], [{}]])(
    'rejects %j',
    (value) => {
      expect(isListColor(value)).toBe(false);
    },
  );
});

describe('tintClasses', () => {
  it.each(LIST_COLORS)('names the %s tint', (color) => {
    expect(tintClasses(color)).toBe(`tint tint--${color}`);
  });

  it.each([[null], [undefined], ['mauve'], ['']])(
    'returns no class for %j',
    (value) => {
      expect(tintClasses(value)).toBe('');
    },
  );
});

describe('withListDefaults', () => {
  const legacy = {
    id: 'l1',
    name: 'Market',
    version: 4,
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
  };

  it('reads a row stored before the change as not favourite, no colour, revision 1', () => {
    expect(withListDefaults(legacy)).toEqual({
      ...legacy,
      favorite: false,
      color: null,
      listRevision: 1,
    });
  });

  it('keeps the favourite, colour, and revision a row already has', () => {
    expect(
      withListDefaults({
        ...legacy,
        favorite: true,
        color: 'teal',
        listRevision: 6,
      }),
    ).toMatchObject({ favorite: true, color: 'teal', listRevision: 6 });
  });

  it('reads an unknown colour key as no colour', () => {
    expect(withListDefaults({ ...legacy, color: 'mauve' }).color).toBeNull();
  });

  it.each([['true'], [1], [null]])(
    'reads a non-boolean favourite %j as not favourite',
    (favorite) => {
      expect(withListDefaults({ ...legacy, favorite }).favorite).toBe(false);
    },
  );

  it.each([[0], [-2], [1.5], ['3'], [null], [Number.NaN]])(
    'reads the revision %j as 1',
    (listRevision) => {
      expect(withListDefaults({ ...legacy, listRevision }).listRevision).toBe(
        1,
      );
    },
  );

  it('does not change the row it reads', () => {
    const stored = { ...legacy };

    withListDefaults(stored);

    expect(stored).toEqual(legacy);
  });
});

describe('validateListName', () => {
  const lists = [list('1', 'Market'), list('2', 'Old', '2026-01-01')];

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['a'.repeat(101), 'tooLong'],
    ['  MARKET ', 'duplicate'],
    ['Mar ket', null],
    ['a'.repeat(100), null],
    ['Old', null],
  ])('%j -> %s', (name, expected) => {
    expect(validateListName(name, lists)).toBe(expected);
  });

  it('measures length after collapsing whitespace', () => {
    expect(validateListName('a' + ' '.repeat(200) + 'b', [])).toBeNull();
  });

  it('ignores the list being renamed', () => {
    expect(validateListName('market', lists, '1')).toBeNull();
  });
});
