import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPositionKey, positionBetween } from '@pantry-pal/shared';
import {
  createDatabase,
  migrationsFolder,
  openSqlite,
  runMigrations,
} from './database.js';

let dir: string;
let sqlite: ReturnType<typeof openSqlite>;

function journalEntries() {
  return (
    JSON.parse(
      fs.readFileSync(
        path.join(migrationsFolder, 'meta', '_journal.json'),
        'utf8',
      ),
    ) as { entries: Array<{ tag: string; when: number }> }
  ).entries;
}

/** Copies only the migrations before 0007 so a database can be built in its pre-0007 state. */
function preMigrationFolder(): string {
  const folder = path.join(dir, 'pre-0007');
  fs.mkdirSync(path.join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(
    fs.readFileSync(
      path.join(migrationsFolder, 'meta', '_journal.json'),
      'utf8',
    ),
  ) as { entries: Array<{ tag: string }> };
  const entries = journal.entries.filter(
    (e) =>
      e.tag !== '0007_reorder_positions' &&
      e.tag !== '0008_push_notifications' &&
      e.tag !== '0009_item_transfers' &&
      e.tag !== '0010_household_appearance' &&
      e.tag !== '0011_barcode_pairings',
  );
  fs.writeFileSync(
    path.join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries }),
  );
  for (const { tag } of entries) {
    fs.copyFileSync(
      path.join(migrationsFolder, `${tag}.sql`),
      path.join(folder, `${tag}.sql`),
    );
  }
  return folder;
}

const columns = (table: string) =>
  sqlite.pragma(`table_info(${table})`) as Array<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
  }>;

const addList = (
  id: string,
  household: string,
  name: string,
  o: { favorite?: number; deletedAt?: number | null } = {},
) =>
  sqlite
    .prepare(
      'INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at, deleted_at, favorite) VALUES (?, ?, ?, ?, 1, 1, 1, ?, ?)',
    )
    .run(
      id,
      household,
      name,
      name.toLowerCase(),
      o.deletedAt ?? null,
      o.favorite ?? 0,
    );

const addItem = (
  id: string,
  list: string,
  o: {
    favorite?: number;
    deletedAt?: number | null;
    crossedOffAt?: number | null;
  } = {},
) =>
  sqlite
    .prepare(
      'INSERT INTO list_item (id, household_id, list_id, name, name_key, version, created_at, updated_at, deleted_at, favorite, crossed_off_at) VALUES (?, ?, ?, ?, ?, 1, 1, 1, ?, ?, ?)',
    )
    .run(
      id,
      'h1',
      list,
      id,
      id,
      o.deletedAt ?? null,
      o.favorite ?? 0,
      o.crossedOffAt ?? null,
    );

const listPositions = () =>
  sqlite
    .prepare(
      'SELECT id, position, position_moved_at, position_move_revision FROM shopping_list ORDER BY id',
    )
    .all() as Array<{
    id: string;
    position: string | null;
    position_moved_at: number | null;
    position_move_revision: string | null;
  }>;

