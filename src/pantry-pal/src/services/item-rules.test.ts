import { describe, expect, it } from 'vitest';
import type { ItemField } from '@pantry-pal/shared';
import {
  canonicalChanges,
  changedFields,
  crossedOffAtFor,
  decideDelete,
  favoriteRegister,
  isBatchEligible,
  isMergeIgnored,
  isPutIgnored,
  isStale,
  mergeChanges,
  normalizeReceiptChanges,
  renamesItem,
  resolveFavorite,
} from './item-rules.js';
import type { ItemState } from './item-rules.js';

const T = 1_000;

function state(overrides: Partial<ItemState> = {}): ItemState {
  return {
    name: 'Milk',
    crossedOffAt: null,
    updatedAt: T,
    deletedAt: null,
    ...overrides,
  };
}

describe('isStale', () => {
  it.each([
    [T - 1, true],
    [T, false],
    [T + 1, false],
  ])('changedAt %i against updatedAt 1000 is stale: %s', (changedAt, stale) => {
    expect(isStale(changedAt, T)).toBe(stale);
  });
});

describe('crossedOffAtFor', () => {
  it.each([
    ['sets the time on false to true', null, true, 5, 5],
    ['keeps the stored time on true to true', 3, true, 5, 3],
    ['clears on false from crossed off', 3, false, 5, null],
    ['stays null on false to false', null, false, 5, null],
  ])('%s', (_label, previous, crossedOff, changedAt, expected) => {
    expect(crossedOffAtFor(previous, crossedOff, changedAt)).toBe(expected);
  });
});

describe('isPutIgnored', () => {
  it('ignores a stale write even when it changes the name', () => {
    expect(isPutIgnored(state(), 'Bread', false, T - 1)).toBe(true);
  });

  it('applies a rename with an equal timestamp', () => {
    expect(isPutIgnored(state(), 'Bread', false, T)).toBe(false);
  });

  it('applies a case-only rename', () => {
    expect(isPutIgnored(state(), 'MILK', false, T + 1)).toBe(false);
  });

  it('applies a cross off', () => {
    expect(isPutIgnored(state(), 'Milk', true, T + 1)).toBe(false);
  });

  it('applies a restore of a crossed-off item', () => {
    expect(isPutIgnored(state({ crossedOffAt: 5 }), 'Milk', false, T + 1)).toBe(
      false,
    );
  });

  it('ignores a state-identical live item whatever the newer timestamp', () => {
    expect(isPutIgnored(state(), 'Milk', false, T + 1_000_000)).toBe(true);
  });

  it('ignores a state-identical crossed-off live item', () => {
    expect(isPutIgnored(state({ crossedOffAt: 5 }), 'Milk', true, T)).toBe(
      true,
    );
  });

  it('applies an undelete even when name and state are identical', () => {
    expect(isPutIgnored(state({ deletedAt: T }), 'Milk', false, T)).toBe(false);
  });

  it('ignores a stale undelete', () => {
    expect(isPutIgnored(state({ deletedAt: T }), 'Milk', false, T - 1)).toBe(
      true,
    );
  });
});

describe('isMergeIgnored', () => {
  it('ignores a stale merge', () => {
    expect(isMergeIgnored(state({ crossedOffAt: 5 }), false, T - 1)).toBe(true);
  });

  it('ignores a merge into a target already in the requested state', () => {
    expect(isMergeIgnored(state(), false, T + 1)).toBe(true);
    expect(isMergeIgnored(state({ crossedOffAt: 5 }), true, T + 1)).toBe(true);
  });

  it('applies a merge that changes the crossed-off state at an equal timestamp', () => {
    expect(isMergeIgnored(state({ crossedOffAt: 5 }), false, T)).toBe(false);
    expect(isMergeIgnored(state(), true, T)).toBe(false);
  });
});

describe('renamesItem', () => {
  it.each([
    ['Milk', false],
    ['milk', false],
    ['Milk 2', true],
  ])('stored "Milk" against "%s" renames: %s', (name, renamed) => {
    expect(renamesItem(state(), name)).toBe(renamed);
  });

  it.each([
    ['ice cream', false],
    ['Ice cream', true],
    ['Ice Cream', true],
    ['ice cream 2', true],
  ])(
    'stored legacy "ice cream" against typed "%s" renames: %s',
    (name, renamed) => {
      expect(renamesItem(state({ name: 'ice cream' }), name)).toBe(renamed);
    },
  );
});

