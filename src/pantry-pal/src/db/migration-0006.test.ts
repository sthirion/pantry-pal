import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createDatabase,
  migrationsFolder,
  openSqlite,
  runMigrations,
} from './database.js';

const PRE_0006_TAGS = [
  '0000_init_schema',
  '0001_seed_change_counter',
  '0002_auth_tables',
  '0003_maintenance_state',
  '0004_item_revision_journal',
];

let dir: string;
let sqlite: ReturnType<typeof openSqlite>;

/** Copies only the migrations before 0006 so a database can be built in its pre-0006 state. */
function preMigrationFolder(): string {
  const folder = path.join(dir, 'pre-0006');
  fs.mkdirSync(path.join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(
    fs.readFileSync(
      path.join(migrationsFolder, 'meta', '_journal.json'),
      'utf8',
    ),
  ) as { entries: Array<{ tag: string }> };
  fs.writeFileSync(
    path.join(folder, 'meta', '_journal.json'),
    JSON.stringify({
      ...journal,
      entries: journal.entries.filter((e) => PRE_0006_TAGS.includes(e.tag)),
    }),
  );
  for (const tag of PRE_0006_TAGS) {
    fs.copyFileSync(
      path.join(migrationsFolder, `${tag}.sql`),
      path.join(folder, `${tag}.sql`),
    );
  }
  return folder;
}

const columns = (table: string) =>
  (sqlite.pragma(`table_info(${table})`) as Array<{ name: string }>).map(
    (c) => c.name,
  );

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pantry-migration-'));
  sqlite = openSqlite(path.join(dir, 'pantry.db'));
});
afterEach(() => {
  sqlite.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('migration 0006 list favourite, colour and revision journal', () => {
  it('registers migrations 0005 to 0008 after 0004 in the migration journal', () => {
    const journal = JSON.parse(
      fs.readFileSync(
        path.join(migrationsFolder, 'meta', '_journal.json'),
        'utf8',
      ),
    ) as { entries: Array<{ tag: string; when: number }> };
    const tags = journal.entries.map((e) => e.tag);

    expect(tags.slice(4, 9)).toEqual([
      '0004_item_revision_journal',
      '0005_favorite_items',
      '0006_list_favorite_color',
      '0007_reorder_positions',
      '0008_push_notifications',
    ]);
    const whens = journal.entries.map((e) => e.when);
    expect(whens).toEqual([...whens].sort((a, b) => a - b));
  });

  it('upgrades existing lists to not favourite, no colour, revision 1 and watermark 0', () => {
    migrate(drizzle(sqlite), { migrationsFolder: preMigrationFolder() });
    expect(columns('shopping_list')).not.toContain('favorite');
    sqlite
      .prepare(
        "INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at, deleted_at) VALUES ('live', 'h', 'Live', 'live', 7, 1, 2, NULL), ('gone', 'h', 'Gone', 'gone', 8, 1, 3, 5)",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO list_item (id, household_id, list_id, name, name_key, version, created_at, updated_at) VALUES ('i1', 'h', 'live', 'Milk', 'milk', 9, 1, 4)",
      )
      .run();
    sqlite.prepare('UPDATE change_counter SET value = 9').run();

    runMigrations(createDatabase(sqlite));

    expect(
      sqlite
        .prepare(
          'SELECT id, name, version, updated_at, deleted_at, favorite, color, list_revision, pruned_through_list_revision FROM shopping_list ORDER BY id',
        )
        .all(),
    ).toEqual([
      {
        id: 'gone',
        name: 'Gone',
        version: 8,
        updated_at: 3,
        deleted_at: 5,
        favorite: 0,
        color: null,
        list_revision: 1,
        pruned_through_list_revision: 0,
      },
      {
        id: 'live',
        name: 'Live',
        version: 7,
        updated_at: 2,
        deleted_at: null,
        favorite: 0,
        color: null,
        list_revision: 1,
        pruned_through_list_revision: 0,
      },
    ]);
    expect(sqlite.prepare('SELECT name, version FROM list_item').all()).toEqual(
      [{ name: 'Milk', version: 9 }],
    );
    expect(sqlite.prepare('SELECT value FROM change_counter').get()).toEqual({
      value: 9,
    });
    expect(
      sqlite.prepare('SELECT COUNT(*) AS n FROM list_change').get(),
    ).toEqual({ n: 0 });
    expect(
      sqlite.prepare('SELECT COUNT(*) AS n FROM list_mutation_receipt').get(),
    ).toEqual({ n: 0 });
  });

  it('adds the list columns with the documented types and nullability', () => {
    runMigrations(createDatabase(sqlite));

    const added = (
      sqlite.pragma('table_info(shopping_list)') as Array<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
      }>
    )
      .filter((c) =>
        [
          'favorite',
          'color',
          'list_revision',
          'pruned_through_list_revision',
        ].includes(c.name),
      )
      .map((c) => [c.name, c.type, c.notnull, c.dflt_value]);

    expect(added).toEqual([
      ['favorite', 'INTEGER', 1, '0'],
      ['color', 'TEXT', 0, null],
      ['list_revision', 'INTEGER', 1, '1'],
      ['pruned_through_list_revision', 'INTEGER', 1, '0'],
    ]);
  });

  it('applies once: a second run changes nothing and keeps list data', () => {
    const db = createDatabase(sqlite);
    runMigrations(db);
    sqlite
      .prepare(
        "INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at, favorite, color, list_revision) VALUES ('l', 'h', 'L', 'l', 1, 1, 1, 1, 'teal', 4)",
      )
      .run();
    const applied = sqlite
      .prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations')
      .get();

    runMigrations(db);

    expect(
      sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get(),
    ).toEqual(applied);
    expect(
      sqlite
        .prepare('SELECT favorite, color, list_revision FROM shopping_list')
        .get(),
    ).toEqual({ favorite: 1, color: 'teal', list_revision: 4 });
  });

  it('keys the journal by list and revision and the receipts by household and mutation id', () => {
    runMigrations(createDatabase(sqlite));
    sqlite
      .prepare(
        "INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at) VALUES ('l1', 'h1', 'A', 'a', 1, 1, 1), ('l2', 'h2', 'B', 'b', 2, 1, 1)",
      )
      .run();
    const change = sqlite.prepare(
      "INSERT INTO list_change (list_id, household_id, list_revision, mutation_id, fields, created_at) VALUES (?, ?, ?, 'm', '[\"name\"]', 1)",
    );
    const receipt = sqlite.prepare(
      "INSERT INTO list_mutation_receipt (household_id, mutation_id, list_id, base_list_revision, changes, applied_fields, conflicts, created_at) VALUES (?, ?, ?, 1, '{}', '[]', '[]', 1)",
    );

    change.run('l1', 'h1', 2);
    expect(() => change.run('l1', 'h1', 2)).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() => change.run('l1', 'h1', 3)).not.toThrow();
    expect(() => change.run('l2', 'h2', 2)).not.toThrow();

    receipt.run('h1', 'm1', 'l1');
    expect(() => receipt.run('h1', 'm1', 'l1')).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() => receipt.run('h2', 'm1', 'l2')).not.toThrow();
  });

  it('rejects journal and receipt rows for an unknown list', () => {
    runMigrations(createDatabase(sqlite));

    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO list_change (list_id, household_id, list_revision, mutation_id, fields, created_at) VALUES ('nope', 'h', 2, 'm', '[]', 1)",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO list_mutation_receipt (household_id, mutation_id, list_id, base_list_revision, changes, applied_fields, conflicts, created_at) VALUES ('h', 'm', 'nope', 1, '{}', '[]', '[]', 1)",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('cascades a list deletion to its journal and receipts only', () => {
    runMigrations(createDatabase(sqlite));
    sqlite
      .prepare(
        "INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at) VALUES ('l1', 'h', 'A', 'a', 1, 1, 1), ('l2', 'h', 'B', 'b', 2, 1, 1)",
      )
      .run();
    for (const id of ['l1', 'l2']) {
      sqlite
        .prepare(
          "INSERT INTO list_change (list_id, household_id, list_revision, mutation_id, fields, created_at) VALUES (?, 'h', 2, ?, '[]', 1)",
        )
        .run(id, `m-${id}`);
      sqlite
        .prepare(
          "INSERT INTO list_mutation_receipt (household_id, mutation_id, list_id, base_list_revision, changes, applied_fields, conflicts, created_at) VALUES ('h', ?, ?, 1, '{}', '[]', '[]', 1)",
        )
        .run(`m-${id}`, id);
    }

    sqlite.prepare("DELETE FROM shopping_list WHERE id = 'l1'").run();

    expect(sqlite.prepare('SELECT list_id FROM list_change').all()).toEqual([
      { list_id: 'l2' },
    ]);
    expect(
      sqlite.prepare('SELECT list_id FROM list_mutation_receipt').all(),
    ).toEqual([{ list_id: 'l2' }]);
  });

  it('creates the created_at and list_id indexes the pruning and lookups use', () => {
    runMigrations(createDatabase(sqlite));

    const indexes = (table: string) =>
      (
        sqlite.pragma(`index_list(${table})`) as Array<{
          name: string;
          origin: string;
        }>
      )
        .filter((i) => i.origin === 'c')
        .map((i) => i.name);

    expect(indexes('list_change')).toEqual(['list_change_created_at_idx']);
    expect(indexes('list_mutation_receipt')).toEqual([
      'list_mutation_receipt_list_id_idx',
    ]);
  });
});
