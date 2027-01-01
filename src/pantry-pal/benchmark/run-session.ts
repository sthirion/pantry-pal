import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from 'better-auth/crypto';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDatabase, openSqlite } from '../src/db/database.js';
import { removeDirectory, restoreDatabase, snapshotDatabase } from './files.js';
import type { RunSession } from './runner.js';
import { seedFixture } from './seed.js';
import type { Fixture } from './seed.js';
import { ApiServer, freePort } from './server.js';
import type { RunContext } from './workflow.js';

export interface RunSessionOptions {
  /** An existing temporary directory that this run may fill and that it removes on close. */
  runDir: string;
  /** The built API package with its `drizzle` migrations. */
  apiDir: string;
  staticDir: string;
  signal: AbortSignal;
  recordEnvironment: (name: string, value: string) => void;
}

function seedDatabase(
  dbPath: string,
  apiDir: string,
  passwordHash: string,
): Fixture {
  const sqlite = openSqlite(dbPath);
  try {
    const db = createDatabase(sqlite);
    migrate(db, { migrationsFolder: path.join(apiDir, 'drizzle') });
    return seedFixture(db, { now: Date.now(), passwordHash });
  } finally {
    sqlite.close();
  }
}

async function signIn(
  server: ApiServer,
  credentials: RunContext['credentials'],
): Promise<string> {
  const reply = await server.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { origin: server.origin },
    json: credentials,
  });
  const cookie = reply.setCookies
    .map((value) => value.split(';')[0])
    .join('; ');
  if (reply.status !== 200 || !cookie) {
    throw new Error(`Sign-in failed with status ${reply.status}.`);
  }
  return cookie;
}

/** A fresh database, port and synthetic credentials: seed, sign in once, snapshot. */
export async function startRunSession(
  options: RunSessionOptions,
): Promise<RunSession> {
  const { runDir, apiDir, signal } = options;
  const dbPath = path.join(runDir, 'data', 'pantry.db');
  const snapshotDir = path.join(runDir, 'snapshot');
  const password = randomBytes(24).toString('base64url');
  const server = new ApiServer({
    apiDir,
    dbPath,
    port: await freePort(),
    staticDir: options.staticDir,
    authSecret: randomBytes(32).toString('base64url'),
    signal,
  });
  const killServer = () => server.kill();
  process.on('exit', killServer);

  const deferred: (() => Promise<void>)[] = [];
  const settle = async () => {
    for (const cleanup of deferred.splice(0).reverse()) await cleanup();
    await server.stop();
  };
  const close = async () => {
    try {
      await settle();
    } finally {
      process.off('exit', killServer);
      removeDirectory(runDir);
    }
  };

  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const fixture = seedDatabase(dbPath, apiDir, await hashPassword(password));
    const credentials = { email: fixture.households.a.email, password };
    await server.start();
    const cookie = await signIn(server, credentials);
    await server.stop();
    snapshotDatabase(dbPath, snapshotDir);

    const restore = async () => {
      await server.stop();
      restoreDatabase(snapshotDir, dbPath);
    };
    return {
      context: async () => {
        await settle();
        await restore();
        return {
          runDir,
          dbPath,
          server,
          fixture,
          credentials,
          cookie,
          restoreDatabase: restore,
          signal,
          defer: (cleanup) => deferred.push(cleanup),
          recordEnvironment: options.recordEnvironment,
        };
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
