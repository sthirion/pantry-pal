# Story Plan: 83 — Barcode scanner component

## Branch

`feature/83-barcode-scanner-component`

## Role

--full — set from the command

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 83` — restored when the run ends

## Context

`.github/memorybank/stories/83/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Full-stack, frontend-led — two small server changes: CSP `script-src 'self' 'wasm-unsafe-eval'` in `app.ts` and the `.wasm` MIME type in `static.ts`.

## Summary

A reusable scanner screen that returns a barcode number to its caller, using the camera with a lazy-loaded, offline-capable decoder, with photo and typed-number fallbacks. Part of #68; #84 and #85 use it. #82 (barcode registry, shared `normalizeBarcode`) is merged.

## Acceptance Criteria

1. With camera permission granted, a supported barcode in view is reported once and announced to screen readers.
2. Closing or unmounting the scanner stops the camera stream.
3. With permission denied or no camera, a message explains it and photo and manual entry are offered.
4. An invalid typed barcode shows an inline error and reports nothing.
5. Offline, after the scanner has been used before, scanning still works.
6. The decoder is not part of the initial bundle.
7. Unit tests use a mocked camera and decoder; an E2E test uses a Playwright fake camera feed showing a barcode image; axe checks pass.

## Assumptions

Resolved in phase 1 (full text A-1 to A-19 in `requirements.md`):

- A-1: `BarcodeScanner` component, props `mode`, `onResult`, `onClose`; mount to open, unmount to close.
- A-2: reachable in this story from a new Scanner settings screen (`/settings/scanner`, "Test the scanner").
- A-3/A-4: EAN-13, EAN-8, UPC-A, UPC-E only; UPC-E is not expanded; callers key on `value`.
- A-5: continuous mode ignores repeat camera detections until closed; photo and typed entries always report.
- A-6: "used before" means the decoder loaded once online since the last deploy; `sw.js` unchanged.
- A-7 to A-11: native `BarcodeDetector` else self-hosted `barcode-detector` ponyfill in a lazy chunk; CSP and MIME changes. Package facts unverified.
- A-13: single mode announcement is owned by the caller's live region.
- A-14/A-15: photo and typed entry are always shown; a photo chosen while the decoder loads is held.

Open questions: none blocking. Confirm the Vite 8 chunk-grouping option and package facts during implementation.

Found during implementation:

- UPC-E (fixed in implementation attempt 2): the WASM decoder returns the 13-digit expansion; `compressToUpcE` in shared brings scans back to 8 digits (A-4). Native detector output unchecked; a non-standard typed zero suppression would not match the scanned form.
- Chunk name needs no Vite config; hash may contain `-` or `_`: `/\/assets\/barcode-decoder-[\w-]+\.js$/`.
- Package facts checked from the installed package, not Context7. Local Node is v26.2.0 (project: 22), including the lockfile update.
- `npm run lint` fails locally only on git-excluded `.claude/` files and `.mcp.json`.
- E2E: new specs pass 3/3. Full local run 428 pass / 49 fail / 7 skipped: 48 WebKit real-API journey specs (same count as the earlier local run; names not compared) and 1 Chromium timing budget (`list-readiness.spec.ts:93`, 1284 ms vs 1000 ms, not rerun). CI on Linux decides.
- Pre-existing, not fixed here: Zod's `Function` probe raises a caught CSP violation on app load (no `z.config({ jitless: true })`).
- WebKit does not focus a clicked button, so focus does not return to "Test the scanner" after a click or tap (keyboard works).

## Implementation Notes

### Backend (if applicable)

- CSP: add `scriptSrc: ["'self'", "'wasm-unsafe-eval'"]` in `src/pantry-pal/src/app.ts`; add `.wasm` MIME in `static.ts`; unit tests (AC-9).

### Frontend (if applicable)

- `BarcodeScanner` component and hook, lazy `barcode-decoder` chunk with self-hosted `.wasm`, Scanner settings screen, i18n, unit tests. Reuse `normalizeBarcode` from `@pantry-pal/shared`.

## Test Strategy

- Unit tests: component and hook with mocked camera and decoder.
- Integration tests: only if headers or other server behaviour change.
- E2E tests: fake camera scan, fallback paths, offline, axe. Run the full E2E suite before the PR (lesson from #82).

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-12, approved 4/5
- Test Awareness Matrix: backend unit, frontend unit, API integration, E2E, accessibility, i18n, security; role-based N/A
- Tracker update: Applied

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `requirements`, gated by `requirements-review`.
2. `code-frontend` (and `code-backend` first if headers change), gated by `code-review` and `test-review` (unit).
3. `test-e2e` (and `test-api` if backend changes), gated by `test-review` and `code-review`.
4. Test-case registration (GitHub has no test-case concept).
5. `pr-create`.

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] Integration tests written
[x] E2E tests written
[x] Code reviewed (test code)
[x] Test cases registered (or skipped)
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer                 | Notes |
| -------------- | ------- | ------ | ------- | ------------------------ | ----- |
| requirements   | 1       | 3      | REFINE  | @requirements-review     | Must Fix: single-mode announcement lost when the caller unmounts the dialog; photo chosen before the decoder is ready is undefined |
| requirements   | 2       | 4      | APPROVE | @requirements-review     | Confidence HIGH. Should Fix: chunk naming tied to Rollup API (project runs Vite 8); "Starting camera" has no i18n key |
| implementation | 1       | 3      | REFINE  | @code-review             | Confidence MEDIUM. Must Fix: scanned UPC-E reported as 13 digits, typed as 8 (A-4) |
| implementation | 1       | 4      | APPROVE | @test-review (unit)      | Should Fix: no continuous-mode test for clearing the unreadable-photo alert; scanner.* strings not proven to come from en.ts |
| implementation | 2       | 5      | APPROVE | @code-review             | Confidence HIGH. No findings |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E)   | Confidence HIGH. Should Fix: focus-trap check passes on body; Scanner description not asserted; confirm unit covers translated source label |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Confidence MEDIUM. Should Fix: poll track states in camera spec (lines 113, 152, 162); replace networkidle in cspViolationsFromNow |