describe('decideDelete', () => {
  it('treats an already deleted row as missing whatever the timestamp', () => {
    expect(decideDelete(state({ deletedAt: T }), T - 1)).toBe('missing');
    expect(decideDelete(state({ deletedAt: T }), T + 1)).toBe('missing');
  });

  it('reports a live row newer than the delete as stale', () => {
    expect(decideDelete(state(), T - 1)).toBe('stale');
  });

  it.each([T, T + 1])('deletes a live row at changedAt %i', (changedAt) => {
    expect(decideDelete(state(), changedAt)).toBe('delete');
  });
});

describe('isBatchEligible', () => {
  it('accepts a live row not newer than the batch, crossed off or not', () => {
    expect(isBatchEligible(state(), T)).toBe(true);
    expect(isBatchEligible(state({ crossedOffAt: 5 }), T + 1)).toBe(true);
  });

  it('rejects a live row newer than the batch', () => {
    expect(isBatchEligible(state(), T - 1)).toBe(false);
  });

  it('rejects a soft-deleted row', () => {
    expect(isBatchEligible(state({ deletedAt: T }), T + 1)).toBe(false);
  });
});

const current = {
  name: 'Milk',
  crossedOff: false,
  favorite: false,
  favoriteIntentAt: null,
};
const none = new Set<ItemField>();

describe('mergeChanges', () => {
  it('applies fields no newer change touched', () => {
    expect(
      mergeChanges(current, { name: 'Bread', crossedOff: true }, none),
    ).toEqual({ changed: ['name', 'crossedOff'], conflicts: [] });
  });

  it('applies a disjoint field while the other field changed since the base', () => {
    expect(
      mergeChanges(current, { crossedOff: true }, new Set<ItemField>(['name'])),
    ).toEqual({ changed: ['crossedOff'], conflicts: [] });
  });

  it.each<[ItemField, Record<string, unknown>, Record<string, unknown>]>([
    [
      'name',
      { name: 'Bread' },
      { field: 'name', attemptedValue: 'Bread', serverValue: 'Milk' },
    ],
    [
      'crossedOff',
      { crossedOff: true },
      { field: 'crossedOff', attemptedValue: true, serverValue: false },
    ],
  ])(
    'reports an overlapping %s as a conflict and does not apply it',
    (field, changes, conflict) => {
      expect(mergeChanges(current, changes, new Set([field]))).toEqual({
        changed: [],
        conflicts: [conflict],
      });
    },
  );

  it.each<[ItemField, Record<string, unknown>]>([
    ['name', { name: 'Milk' }],
    ['crossedOff', { crossedOff: false }],
  ])(
    'accepts an overlapping %s already at the attempted value without a conflict or a change',
    (field, changes) => {
      expect(mergeChanges(current, changes, new Set([field]))).toEqual({
        changed: [],
        conflicts: [],
      });
    },
  );

  it('reports the title-cased attempted value of a lower-case rename that overlaps a newer change', () => {
    expect(
      mergeChanges(current, { name: 'bread' }, new Set<ItemField>(['name']))
        .conflicts,
    ).toEqual([
      { field: 'name', attemptedValue: 'Bread', serverValue: 'Milk' },
    ]);
  });

  it('still conflicts a differing case-only rename that overlaps a newer change', () => {
    expect(
      mergeChanges(current, { name: 'MILK' }, new Set<ItemField>(['name']))
        .conflicts,
    ).toEqual([{ field: 'name', attemptedValue: 'MILK', serverValue: 'Milk' }]);
  });

  it('splits one patch into an applied field and a conflict', () => {
    expect(
      mergeChanges(
        current,
        { name: 'Bread', crossedOff: true },
        new Set<ItemField>(['name']),
      ),
    ).toEqual({
      changed: ['crossedOff'],
      conflicts: [
        { field: 'name', attemptedValue: 'Bread', serverValue: 'Milk' },
      ],
    });
  });

  it('treats a field already at its target value as a no-op', () => {
    expect(
      mergeChanges(current, { name: 'Milk', crossedOff: false }, none),
    ).toEqual({ changed: [], conflicts: [] });
  });

  it('treats a case-only rename as a change', () => {
    expect(mergeChanges(current, { name: 'MILK' }, none).changed).toEqual([
      'name',
    ]);
  });
});

describe('canonicalChanges', () => {
  it('orders fields so equal patches serialize equally', () => {
    expect(canonicalChanges({ crossedOff: true, name: 'a' })).toBe(
      canonicalChanges({ name: 'a', crossedOff: true }),
    );
    expect(canonicalChanges({ name: 'a', crossedOff: true })).toBe(
      '{"name":"A","crossedOff":true}',
    );
  });

  it('omits absent fields and distinguishes false from absent', () => {
    expect(canonicalChanges({ crossedOff: false })).toBe(
      '{"crossedOff":false}',
    );
    expect(canonicalChanges({ name: 'a' })).toBe('{"name":"A"}');
  });
});

