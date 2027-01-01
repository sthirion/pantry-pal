---
name: test-e2e-patterns
description: "Playwright E2E test patterns — authentication, page helpers, persona-based testing, and environment tagging. Use when writing end-to-end tests."
---

# Skill: Playwright E2E Test Patterns

Read this skill when writing Playwright E2E tests. It covers authentication, page helpers, persona-based testing, and environment tagging.

Specs live in `src/pantry-pal.E2ETests/src/`; the paths below are relative to `src/pantry-pal.E2ETests/`. There are two kinds of spec:

- **Journey specs** use `src/journeys.ts` and talk to the real API, seeded by `server/start.mjs`.
- **Mocked-API specs** use `src/fixtures.ts`, which answers `/api` in the browser.

## Test Structure

```typescript
import {
  createList,
  expect,
  openList,
  sam,
  signIn,
  test,
  uniqueName,
} from "./journeys.js";

test.describe("List management @TEST", () => {
  test("sam can create and open a list", async ({ page }) => {
    // Given
    const name = uniqueName("Weekly");
    await signIn(page, sam);

    // When
    await createList(page, name);
    await openList(page, name);

    // Then
    await expect(page.getByRole("heading", { name })).toBeVisible();
  });
});
```

## Page Helpers

Shared page actions are plain functions. General journey actions (`createList`, `openList`, `addItem`, `crossOff`, ...) are in `src/journeys.ts`. Helpers for one screen go in a module beside the specs, such as `src/barcode-scanner-page.ts`.

```typescript
import { expect } from "@playwright/test";
import {
  mockedTest,
  openScanner,
  openScannerScreen,
  scanner,
} from "./barcode-scanner-page.js";

mockedTest("the scanner opens from its settings screen", async ({ page }) => {
  await openScannerScreen(page);
  await openScanner(page);

  await expect(scanner(page).dialog).toBeVisible();
});
```

Prefer role and label locators (`getByRole`, `getByLabel`). Use `getByTestId` only when no role or label identifies the element.

## Authentication — Sign-in and Personas

When **E2E authentication** in `.github/project-config.md` is `none`, skip this section and **Persona-Based Testing**: no personas, storage states or auth helpers.

The seeded users are in `server/personas.json`. `src/journeys.ts` exports them and the sign-in helpers:

| Export | Use |
| --- | --- |
| `sam`, `alex` | The two members of household A |
| `jo` | A member of another household |
| `pat` | Alone in household C, for tests that seed large lists |
| `syncPair(testInfo)` | `sam` and `alex` of a household only this worker uses |
| `emptyStatePersona(testInfo)` | A user whose household no test writes to |
| `signIn(page, persona)` | Signs in through the sign-in form |
| `openSignedInPage(browser, persona, options)` | Opens a separate signed-in browser context; the caller closes it |
| `openPersonaPage`, `openAlexPage` | Test fixtures that open and close that context for you |

## Persona-Based Testing

```typescript
import {
  addItem,
  crossOffButton,
  expect,
  jo,
  openList,
  sam,
  startWithList,
  syncPair,
  test,
} from "./journeys.js";

test("alex sees an item sam adds", async ({ page, openPersonaPage }, testInfo) => {
  const pair = syncPair(testInfo);
  const name = await startWithList(page, pair.sam);
  const alexPage = await openPersonaPage(pair.alex);
  await openList(alexPage, name);

  await addItem(page, "Oat Milk");

  await expect(crossOffButton(alexPage, "Oat Milk")).toBeVisible();
});

test("another household does not see sam's list", async ({
  page,
  openPersonaPage,
}) => {
  const name = await startWithList(page, sam, "Private");

  const joPage = await openPersonaPage(jo);

  await expect(joPage.getByRole("link", { name })).toHaveCount(0);
});
```

## Mocked API

`test` from `src/fixtures.ts` provides the `api` fixture. The mock is installed only when a test names `api`. Change `api.signedIn`, `api.writeStatus` or `api.networkDown` to steer it. These specs block the service worker.

```typescript
import { expect, openMarketList, test } from "./fixtures.js";

test("the market list shows its items @TEST", async ({ page, api }) => {
  void api;

  await openMarketList(page);

  await expect(
    page.getByRole("button", { name: "Restore bread" }),
  ).toBeVisible();
});
```

## Environment Tags

Tag every test with the environments it should run in:

| Tag     | Environments           |
| ------- | ---------------------- |
| `@TEST` | CI test environment    |
| `@QA`   | QA environment         |
| `@UAT`  | UAT environment        |
| `@PROD` | Production smoke tests |

Destructive or write tests should NOT have `@PROD`.

## Test Data

The journey server's database is shared by parallel tests. Create your own data with `uniqueName(prefix)`, and seed many items through the real API with `seedItems(page, items)`.

```typescript
const name = await startWithList(page, sam, "Seeded");
await seedItems(page, [{ name: "Oat Milk" }, { name: "Bread", crossedOff: true }]);
```

## Required Scenarios Per Feature

```markdown
[ ] Happy path — user can complete the primary action end-to-end
[ ] Auth boundary — unauthenticated user is redirected to login
[ ] Error state — server error or validation failure shows user-friendly message
[ ] Accessibility — page passes an `AxeBuilder` WCAG 2.1 AA check
[ ] Empty state — collection page with no data shows empty state message
```

## Accessibility Check Pattern

```typescript
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures.js";

test("sign-in screen passes WCAG 2.1 AA @TEST", async ({ page, api }) => {
  api.signedIn = false;
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  expect(results.violations).toEqual([]);
});
```

## API + UI Correlation Pattern

```typescript
import {
  addItem,
  expect,
  sam,
  serverItems,
  startWithList,
  test,
} from "./journeys.js";

test("an added item reaches the server", async ({ page }) => {
  await startWithList(page, sam);

  await addItem(page, "Oat Milk");

  await expect
    .poll(() => serverItems(page))
    .toEqual([{ name: "Oat Milk", crossedOff: false }]);
});
```

## Anti-Patterns to Avoid

```typescript
// ❌ Hardcoded waits — use Playwright auto-waiting instead
await page.waitForTimeout(2000);
// ✅ Use: await expect(locator).toBeVisible();

// ❌ CSS selectors — brittle
page.locator(".list-row__name");
// ✅ Use: page.getByRole("button", { name: "Add item" });

// ❌ Tests that depend on execution order
// ✅ Each test sets up its own state independently

// ❌ Shared mutable state between tests
// ✅ Use test.beforeEach() or custom fixtures for isolation
```
