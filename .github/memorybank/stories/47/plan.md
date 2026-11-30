# Story Plan: 47 — Favourite lists (pinned to the top) and list colours

## Branch

`feature/47-favourite-lists-colours` (worktree `C:\Users\xbox\dev\pantry-pal-47`, based on `origin/main` at `ef20bd4`, no upstream set; not pushed)

## Role

--dev — explicit flag. Run limit set by the user: implement and commit locally; no push, no PR, no tracker writes, no local E2E.

## Set-aside changes

none (the user's main worktree and every other worktree were left untouched; this story lives in its own worktree)

## Context

`.github/memorybank/stories/47/context.md` — story text, refined requirements, owner clarification, related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Full-stack (shared contract + API + migration + frontend store/outbox/sync + Lists and list-page UI).

## Summary

Lists gain a household-wide `favorite` flag and a `color` from a fixed palette, changed from the list-page menu, shown on the Lists screen (star, first group, tinted row) and the list-page title area. Changes to different fields of one list merge field by field, online or offline; a same-field overlap keeps the server value and parks the attempted value in "Changes to review".

## Acceptance Criteria

The refined issue (see `context.md`: "Refined requirements" and "Owner clarification") is authoritative:

1. Favourite add/remove from the list-page menu; favourites first with a star, each group keeps the case-insensitive name order (until #49 lands); household-wide, offline-capable, existing and cached rows default to not favourite.
2. Colour from a fixed palette or none from the list menu; tints the Lists row and the list-page title area; none restores the default; household-wide, offline-capable, existing and cached rows default to none.
3. Palette meets WCAG AA text contrast in both themes; colour is never the only cue; keyboard and screen-reader accessible.
4. Concurrent changes to different fields of one list all survive (rename+favourite, rename+colour, favourite+colour); a rejected rename never discards an independently queued favourite or colour change; names and items never lost.
5. Same-field conflicts keep the current server value and keep the attempted value in "Changes to review" across reload; both delivery orders tested.
6. Create/update and sync responses expose `favorite` and `color`; invalid colour is `400 validation_failed` with path `color`; household authorization derived from the session.

## Assumptions

Design decisions taken for this story (the issue leaves the mechanism to design; none is owner-approved beyond the outcomes above, so they are listed for review in the PR):

- D1 Mechanism: lists reuse the item change-set pattern already in the codebase (story #37): `PUT /api/lists/:listId` with a body naming `mutationId`, `baseListRevision`, `changes` is a changed-field mutation; any other body is the legacy upsert. `changes` is a strict object of `name`, `favorite`, `color` (at least one). The server keeps a per-list `list_revision`, a change journal (`list_change`) and idempotency receipts (`list_mutation_receipt`), exactly like `item_change` and `item_mutation_receipt`, with journal pruning in the maintenance service and the same rejection codes (`BASE_VERSION_AHEAD`, `BASE_VERSION_EXPIRED`, `MUTATION_ID_REUSED`).
- D2 Field merge: a changed field overlapping a field changed after the mutation's base revision is a conflict (server value kept, attempted value returned in `conflicts`); every other field applies. Both delivery orders therefore keep both values for different fields.
- D3 Wire: `ShoppingList` gains `favorite: boolean`, `color: ListColor | null` and `listRevision: number` (merge base, not a sync cursor). `color` is a lower-case palette key or `null`. Omitted means unchanged in every request.
- D4 Legacy `PUT {name, changedAt}` stays valid for create and for older cached clients: it creates, or renames with the existing last-write-wins rules. For a deleted or unknown id, it remains only the legacy create/rename upsert and may follow today's tombstone restoration/create behavior; it must not enter changed-field mutation dispatch or mutation conflict/replay/journal merge. `favorite` and `color` are accepted on it as optional validated fields (create: initial values; existing list: applied only if the request is not stale). A legacy rename that changes the name records a journal entry for `name` and bumps `list_revision`, so mutations based on an older revision see the overlap.
- D5 `updatedAt` keeps meaning "last rename, create or delete": a favourite or colour change advances `version` and `list_revision` but not `updatedAt`, so it cannot make an older legacy rename or a delete look stale. The delete rule is unchanged.
- D6 Deletion races: a changed-field mutation for a deleted or unknown list is `404`; delete wins and the client drops the queued mutation, creates no review entry, and does not revive or recreate the tombstone by favorite/color/name field mutation. A legacy `PUT {name, changedAt}` remains the legacy create/rename upsert and keeps today's behaviour; integration tests must cover deleted-id 404 for changed-field mutation and legacy create/rename classification separately.
- D7 Mixed requests: one mutation is atomic. A duplicate-name rename (`409 name_taken`) rejects the whole mutation, so the client queues one mutation per changed field; a rejected rename therefore never touches a separately queued favourite or colour edit.
- D8 Client: `saveList` queues a changed-field `updateList` mutation for a server-known list and the existing `putList` for new lists (a local-only list folds favourite or colour into its queued create). A blocked or rejected list edit only stops later queued edits of the same list and field, not other fields. Conflicts and `BASE_VERSION_AHEAD`/`BASE_VERSION_EXPIRED` persisted review entries use a new Dexie store `listConflicts` (Dexie version 5, because #48 already uses v4; this upgrade also clears the sync cursor so cached rows get `listRevision`). At most one entry is kept per list and field. Each entry shows on the Lists screen and affected list page, survives reload, and exposes keep/discard or retry/discard behavior as applicable. Conflict entries use "Keep current" and "Use my value"; base revision entries use "Retry" from the current base with a new mutation id and "Discard".
- D9 Cached rows without the new fields are read as `favorite: false`, `color: null`, `listRevision: 1`.
- D10 Ordering: favourites first, then the others; inside a group the existing `compareListNames`. The group comparator sits in `listsView` so #49 can swap the in-group order. No empty group or heading when all or none are favourites.
- D11 Palette (proposal pending human review, not owner-approved): six keys (`red`, `orange`, `green`, `teal`, `blue`, `purple`) plus "No colour"; text names in `en.ts`; tint tokens per theme in `theme.css`; exact tint 1.2:1 against `--color-surface` for rows and `--color-bg` for the title area. Proposed light-mode values: red `#F8DADA`, orange `#F8E7CC`, green `#DAEBDD`, teal `#D4EBE8`, blue `#DCE6F8`, purple `#E6DDF4`. Proposed dark-mode values: red `#4A2929`, orange `#4A3927`, green `#29402F`, teal `#29403E`, blue `#29384A`, purple `#3C2F4A`. Contrast pairs and distinctness are asserted in `theme.test.ts`; computed colours are verified in a browser. The selected state is shown with a check mark and the colour name; forced-colours uses system colours.

## Coordination Decisions

- #47 uses SQL migration `0006` because #48 already owns `0005`.
- #47 uses Dexie version `v5` because #48 already uses `v4`.
- Keep the stories independently mergeable. Renumber migration or Dexie versions only if the actual merge order requires it.
- Preserve owner rules: same-field conflict review, different-field merge, rejected rename independence, offline behavior, palette/a11y behavior, delete and base-revision behavior.

## Implementation Notes

### Backend

- Migration `0006` after `0005` (Drizzle migration plus snapshot and journal entry): `shopping_list.favorite` integer not null default 0, `color` text null, `list_revision` integer not null default 1, `pruned_through_list_revision` integer not null default 0; tables `list_change` and `list_mutation_receipt`. #48 already owns `0005`, so #47 keeps 0006 and renumbers only if merge order requires it.
- Shared: palette array and `ListColor` type, `listColorSchema`, `listChangesSchema`, `listMutationBodySchema`, extended `putListBodySchema`, `ListField`, `ListMutationConflict`, `ListMutationResponse`, rejection codes reused, `ShoppingList` fields.
- `list-service` split like the items: `list-rules`, `list-journal`, `list-mutation`; `routes/lists.ts` dispatches mutation versus legacy; `sync-service`/`toShoppingList` expose the new fields; household authorization unchanged (403 other household, 401 no session).

### Frontend

- `listsView` grouping, `ListRow` star and tint, `ListTitleBar` menu items (Add to / Remove from favourites, colour group with No colour), tinted title area and a star by the title, `ItemsPage`/`ListsPage` wiring, `mutations.ts`/`outbox`/`sync-engine` for `updateList`, `listRecovery` (parse, settle, conflicts, blocked edits), `listConflicts` store, `ListRecovery` component, i18n strings, `theme.css` tokens, global styles and forced-colours.

## Test Strategy

- Unit tests (dev phase): shared schemas, list rules/journal/mutation service, routes, listsView, mutations/outbox/sync-engine, listRecovery, components, theme contrast.
- Integration tests (QE phase, `--qe`): `api.lists.spec.ts`, `api.sync.spec.ts` field-level scenarios, isolation, invalid colour, legacy compatibility.
- E2E tests (QE phase, serialized by the parent): favourites and colour journeys, two-device field merge, same-field conflict in both orders, offline sync, accessibility and forced colours.

## Requirements (from phase 1)

- Acceptance criteria: finalized in this document for AC-1 to AC-31
- Test Awareness Matrix: finalized in this document
- Tracker update: Not needed (the refined AC and owner clarification are already on the issue; no tracker writes are approved)

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `@requirements` — formalise AC, BDD scenarios and the Test Awareness Matrix against the refined issue and design decisions D1-D11; gate `@requirements-review`.
2. `@code-backend` — migration, shared contract, services, routes, backend unit tests.
3. `@code-frontend` — store, outbox, sync, UI, frontend unit tests.
4. Gate: `@code-review` (gate mode) and `@test-review` (unit) in parallel.
5. Local commits only. Draft PR, push and tracker writes are not approved: stop.

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] Integration tests written
[x] E2E tests written
[x] Code reviewed (test code)
[ ] Draft PR created <- not approved for this run (no push, no PR)

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| requirements   | 2       | 5      | APPROVE | @requirements-review | Owner outcomes and design proposals are complete and testable. |
| implementation | 3       | 5      | APPROVE | @code-review         | Backend, frontend, migration, offline sync and UI complete. |
| implementation | 3       | 5      | APPROVE | @test-review (unit)  | Mutation, outbox, sync, recovery, component, theme and database coverage complete. |
| integration    | 1       | 4      | APPROVE | @test-review         | Migration, field merge, conflicts, replay, legacy, delete and auth covered. |
| E2E            | 1       | 5      | APPROVE | @test-e2e/@test-review | 74 repeated browser executions passed; accessibility and forced-colours defects fixed. |