describe('changedFields', () => {
  it.each([
    ['nothing', { name: 'Milk', crossedOff: false, favorite: false }, []],
    ['name', { name: 'Bread', crossedOff: false, favorite: false }, ['name']],
    [
      'crossedOff',
      { name: 'Milk', crossedOff: true, favorite: false },
      ['crossedOff'],
    ],
    [
      'favorite',
      { name: 'Milk', crossedOff: false, favorite: true },
      ['favorite'],
    ],
    [
      'all three, in field order',
      { name: 'Bread', crossedOff: true, favorite: true },
      ['name', 'crossedOff', 'favorite'],
    ],
  ])('reports %s', (_label, target, expected) => {
    expect(
      changedFields(
        { name: 'Milk', crossedOffAt: null, favorite: false },
        target,
      ),
    ).toEqual(expected);
  });

  it('reports a favourite turned off', () => {
    expect(
      changedFields(
        { name: 'Milk', crossedOffAt: null, favorite: true },
        current,
      ),
    ).toEqual(['favorite']);
  });

  it('compares crossedOff by whether a cross-off time is stored', () => {
    expect(
      changedFields(
        { name: 'Milk', crossedOffAt: 5, favorite: false },
        current,
      ),
    ).toEqual(['crossedOff']);
  });
});

describe('favoriteRegister', () => {
  it('reports a live row as stored', () => {
    expect(
      favoriteRegister({
        favorite: true,
        favoriteIntentAt: 7,
        deletedAt: null,
      }),
    ).toEqual({ favorite: true, favoriteIntentAt: 7 });
  });

  it('reports a tombstone as not favourite with no ordering history', () => {
    expect(
      favoriteRegister({ favorite: true, favoriteIntentAt: 7, deletedAt: 9 }),
    ).toEqual({ favorite: false, favoriteIntentAt: null });
  });
});

describe('resolveFavorite', () => {
  const reg = (favorite: boolean, favoriteIntentAt: number | null) => ({
    favorite,
    favoriteIntentAt,
  });

  it('applies a favourite on an item with no ordering history, at any time', () => {
    expect(resolveFavorite(reg(false, null), { value: true, at: 0 })).toEqual({
      outcome: 'apply',
      recordAt: 0,
    });
  });

  it('applies a newer unfavourite over a favourite and a newer favourite over an unfavourite', () => {
    expect(resolveFavorite(reg(true, 100), { value: false, at: 101 })).toEqual({
      outcome: 'apply',
      recordAt: 101,
    });
    expect(resolveFavorite(reg(false, 100), { value: true, at: 101 })).toEqual({
      outcome: 'apply',
      recordAt: 101,
    });
  });

  it('loses to an older-than-registered intent that differs from the value', () => {
    expect(resolveFavorite(reg(false, 100), { value: true, at: 99 })).toEqual({
      outcome: 'lost',
    });
    expect(resolveFavorite(reg(true, 100), { value: false, at: 99 })).toEqual({
      outcome: 'lost',
    });
  });

  it('lets an unfavourite win an exact tie against a favourite', () => {
    expect(resolveFavorite(reg(true, 100), { value: false, at: 100 })).toEqual({
      outcome: 'apply',
      recordAt: 100,
    });
  });

  it('lets a favourite lose an exact tie against the registered unfavourite', () => {
    expect(resolveFavorite(reg(false, 100), { value: true, at: 100 })).toEqual({
      outcome: 'lost',
    });
  });

  it('is a no-op that never advances the register for a repeated favourite, even a newer one', () => {
    expect(resolveFavorite(reg(true, 100), { value: true, at: 500 })).toEqual({
      outcome: 'noop',
    });
    expect(resolveFavorite(reg(true, 100), { value: true, at: 1 })).toEqual({
      outcome: 'noop',
    });
  });

  it('records an explicit no-op unfavourite that is newer than the register or the first one', () => {
    expect(resolveFavorite(reg(false, 100), { value: false, at: 101 })).toEqual(
      { outcome: 'noop', recordAt: 101 },
    );
    expect(resolveFavorite(reg(false, null), { value: false, at: 5 })).toEqual({
      outcome: 'noop',
      recordAt: 5,
    });
  });

  it('records nothing for an explicit no-op unfavourite that is older than or equal to the register', () => {
    expect(resolveFavorite(reg(false, 100), { value: false, at: 100 })).toEqual(
      { outcome: 'noop' },
    );
    expect(resolveFavorite(reg(false, 100), { value: false, at: 99 })).toEqual({
      outcome: 'noop',
    });
  });

  it.each([100, 101])(
    'ends not favourite for a favourite@100 and an unfavourite@%i in both arrival orders',
    (unfavAt) => {
      // Favourite first: it applies, then the unfavourite wins (a tie or a later time).
      const first = resolveFavorite(reg(false, null), { value: true, at: 100 });
      expect(first).toEqual({ outcome: 'apply', recordAt: 100 });
      expect(
        resolveFavorite(reg(true, 100), { value: false, at: unfavAt }),
      ).toEqual({ outcome: 'apply', recordAt: unfavAt });

      // Unfavourite first: it is only recorded, then the favourite loses.
      const recorded = resolveFavorite(reg(false, null), {
        value: false,
        at: unfavAt,
      });
      expect(recorded).toEqual({ outcome: 'noop', recordAt: unfavAt });
      expect(
        resolveFavorite(reg(false, unfavAt), { value: true, at: 100 }),
      ).toEqual({ outcome: 'lost' });
    },
  );
  it('keeps equal-valued intents at that value whatever the arrival order', () => {
    const first = resolveFavorite(reg(false, null), { value: true, at: 200 });
    expect(first.outcome).toBe('apply');
    expect(resolveFavorite(reg(true, 200), { value: true, at: 100 })).toEqual({
      outcome: 'noop',
    });
    expect(resolveFavorite(reg(true, 100), { value: true, at: 200 })).toEqual({
      outcome: 'noop',
    });
  });
});

