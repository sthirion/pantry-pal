# Pattern Registry

The agents' record of which coding patterns and libraries this codebase uses, and which
are preferred. Maintained by `@drift` and `.github/scripts/drift/scan-drift.mjs` — it starts
empty and fills itself:

- The **first scan** records every dependency in the project's manifests as `Active`.
- Later scans add new dependencies as `Candidate` for a human decision via `@drift /scan`.
- Patterns are added when `@drift` registers a detector for one (in
  `.github/scripts/drift/drift.config.json`), typically when adopting or deprecating an approach.

The script owns every column except **Status** and **Notes**, which record decisions.
Don't edit between the `drift:` markers by hand except for those two columns.

Last scan: 2026-12-30 (`80aead1`)

## Patterns

<!-- drift:patterns -->
| Pattern | Scope | Status | Files | Occurrences | Oldest use | Newest use | Skills | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /drift:patterns -->

## Libraries

<!-- drift:libraries -->
| Library | Ecosystem | Version | Status | First seen | Notes |
| --- | --- | --- | --- | --- | --- |
| @axe-core/playwright | npm | ^4.14.0 | Active | 2026-12-30 |  |
| @eslint/js | npm | 9.39.1 | Active | 2026-12-30 |  |
| @fortawesome/free-solid-svg-icons | npm | ^7.3.1 | Active | 2026-12-30 |  |
| @hono/node-server | npm | ^2.1.6 | Active | 2026-12-30 |  |
| @pantry-pal/shared | npm | ^0.0.0 | Active | 2026-12-30 |  |
| @playwright/test | npm | ^1.65.1 | Active | 2026-12-30 |  |
| @tanstack/react-query | npm | ^5.108.0 | Active | 2026-12-30 |  |
| @testing-library/jest-dom | npm | ^7.0.1 | Active | 2026-12-30 |  |
| @testing-library/react | npm | ^16.3.3 | Active | 2026-12-30 |  |
| @testing-library/user-event | npm | ^14.6.12 | Active | 2026-12-30 |  |
| @types/better-sqlite3 | npm | ^9.6.0 | Active | 2026-12-30 |  |
| @types/node | npm | ^22.20.5 | Active | 2026-12-30 |  |
| @types/react | npm | ^19.3.0 | Active | 2026-12-30 |  |
| @types/react-dom | npm | ^19.3.0 | Active | 2026-12-30 |  |
| @types/web-push | npm | ^3.6.4 | Active | 2026-12-30 |  |
| @vitejs/plugin-react | npm | ^6.3.0 | Active | 2026-12-30 |  |
| @vitest/coverage-v8 | npm | 5.1.0 | Active | 2026-12-30 |  |
| axe-core | npm | ^4.14.1 | Active | 2026-12-30 |  |
| barcode-detector | npm | ^3.2.5 | Active | 2026-12-30 |  |
| better-auth | npm | ^1.7.20 | Active | 2026-12-30 |  |
| better-sqlite3 | npm | ^13.0.3 | Active | 2026-12-30 |  |
| dexie | npm | ^4.4.7 | Active | 2026-12-30 |  |
| drizzle-kit | npm | ^0.31.11 | Active | 2026-12-30 |  |
| drizzle-orm | npm | ^0.45.4 | Active | 2026-12-30 |  |
| eslint | npm | 9.39.1 | Active | 2026-12-30 |  |
| eslint-plugin-yml | npm | 3.10.0 | Active | 2026-12-30 |  |
| fake-indexeddb | npm | ^6.2.8 | Active | 2026-12-30 |  |
| hono | npm | ^4.13.17 | Active | 2026-12-30 |  |
| i18next | npm | ^27.1.5 | Active | 2026-12-30 |  |
| jsdom | npm | ^31.0.1 | Active | 2026-12-30 |  |
| prettier | npm | 3.6.2 | Active | 2026-12-30 |  |
| react | npm | ^19.3.1 | Active | 2026-12-30 |  |
| react-dom | npm | ^19.3.1 | Active | 2026-12-30 |  |
| react-i18next | npm | ^18.0.2 | Active | 2026-12-30 |  |
| react-router | npm | ^8.5.1 | Active | 2026-12-30 |  |
| sharp | npm | ^0.35.6 | Active | 2026-12-30 |  |
| typescript | npm | 5.9.3 | Active | 2026-12-30 |  |
| typescript-eslint | npm | 8.46.4 | Active | 2026-12-30 |  |
| uuid | npm | ^11.1.1 | Active | 2026-12-30 |  |
| vite | npm | ^8.3.8 | Active | 2026-12-30 |  |
| vitest | npm | 5.1.0 | Active | 2026-12-30 |  |
| web-push | npm | ^4.0.0 | Active | 2026-12-30 |  |
| zod | npm | ^4.6.7 | Active | 2026-12-30 |  |
| zxing-wasm | npm | 3.1.8 | Active | 2026-12-30 |  |
<!-- /drift:libraries -->

## Columns

| Column | Meaning |
| --- | --- |
| Files / Occurrences | Files containing the pattern, and total matching lines, at the last scan. |
| Oldest use / Newest use | Commit dates (UTC, from `git blame`) of the oldest and newest surviving matching lines. A Deprecated pattern with a recent **Newest use** is still being written. |
| Skills | Skills that teach or reference the pattern — the ones to update when it's deprecated. |
| First seen | Date (UTC) of the scan that first found the library. |
| Notes | Decision rationale, replacement, and the tracker story for the migration. |

## Status Legend

- **Candidate** — detected, awaiting a human decision.
- **Active** — the preferred approach; skills teach it.
- **Deprecated** — don't use in new code; `@code-review` flags new uses and a tracker story
  covers updating the skills (and optionally migrating existing code).
- **Removed** — was Deprecated and no longer appears in the codebase (set by the scan).
- **Ignored** — reviewed and deliberately not tracked; not flagged again.
