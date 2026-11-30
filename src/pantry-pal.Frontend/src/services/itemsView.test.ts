import { describe, expect, it } from 'vitest';
import type { ListItem } from '@pantry-pal/shared';
import {
  findItemByName,
  splitItems,
  validateItemName,
  validateItemRename,
} from './itemsView';

const item = (
  id: string,
  name: string,
  crossedOffAt: string | null = null,
  deletedAt: string | null = null,
  favorite = false,
) =>
  ({
    id,
    listId: 'l',
    name,
    crossedOffAt,
    favorite,
    version: 1,
    itemRevision: 1,
    updatedAt: '',
    deletedAt,
  }) as ListItem;

describe('validateItemName', () => {
  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['a'.repeat(201), 'tooLong'],
    ['a'.repeat(200), null],
    ['milk', null],
  ])('%j -> %s', (name, expected) => {
    expect(validateItemName(name)).toBe(expected);
  });
});

describe('findItemByName', () => {
  const items = [item('1', 'Milk'), item('2', 'old', null, '2026-01-01')];

  it('matches ignoring case and spacing', () => {
    expect(findItemByName('  mILK ', items)?.id).toBe('1');
  });

  it('ignores deleted items and the excluded item', () => {
    expect(findItemByName('old', items)).toBeUndefined();
    expect(findItemByName('milk', items, '1')).toBeUndefined();
  });
});

describe('validateItemRename', () => {
  const items = [item('1', 'Milk'), item('2', 'Eggs')];

  it.each([
    ['', 'empty'],
    ['a'.repeat(201), 'tooLong'],
    ['eggs', 'duplicate'],
    ['MILK', null],
    ['bread', null],
  ])('%j -> %s', (name, expected) => {
    expect(validateItemRename(name, items, '1')).toBe(expected);
  });
});

describe('splitItems', () => {
  it('orders active by creation and crossed-off most recent first, dropping deleted', () => {
    const { active, crossedOff } = splitItems([
      item('b', 'second'),
      item('a', 'first'),
      item('c', 'old', '2026-01-01T00:00:00.000Z'),
      item('d', 'new', '2026-01-03T00:00:00.000Z'),
      item('e', 'mid', '2026-01-02T00:00:00.000Z'),
      item('f', 'same', '2026-01-02T00:00:00.000Z'),
      item('g', 'gone', null, '2026-01-01'),
    ]);

    expect(active.map((i) => i.name)).toEqual(['first', 'second']);
    expect(crossedOff.map((i) => i.name)).toEqual([
      'new',
      'mid',
      'same',
      'old',
    ]);
  });
});

describe('splitItems with favourites', () => {
  const ids = (items: ListItem[]) => items.map((i) => i.id);

  it('puts active favourites first and keeps the current order inside each group', () => {
    const { active } = splitItems([
      item('a', 'a'),
      item('b', 'b', null, null, true),
      item('c', 'c'),
      item('d', 'd', null, null, true),
      item('e', 'e'),
    ]);
    expect(ids(active)).toEqual(['b', 'd', 'a', 'c', 'e']);
  });

  it('keeps the plain order when there are no favourites', () => {
    const { active } = splitItems([item('c', 'c'), item('a', 'a')]);
    expect(ids(active)).toEqual(['a', 'c']);
  });

  it('keeps the plain order when every item is a favourite', () => {
    const { active } = splitItems([
      item('c', 'c', null, null, true),
      item('a', 'a', null, null, true),
      item('b', 'b', null, null, true),
    ]);
    expect(ids(active)).toEqual(['a', 'b', 'c']);
  });

  it('is empty for an empty list', () => {
    expect(splitItems([])).toEqual({ active: [], crossedOff: [] });
  });

  it('keeps a crossed-off favourite in the crossed-off section in its crossed-off order', () => {
    const { active, crossedOff } = splitItems([
      item('a', 'a'),
      item('f', 'fav', '2026-01-01T00:00:00.000Z', null, true),
      item('g', 'plain', '2026-01-02T00:00:00.000Z'),
      item('h', 'fav2', '2026-01-03T00:00:00.000Z', null, true),
    ]);
    expect(ids(active)).toEqual(['a']);
    expect(ids(crossedOff)).toEqual(['h', 'g', 'f']);
    expect(crossedOff.filter((i) => i.favorite).map((i) => i.id)).toEqual([
      'h',
      'f',
    ]);
  });

  it('returns a restored favourite to the top of the active group, above every non-favourite', () => {
    const before = splitItems([
      item('a', 'a'),
      item('m', 'm', null, null, true),
      item('z', 'z', '2026-01-01T00:00:00.000Z', null, true),
    ]);
    expect(ids(before.active)).toEqual(['m', 'a']);
    const after = splitItems([
      item('a', 'a'),
      item('m', 'm', null, null, true),
      item('z', 'z', null, null, true),
    ]);
    expect(ids(after.active)).toEqual(['m', 'z', 'a']);
    expect(after.crossedOff).toEqual([]);
  });

  it('drops a deleted favourite', () => {
    const { active, crossedOff } = splitItems([
      item('a', 'a', null, '2026-01-01T00:00:00.000Z', true),
      item('b', 'b'),
    ]);
    expect(ids(active)).toEqual(['b']);
    expect(crossedOff).toEqual([]);
  });
});
