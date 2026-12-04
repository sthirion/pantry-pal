import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  createDatabase,
  migrationsFolder,
  openSqlite,
  runMigrations,
} from './database.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pantry-db-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('database', () => {
  it('creates the missing parent directory and applies the pragmas', () => {
    const file = path.join(dir, 'nested', 'pantry.db');
    const sqlite = openSqlite(file);
    expect(fs.existsSync(file)).toBe(true);
    expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(sqlite.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(sqlite.pragma('synchronous', { simple: true })).toBe(1);
    sqlite.close();
  });

  it('fails when the path cannot be created', () => {
    const file = path.join(dir, 'file');
    fs.writeFileSync(file, 'x');
    expect(() => openSqlite(path.join(file, 'pantry.db'))).toThrow();
  });

  it('migrates a fresh database and keeps data on a second run', () => {
    const sqlite = openSqlite(path.join(dir, 'pantry.db'));
    const db = createDatabase(sqlite);
    runMigrations(db);
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'user',
        'household',
        'household_member',
        'shopping_list',
        'list_item',
        'item_suggestion',
        'sync_state',
        'maintenance_state',
        'change_counter',
        'item_change',
        'item_mutation_receipt',
        'item_transfer_receipt',
        'list_change',
        'list_mutation_receipt',
      ]),
    );
    expect(
      sqlite.prepare('SELECT id, value FROM change_counter').all(),
    ).toEqual([{ id: 1, value: 0 }]);

    sqlite.prepare("INSERT INTO household VALUES ('h1', 'Home', 1)").run();
    runMigrations(db);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM household').get()).toEqual(
      {
        n: 1,
      },
    );
    expect(sqlite.prepare('SELECT value FROM change_counter').get()).toEqual({
      value: 0,
    });
    sqlite.close();
  });

  it('adds favorite as false to item rows that existed before, tombstones included', () => {
    // Apply only the migrations before the favourite one, as a deployed database would be.
    const earlier = path.join(dir, 'drizzle-before-favorite');
    fs.cpSync(migrationsFolder, earlier, { recursive: true });
    const journalPath = path.join(earlier, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    const laterTags = [
      '0005_favorite_items',
      '0006_list_favorite_color',
      '0007_reorder_positions',
      '0008_push_notifications',
      '0009_item_transfers',
      '0010_household_appearance',
      '0011_barcode_pairings',
    ];
    journal.entries = journal.entries.filter(
      (entry) => !laterTags.includes(entry.tag),
    );
    fs.writeFileSync(journalPath, JSON.stringify(journal));
    const sqlite = openSqlite(path.join(dir, 'pantry.db'));
    const db = createDatabase(sqlite);
    migrate(db, { migrationsFolder: earlier });
    expect(
      sqlite.prepare("PRAGMA table_info('list_item')").all(),
    ).not.toContainEqual(expect.objectContaining({ name: 'favorite' }));
    sqlite
      .prepare(
        "INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at, deleted_at) VALUES ('l1', 'h', 'A', 'a', 1, 1, 1, NULL)",
      )
      .run();
    const insertItem = sqlite.prepare(
      "INSERT INTO list_item (id, household_id, list_id, name, name_key, crossed_off_at, version, created_at, updated_at, deleted_at) VALUES (?, 'h', 'l1', ?, ?, ?, 1, 1, 1, ?)",
    );
    insertItem.run('live', 'Milk', 'milk', null, null);
    insertItem.run('crossed', 'Eggs', 'eggs', 5, null);
    insertItem.run('gone', 'Tea', 'tea', null, 9);

    runMigrations(db);

    expect(
      sqlite
        .prepare(
          'SELECT id, favorite, favorite_intent_at AS intentAt, typeof(favorite) AS kind FROM list_item ORDER BY id',
        )
        .all(),
    ).toEqual([
      { id: 'crossed', favorite: 0, intentAt: null, kind: 'integer' },
      { id: 'gone', favorite: 0, intentAt: null, kind: 'integer' },
      { id: 'live', favorite: 0, intentAt: null, kind: 'integer' },
    ]);
    sqlite.close();
  });

  it('declares favorite as a non-null boolean defaulting to false and the ordering time as nullable', () => {
    const sqlite = openSqlite(path.join(dir, 'pantry.db'));
    runMigrations(createDatabase(sqlite));

    const columns = sqlite.prepare("PRAGMA table_info('list_item')").all() as {
      name: string;
      notnull: number;
      dflt_value: string | null;
    }[];

    expect(columns.find((c) => c.name === 'favorite')).toMatchObject({
      notnull: 1,
      dflt_value: 'false',
    });
    expect(columns.find((c) => c.name === 'favorite_intent_at')).toMatchObject({
      notnull: 0,
      dflt_value: null,
    });
    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at, deleted_at) VALUES ('l1', 'h', 'A', 'a', 1, 1, 1, NULL)",
        )
        .run(),
    ).not.toThrow();
    sqlite
      .prepare(
        "INSERT INTO list_item (id, household_id, list_id, name, name_key, version, created_at, updated_at) VALUES ('i', 'h', 'l1', 'n', 'n', 1, 1, 1)",
      )
      .run();
    expect(sqlite.prepare('SELECT favorite FROM list_item').get()).toEqual({
      favorite: 0,
    });
    expect(() =>
      sqlite.prepare('UPDATE list_item SET favorite = NULL').run(),
    ).toThrow(/NOT NULL/);
    sqlite.close();
  });

  it('enforces foreign keys and the partial unique index', () => {
    const sqlite = openSqlite(path.join(dir, 'pantry.db'));
    runMigrations(createDatabase(sqlite));
    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO list_item (id, household_id, list_id, name, name_key, crossed_off_at, version, created_at, updated_at, deleted_at) VALUES ('i','h','nope','n','n',NULL,1,1,1,NULL)",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);

    const insertList = sqlite.prepare(
      "INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at, deleted_at) VALUES (?, 'h', 'A', 'a', 1, 1, 1, ?)",
    );
    insertList.run('l1', null);
    expect(() => insertList.run('l2', null)).toThrow(/UNIQUE/);
    sqlite
      .prepare("UPDATE shopping_list SET deleted_at = 5 WHERE id = 'l1'")
      .run();
    expect(() => insertList.run('l2', null)).not.toThrow();
    sqlite.close();
  });
});
