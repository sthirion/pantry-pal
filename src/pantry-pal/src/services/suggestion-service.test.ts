import { beforeEach, describe, expect, it } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import { itemSuggestion, listItem, shoppingList } from '../db/schema.js';
import { MAX_SUGGESTIONS, SuggestionService } from './suggestion-service.js';

let db: AppDatabase;
let service: SuggestionService;

function add(
  householdId: string,
  key: string,
  lastUsedAt: number,
  useCount = 1,
  name = key,
) {
  db.insert(itemSuggestion)
    .values({ householdId, nameKey: key, name, useCount, lastUsedAt })
    .run();
}

beforeEach(() => {
  db = createDatabase(openSqlite(':memory:'));
  runMigrations(db);
  service = new SuggestionService(db);
});

describe('SuggestionService.list', () => {
  it('returns an empty list when there is no history', () => {
    expect(service.list('h1')).toEqual([]);
  });

  describe('SuggestionService.preserve', () => {
    it('retries without changing existing names, counts or recency', () => {
      add('h1', 'milk', 1000, 4, 'Milk');
      service = new SuggestionService(db, () => 5000);
      const names = [
        { id: 'one', name: 'MILK' },
        { id: 'two', name: 'Eggs' },
        { id: 'three', name: 'eggs' },
      ];

      expect(service.preserve('h1', names)).toEqual([
        { id: 'one', status: 'existing' },
        { id: 'two', status: 'added' },
        { id: 'three', status: 'existing' },
      ]);
      expect(
        service.preserve('h1', names).map((result) => result.status),
      ).toEqual(['existing', 'existing', 'existing']);
      expect(service.list('h1')).toEqual([
        { name: 'Eggs', useCount: 1, lastUsedAt: new Date(5000).toISOString() },
        { name: 'Milk', useCount: 4, lastUsedAt: new Date(1000).toISOString() },
      ]);
    });

    it('isolates households and normalizes Unicode names', () => {
      service = new SuggestionService(db, () => 5000);
      service.preserve('h1', [{ id: 'one', name: 'Café' }]);

      expect(
        service.preserve('h1', [{ id: 'two', name: 'Cafe\u0301' }])[0]?.status,
      ).toBe('existing');
      expect(
        service.preserve('h2', [{ id: 'three', name: 'Café' }])[0]?.status,
      ).toBe('added');
      expect(service.list('h1')).toHaveLength(1);
      expect(service.list('h2')).toHaveLength(1);
    });

    it('rolls back the entire batch if a later insert fails', () => {
      db.$client.exec(
        "CREATE TRIGGER reject_preservation BEFORE INSERT ON item_suggestion WHEN NEW.name_key = 'reject' BEGIN SELECT RAISE(ABORT, 'rejected'); END",
      );

      expect(() =>
        service.preserve('h1', [
          { id: 'one', name: 'keep' },
          { id: 'two', name: 'reject' },
        ]),
      ).toThrow();
      expect(service.list('h1')).toEqual([]);
    });
  });

  it('returns display name, use count and ISO last-used time, most recent first', () => {
    add('h1', 'milk', 1000, 2, 'Milk');
    add('h1', 'eggs', 3000, 12, 'Eggs');
    add('h1', 'bread', 2000);

    expect(service.list('h1')).toEqual([
      { name: 'Eggs', useCount: 12, lastUsedAt: new Date(3000).toISOString() },
      { name: 'bread', useCount: 1, lastUsedAt: new Date(2000).toISOString() },
      { name: 'Milk', useCount: 2, lastUsedAt: new Date(1000).toISOString() },
    ]);
  });

  it('orders equal timestamps by name key for a stable result', () => {
    add('h1', 'b', 1000);
    add('h1', 'a', 1000);

    expect(service.list('h1').map((s) => s.name)).toEqual(['a', 'b']);
  });

  it('never returns another household suggestions', () => {
    add('h1', 'milk', 1000);
    add('h2', 'secret', 2000);

    expect(service.list('h1').map((s) => s.name)).toEqual(['milk']);
  });

  it('caps the result at 2,000 keeping the most recent', () => {
    const rows = Array.from({ length: MAX_SUGGESTIONS + 5 }, (_, i) => ({
      householdId: 'h1',
      nameKey: `k${i}`,
      name: `k${i}`,
      useCount: 1,
      lastUsedAt: i + 1,
    }));
    db.insert(itemSuggestion).values(rows).run();

    const result = service.list('h1');

    expect(MAX_SUGGESTIONS).toBe(2000);
    expect(result).toHaveLength(2000);
    expect(result[0]!.name).toBe(`k${MAX_SUGGESTIONS + 4}`);
    expect(result.at(-1)!.name).toBe('k5');
  });
});

describe('SuggestionService.delete', () => {
  function addList(
    id: string,
    name: string,
    householdId = 'h1',
    deleted = false,
  ) {
    db.insert(shoppingList)
      .values({
        id,
        householdId,
        name,
        nameKey: nameKey(name),
        version: 1,
        createdAt: 1,
        updatedAt: 1,
        deletedAt: deleted ? 1 : null,
      })
      .run();
  }

  function addItem(
    id: string,
    listId: string,
    name: string,
    o: { householdId?: string; deleted?: boolean; crossedOff?: boolean } = {},
  ) {
    db.insert(listItem)
      .values({
        id,
        householdId: o.householdId ?? 'h1',
        listId,
        name,
        nameKey: nameKey(name),
        crossedOffAt: o.crossedOff ? 1 : null,
        version: 1,
        createdAt: 1,
        updatedAt: 1,
        deletedAt: o.deleted ? 1 : null,
      })
      .run();
  }

  it('deletes an unused name and keeps the others', () => {
    add('h1', 'milk', 1000);
    add('h1', 'eggs', 1000);

    expect(service.delete('h1', 'milk')).toEqual({ status: 'deleted' });
    expect(service.list('h1').map((s) => s.name)).toEqual(['eggs']);
  });

  it('returns notFound for an unknown name and for another household', () => {
    add('h2', 'milk', 1000);

    expect(service.delete('h1', 'milk')).toEqual({ status: 'notFound' });
    expect(service.list('h2')).toHaveLength(1);
  });

  it('reports each live list holding the name once, sorted by list name', () => {
    add('h1', 'milk', 1000);
    addList('l1', 'Zoo');
    addList('l2', 'apple');
    addItem('i1', 'l1', 'Milk');
    addItem('i2', 'l2', 'MILK', { crossedOff: true });
    addItem('i3', 'l2', 'milk ', { deleted: true });

    expect(service.delete('h1', 'milk')).toEqual({
      status: 'inUse',
      lists: [
        { id: 'l2', name: 'apple' },
        { id: 'l1', name: 'Zoo' },
      ],
    });
    expect(service.list('h1')).toHaveLength(1);
  });

  it('ignores deleted items, deleted lists and other households', () => {
    add('h1', 'milk', 1000);
    addList('l1', 'Live');
    addList('l2', 'Gone', 'h1', true);
    addList('l3', 'Theirs', 'h2');
    addItem('i1', 'l1', 'milk', { deleted: true });
    addItem('i2', 'l2', 'milk');
    addItem('i3', 'l3', 'milk', { householdId: 'h2' });

    expect(service.delete('h1', 'milk')).toEqual({ status: 'deleted' });
  });
});
