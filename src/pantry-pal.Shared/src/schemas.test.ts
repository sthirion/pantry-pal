import { describe, expect, it } from 'vitest';
import {
  changedAtSchema,
  deleteItemsBodySchema,
  isSafePushEndpoint,
  itemChangesSchema,
  itemMoveBodySchema,
  itemMutationBodySchema,
  itemTransferBodySchema,
  LIST_COLORS,
  listChangesSchema,
  listColorSchema,
  listMoveBodySchema,
  listMutationBodySchema,
  notificationSettingsQuerySchema,
  movedAtSchema,
  positionSchema,
  preserveSuggestionsBodySchema,
  putBarcodeBodySchema,
  putItemBodySchema,
  putListBodySchema,
  renameSuggestionBodySchema,
  removeSubscriptionBodySchema,
  saveSubscriptionBodySchema,
  sinceQuerySchema,
  updateNotificationSettingsBodySchema,
  uuidSchema,
} from './schemas.js';

const changedAt = '2026-11-09T18:00:00.000Z';
const uuid = '0192f0c3-7b1e-7000-8000-000000000001';
const uuids = (n: number) => Array.from({ length: n }, () => uuid);
const preserveId = (n: number) =>
  `0192f0c3-7b1e-7000-8000-${n.toString(16).padStart(12, '0')}`;

function failingPath(result: {
  success: boolean;
  error?: { issues: { path: PropertyKey[] }[] };
}): string[] {
  return (result.error?.issues ?? []).map((i) => i.path.join('.'));
}

describe('preserveSuggestionsBodySchema', () => {
  it('accepts one through 100 names and normalizes display whitespace', () => {
    const names = Array.from({ length: 100 }, (_, i) => ({
      id: preserveId(i),
      name: '  Whole   milk  ',
    }));
    expect(
      preserveSuggestionsBodySchema.parse({ names: names.slice(0, 1) }),
    ).toEqual({ names: [{ id: names[0]!.id, name: 'Whole milk' }] });
    expect(preserveSuggestionsBodySchema.safeParse({ names }).success).toBe(
      true,
    );
  });

  it('rejects empty and oversized batches', () => {
    expect(preserveSuggestionsBodySchema.safeParse({ names: [] }).success).toBe(
      false,
    );
    const names = Array.from({ length: 101 }, (_, i) => ({
      id: preserveId(i),
      name: 'Milk',
    }));
    expect(preserveSuggestionsBodySchema.safeParse({ names }).success).toBe(
      false,
    );
  });

  it('rejects invalid names, repeated ids and client-supplied scope', () => {
    const invalid = preserveSuggestionsBodySchema.safeParse({
      names: [{ id: uuid, name: ' ' }],
    });
    expect(failingPath(invalid)).toContain('names.0.name');
    const repeated = preserveSuggestionsBodySchema.safeParse({
      names: [
        { id: uuid, name: 'Milk' },
        { id: uuid.toUpperCase(), name: 'Eggs' },
      ],
    });
    expect(failingPath(repeated)).toContain('names.1.id');
    expect(
      preserveSuggestionsBodySchema.safeParse({
        householdId: 'other',
        names: [{ id: uuid, name: 'Milk' }],
      }).success,
    ).toBe(false);
    expect(
      preserveSuggestionsBodySchema.safeParse({
        names: [{ id: uuid, name: 'Milk', householdId: 'other' }],
      }).success,
    ).toBe(false);
  });
});

describe('putListBodySchema', () => {
  it('accepts 1 and 100 characters and outputs the displayName form', () => {
    expect(
      putListBodySchema.parse({ name: ' Rural   King ', changedAt }).name,
    ).toBe('Rural King');
    expect(putListBodySchema.safeParse({ name: 'a', changedAt }).success).toBe(
      true,
    );
    expect(
      putListBodySchema.safeParse({ name: 'a'.repeat(100), changedAt }).success,
    ).toBe(true);
  });

  it.each(['', '   ', 'a'.repeat(101), undefined, 5])(
    'rejects name %j',
    (name) => {
      const result = putListBodySchema.safeParse({ name, changedAt });
      expect(result.success).toBe(false);
      expect(failingPath(result)).toEqual(['name']);
    },
  );

  it('reports the length message for a too-long name', () => {
    const result = putListBodySchema.safeParse({
      name: 'a'.repeat(101),
      changedAt,
    });
    expect(result.error?.issues[0]?.message).toBe(
      'Must be 1 to 100 characters.',
    );
  });

  it('strips unknown properties', () => {
    const parsed = putListBodySchema.parse({ name: 'x', changedAt, extra: 1 });
    expect(parsed).toEqual({ name: 'x', changedAt });
  });

  it('keeps favorite and color optional and omitted means unchanged', () => {
    const parsed = putListBodySchema.parse({ name: 'x', changedAt });
    expect(parsed).not.toHaveProperty('favorite');
    expect(parsed).not.toHaveProperty('color');
  });

  it('accepts a boolean favorite and a palette or null color', () => {
    expect(
      putListBodySchema.parse({
        name: 'x',
        changedAt,
        favorite: false,
        color: null,
      }),
    ).toEqual({ name: 'x', changedAt, favorite: false, color: null });
    expect(
      putListBodySchema.parse({ name: 'x', changedAt, color: 'purple' }).color,
    ).toBe('purple');
  });

  it.each(['pink', 'Red', '', 5, true])(
    'rejects color %j at color',
    (color) => {
      const result = putListBodySchema.safeParse({
        name: 'x',
        changedAt,
        color,
      });
      expect(failingPath(result)).toEqual(['color']);
    },
  );

  it.each(['true', 1, null])('rejects favorite %j at favorite', (favorite) => {
    const result = putListBodySchema.safeParse({
      name: 'x',
      changedAt,
      favorite,
    });
    expect(failingPath(result)).toEqual(['favorite']);
  });
});

