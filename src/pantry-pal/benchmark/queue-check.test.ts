import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import {
  createDatabase,
  openSqlite,
  runMigrations,
} from '../src/db/database.js';
import { verifyQueueApplied } from './queue-check.js';
import { seedFixture } from './seed.js';
import type { SeededHousehold } from './seed.js';

let tmp: string;
let dbPath: string;
let household: SeededHousehold;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pantry-pal-queue-test-'));
  dbPath = path.join(tmp, 'pantry.db');
  const sqlite = openSqlite(dbPath);
  const db = createDatabase(sqlite);
  runMigrations(db);
  household = seedFixture(db, {
    now: Date.UTC(2027, 0, 15),
    passwordHash: 'not-a-real-hash',
  }).households.a;
  sqlite.close();
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Applies the offline queue as the server would, leaving out the first `skip` of each kind. */
function applyQueue(skip: { adds?: number; crossOffs?: number } = {}) {
  const sqlite = openSqlite(dbPath);
  const add = sqlite.prepare(
    `insert into list_item (id, household_id, list_id, name, name_key, version, created_at, updated_at)
     values (?, ?, ?, ?, ?, 1, 0, 0)`,
  );
  household.offlineChanges.adds.slice(skip.adds ?? 0).forEach((name, index) => {
    add.run(
      `added-${index}`,
      household.householdId,
      household.largestListId,
      name,
      nameKey(name),
    );
  });
  const crossOff = sqlite.prepare(
    'update list_item set crossed_off_at = 1 where id = ?',
  );
  for (const item of household.offlineChanges.crossOffs.slice(
    skip.crossOffs ?? 0,
  )) {
    crossOff.run(item.id);
  }
  sqlite.close();
}

describe('verifyQueueApplied', () => {
  it('accepts a server that holds every queued add and cross-off', () => {
    applyQueue();

    expect(() => verifyQueueApplied(dbPath, household)).not.toThrow();
  });

  it('rejects a server with a queued add missing', () => {
    applyQueue({ adds: 1 });

    expect(() => verifyQueueApplied(dbPath, household)).toThrow(
      '1 adds and 0 cross-offs missing',
    );
  });

  it('rejects a server that stored a queued add twice', () => {
    applyQueue();
    const name = household.offlineChanges.adds[0]!;
    const sqlite = openSqlite(dbPath);
    // Live name keys are unique, so a second copy can only exist under another key.
    sqlite
      .prepare(
        `insert into list_item (id, household_id, list_id, name, name_key, version, created_at, updated_at)
         values ('added-again', ?, ?, ?, ?, 1, 0, 0)`,
      )
      .run(
        household.householdId,
        household.largestListId,
        name,
        `${nameKey(name)} 2`,
      );
    sqlite.close();

    expect(() => verifyQueueApplied(dbPath, household)).toThrow(
      '0 adds and 0 cross-offs missing',
    );
  });

  it('rejects a server with a cross-off that was never queued', () => {
    applyQueue();
    const queued = household.offlineChanges.crossOffs.map((item) => item.id);
    const sqlite = openSqlite(dbPath);
    const { changes } = sqlite
      .prepare(
        `update list_item set crossed_off_at = 1 where id = (
           select id from list_item
           where list_id = ? and deleted_at is null and crossed_off_at is null
             and id not like 'added-%'
             and id not in (${queued.map(() => '?').join(', ')})
           limit 1)`,
      )
      .run(household.largestListId, ...queued);
    sqlite.close();

    expect(changes).toBe(1);
    expect(() => verifyQueueApplied(dbPath, household)).toThrow(
      '0 adds and 0 cross-offs missing',
    );
  });

  it('rejects a server with a queued cross-off missing', () => {
    applyQueue({ crossOffs: 1 });

    expect(() => verifyQueueApplied(dbPath, household)).toThrow(
      '0 adds and 1 cross-offs missing',
    );
  });
});
