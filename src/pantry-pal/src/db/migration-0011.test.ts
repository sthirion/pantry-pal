import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createDatabase,
  migrationsFolder,
  openSqlite,
  runMigrations,
} from './database.js';

let dir: string;
let sqlite: ReturnType<typeof openSqlite>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pantry-migration-0011-'));
  sqlite = openSqlite(path.join(dir, 'pantry.db'));
  runMigrations(createDatabase(sqlite));
});
afterEach(() => {
  sqlite.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const insert = (household: string, barcode: string) =>
  sqlite
    .prepare(
      'INSERT INTO barcode_pairing (household_id, barcode, name, version, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)',
    )
    .run(household, barcode, 'Milk');

describe('migration 0011 barcode pairings', () => {
  it('registers 0011 last in the journal with a later timestamp than 0010', () => {
    const entries = (
      JSON.parse(
        fs.readFileSync(
          path.join(migrationsFolder, 'meta', '_journal.json'),
          'utf8',
        ),
      ) as { entries: Array<{ tag: string; when: number }> }
    ).entries;

    expect(entries.at(-1)?.tag).toBe('0011_barcode_pairings');
    expect(entries.at(-1)!.when).toBeGreaterThan(entries.at(-2)!.when);
  });

  it('creates the table with a nullable deleted_at and not null other columns', () => {
    const columns = sqlite.pragma('table_info(barcode_pairing)') as Array<{
      name: string;
      notnull: number;
    }>;

    expect(columns.map((c) => [c.name, c.notnull])).toEqual([
      ['household_id', 1],
      ['barcode', 1],
      ['name', 1],
      ['version', 1],
      ['created_at', 1],
      ['updated_at', 1],
      ['deleted_at', 0],
    ]);
  });

  it('allows the same barcode in two households but not twice in one', () => {
    insert('h1', '96385074');
    insert('h2', '96385074');

    expect(() => insert('h1', '96385074')).toThrow(/UNIQUE|PRIMARY/i);
  });
});
