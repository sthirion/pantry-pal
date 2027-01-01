import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  restoreDatabase,
  restoreDirectory,
  snapshotDatabase,
  snapshotDirectory,
} from './files.js';
import { redact, writeResults } from './report.js';
import type { Environment } from './report.js';
import { serverEnvironment } from './server.js';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pantry-pal-bench-test-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const read = (file: string) => fs.readFileSync(file, 'utf8');

describe('database snapshot', () => {
  it('puts the three SQLite files back as they were', () => {
    const db = path.join(tmp, 'pantry.db');
    const snapshot = path.join(tmp, 'snapshot');
    fs.writeFileSync(db, 'base');
    fs.writeFileSync(`${db}-wal`, 'log');
    snapshotDatabase(db, snapshot);
    fs.writeFileSync(db, 'changed');
    fs.rmSync(`${db}-wal`);
    fs.writeFileSync(`${db}-shm`, 'new');

    restoreDatabase(snapshot, db);

    expect(read(db)).toBe('base');
    expect(read(`${db}-wal`)).toBe('log');
    expect(fs.existsSync(`${db}-shm`)).toBe(false);
  });

  it('fails without touching the database when the snapshot is missing', () => {
    const db = path.join(tmp, 'pantry.db');
    fs.writeFileSync(db, 'kept');

    expect(() => restoreDatabase(path.join(tmp, 'none'), db)).toThrow(
      'Snapshot cannot be restored.',
    );
    expect(read(db)).toBe('kept');
  });

  it('replaces a whole profile directory', () => {
    const profile = path.join(tmp, 'profile');
    const snapshot = path.join(tmp, 'saved');
    fs.mkdirSync(profile);
    fs.writeFileSync(path.join(profile, 'store'), 'base');
    snapshotDirectory(profile, snapshot);
    fs.writeFileSync(path.join(profile, 'extra'), 'added');

    restoreDirectory(snapshot, profile);

    expect(fs.readdirSync(profile)).toEqual(['store']);
  });
});

describe('serverEnvironment', () => {
  it('inherits nothing that could point the server elsewhere', () => {
    const env = serverEnvironment(
      {
        dbPath: path.join(tmp, 'pantry.db'),
        port: 4321,
        staticDir: tmp,
        authSecret: 'synthetic',
      },
      {
        DB_PATH: 'real.db',
        HOST: '0.0.0.0',
        VAPID_SUBJECT: 'mailto:someone@example.test',
        NODE_OPTIONS: '--inspect',
        TEMP: tmp,
      },
    );

    expect(env).toEqual({
      TEMP: tmp,
      DB_PATH: path.join(tmp, 'pantry.db'),
      HOST: '127.0.0.1',
      PORT: '4321',
      PUBLIC_ORIGIN: 'http://127.0.0.1:4321',
      STATIC_DIR: tmp,
      BETTER_AUTH_SECRET: 'synthetic',
    });
  });
});

describe('results', () => {
  it('redacts machine paths spelled with either separator', () => {
    expect(
      redact('at C:\\Users\\someone\\x and C:/Users/someone/y', [
        ['C:\\Users\\someone', '<home>'],
      ]),
    ).toBe('at <home>\\x and <home>/y');
  });

  it.each([
    [{ runs: 3, warmups: 5, samples: 30 }, [], true],
    [{ runs: 3, warmups: 5, samples: 3 }, [], false],
    [{ runs: 3, warmups: 0, samples: 30 }, [], false],
    [{ runs: 1, warmups: 5, samples: 30 }, [], false],
    [{ runs: 3, warmups: 5, samples: 30 }, ['W2'], false],
  ])('marks %j with %j unmeasured as conforming: %s', (counts, missing, ok) => {
    const file = path.join(tmp, 'out', 'results.json');

    writeResults(file, {
      environment: {} as Environment,
      counts,
      workflows: [],
      notMeasured: missing,
    });

    expect(JSON.parse(read(file)).conformsToProtocol).toBe(ok);
  });
});