describe('listColorSchema', () => {
  it('has the fixed six-key palette in order', () => {
    expect(LIST_COLORS).toEqual([
      'red',
      'orange',
      'green',
      'teal',
      'blue',
      'purple',
    ]);
  });

  it.each(LIST_COLORS)('accepts the palette key %s', (color) => {
    expect(listColorSchema.parse(color)).toBe(color);
  });

  it.each(['RED', 'Red', 'pink', '', ' red', null, undefined, 1])(
    'rejects %j with the palette message',
    (value) => {
      const result = listColorSchema.safeParse(value);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(
        'Must be a lower-case palette colour key.',
      );
    },
  );
});

describe('listChangesSchema', () => {
  it('accepts each single field and all three together', () => {
    expect(listChangesSchema.parse({ name: 'Costco' })).toEqual({
      name: 'Costco',
    });
    expect(listChangesSchema.parse({ favorite: true })).toEqual({
      favorite: true,
    });
    expect(listChangesSchema.parse({ color: 'teal' })).toEqual({
      color: 'teal',
    });
    expect(
      listChangesSchema.parse({ name: 'A', favorite: false, color: 'red' }),
    ).toEqual({ name: 'A', favorite: false, color: 'red' });
  });

  it('accepts a null color as an explicit clear', () => {
    expect(listChangesSchema.parse({ color: null })).toEqual({ color: null });
  });

  it('outputs the displayName form of the name and measures after normalization', () => {
    expect(listChangesSchema.parse({ name: ' Rural   King ' }).name).toBe(
      'Rural King',
    );
    expect(listChangesSchema.safeParse({ name: 'a'.repeat(100) }).success).toBe(
      true,
    );
    expect(
      listChangesSchema.safeParse({ name: `${'a'.repeat(99)}   b` }).success,
    ).toBe(false);
  });

  it.each(['', '   ', 'a'.repeat(101), 5, null])('rejects name %j', (name) => {
    expect(failingPath(listChangesSchema.safeParse({ name }))).toEqual([
      'name',
    ]);
  });

  it('reports the length message for a too-long name', () => {
    const result = listChangesSchema.safeParse({ name: 'a'.repeat(101) });
    expect(result.error?.issues[0]?.message).toBe(
      'Must be 1 to 100 characters.',
    );
  });

  it.each(['true', 1, 0, null])('rejects favorite %j', (favorite) => {
    expect(failingPath(listChangesSchema.safeParse({ favorite }))).toEqual([
      'favorite',
    ]);
  });

  it.each(['pink', 'RED', 5, true, ''])('rejects color %j', (color) => {
    expect(failingPath(listChangesSchema.safeParse({ color }))).toEqual([
      'color',
    ]);
  });

  it('rejects an empty patch', () => {
    const result = listChangesSchema.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      'Must change at least one field.',
    );
  });

  it.each([
    ['version', 5],
    ['listRevision', 2],
    ['deletedAt', null],
    ['updatedAt', 'x'],
    ['householdId', 'h'],
    ['id', 'x'],
  ])('rejects the unsupported field %s', (field, value) => {
    const result = listChangesSchema.safeParse({
      favorite: true,
      [field]: value,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  it('rejects a patch of only unsupported fields', () => {
    expect(listChangesSchema.safeParse({ version: 5 }).success).toBe(false);
  });
});

describe('listMutationBodySchema', () => {
  const valid = {
    mutationId: uuid,
    baseListRevision: 3,
    changes: { favorite: true },
  };

  it('accepts a complete mutation and keeps only the patch fields', () => {
    expect(listMutationBodySchema.parse(valid)).toEqual(valid);
  });

  it('normalizes the patch name and keeps an explicit null color', () => {
    const parsed = listMutationBodySchema.parse({
      ...valid,
      changes: { name: ' Rural   King ', color: null },
    });
    expect(parsed.changes).toEqual({ name: 'Rural King', color: null });
  });

  it.each([
    ['missing', undefined],
    ['not a UUID', 'abc'],
    ['empty', ''],
    ['a number', 7],
  ])('rejects a mutationId that is %s', (_label, mutationId) => {
    const result = listMutationBodySchema.safeParse({ ...valid, mutationId });
    expect(failingPath(result)).toEqual(['mutationId']);
  });

  it.each([1, 2, Number.MAX_SAFE_INTEGER])(
    'accepts baseListRevision %i',
    (baseListRevision) => {
      expect(
        listMutationBodySchema.safeParse({ ...valid, baseListRevision })
          .success,
      ).toBe(true);
    },
  );

  it.each([
    ['zero', 0],
    ['negative', -1],
    ['fractional', 1.5],
    ['beyond the safe range', Number.MAX_SAFE_INTEGER + 1],
    ['a numeric string', '5'],
    ['null', null],
    ['missing', undefined],
  ])('rejects a baseListRevision that is %s', (_label, baseListRevision) => {
    const result = listMutationBodySchema.safeParse({
      ...valid,
      baseListRevision,
    });
    expect(failingPath(result)).toEqual(['baseListRevision']);
  });

  it('rejects a missing changes object', () => {
    const result = listMutationBodySchema.safeParse({
      mutationId: uuid,
      baseListRevision: 1,
    });
    expect(failingPath(result)).toEqual(['changes']);
  });

  it('rejects an empty patch and an unsupported patch field at the changes path', () => {
    expect(
      failingPath(listMutationBodySchema.safeParse({ ...valid, changes: {} })),
    ).toEqual(['changes']);
    expect(
      failingPath(
        listMutationBodySchema.safeParse({
          ...valid,
          changes: { favorite: true, version: 9 },
        }),
      ),
    ).toEqual(['changes']);
  });

  it('reports an invalid color at changes.color', () => {
    const result = listMutationBodySchema.safeParse({
      ...valid,
      changes: { color: 'pink' },
    });
    expect(failingPath(result)).toEqual(['changes.color']);
  });

  it('rejects an unknown top-level property', () => {
    const result = listMutationBodySchema.safeParse({
      ...valid,
      householdId: 'other',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  it.each([null, 'body', 5, []])('rejects a body of %j', (body) => {
    expect(listMutationBodySchema.safeParse(body).success).toBe(false);
  });
});

describe('putItemBodySchema', () => {
  it('accepts 1 and 200 characters and both booleans', () => {
    expect(
      putItemBodySchema.safeParse({ name: 'a', crossedOff: true, changedAt })
        .success,
    ).toBe(true);
    expect(
      putItemBodySchema.safeParse({
        name: 'a'.repeat(200),
        crossedOff: false,
        changedAt,
      }).success,
    ).toBe(true);
  });

  it.each(['', '   ', 'a'.repeat(201)])('rejects name %j', (name) => {
    const result = putItemBodySchema.safeParse({
      name,
      crossedOff: true,
      changedAt,
    });
    expect(failingPath(result)).toEqual(['name']);
  });

  it.each([undefined, 'true', 1, null])(
    'rejects crossedOff %j',
    (crossedOff) => {
      const result = putItemBodySchema.safeParse({
        name: 'a',
        crossedOff,
        changedAt,
      });
      expect(failingPath(result)).toEqual(['crossedOff']);
    },
  );
});

describe('item name title case', () => {
  it('keeps the legacy put name as typed so the service can decide a rename', () => {
    expect(
      putItemBodySchema.parse({
        name: ' whole  milk ',
        crossedOff: false,
        changedAt,
      }).name,
    ).toBe('whole milk');
  });

  it('title-cases the rename suggestion name', () => {
    expect(renameSuggestionBodySchema.parse({ name: 'bbq sauce' }).name).toBe(
      'Bbq Sauce',
    );
  });

  it('title-cases the barcode pairing name', () => {
    expect(putBarcodeBodySchema.parse({ name: 'semi-skimmed' }).name).toBe(
      'Semi-skimmed',
    );
  });

  it('keeps the length error for an empty rename name', () => {
    const result = renameSuggestionBodySchema.safeParse({ name: '   ' });
    expect(result.error?.issues[0]?.message).toBe(
      'Must be 1 to 200 characters.',
    );
  });

  it('does not title-case preserved names', () => {
    const parsed = preserveSuggestionsBodySchema.parse({
      names: [{ id: preserveId(1), name: 'whole milk' }],
    });
    expect(parsed.names[0]?.name).toBe('whole milk');
  });
});

describe('putItemBodySchema favorite', () => {
  const base = { name: 'a', crossedOff: false, changedAt };

  it.each([true, false])('accepts the explicit boolean %s', (favorite) => {
    expect(putItemBodySchema.parse({ ...base, favorite }).favorite).toBe(
      favorite,
    );
  });

  it('keeps an omitted favorite omitted, so omission is never an unfavourite', () => {
    const parsed = putItemBodySchema.parse(base);
    expect(parsed.favorite).toBeUndefined();
    expect('favorite' in parsed).toBe(false);
  });

  it.each([['true'], ['false'], [1], [0], [null], [{}], [[]]])(
    'rejects the non-boolean favorite %j',
    (favorite) => {
      const result = putItemBodySchema.safeParse({ ...base, favorite });
      expect(failingPath(result)).toEqual(['favorite']);
    },
  );
});

describe('itemChangesSchema', () => {
  it('accepts a name-only, a crossedOff-only and a two-field patch', () => {
    expect(itemChangesSchema.parse({ name: 'Milk' })).toEqual({ name: 'Milk' });
    expect(itemChangesSchema.parse({ crossedOff: false })).toEqual({
      crossedOff: false,
    });
    expect(itemChangesSchema.parse({ name: 'Milk', crossedOff: true })).toEqual(
      { name: 'Milk', crossedOff: true },
    );
  });

  it('outputs the displayName form of the name without title-casing it', () => {
    expect(itemChangesSchema.parse({ name: ' whole   milk ' }).name).toBe(
      'whole milk',
    );
  });

  it('accepts a name of 1 and 200 characters', () => {
    expect(itemChangesSchema.safeParse({ name: 'a' }).success).toBe(true);
    expect(itemChangesSchema.safeParse({ name: 'a'.repeat(200) }).success).toBe(
      true,
    );
  });

  it.each(['', '   ', 'a'.repeat(201)])('rejects name %j', (name) => {
    const result = itemChangesSchema.safeParse({ name });
    expect(failingPath(result)).toEqual(['name']);
  });

  it('reports the length message for a too-long name', () => {
    const result = itemChangesSchema.safeParse({ name: 'a'.repeat(201) });
    expect(result.error?.issues[0]?.message).toBe(
      'Must be 1 to 200 characters.',
    );
  });

  it.each(['true', 1, 0, null])('rejects crossedOff %j', (crossedOff) => {
    const result = itemChangesSchema.safeParse({ crossedOff });
    expect(failingPath(result)).toEqual(['crossedOff']);
  });

  it('rejects a name that is not a string', () => {
    const result = itemChangesSchema.safeParse({ name: 5 });
    expect(failingPath(result)).toEqual(['name']);
  });

  it('rejects a null name', () => {
    const result = itemChangesSchema.safeParse({ name: null });
    expect(failingPath(result)).toEqual(['name']);
  });

  it('measures the name length after normalization', () => {
    const padded = `  ${'a'.repeat(200)}  `;
    const spaced = `${'a'.repeat(100)}     ${'a'.repeat(100)}`;

    expect(itemChangesSchema.parse({ name: padded }).name).toBe(
      'a'.repeat(200),
    );
    expect(itemChangesSchema.safeParse({ name: spaced }).success).toBe(false);
  });

  it.each([true, false])('accepts a favorite-only patch of %s', (favorite) => {
    expect(itemChangesSchema.parse({ favorite })).toEqual({ favorite });
  });

  it('accepts favorite together with name and crossedOff', () => {
    expect(
      itemChangesSchema.parse({
        name: 'Milk',
        crossedOff: true,
        favorite: true,
      }),
    ).toEqual({ name: 'Milk', crossedOff: true, favorite: true });
  });

  it.each([['true'], ['false'], [1], [0], [null], [{}], [[]]])(
    'rejects the non-boolean favorite %j',
    (favorite) => {
      const result = itemChangesSchema.safeParse({ favorite });
      expect(failingPath(result)).toEqual(['favorite']);
    },
  );

  it('rejects an empty patch', () => {
    const result = itemChangesSchema.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      'Must change at least one field.',
    );
  });

  it.each([
    ['version', 5],
    ['itemRevision', 2],
    ['deletedAt', null],
    ['listId', 'x'],
    ['id', 'x'],
  ])('rejects the unsupported field %s', (field, value) => {
    const result = itemChangesSchema.safeParse({
      crossedOff: true,
      [field]: value,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  it('rejects a patch of only unsupported fields', () => {
    expect(itemChangesSchema.safeParse({ version: 5 }).success).toBe(false);
  });
});

describe('itemMutationBodySchema', () => {
  const valid = {
    mutationId: uuid,
    baseItemRevision: 14,
    changes: { crossedOff: true },
  };

  it('accepts a complete mutation and keeps only the patch fields', () => {
    expect(itemMutationBodySchema.parse(valid)).toEqual(valid);
  });

  it('normalizes the patch name', () => {
    const parsed = itemMutationBodySchema.parse({
      ...valid,
      changes: { name: ' Granny   Smith ' },
    });
    expect(parsed.changes).toEqual({ name: 'Granny Smith' });
  });

  it.each([
    ['missing', undefined],
    ['not a UUID', 'abc'],
    ['empty', ''],
    ['a number', 7],
  ])('rejects a mutationId that is %s', (_label, mutationId) => {
    const result = itemMutationBodySchema.safeParse({ ...valid, mutationId });
    expect(failingPath(result)).toEqual(['mutationId']);
  });

  it.each([1, 2, Number.MAX_SAFE_INTEGER])(
    'accepts baseItemRevision %i',
    (baseItemRevision) => {
      expect(
        itemMutationBodySchema.safeParse({ ...valid, baseItemRevision })
          .success,
      ).toBe(true);
    },
  );

  it.each([
    ['zero', 0],
    ['negative', -1],
    ['fractional', 1.5],
    ['beyond the safe range', Number.MAX_SAFE_INTEGER + 1],
    ['infinite', Infinity],
    ['a numeric string', '5'],
    ['null', null],
    ['missing', undefined],
  ])('rejects a baseItemRevision that is %s', (_label, baseItemRevision) => {
    const result = itemMutationBodySchema.safeParse({
      ...valid,
      baseItemRevision,
    });
    expect(failingPath(result)).toEqual(['baseItemRevision']);
  });

  it('rejects a missing changes object', () => {
    const result = itemMutationBodySchema.safeParse({
      mutationId: uuid,
      baseItemRevision: 1,
    });
    expect(failingPath(result)).toEqual(['changes']);
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'crossedOff'],
  ])('rejects changes that is %s', (_label, changes) => {
    const result = itemMutationBodySchema.safeParse({ ...valid, changes });
    expect(failingPath(result)).toEqual(['changes']);
  });

  it.each([null, 'body', 5, []])('rejects a body of %j', (body) => {
    expect(itemMutationBodySchema.safeParse(body).success).toBe(false);
  });

  it('rejects an empty patch at the changes path', () => {
    const result = itemMutationBodySchema.safeParse({ ...valid, changes: {} });
    expect(failingPath(result)).toEqual(['changes']);
  });

  it('rejects an unsupported patch field at the changes path', () => {
    const result = itemMutationBodySchema.safeParse({
      ...valid,
      changes: { crossedOff: true, version: 9 },
    });
    expect(failingPath(result)).toEqual(['changes']);
  });

  it('rejects an invalid crossedOff and name length inside the patch', () => {
    expect(
      failingPath(
        itemMutationBodySchema.safeParse({
          ...valid,
          changes: { crossedOff: 'yes' },
        }),
      ),
    ).toEqual(['changes.crossedOff']);
    expect(
      failingPath(
        itemMutationBodySchema.safeParse({
          ...valid,
          changes: { name: 'a'.repeat(201) },
        }),
      ),
    ).toEqual(['changes.name']);
  });

  it('rejects an unknown top-level property', () => {
    const result = itemMutationBodySchema.safeParse({
      ...valid,
      householdId: 'other',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  describe('favorite intent time', () => {
    const favorite = {
      ...valid,
      changes: { favorite: true },
      favoriteChangedAt: changedAt,
    };

    it.each([true, false])(
      'accepts favorite %s with its action time and keeps both',
      (value) => {
        expect(
          itemMutationBodySchema.parse({
            ...favorite,
            changes: { favorite: value },
          }),
        ).toEqual({ ...favorite, changes: { favorite: value } });
      },
    );

    it('accepts an offset action time', () => {
      expect(
        itemMutationBodySchema.safeParse({
          ...favorite,
          favoriteChangedAt: '2026-11-09T18:00:00+02:00',
        }).success,
      ).toBe(true);
    });

    it('requires the action time when favorite changes', () => {
      const result = itemMutationBodySchema.safeParse({
        ...valid,
        changes: { favorite: true },
      });
      expect(failingPath(result)).toEqual(['favoriteChangedAt']);
      expect(result.error?.issues[0]?.message).toBe(
        'Required when changing favorite.',
      );
    });

    it('requires the action time even when favorite is false (no implicit intent)', () => {
      const result = itemMutationBodySchema.safeParse({
        ...valid,
        changes: { favorite: false },
      });
      expect(failingPath(result)).toEqual(['favoriteChangedAt']);
    });

    it('rejects an action time without a favorite change', () => {
      const result = itemMutationBodySchema.safeParse({
        ...valid,
        favoriteChangedAt: changedAt,
      });
      expect(failingPath(result)).toEqual(['favoriteChangedAt']);
      expect(result.error?.issues[0]?.message).toBe(
        'Only allowed when changing favorite.',
      );
    });

    it('accepts favorite with other fields and one action time', () => {
      expect(
        itemMutationBodySchema.safeParse({
          ...favorite,
          changes: { name: 'Milk', favorite: true },
        }).success,
      ).toBe(true);
    });

    it.each(['2026-11-09', 'yesterday', 1731175200000, null])(
      'rejects the action time %j',
      (favoriteChangedAt) => {
        const result = itemMutationBodySchema.safeParse({
          ...favorite,
          favoriteChangedAt,
        });
        expect(failingPath(result)).toEqual(['favoriteChangedAt']);
      },
    );

    it.each(['true', 1, null])(
      'rejects the non-boolean favorite %j in a mutation',
      (value) => {
        const result = itemMutationBodySchema.safeParse({
          ...favorite,
          changes: { favorite: value },
        });
        expect(failingPath(result)).toEqual(['changes.favorite']);
      },
    );
  });
});

describe('deleteItemsBodySchema', () => {
  it('accepts 1 and 500 UUIDs', () => {
    expect(
      deleteItemsBodySchema.safeParse({ itemIds: uuids(1), changedAt }).success,
    ).toBe(true);
    expect(
      deleteItemsBodySchema.safeParse({ itemIds: uuids(500), changedAt })
        .success,
    ).toBe(true);
  });

  it.each([[0], [501]])('rejects %i ids', (n) => {
    const result = deleteItemsBodySchema.safeParse({
      itemIds: uuids(n),
      changedAt,
    });
    expect(failingPath(result)).toEqual(['itemIds']);
  });

  it('names the index of a non-UUID entry', () => {
    const itemIds = uuids(4);
    itemIds[3] = 'nope';
    const result = deleteItemsBodySchema.safeParse({ itemIds, changedAt });
    expect(failingPath(result)).toEqual(['itemIds.3']);
  });
});

describe('changedAtSchema', () => {
  it.each(['2026-11-09T18:00:00.000Z', '2026-11-09T18:00:00+02:00'])(
    'accepts %s',
    (value) => {
      expect(changedAtSchema.safeParse(value).success).toBe(true);
    },
  );

  it.each(['2026-11-09', 'yesterday', 1731175200000, undefined])(
    'rejects %j',
    (value) => {
      expect(changedAtSchema.safeParse(value).success).toBe(false);
    },
  );

  it('reports the path when missing from a body', () => {
    const result = putListBodySchema.safeParse({ name: 'x' });
    expect(failingPath(result)).toEqual(['changedAt']);
  });
});

describe('movedAtSchema', () => {
  it.each([
    '2026-11-30T10:00:00Z',
    '2026-11-30T10:00:00.000Z',
    '2026-11-30T10:00:00.123456Z',
    '2026-02-28T23:59:59.999Z',
  ])('accepts the UTC instant %s', (value) => {
    expect(movedAtSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    '2026-11-30T10:00:00+00:00',
    '2026-11-30T10:00:00-00:00',
    '2026-11-30T10:00:00+01:00',
    '2026-11-30T10:00:00-05:30',
    '2026-11-30T10:00:00.000+00:00',
    '2026-11-30T10:00:00',
    '2026-11-30T10:00:00z',
    '2026-11-30T10:00Z',
    '2026-11-30',
    '2026-02-30T10:00:00Z',
    '2026-11-30T24:00:00Z',
    ' 2026-11-30T10:00:00Z',
    'yesterday',
    1796032800000,
    null,
    undefined,
  ])('rejects %j', (value) => {
    expect(movedAtSchema.safeParse(value).success).toBe(false);
  });

  it('stays stricter than changedAtSchema, which still accepts an offset', () => {
    const offset = '2026-11-30T10:00:00+02:00';
    expect(changedAtSchema.safeParse(offset).success).toBe(true);
    expect(movedAtSchema.safeParse(offset).success).toBe(false);
  });
});

describe('positionSchema', () => {
  it.each(['V', '1', 'a', '000001V', 'V'.repeat(128), 'A0z'])(
    'accepts %s',
    (value) => {
      expect(positionSchema.safeParse(value).success).toBe(true);
    },
  );

  it.each(['', '0', 'V0', 'a-b', 'a b', 'V'.repeat(129), 5, null])(
    'rejects %j',
    (value) => {
      expect(positionSchema.safeParse(value).success).toBe(false);
    },
  );

  it('reports the length message for a key over 128 characters', () => {
    const result = positionSchema.safeParse('V'.repeat(129));
    expect(result.error?.issues[0]?.message).toBe(
      'Must be at most 128 characters.',
    );
  });
});

describe('listMoveBodySchema', () => {
  const move = (o: Record<string, unknown> = {}) => ({
    moveRevision: uuid,
    baseListRevision: 1,
    position: 'V',
    movedAt: changedAt,
    ...o,
  });

  it('accepts a bare move and a move with independent name and colour changes', () => {
    expect(listMoveBodySchema.safeParse(move()).success).toBe(true);
    expect(
      listMoveBodySchema.parse(
        move({ changes: { name: '  Rural   King ', color: null } }),
      ).changes,
    ).toEqual({ name: 'Rural King', color: null });
  });

  it.each([
    ['an offset movedAt', { movedAt: '2026-11-09T18:00:00+00:00' }, 'movedAt'],
    ['a local movedAt', { movedAt: '2026-11-09T18:00:00' }, 'movedAt'],
    ['a missing movedAt', { movedAt: undefined }, 'movedAt'],
    ['a non-UUID moveRevision', { moveRevision: 'abc' }, 'moveRevision'],
    ['a zero base revision', { baseListRevision: 0 }, 'baseListRevision'],
    [
      'a fractional base revision',
      { baseListRevision: 1.5 },
      'baseListRevision',
    ],
    ['an empty position', { position: '' }, 'position'],
    ['a position ending in 0', { position: 'V0' }, 'position'],
    ['a missing position', { position: undefined }, 'position'],
  ])('rejects %s', (_label, override, path) => {
    const result = listMoveBodySchema.safeParse(move(override));
    expect(result.success).toBe(false);
    expect(failingPath(result)).toEqual([path]);
  });

  it.each([
    ['favorite', { favorite: true }],
    ['an unknown field', { other: 1 }],
  ])('rejects %s inside changes', (_label, changes) => {
    expect(listMoveBodySchema.safeParse(move({ changes })).success).toBe(false);
  });

  it('rejects an unknown top-level property', () => {
    expect(listMoveBodySchema.safeParse(move({ extra: 1 })).success).toBe(
      false,
    );
  });
});

describe('itemMoveBodySchema', () => {
  const move = (o: Record<string, unknown> = {}) => ({
    moveRevision: uuid,
    baseItemRevision: 1,
    position: 'V',
    movedAt: changedAt,
    ...o,
  });

  it('accepts a bare move and a move that renames the item', () => {
    expect(itemMoveBodySchema.safeParse(move()).success).toBe(true);
    expect(
      itemMoveBodySchema.parse(move({ changes: { name: ' Whole   milk ' } }))
        .changes,
    ).toEqual({ name: 'Whole milk' });
  });

  it('keeps the renamed item as typed, only cleaning whitespace', () => {
    expect(
      itemMoveBodySchema.parse(move({ changes: { name: 'oat   MILK' } }))
        .changes,
    ).toEqual({ name: 'oat MILK' });
  });

  it.each([
    ['an offset movedAt', { movedAt: '2026-11-09T18:00:00-04:00' }, 'movedAt'],
    ['a +00:00 movedAt', { movedAt: '2026-11-09T18:00:00+00:00' }, 'movedAt'],
    ['a missing movedAt', { movedAt: undefined }, 'movedAt'],
    ['a non-UUID moveRevision', { moveRevision: 'abc' }, 'moveRevision'],
    ['a zero base revision', { baseItemRevision: 0 }, 'baseItemRevision'],
    [
      'a position over 128 characters',
      { position: 'V'.repeat(129) },
      'position',
    ],
  ])('rejects %s', (_label, override, path) => {
    const result = itemMoveBodySchema.safeParse(move(override));
    expect(result.success).toBe(false);
    expect(failingPath(result)).toEqual([path]);
  });

  it.each([
    ['crossedOff', { crossedOff: true }],
    ['favorite', { favorite: true }],
  ])('rejects %s inside changes', (_label, changes) => {
    expect(itemMoveBodySchema.safeParse(move({ changes })).success).toBe(false);
  });

  it('rejects a name over 200 characters', () => {
    const result = itemMoveBodySchema.safeParse(
      move({ changes: { name: 'a'.repeat(201) } }),
    );
    expect(failingPath(result)).toEqual(['changes.name']);
  });
});

describe('itemTransferBodySchema', () => {
  const transfer = (o: Record<string, unknown> = {}) => ({
    transferId: uuid,
    action: 'copy',
    destinationListId: uuid,
    destinationItemId: uuid,
    sourceItemRevision: 3,
    destinationMatch: null,
    ...o,
  });

  it.each(['copy', 'move'])('accepts the %s action with no match', (action) => {
    expect(itemTransferBodySchema.parse(transfer({ action })).action).toBe(
      action,
    );
  });

  it('accepts a previewed match with its revision', () => {
    const destinationMatch = { itemId: uuid, itemRevision: 2 };

    expect(
      itemTransferBodySchema.parse(transfer({ destinationMatch }))
        .destinationMatch,
    ).toEqual(destinationMatch);
  });

  it.each([
    ['an unknown action', { action: 'swap' }, 'action'],
    ['a missing action', { action: undefined }, 'action'],
    ['a non-UUID transfer id', { transferId: 'abc' }, 'transferId'],
    [
      'a non-UUID destination list',
      { destinationListId: 'abc' },
      'destinationListId',
    ],
    [
      'a non-UUID destination item',
      { destinationItemId: 'abc' },
      'destinationItemId',
    ],
    ['a zero source revision', { sourceItemRevision: 0 }, 'sourceItemRevision'],
    [
      'a missing source revision',
      { sourceItemRevision: undefined },
      'sourceItemRevision',
    ],
    [
      'a missing destination match',
      { destinationMatch: undefined },
      'destinationMatch',
    ],
    [
      'a match without a revision',
      { destinationMatch: { itemId: uuid } },
      'destinationMatch.itemRevision',
    ],
    [
      'a match with a zero revision',
      { destinationMatch: { itemId: uuid, itemRevision: 0 } },
      'destinationMatch.itemRevision',
    ],
    [
      'a match with a non-UUID item',
      { destinationMatch: { itemId: 'abc', itemRevision: 1 } },
      'destinationMatch.itemId',
    ],
  ])('rejects %s', (_label, override, path) => {
    const result = itemTransferBodySchema.safeParse(transfer(override));

    expect(failingPath(result)).toEqual([path]);
  });

  it.each([
    ['top level', { householdId: 'other' }],
    [
      'the destination match',
      { destinationMatch: { itemId: uuid, itemRevision: 1, name: 'x' } },
    ],
  ])('rejects an unknown property on the %s', (_label, override) => {
    expect(itemTransferBodySchema.safeParse(transfer(override)).success).toBe(
      false,
    );
  });
});

describe('sinceQuerySchema', () => {
  it.each([
    ['0', 0],
    ['1532', 1532],
    [undefined, 0],
  ])('parses %j as %j', (input, expected) => {
    expect(sinceQuerySchema.parse(input)).toBe(expected);
  });

  it('accepts Number.MAX_SAFE_INTEGER', () => {
    expect(sinceQuerySchema.parse(String(Number.MAX_SAFE_INTEGER))).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it.each([
    String(Number.MAX_SAFE_INTEGER + 1),
    '9'.repeat(400),
    '-1',
    '1.5',
    'abc',
    '',
  ])('rejects %j', (input) => {
    expect(sinceQuerySchema.safeParse(input).success).toBe(false);
  });
});

describe('uuidSchema', () => {
  it('accepts a v7 and a v4 UUID', () => {
    expect(uuidSchema.safeParse(uuid).success).toBe(true);
    expect(
      uuidSchema.safeParse('3b241101-e2bb-4255-8caf-4136c566a962').success,
    ).toBe(true);
  });

  it.each(['abc', ''])('rejects %j', (value) => {
    expect(uuidSchema.safeParse(value).success).toBe(false);
  });
});

const PUSH_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123';
const subscriptionBody = (overrides: Record<string, unknown> = {}) => ({
  subscription: {
    endpoint: PUSH_ENDPOINT,
    keys: { p256dh: 'BNc_-p256dh', auth: 'auth_-secret' },
  },
  applicationServerKeyId: 'key-1',
  ...overrides,
});

describe('isSafePushEndpoint', () => {
  it.each([
    PUSH_ENDPOINT,
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QGx',
    'https://example.com.:443/path?x=1',
  ])('accepts %s', (endpoint) => {
    expect(isSafePushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    ['plain http', 'http://fcm.googleapis.com/send/a'],
    ['an IPv4 literal', 'https://127.0.0.1/send'],
    ['a numeric-form IPv4 literal', 'https://2130706433/send'],
    ['an IPv6 literal', 'https://[::1]/send'],
    ['a single-label host', 'https://intranet/send'],
    ['localhost', 'https://localhost/send'],
    ['a localhost subdomain', 'https://app.localhost/send'],
    ['an .internal host', 'https://metadata.internal/send'],
    ['a non-default port', 'https://fcm.googleapis.com:8443/send'],
    ['embedded credentials', 'https://user:pw@fcm.googleapis.com/send'],
    ['a fragment', 'https://fcm.googleapis.com/send#frag'],
    ['a non-URL string', 'not a url'],
    ['an empty string', ''],
  ])('rejects %s', (_label, endpoint) => {
    expect(isSafePushEndpoint(endpoint)).toBe(false);
  });
});

describe('saveSubscriptionBodySchema', () => {
  it('accepts a browser subscription with its key id', () => {
    expect(saveSubscriptionBodySchema.parse(subscriptionBody())).toEqual(
      subscriptionBody(),
    );
  });

  it.each([
    ['userId', { userId: 'u1' }],
    ['householdId', { householdId: 'h1' }],
    ['recipientId', { recipientId: 'u2' }],
  ])('rejects an unknown top-level field %s', (_field, extra) => {
    const result = saveSubscriptionBodySchema.safeParse(
      subscriptionBody(extra),
    );
    expect(failingPath(result)).toEqual(['']);
  });

  it('rejects an unknown field inside subscription and keys', () => {
    const body = subscriptionBody();
    const withExtraKey = {
      ...body,
      subscription: {
        ...body.subscription,
        expirationTime: null,
        keys: { ...body.subscription.keys, extra: 'x' },
      },
    };
    expect(
      failingPath(saveSubscriptionBodySchema.safeParse(withExtraKey)).sort(),
    ).toEqual(['subscription', 'subscription.keys']);
  });

  it('rejects an endpoint over 2,048 characters and accepts exactly 2,048', () => {
    const base = 'https://fcm.googleapis.com/';
    const at = (n: number) =>
      subscriptionBody({
        subscription: {
          endpoint: base + 'a'.repeat(n - base.length),
          keys: { p256dh: 'p', auth: 'a' },
        },
      });
    expect(saveSubscriptionBodySchema.safeParse(at(2048)).success).toBe(true);
    expect(failingPath(saveSubscriptionBodySchema.safeParse(at(2049)))).toEqual(
      ['subscription.endpoint'],
    );
  });

  it('rejects p256dh over 128 and auth over 64 characters', () => {
    const body = subscriptionBody({
      subscription: {
        endpoint: PUSH_ENDPOINT,
        keys: { p256dh: 'a'.repeat(129), auth: 'b'.repeat(65) },
      },
    });
    expect(failingPath(saveSubscriptionBodySchema.safeParse(body))).toEqual([
      'subscription.keys.p256dh',
      'subscription.keys.auth',
    ]);
  });

  it('accepts p256dh of 128 and auth of 64 characters', () => {
    const body = subscriptionBody({
      subscription: {
        endpoint: PUSH_ENDPOINT,
        keys: { p256dh: 'a'.repeat(128), auth: 'b'.repeat(64) },
      },
    });
    expect(saveSubscriptionBodySchema.safeParse(body).success).toBe(true);
  });

  it.each(['not base64url!', 'has space', 'pad=='])(
    'rejects a key that is not base64url: %j',
    (auth) => {
      const body = subscriptionBody({
        subscription: {
          endpoint: PUSH_ENDPOINT,
          keys: { p256dh: 'abc', auth },
        },
      });
      expect(failingPath(saveSubscriptionBodySchema.safeParse(body))).toEqual([
        'subscription.keys.auth',
      ]);
    },
  );

  it('rejects an unsafe endpoint and a missing key id', () => {
    const body = subscriptionBody({
      subscription: {
        endpoint: 'https://127.0.0.1/x',
        keys: { p256dh: 'abc', auth: 'abc' },
      },
      applicationServerKeyId: undefined,
    });
    expect(failingPath(saveSubscriptionBodySchema.safeParse(body))).toEqual([
      'subscription.endpoint',
      'applicationServerKeyId',
    ]);
  });
});

describe('removeSubscriptionBodySchema', () => {
  it('accepts only an endpoint', () => {
    expect(
      removeSubscriptionBodySchema.parse({ endpoint: PUSH_ENDPOINT }),
    ).toEqual({ endpoint: PUSH_ENDPOINT });
    expect(
      removeSubscriptionBodySchema.safeParse({
        endpoint: PUSH_ENDPOINT,
        userId: 'u1',
      }).success,
    ).toBe(false);
  });

  it('rejects a missing and an unsafe endpoint', () => {
    expect(removeSubscriptionBodySchema.safeParse({}).success).toBe(false);
    expect(
      removeSubscriptionBodySchema.safeParse({ endpoint: 'http://x.com/a' })
        .success,
    ).toBe(false);
  });
});

describe('updateNotificationSettingsBodySchema', () => {
  it('accepts a boolean enabled with an endpoint', () => {
    expect(
      updateNotificationSettingsBodySchema.parse({
        enabled: false,
        endpoint: PUSH_ENDPOINT,
      }),
    ).toEqual({ enabled: false, endpoint: PUSH_ENDPOINT });
  });

  it.each([
    ['"true"', 'true'],
    ['1', 1],
    ['null', null],
  ])('rejects enabled as %s', (_label, enabled) => {
    const result = updateNotificationSettingsBodySchema.safeParse({
      enabled,
      endpoint: PUSH_ENDPOINT,
    });
    expect(failingPath(result)).toEqual(['enabled']);
  });

  it('rejects unknown fields', () => {
    expect(
      updateNotificationSettingsBodySchema.safeParse({
        enabled: true,
        endpoint: PUSH_ENDPOINT,
        subscriptionId: 's1',
      }).success,
    ).toBe(false);
  });
});

describe('notificationSettingsQuerySchema', () => {
  it('accepts no endpoint and a safe endpoint', () => {
    expect(notificationSettingsQuerySchema.parse({})).toEqual({});
    expect(
      notificationSettingsQuerySchema.parse({ endpoint: PUSH_ENDPOINT }),
    ).toEqual({ endpoint: PUSH_ENDPOINT });
  });

  it('rejects an unsafe endpoint and unknown parameters', () => {
    expect(
      notificationSettingsQuerySchema.safeParse({ endpoint: 'http://a.b/c' })
        .success,
    ).toBe(false);
    expect(
      notificationSettingsQuerySchema.safeParse({ householdId: 'h1' }).success,
    ).toBe(false);
  });
});