describe('mergeChanges favorite', () => {
  const T0 = 1_000;
  const fav = (favorite: boolean, favoriteIntentAt: number | null) => ({
    ...current,
    favorite,
    favoriteIntentAt,
  });

  it('applies a favourite no newer change touched and stores its action time', () => {
    expect(
      mergeChanges(fav(false, null), { favorite: true }, none, T0),
    ).toEqual({ changed: ['favorite'], conflicts: [], favoriteIntentAt: T0 });
  });

  it('applies an unfavourite on a favourite item', () => {
    expect(
      mergeChanges(fav(true, T0), { favorite: false }, none, T0 + 1),
    ).toEqual({
      changed: ['favorite'],
      conflicts: [],
      favoriteIntentAt: T0 + 1,
    });
  });

  it('merges favorite with name and crossedOff as fields of their own', () => {
    expect(
      mergeChanges(
        fav(false, null),
        { name: 'Bread', crossedOff: true, favorite: true },
        none,
        T0,
      ).changed,
    ).toEqual(['name', 'crossedOff', 'favorite']);
  });

  it('applies a favourite while name and crossedOff changed since the base', () => {
    expect(
      mergeChanges(
        fav(false, null),
        { favorite: true },
        new Set<ItemField>(['name', 'crossedOff']),
        T0,
      ),
    ).toEqual({ changed: ['favorite'], conflicts: [], favoriteIntentAt: T0 });
  });

  it('applies a rename while favorite changed since the base', () => {
    expect(
      mergeChanges(
        fav(true, T0),
        { name: 'Bread' },
        new Set<ItemField>(['favorite']),
      ),
    ).toEqual({ changed: ['name'], conflicts: [] });
  });

  it('accepts a stale request whose favorite equals the server value without a conflict or a change', () => {
    expect(
      mergeChanges(
        fav(true, T0),
        { favorite: true },
        new Set<ItemField>(['favorite']),
        T0 + 5,
      ),
    ).toEqual({ changed: [], conflicts: [] });
  });

  it('applies a later differing favorite even though the field changed since the base, without a conflict', () => {
    expect(
      mergeChanges(
        fav(true, T0),
        { favorite: false },
        new Set<ItemField>(['favorite']),
        T0 + 5,
      ),
    ).toEqual({
      changed: ['favorite'],
      conflicts: [],
      favoriteIntentAt: T0 + 5,
    });
  });

  it.each<[string, ReturnType<typeof fav>, boolean, number]>([
    ['a newer registered unfavourite', fav(false, T0), true, T0 - 1],
    ['an exact tie with a registered unfavourite', fav(false, T0), true, T0],
    ['a newer registered favourite', fav(true, T0), false, T0 - 1],
  ])(
    'acknowledges a favourite superseded by %s without a conflict, a change or a register update',
    (_label, state, value, at) => {
      for (const intervening of [none, new Set<ItemField>(['favorite'])]) {
        expect(
          mergeChanges(state, { favorite: value }, intervening, at),
        ).toEqual({ changed: [], conflicts: [] });
      }
    },
  );

  it('still applies the other fields when the favourite is superseded', () => {
    expect(
      mergeChanges(
        fav(false, T0),
        { name: 'Bread', favorite: true },
        none,
        T0 - 1,
      ),
    ).toEqual({ changed: ['name'], conflicts: [] });
  });

  describe('two intents from the same base in either arrival order', () => {
    type Intent = { value: boolean; at: number };
    type Register = { favorite: boolean; favoriteIntentAt: number | null };

    // The second arrival always overlaps the first, as both come from one base revision.
    function settle(first: Intent, second: Intent) {
      let state: Register = { favorite: false, favoriteIntentAt: null };
      const conflicts: unknown[] = [];
      [first, second].forEach((intent, index) => {
        const decision = mergeChanges(
          { ...current, ...state },
          { favorite: intent.value },
          index === 0 ? none : new Set<ItemField>(['favorite']),
          intent.at,
        );
        conflicts.push(...decision.conflicts);
        state = {
          favorite: decision.changed.includes('favorite')
            ? intent.value
            : state.favorite,
          favoriteIntentAt: decision.favoriteIntentAt ?? state.favoriteIntentAt,
        };
      });
      return { favorite: state.favorite, conflicts };
    }

    it.each<[string, boolean, number, boolean, number, boolean]>([
      [
        'a newer favourite beats an older unfavourite',
        false,
        T0,
        true,
        T0 + 1,
        true,
      ],
      [
        'a newer unfavourite beats an older favourite',
        true,
        T0,
        false,
        T0 + 1,
        false,
      ],
      ['an unfavourite wins an exact tie', true, T0, false, T0, false],
      ['equal favourites stay favourite', true, T0, true, T0 + 1, true],
      [
        'equal unfavourites stay not favourite',
        false,
        T0,
        false,
        T0 + 1,
        false,
      ],
    ])('%s', (_label, valueA, atA, valueB, atB, expected) => {
      const a = { value: valueA, at: atA };
      const b = { value: valueB, at: atB };

      for (const [first, second] of [
        [a, b],
        [b, a],
      ]) {
        expect(settle(first!, second!)).toEqual({
          favorite: expected,
          conflicts: [],
        });
      }
    });
  });

  it('records, without a change, an explicit no-op unfavourite newer than the register', () => {
    expect(
      mergeChanges(fav(false, null), { favorite: false }, none, T0),
    ).toEqual({ changed: [], conflicts: [], favoriteIntentAt: T0 });
  });

  it('records an explicit no-op unfavourite also when stale against a newer change', () => {
    expect(
      mergeChanges(
        fav(false, T0),
        { favorite: false },
        new Set<ItemField>(['favorite']),
        T0 + 1,
      ),
    ).toEqual({ changed: [], conflicts: [], favoriteIntentAt: T0 + 1 });
  });

  it('adds no ordering metadata for a no-op favourite', () => {
    expect(
      mergeChanges(fav(true, T0), { favorite: true }, none, T0 + 9)
        .favoriteIntentAt,
    ).toBeUndefined();
  });

  it('does not touch favourite state when the patch omits favorite', () => {
    expect(mergeChanges(fav(true, T0), { name: 'Bread' }, none)).toEqual({
      changed: ['name'],
      conflicts: [],
    });
  });
});

