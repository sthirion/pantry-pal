// Creates the local dev test account (and its household) if it does not exist yet.
// Requires the API to be built first: it imports the compiled admin commands from src/pantry-pal/dist.
import { eq } from 'drizzle-orm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dist = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/pantry-pal/dist',
);
const load = (file) => import(pathToFileURL(path.join(dist, file)).href);

const { loadConfig } = await load('config.js');
const { createDatabase, openSqlite, runMigrations } =
  await load('db/database.js');
const { createHousehold, createUser } = await load('admin-commands.js');
const { user } = await load('db/schema.js');

const EMAIL = 'test@example.com';
const PASSWORD = 'password123';

const sqlite = openSqlite(loadConfig().dbPath);
try {
  const db = createDatabase(sqlite);
  runMigrations(db);
  const existing = db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, EMAIL))
    .get();
  if (existing) {
    console.log(`Test account ${EMAIL} already exists.`);
  } else {
    const household = createHousehold(db, { name: 'Test Household' });
    await createUser(
      db,
      { email: EMAIL, name: 'Test User', household },
      async () => PASSWORD,
    );
    console.log(`Created test account ${EMAIL} (password: ${PASSWORD}).`);
  }
} finally {
  sqlite.close();
}
