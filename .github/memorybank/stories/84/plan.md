# Story Plan: 84 — Scan a product to add it or cross it off

## Branch

`feature/84-scan-to-add-or-cross-off`

## Role

--full — set from the command flag

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 84` (seven modified `.github/agents/*.agent.md` files) — restored when the run ends

## Context

`.github/memorybank/stories/84/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend only (Shared types unchanged: the server never imports `OutboxMutation`; `putBarcode` goes into the frontend `QueuedMutation` in `outbox.types.ts`) — every server endpoint needed already exists (`PUT /api/barcodes/:barcode`, `GET /api/sync`, `POST /api/suggestions/preserve-batch`); the gaps are client-side: device setting, header icon, scan-outcome logic, offline queueing of pairings and scan-saved names. No integration tests (Unit Backend not applicable per Phase 1).

## Summary

A header scanner icon (enabled by a per-device setting on Settings > Scanner, off by default) opens the barcode scanner. With a list open a scan adds, crosses off or restores the paired item; with no list open it saves the name to Manage items. Unknown barcodes prompt for a name and save a household pairing; everything works offline through the existing queue.

## Acceptance Criteria

See the tracker AC in `context.md` (17 criteria); the refined, testable set is in `requirements.md` after Phase 1.

## Assumptions

- Scope not yet determined: depends on whether saving names to Manage items and pairing creation need any backend change beyond the existing registry and sync endpoints.
- "Settings > Scanner" page and its "Test the scanner" button already exist (`pages/SettingsPages.tsx`); the switch is added there.
- Per-device setting is stored locally on the device (not synced).
- #85 is closed and folded into this story; its scan button next to AddItemForm is replaced by the header icon.

### Open questions (from phase 1 attempt 2, verbatim)

1. Is last write wins acceptable when two devices pair the same unknown barcode with different names? Assumed yes (AC-24).
2. Should the list scroll to or highlight the affected item after a scan? Assumed no.
3. Should the enabled icon also require `getUserMedia` support? Assumed the existing camera-problem state is enough.
4. Should turning the setting off keep the greyed icon or remove it? Assumed greyed.
5. Should "already saved" cover list-only names (ASSUMPTION-8), or only Manage-items-saved names? (attempt 3 folded this into ASSUMPTION-8)
6. Where the dismissed state of the pairing-rejection alert is stored (must survive reloads) — design choice for implementation (ASSUMPTION-9).

Attempt 3 (Should Fix wording pass) also settled: AC-24 server behavior is already covered by `src/pantry-pal/src/api.barcodes.spec.ts`, so no new integration spec; the `putBarcode` outbox entry carries a `previous` field for revert; the pairing-rejection alert is persistent and dismissible.

## Implementation Notes

### Backend

None. Existing `PUT /api/barcodes/:barcode`, `GET /api/sync` and `POST /api/suggestions/preserve-batch` are reused unchanged.

### Frontend

- Setting: `scannerEnabled` (default false) in `devicePreferences.ts`; switch on `ScannerSettingsPage` (keep "Test the scanner"); react to `storage` events; blocked storage → off + `role="alert"` on enable.
- Header icon in `AppShell.tsx`, left of the profile avatar: `aria-disabled` when off; disabled message (`role="status"`, link to `/settings/scanner`, 5 s timer pausing on hover/focus, Escape, no stacking).
- Scanner flow: `BarcodeScanner` in repeat mode; lookup via `useBarcodeLookup` / `db.barcodes`; unknown → name prompt (labelled, `matchSuggestions`, focus trap, 1–200 chars); scans during prompt ignored with `scanner.promptOpen`.
- Outcomes: list open → add / cross off / restore through `saveItem` / `queueItemUpdate` (`services/mutations.ts`), matching on `nameKey`; no list open → `db.preservedNames` with `source: 'scanned'`, "already saved" via `readKnownNames()`.
- Offline: `putBarcode` kind in `outbox.types.ts` `QueuedMutation` carrying `previous`; replay branch in `sync-engine.ts` (4xx revert + persistent dismissible `role="alert"` in the `AppShell` recovery area; 401/408/429/5xx existing behavior); enqueue pairing before the item entry.
- All strings in `i18n/en.ts`.
- Remove nothing from `AddItemForm`; add no scanner control there.

## Authorization

Pairing writes and saved names use the session household (`meta.householdId`, `X-Pantry-Household`); no household → nothing written, no request.

## Test Strategy

- Unit tests: setting persistence, header icon states and disabled-message timer, scan outcome rules (add / cross off / restore / save name / duplicate name), unknown-barcode prompt and cancel.
- Integration tests: only if backend changes are needed.
- E2E tests: enable setting, scan with list open (add, cross off, restore), scan with no list open, unknown barcode prompt, offline scan, axe checks.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Default off; AC-2 Disabled message; AC-3 Message dismissal; AC-4 Enable without reload; AC-5 Per device; AC-6 "Test the scanner" unchanged; AC-7 Replaces #85; AC-8 Add; AC-9 Cross off; AC-10 Restore; AC-11 Matching by `nameKey`; AC-12 No list open; AC-13 Already saved; AC-14 Known barcode; AC-15 Unknown barcode; AC-16 Cancel; AC-17 Repeat scanning; AC-18 Offline; AC-19 Errors; AC-20 Typing unchanged; AC-21 i18n; AC-22 Accessibility; AC-23 Tests; AC-24 Replay idempotency; AC-25 Scan order and partial failure
- Test Awareness Matrix: Required — Unit (Frontend, Vitest), E2E (Playwright), Accessibility (axe in E2E + Vitest roles), i18n (Vitest), Offline/Sync (Vitest + E2E happy offline path), Role-Based/Authorization (Vitest), Security (Vitest); Recommended — API Integration (one spec for AC-24), Performance; N/A — Unit (Backend)
- Tracker update: Needed — Applied (2026-12-04, approved by the user at Checkpoint 1 with all assumptions and open-question defaults accepted)

Full text: `requirements.md` in this folder. Keep only this summary here.

### Reuse (from phase 1)

- `useBarcodeLookup` + `db.barcodes` (lookup), `BarcodeScanner` repeat mode, `saveItem` / `queueItemUpdate` in `services/mutations.ts` (add / cross off / restore), `db.preservedNames` queue + `POST /api/suggestions/preserve-batch` (save to Manage items), `readKnownNames` (already-saved check), `devicePreferences.ts` (setting), `AppShell.tsx` (header), `ScannerSettingsPage` (switch), `i18n/en.ts` (only locale).
- Gaps: `savePairing` is online-only — add a `putBarcode` kind to frontend `QueuedMutation` (`outbox.types.ts`) with a replay branch in `sync-engine.ts`, enqueued before the dependent item entry; add `'scanned'` to `PreservedName.source` in `db.ts` (local-only, no Dexie schema bump); `DevicePreferences.scannerEnabled` default false.

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `requirements` — refine AC into `requirements.md`; gate `requirements-review`
2. `code-frontend` — app code + Vitest unit tests; gate `code-review` + `test-review` (unit) in parallel
3. `test-e2e` — Playwright E2E incl. axe; gate `test-review` (E2E) + `code-review` (test code) in parallel
4. Test-case registration (Human Checkpoint 6)
5. `pr-create` — ready PR

All subagents run with model `sonnet` (user request).

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] E2E tests written
[x] Code reviewed (test code)
[x] Test cases registered (or skipped) — skipped: GitHub tracker has no test-case concept (`tracker.mjs testcase create` exit 5); 15 cases drafted in `tracker-testcases-e2e.json`, traced in `scan-to-add.spec.ts`
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer                 | Notes |
| -------------- | ------- | ------ | ------- | ------------------------ | ----- |
| requirements   | 1       | 3      | REFINE  | @requirements-review     | Must Fix: AC-17 ambiguous (ignore vs queue); AC-18 replay-4xx outcome and ordering vague; Required matrix rows lack test level; negative cases missing on AC-4/5/6/8-11/14/20; missing BDD error scenarios |
| requirements   | 2       | 4      | APPROVE | @requirements-review     | All attempt-1 Must Fix resolved. Should Fix (AC wording/testability): AC-4 unreachable negative; AC-24 integration level Recommended only; AC-3/16/21-23 negatives; BDD gaps (setting off while scanning, over-length name, tombstoned pairing, localStorage throws, idempotency); AC-18 alert persistence and prior-row storage; AC-19 vs AC-25 clarification |
| requirements   | 3 (extra pass, not re-gated) | — | — | @requirements | Should Fix wording pass per step 7; human reviews at Checkpoint 1 |
| implementation | 1       | 4      | APPROVE | @code-review             | frontend impacted 1849/1849 PASS, lint PASS, audit PASS; coverage not measured (no coverage block in frontend runner config). Should Fix: prompt closes and loses typed name on save failure (`ScanSession.tsx:103-105`); comment on best-effort `flush().catch` (`scanOutcome.ts:178`); confirm `mode="continuous"` is the repeat mode |
| implementation | 1       | 3      | REFINE  | @test-review (unit)      | Must Fix: security tests (path-traversal barcode, XSS name as text); scanned-name 4xx → review + drain on 200, rejected pairing leaves name saved. Should Fix: restore-failure, focus return, no-fetch assertion, raw-key checks, no-op ternary in sync-engine.barcode test |
| implementation | 2       | 5      | APPROVE | @code-review             | All attempt-1 items resolved; impacted 1849/1849 PASS, lint PASS, audit PASS |
| implementation | 2       | 4      | APPROVE | @test-review (unit)      | All attempt-1 Must Fix resolved. Should Fix: assert the preserve-batch retry body carries the same name; keep the no-household test's suggestions-GET filter in step |
| tests          | —       | —      | —       | @test-e2e (finding)      | E2E (`scan-to-add.spec.ts`, 17 tests × chromium/webkit, 34/34 on final run) found an AC-13 app defect: a scan-saved name is not "already saved" after its preservedNames row drains (suggestions cache only refreshed on mount). Routed to @code-frontend; the fix is reviewed by the phase 4 @code-review (non-test change). AC-17 scan-during-prompt stays unit-only (decision by @story). |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E)   | E2E `--repeat 3` verified in run.log: 108 passed (18 tests × 2 projects × 3), no flaky. Should Fix: focus-return assertion after prompt close (AC-22); no wide split-layout scan in E2E (ASSUMPTION-3); AC IDs missing from spec test titles; AC-20 negative not exercised; role assertions read via data-testid; AC-7 selector tied to icon name |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Also reviewed the phase-4 AC-13 app fix in `sync-engine.ts`: correct. impacted 1849/1849 PASS, lint PASS. Should Fix: assert `aria-disabled` before each forced click; 5 s auto-close wait costs ~5 s per browser. Consider: per-name non-added `preserve-batch` statuses still upsert locally (unverified) |