describe('canonicalChanges favorite', () => {
  it('includes the favourite value and its action time as part of the patch', () => {
    expect(canonicalChanges({ favorite: true }, 5)).toBe(
      '{"favorite":true,"favoriteChangedAt":5}',
    );
    expect(canonicalChanges({ name: 'a', favorite: false }, 5)).toBe(
      '{"name":"A","favorite":false,"favoriteChangedAt":5}',
    );
  });

  it('tells equal values with different action times apart, and false from absent', () => {
    expect(canonicalChanges({ favorite: true }, 5)).not.toBe(
      canonicalChanges({ favorite: true }, 6),
    );
    expect(canonicalChanges({ favorite: false }, 5)).not.toBe(
      canonicalChanges({ name: 'a' }),
    );
  });

  it('keeps the existing serialization of a patch without favorite', () => {
    expect(canonicalChanges({ name: 'a', crossedOff: true })).toBe(
      '{"name":"A","crossedOff":true}',
    );
  });
});

describe('normalizeReceiptChanges', () => {
  it('title-cases the name of a receipt written before names were title-cased', () => {
    expect(
      normalizeReceiptChanges('{"name":"oat milk","crossedOff":true}'),
    ).toBe('{"name":"Oat Milk","crossedOff":true}');
  });

  it('leaves a receipt without a name unchanged', () => {
    expect(normalizeReceiptChanges('{"crossedOff":true}')).toBe(
      '{"crossedOff":true}',
    );
  });
});
