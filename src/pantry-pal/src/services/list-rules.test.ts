import { describe, expect, it } from 'vitest';
import type { ListField } from '@pantry-pal/shared';
import {
  canonicalListChanges,
  changedListFields,
  mergeListChanges,
} from './list-rules.js';
import type { ListValues } from './list-rules.js';

const current: ListValues = { name: 'Costco', favorite: false, color: null };
const none = new Set<ListField>();
const after = (...fields: ListField[]) => new Set<ListField>(fields);

describe('mergeListChanges', () => {
  it('applies every changed field when nothing intervened', () => {
    expect(
      mergeListChanges(
        current,
        { name: 'Bulk', favorite: true, color: 'red' },
        none,
      ),
    ).toEqual({ changed: ['name', 'favorite', 'color'], conflicts: [] });
  });

  it('treats an omitted field as unchanged', () => {
    expect(mergeListChanges(current, { favorite: true }, none)).toEqual({
      changed: ['favorite'],
      conflicts: [],
    });
  });

  it('treats a field already at its target value as a no-op, even after an intervening change', () => {
    expect(
      mergeListChanges(
        { name: 'Bulk', favorite: true, color: 'red' },
        { name: 'Bulk', favorite: true, color: 'red' },
        after('name', 'favorite', 'color'),
      ),
    ).toEqual({ changed: [], conflicts: [] });
  });

  it.each([
    [
      'name',
      { name: 'Warehouse' },
      { name: 'Bulk', favorite: false, color: null },
      { field: 'name', attemptedValue: 'Warehouse', serverValue: 'Bulk' },
    ],
    [
      'favorite',
      { favorite: false },
      { name: 'Costco', favorite: true, color: null },
      { field: 'favorite', attemptedValue: false, serverValue: true },
    ],
    [
      'color',
      { color: null },
      { name: 'Costco', favorite: false, color: 'red' },
      { field: 'color', attemptedValue: null, serverValue: 'red' },
    ],
  ] as const)(
    'reports an overlapping %s change as a conflict that keeps the server value',
    (field, changes, server, conflict) => {
      expect(mergeListChanges(server, changes, after(field))).toEqual({
        changed: [],
        conflicts: [conflict],
      });
    },
  );

  it('applies the fields that did not overlap and conflicts only the ones that did', () => {
    expect(
      mergeListChanges(
        { name: 'Costco', favorite: false, color: 'red' },
        { name: 'Bulk', favorite: true, color: 'blue' },
        after('color'),
      ),
    ).toEqual({
      changed: ['name', 'favorite'],
      conflicts: [
        { field: 'color', attemptedValue: 'blue', serverValue: 'red' },
      ],
    });
  });

  it('orders conflicts name, favorite, colour', () => {
    const { conflicts } = mergeListChanges(
      { name: 'A', favorite: true, color: 'red' },
      { color: 'blue', favorite: false, name: 'B' },
      after('name', 'favorite', 'color'),
    );

    expect(conflicts.map((c) => c.field)).toEqual([
      'name',
      'favorite',
      'color',
    ]);
  });

  it('does not conflict on a field that did not change after the base', () => {
    expect(
      mergeListChanges(current, { color: 'teal' }, after('name', 'favorite')),
    ).toEqual({ changed: ['color'], conflicts: [] });
  });
});

describe('canonicalListChanges', () => {
  it('writes fields in name, favorite, colour order whatever the key order', () => {
    expect(
      canonicalListChanges({ color: 'red', name: 'A', favorite: true }),
    ).toBe('{"name":"A","favorite":true,"color":"red"}');
  });

  it('omits missing fields but keeps a null colour and a false favorite', () => {
    expect(canonicalListChanges({ color: null, favorite: false })).toBe(
      '{"favorite":false,"color":null}',
    );
  });

  it('gives different patches different text', () => {
    expect(canonicalListChanges({ favorite: true })).not.toBe(
      canonicalListChanges({ favorite: false }),
    );
  });
});

describe('changedListFields', () => {
  it('lists fields whose target differs, in field order', () => {
    expect(
      changedListFields(current, { color: 'red', favorite: true, name: 'B' }),
    ).toEqual(['name', 'favorite', 'color']);
  });

  it('skips omitted targets and targets equal to the stored value', () => {
    expect(changedListFields(current, {})).toEqual([]);
    expect(
      changedListFields(current, {
        name: 'Costco',
        favorite: false,
        color: null,
      }),
    ).toEqual([]);
  });

  it('sees a cleared colour as a change', () => {
    expect(
      changedListFields({ ...current, color: 'blue' }, { color: null }),
    ).toEqual(['color']);
  });

  it('compares the name case-sensitively', () => {
    expect(changedListFields(current, { name: 'COSTCO' })).toEqual(['name']);
  });
});