const positionOf = (table: 'shopping_list' | 'list_item', id: string) =>
  (
    sqlite.prepare(`SELECT position FROM ${table} WHERE id = ?`).get(id) as {
      position: string | null;
    }
  ).position;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pantry-migration-0007-'));
  sqlite = openSqlite(path.join(dir, 'pantry.db'));
});
afterEach(() => {
  sqlite.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('migration 0007 reorder positions', () => {
  it('registers 0007 before 0008 in the journal with increasing timestamps', () => {
    const entries = journalEntries();

    expect(entries.map((e) => e.tag).slice(6, 9)).toEqual([
      '0006_list_favorite_color',
      '0007_reorder_positions',
      '0008_push_notifications',
    ]);
    const whens = entries.map((e) => e.when);
    expect(whens).toEqual([...whens].sort((a, b) => a - b));
    expect(new Set(whens).size).toBe(whens.length);
  });

  it('adds nullable position, move time and move revision columns to both tables', () => {
    runMigrations(createDatabase(sqlite));

    for (const table of ['shopping_list', 'list_item']) {
      const added = columns(table)
        .filter((c) => c.name.startsWith('position'))
        .map((c) => [c.name, c.type, c.notnull, c.dflt_value]);
      expect(added).toEqual([
        ['position', 'TEXT', 0, null],
        ['position_moved_at', 'INTEGER', 0, null],
        ['position_move_revision', 'TEXT', 0, null],
      ]);
    }
  });

  it('upgrades a pre-0007 database, keeping rows and leaving no move history', () => {
    migrate(drizzle(sqlite), { migrationsFolder: preMigrationFolder() });
    expect(columns('shopping_list').map((c) => c.name)).not.toContain(
      'position',
    );
    addList('l1', 'h1', 'Costco');
    addItem('i1', 'l1');

    runMigrations(createDatabase(sqlite));

    expect(
      sqlite
        .prepare('SELECT name, version FROM shopping_list WHERE id = ?')
        .get('l1'),
    ).toEqual({ name: 'Costco', version: 1 });
    expect(listPositions()).toEqual([
      {
        id: 'l1',
        position: '000001V',
        position_moved_at: null,
        position_move_revision: null,
      },
    ]);
    expect(
      sqlite
        .prepare(
          'SELECT position_moved_at, position_move_revision FROM list_item',
        )
        .get(),
    ).toEqual({ position_moved_at: null, position_move_revision: null });
  });

  it('backfills list positions per household and favourite group in name order', () => {
    migrate(drizzle(sqlite), { migrationsFolder: preMigrationFolder() });
    addList('c', 'h1', 'Charlie');
    addList('a', 'h1', 'alpha');
    addList('b', 'h1', 'Bravo');
    addList('f2', 'h1', 'Zulu', { favorite: 1 });
    addList('f1', 'h1', 'Yankee', { favorite: 1 });
    addList('o1', 'h2', 'Other');

    runMigrations(createDatabase(sqlite));

    expect(
      Object.fromEntries(listPositions().map((r) => [r.id, r.position])),
    ).toEqual({
      a: '000001V',
      b: '000002V',
      c: '000003V',
      f1: '000001V',
      f2: '000002V',
      o1: '000001V',
    });
  });

  it('backfills item positions per list and favourite group in id order', () => {
    migrate(drizzle(sqlite), { migrationsFolder: preMigrationFolder() });
    addList('l1', 'h1', 'One');
    addList('l2', 'h1', 'Two');
    addItem('i3', 'l1');
    addItem('i1', 'l1');
    addItem('i2', 'l1');
    addItem('fav', 'l1', { favorite: 1 });
    addItem('x1', 'l2');

    runMigrations(createDatabase(sqlite));

    expect(positionOf('list_item', 'i1')).toBe('000001V');
    expect(positionOf('list_item', 'i2')).toBe('000002V');
    expect(positionOf('list_item', 'i3')).toBe('000003V');
    expect(positionOf('list_item', 'fav')).toBe('000001V');
    expect(positionOf('list_item', 'x1')).toBe('000001V');
  });

  it('leaves tombstones without a position and ranks around them', () => {
    migrate(drizzle(sqlite), { migrationsFolder: preMigrationFolder() });
    addList('live', 'h1', 'Live');
    addList('gone', 'h1', 'Aaa', { deletedAt: 5 });
    addItem('i1', 'live');
    addItem('i0', 'live', { deletedAt: 5 });
    addItem('i2', 'live');

    runMigrations(createDatabase(sqlite));

    expect(positionOf('shopping_list', 'gone')).toBeNull();
    expect(positionOf('shopping_list', 'live')).toBe('000001V');
    expect(positionOf('list_item', 'i0')).toBeNull();
    expect(positionOf('list_item', 'i1')).toBe('000001V');
    expect(positionOf('list_item', 'i2')).toBe('000002V');
  });

  it('produces valid, strictly increasing keys that leave room to insert', () => {
    migrate(drizzle(sqlite), { migrationsFolder: preMigrationFolder() });
    addList('l1', 'h1', 'One');
    for (let i = 0; i < 12; i += 1) {
      addItem(`i${String(i).padStart(2, '0')}`, 'l1');
    }

    runMigrations(createDatabase(sqlite));

    const keys = (
      sqlite
        .prepare('SELECT position FROM list_item ORDER BY id')
        .all() as Array<{ position: string }>
    ).map((r) => r.position);
    expect(keys.every(isPositionKey)).toBe(true);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(12);
    for (let i = 1; i < keys.length; i += 1) {
      const between = positionBetween(keys[i - 1]!, keys[i]!)!;
      expect(between > keys[i - 1]! && between < keys[i]!).toBe(true);
    }
    expect(positionBetween(keys.at(-1)!, null)).not.toBeNull();
    expect(positionBetween(null, keys[0]!)).not.toBeNull();
  });

  it('starts a fresh database with empty tables and nullable positions', () => {
    runMigrations(createDatabase(sqlite));

    sqlite
      .prepare(
        "INSERT INTO shopping_list (id, household_id, name, name_key, version, created_at, updated_at) VALUES ('l', 'h', 'L', 'l', 1, 1, 1)",
      )
      .run();
    expect(positionOf('shopping_list', 'l')).toBeNull();
  });

  it('applies once: a second run keeps positions and does not reapply the backfill', () => {
    migrate(drizzle(sqlite), { migrationsFolder: preMigrationFolder() });
    addList('l1', 'h1', 'One');
    const db = createDatabase(sqlite);
    runMigrations(db);
    sqlite
      .prepare("UPDATE shopping_list SET position = 'Q' WHERE id = 'l1'")
      .run();
    const applied = sqlite
      .prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations')
      .get();

    runMigrations(db);

    expect(
      sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get(),
    ).toEqual(applied);
    expect(positionOf('shopping_list', 'l1')).toBe('Q');
  });
});
