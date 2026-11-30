# Story Plan: 48 — Favourite items (pinned to the top of a list)

## Branch

`feature/48-favourite-items` (worktree `C:\Users\xbox\dev\pantry-pal-48`, based on origin/main ef20bd4; upstream deliberately unset)

## Role

--dev — explicit flag. Local only: the user has NOT approved push, PR or tracker writes for this run.

## Set-aside changes

none (dedicated new worktree; the main worktree and other worktrees are untouched)

## Context

`.github/memorybank/stories/48/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Full-stack (migration, shared schemas/types, item mutation merge rules, sync, offline store and outbox, list page, item menu).

## Summary

Household members can mark items as favourites from the item menu. Favourites sort first among active items (each group in the current order); crossed-off favourites stay in the crossed-off section. `favorite` merges per field with rename and cross-off; explicit unfavourite ordering and tombstone rules follow the owner decisions in the issue's refined requirements.

## Acceptance Criteria

The authoritative refined supplement in the GitHub issue (preserved in `context.md`) plus the seven original AC. `requirements.md` holds the testable form.

## Assumptions

- The issue's "Proposed design only — not owner-approved" section (metadata representation, retention, timestamp transport, missing-history trigger and status, envelopes, outbox fields, batch mechanism) is implementation design; the implementers choose and document it.
- Overlap with #47 (migrations, shared schemas, sync): keep this branch independently mergeable; migration number and drizzle journal will collide and need renumbering at merge.
- No local E2E run (the parent serialises E2E later). No push, PR or tracker writes.
- Scope: full-stack (determined from the issue).
- Requirements Should Fix (logged, not blocking): add short BDD scenarios for AC-1 tombstoned migration rows, AC-3 rejected toggle to review, AC-4 no-favourites list, AC-13 explicit boolean upsert; AC-7 negative needs an observable (non-2xx and no receipt stored); AC-15 name the announcement mechanism; AC-10 state which side detects missing ordering information; AC-11 negative wording 'every item deleted or visible and clearable'.
- Tooling note: dedicated editing tools (replace_string_in_file / multi_replace_string_in_file) are required for file edits; shell and remote writes are prohibited.
- Implementation design is documented in `design.md` (storage `list_item.favorite` + `favorite_intent_at` LWW register; `favoriteChangedAt` on the item mutation; missing history = existing 409 BASE_VERSION_EXPIRED; Clear reuses delete-batch in chunks of 500; Dexie v4).
- OWNER DECISION (approved, implemented in the backend): matching changes and changes to independent fields need no review. Opposing favourite intents resolve automatically by timestamp: the later wins, and unfavourite wins exact ties, in either arrival order. Neither the winning nor the losing ordered intent goes to review; missing ordering information still does, and other actual conflicts (differing overlapping name or crossed-off) are preserved. `requirements.md` and `design.md` carry the updated rules. The frontend must treat a superseded favourite as a normal confirmation, not a review item.

## Implementation Notes

### Backend

- Migration for `items.favorite` plus whatever ordering metadata the design needs; schema, mutation merge rules (own field), sync responses and tombstones, validation.

### Frontend

- Offline store (Dexie) and outbox, item menu toggle with star and accessible text, items view ordering, list page.

## Test Strategy

- Unit tests: shared schemas, mutation/merge rules, sync service, outbox, itemsView, components.
- Integration tests: QE phase (`--qe`), not in this run.
- E2E tests: pending, QE phase.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Data model, default and migration; AC-2 Validation accepts booleans only; AC-3 Toggle favourite from the item menu; AC-4 Ordering of favourites; AC-5 Favourite merges independently with rename and cross-off; AC-6 Same-field conflicts and stale equal-value requests; AC-7 No-op rules and ordering metadata; AC-8 Offline persistence and replay; AC-9 Cross-device ordering of favourite intents; AC-10 Missing ordering information is never applied or silently discarded; AC-11 Clear removes every crossed-off item in batches of at most 500; AC-12 Tombstones, late updates and re-adding; AC-13 Legacy upsert omission; AC-14 Authentication and authorization; AC-15 Accessibility and keyboard use; AC-16 Design choices are documented, not assumed
- Test Awareness Matrix: Required - Unit (backend, shared, frontend), Migration, API integration (QE phase), E2E (QE phase, not run locally), Negative and boundary, Offline/sync, Accessibility, i18n, Role-based authorization. Recommended - Security. N/A - Performance.
- Tracker update: Not needed (the issue already carries the refined supplement; no tracker write approved)

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. @requirements → @requirements-review
2. @code-backend, then @code-frontend → @code-review + @test-review (unit) in parallel
3. Stop before push/PR (dev draft PR not approved)

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[ ] Draft PR created
[x] Integration tests written
[x] E2E tests written
[x] Code reviewed (test code)
[ ] Test cases registered (or skipped)
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| requirements | 1 | 3 | REFINE | @requirements-review | Must Fix: AC-15 focus target, Clear batch-count scenarios, AC-12 negative overstated |
| requirements | 2 | 4 | APPROVE | @requirements-review | Should Fix items logged in Assumptions |
| implementation | 1 | 3 | REFINE | @code-review | Must Fix: favourite ordering depended on arrival order when two devices share a base revision (item-rules.ts mergeChanges: a register-winning intent became a conflict when the field changed since base). Resolved by the owner decision: backend and frontend fixes applied. |
| implementation | 2 | 3 | REFINE | @code-review | Remaining frontend recovery/sync conflict arm could record a favourite conflict for review. Removed by the frontend implementation. |
| implementation | 3 | 5 | APPROVE | @code-review | Owner-approved ordering and settlement behavior verified; no must-fix findings. |
| implementation | 1 | 4 | APPROVE | @test-review (unit) | Initial unit gate. Should Fix items were tracked, and later winning/loss acknowledgment and no-review coverage were added. |
| implementation | 2 | 5 | APPROVE | @test-review (unit) | Backend and frontend unit coverage approved. |
| tests | 1 | 5 | APPROVE | @test-review (integration) | Integration coverage for timestamps, ties, arrival order, stale equal values, independent fields, tombstones and deleted 404s. |
| tests | 1 | 5 | APPROVE | @test-review (E2E) | 90 repeated browser executions passed; tombstone/re-add and keyboard/axe gaps closed. |