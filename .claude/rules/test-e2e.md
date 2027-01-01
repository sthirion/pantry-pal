---
paths:
  - "**/*E2ETests*/**"
---

# E2E Test Conventions

## Test Naming

Use descriptive test names that reflect the user journey being tested.
Tag every test with the environments it should run in:

| Tag | Environments |
| --- | --- |
| `@TEST` | CI test environment |
| `@QA` | QA environment |
| `@UAT` | UAT environment |
| `@PROD` | Production smoke tests |

Destructive or write tests must NOT carry `@PROD`.

## Required Coverage Per Feature

```markdown
[ ] Happy path — user can complete the primary action end-to-end
[ ] Auth boundary — unauthenticated user is redirected to login
[ ] Error state — server error or validation failure shows user-friendly message
[ ] Accessibility — page passes an `AxeBuilder` (`@axe-core/playwright`) WCAG 2.1 AA check
[ ] Empty state — collection page with no data shows empty state message
```

## Locators

- Prefer role and label locators (`getByRole`, `getByLabel`); use `data-testid` only when no role or label identifies the element. Never CSS classes.
- Never use `page.waitForTimeout()` — use Playwright auto-waiting with `expect(locator)`.
- Put shared page helpers in modules beside the specs (for example `src/barcode-scanner-page.ts`).

## Authentication

- Sign in with the helpers in `src/journeys.ts` (`signIn`, `openSignedInPage`, the `openPersonaPage` fixture).
- Use persona-based testing with the seeded personas in `server/personas.json`, exported by `src/journeys.ts`.
- For a mocked API, use `test` and its `api` fixture from `src/fixtures.ts`.

## Project Location

See `.github/project-config.md` for the E2E test project location.

> For full patterns, page helpers, sign-in helpers, and environment tags, see `.claude/skills/test-e2e-patterns/SKILL.md`.
