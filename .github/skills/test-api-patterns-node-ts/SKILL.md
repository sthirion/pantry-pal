---
name: test-api-patterns-node-ts
description: "Node.js/TypeScript integration test patterns — naming, structure, Hono app.request() usage, and test data factories. Use when writing Node/TypeScript backend integration tests."
---

# Skill: Integration Test Patterns (Node.js / TypeScript)

Read this skill when writing Node.js / TypeScript integration tests. It covers naming, test structure, Hono `app.request()` and `useHarness` usage, and test-data factory patterns.

## Test Naming Convention

Describe blocks group by endpoint; `it` reads as a sentence: `{scenario} {expectedOutcome}`.

```
describe('GET /{resources}')
  it('with authentication returns 200 with {resources}')
  it('without authentication returns 401')
describe('POST /{resources}')
  it('with valid data creates and returns 201')
  it('with invalid data returns 400 with errors')
describe('PUT /{resources}/:id')
  it('with non-existent id returns 404')
describe('DELETE /{resources}/:id')
  it('with valid id returns 204')
```

## Test Suite Structure

Call the Hono app in memory with `app.request()`. No server or port is needed (see `src/pantry-pal/src/routes/lists.test.ts`).

```ts
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Config } from './config.js';
import { createDatabase, openSqlite, runMigrations } from './db/database.js';

const ORIGIN = 'https://pantry.thirion.org';
const LIST_ID = '0192f0c2-0000-7000-8000-00000000000a';
const config: Config = {
  port: 3100,
  host: '127.0.0.1',
  dbPath: ':memory:',
  staticDir: undefined,
  publicOrigin: ORIGIN,
  authSecret: 'test-secret-test-secret-test-secret-1',
  authUrl: ORIGIN,
  isProduction: false,
};

function buildApp() {
  const db = createDatabase(openSqlite(':memory:'));
  runMigrations(db);
  return createApp({ config, db });
}

describe('PUT /api/lists/:listId', () => {
  it('without authentication returns 401', async () => {
    const res = await buildApp().request(`/api/lists/${LIST_ID}`, {
      method: 'PUT',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(aListRequest().build()),
    });

    expect(res.status).toBe(401);
  });
});
```

## Real Server and Database

For tests that need the real server and database, use `useHarness` from `src/pantry-pal/src/api.harness.ts`. It boots a fresh app on a temporary SQLite file before each test and removes it afterwards. Sign in to get a session cookie.

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import { createHousehold, createUser } from './admin-commands.js';
import { ORIGIN, useHarness } from './api.harness.js';

const LIST_ID = '0192f0c2-0000-7000-8000-00000000000a';
const EMAIL = 'a1@test.com';
const PASSWORD = 'correct horse';

describe('PUT /api/lists/:listId', () => {
  const ctx = useHarness();
  let cookie: string;

  beforeEach(async () => {
    const household = createHousehold(ctx.h.db, { name: 'Household One' });
    await createUser(ctx.h.db, { email: EMAIL, name: 'a1', household }, () =>
      Promise.resolve(PASSWORD),
    );
    cookie = await sessionCookie(EMAIL, PASSWORD);
  });

  async function sessionCookie(email: string, password: string) {
    const res = await ctx.get('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(200);
    return res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  }

  const put = (body: unknown) =>
    ctx.get(`/api/lists/${LIST_ID}`, {
      method: 'PUT',
      headers: {
        Cookie: cookie,
        Origin: ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

  it('with valid data creates and returns 201', async () => {
    const res = await put(aListRequest().build());

    expect(res.status).toBe(201);
  });

  it('with invalid data returns 400 with errors', async () => {
    const res = await put(aListRequest().withName('').build());

    expect(res.status).toBe(400);
    expect((await res.json()).error.details).toContainEqual(
      expect.objectContaining({ path: 'name' }),
    );
  });
});
```

## Required Test Categories Per Endpoint

For every new API endpoint, cover all of these:

```markdown
[ ] Authenticated request — happy path, returns expected data and status
[ ] Unauthenticated request — returns 401
[ ] Unauthorized role — returns 403
[ ] Invalid input / validation failure — returns 400 with field errors
[ ] Resource not found — returns 404
[ ] Concurrent / conflict scenario (if applicable) — returns 409
```

## Test Data Factories

```ts
// Prefer a factory/builder over inline literals so intent is explicit
export function aListRequest() {
  const state = { name: 'Market', changedAt: '2026-11-13T11:00:00.000Z' };
  return {
    withName(name: string) { state.name = name; return this; },
    withChangedAt(changedAt: string) { state.changedAt = changedAt; return this; },
    build() { return { ...state }; },
  };
}
```

## Mocking a Downstream Service

```ts
// Substitute only the boundary you need; keep the rest of the app real
import { vi } from 'vitest';
import { createApp } from './app.js';

const send = vi.fn().mockResolvedValue(201); // replaces the real push service
const app = createApp({ config, db, notifications: { transport: { send } } });
```

## Avoid These Patterns

```ts
// ❌ Tests that depend on execution order — keep each `it` independent
// ❌ setTimeout/sleep to wait for async — await the promise or poll a condition
// ❌ Hardcoded connection strings — use env/config or Testcontainers
// ❌ Tests that make real external HTTP calls — stub the boundary with a Vitest mock
// ❌ Asserting more than one logical concern per test
```
