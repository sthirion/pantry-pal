import { describe, expect, it } from 'vitest';
import {
  compareNames,
  createLastUsedFormatter,
  deriveManageView,
  filterNames,
  mayBeCapped,
  prepareNames,
  searchKey,
} from './manageNames';
import type { ManageInputs } from './manageNames';

const entry = (
  name: string,
  useCount = 1,
  lastUsedAt = '2026-03-05T12:00:00Z',
) => ({
  name,
  useCount,
  lastUsedAt,
});

const namesOf = (rows: readonly { name: string }[]) => rows.map((r) => r.name);

describe('searchKey', () => {
  it('removes accents, ignores case and collapses spacing', () => {
    expect(searchKey('  Crème   BRÛLÉE ')).toBe('creme brulee');
  });

  it('treats composed and decomposed accents alike', () => {
    expect(searchKey('Cre\u0300me')).toBe(searchKey('Crème'));
  });
});

describe('prepareNames', () => {
  it('sorts by name ignoring case and accents', () => {
    const rows = prepareNames([
      entry('zucchini'),
      entry('banana'),
      entry('Éclair'),
      entry('apple'),
    ]);

    expect(namesOf(rows)).toEqual(['apple', 'banana', 'Éclair', 'zucchini']);
  });

  it('keeps names that differ only by accent as separate rows with distinct identities', () => {
    const rows = prepareNames([entry('Crème'), entry('Creme')]);

    expect(namesOf(rows)).toEqual(['Creme', 'Crème']);
    expect(new Set(rows.map((r) => r.identity)).size).toBe(2);
  });

  it('keeps the stored name, count and date unchanged', () => {
    const [row] = prepareNames([entry('Crème', 4, '2026-01-02T03:04:05Z')]);

    expect(row).toMatchObject({
      name: 'Crème',
      useCount: 4,
      lastUsedAt: '2026-01-02T03:04:05Z',
    });
  });
});

describe('compareNames', () => {
  it('orders a name before another that differs only by an accent or case', () => {
    expect(compareNames('creme', 'Crème')).toBeLessThan(0);
    expect(compareNames('Crème', 'creme')).toBeGreaterThan(0);
  });
});

describe('filterNames', () => {
  const rows = prepareNames([
    entry('Crème fraîche'),
    entry('Creme'),
    entry('Oat milk'),
    entry('Milk'),
  ]);

  it.each(['creme', 'CRÈME', 'crème', ' cr\u0300eme '])(
    'matches both accent variants for %j',
    (term) => {
      expect(namesOf(filterNames(rows, term))).toEqual([
        'Creme',
        'Crème fraîche',
      ]);
    },
  );

  it('matches a substring anywhere in the name', () => {
    expect(namesOf(filterNames(rows, 'at mi'))).toEqual(['Oat milk']);
  });

  it('matches accented names from an unaccented substring', () => {
    expect(namesOf(filterNames(rows, 'fraiche'))).toEqual(['Crème fraîche']);
  });

  it.each(['', '   '])('keeps every name for the blank term %j', (term) => {
    expect(filterNames(rows, term)).toHaveLength(4);
  });

  it('returns nothing when no name contains the term', () => {
    expect(filterNames(rows, 'zzz')).toEqual([]);
  });
});

describe('mayBeCapped', () => {
  it.each([
    [1999, false],
    [2000, true],
    [2001, true],
  ])('is %i cached names -> %s', (count, expected) => {
    expect(mayBeCapped(count)).toBe(expected);
  });
});

describe('createLastUsedFormatter', () => {
  const format = createLastUsedFormatter('en-US', 'UTC');

  it('formats the date without a time', () => {
    expect(format('2026-03-05T23:59:59.000Z')).toBe('Mar 5, 2026');
  });

  it('uses the given time zone', () => {
    expect(
      createLastUsedFormatter(
        'en-US',
        'Pacific/Auckland',
      )('2026-03-05T23:59:59.000Z'),
    ).toBe('Mar 6, 2026');
  });

  it('follows the given locale', () => {
    expect(
      createLastUsedFormatter('de-DE', 'UTC')('2026-03-05T12:00:00Z'),
    ).toBe('05.03.2026');
  });

  it('returns null for a value that is not a date', () => {
    expect(format('not a date')).toBeNull();
  });
});

describe('deriveManageView', () => {
  const base: ManageInputs = {
    localLoaded: true,
    localFailed: false,
    nameCount: 3,
    cachedCount: 3,
    online: true,
    refresh: 'succeeded',
    refreshing: false,
  };
  const derive = (overrides: Partial<ManageInputs>) =>
    deriveManageView({ ...base, ...overrides });

  it('shows names without a notice after a successful refresh', () => {
    expect(derive({})).toEqual({ kind: 'names', notice: null });
  });

  it('shows names without a notice while the first refresh is still running', () => {
    expect(derive({ refresh: 'pending', refreshing: true })).toEqual({
      kind: 'names',
      notice: null,
    });
  });

  it('is loading until the local store has been read', () => {
    expect(derive({ localLoaded: false, nameCount: 0 })).toEqual({
      kind: 'loading',
    });
  });

  it('is loading while the first refresh runs and no name is known yet', () => {
    expect(
      derive({
        nameCount: 0,
        cachedCount: 0,
        refresh: 'pending',
        refreshing: true,
      }),
    ).toEqual({ kind: 'loading' });
  });

  it('is loading while a retry runs and no name is known', () => {
    expect(
      derive({
        nameCount: 0,
        cachedCount: 0,
        refresh: 'failed',
        refreshing: true,
      }),
    ).toEqual({ kind: 'loading' });
  });

  it('proves the household empty only after a successful refresh with no names', () => {
    expect(derive({ nameCount: 0, cachedCount: 0 })).toEqual({ kind: 'empty' });
  });

  it('does not call an offline device with no names empty', () => {
    expect(
      derive({
        nameCount: 0,
        cachedCount: 0,
        online: false,
        refresh: 'pending',
      }),
    ).toEqual({ kind: 'unproven', reason: 'offline' });
  });

  it('does not call a failed refresh with no names empty', () => {
    expect(derive({ nameCount: 0, cachedCount: 0, refresh: 'failed' })).toEqual(
      {
        kind: 'unproven',
        reason: 'failed',
      },
    );
  });

  it('shows cached names offline with the offline notice', () => {
    expect(derive({ online: false, refresh: 'pending' })).toEqual({
      kind: 'names',
      notice: 'offline',
    });
  });

  it('shows local names offline and explains that saved names need a connection when the cache is empty', () => {
    expect(
      derive({
        online: false,
        refresh: 'pending',
        cachedCount: 0,
        nameCount: 2,
      }),
    ).toEqual({ kind: 'names', notice: 'offlineNoCache' });
  });

  it('marks names kept after a failed refresh as stale, not offline', () => {
    expect(derive({ refresh: 'failed' })).toEqual({
      kind: 'names',
      notice: 'stale',
    });
  });

  it('shows no notice for local names when the server cache is legitimately empty', () => {
    expect(derive({ cachedCount: 0, nameCount: 2 })).toEqual({
      kind: 'names',
      notice: null,
    });
  });

  it.each(['unauthorized', 'forbidden'] as const)(
    'withholds names on %s',
    (refresh) => {
      expect(derive({ refresh })).toEqual({ kind: refresh });
    },
  );

  it('reports a local read failure instead of an empty state', () => {
    expect(
      derive({
        localFailed: true,
        nameCount: 0,
        cachedCount: 0,
        refresh: 'succeeded',
      }),
    ).toEqual({ kind: 'localError' });
  });
});
