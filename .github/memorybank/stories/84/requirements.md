# Requirements: 84 — Scan a product to add it or cross it off

Tracker: <https://github.com/sthirion/pantry-pal/issues/84> (part of #68; folds in the closed #85)

Revision: attempt 3 (wording pass after approval). AC-1 to AC-25 keep their IDs; no renumbering, no scope change.

## Scope

**Frontend only. No backend change and no Shared change.**

Reason: every server behavior already exists. The remaining work is a per-device setting, a header icon, a scan-outcome orchestrator, and two offline queue paths that are missing on the client.

Verified in code:

- `OutboxMutation` (`pantry-pal.Shared/src/types.ts`) is a type only. Nothing under `src/pantry-pal/src` (the server) imports or validates it; the server validates request bodies with the Zod schemas on each route. The client-side union `QueuedMutation` (`Frontend/src/services/outbox.types.ts`) already extends `OutboxMutation` with client-only kinds (`updateItem`, `moveList`, `transferItem` and others). The new `putBarcode` kind therefore goes into `QueuedMutation` in `outbox.types.ts`, and Shared is untouched.
- `PreservedName.source` (`Frontend/src/services/db.ts:42`) is `'deleted-list' | 'item-not-added' | 'unsynced-item'` and is local only: `flushPreservedNames` sends only `{id, name}` to `preserve-batch`. The new scan source is a change to the `PreservedName` union in `db.ts` (for example `'scanned'`), not to Shared. `source` is not a Dexie index, so no schema version bump is needed.
- Unknown source handling: `PreservedNames.tsx` and `usePreservedNames` branch only on `source === 'item-not-added'` (notice and dismiss, kept after save). Every other source, including a new `'scanned'`, takes the generic path: shown while `pending` or `review` only, deleted from `db.preservedNames` after a successful flush, and offered the retry and cancel controls in `review`. `'scanned'` needs no new branch there.

| Behavior | Existing path to reuse | Gap |
| --- | --- | --- |
| Look up a scanned code | `useBarcodeLookup` (local Dexie `db.barcodes`, never networks), `normalizeBarcode` (Shared) | None |
| Read a code | `BarcodeScanner` (`mode: 'repeat'`, `onResult`, `onClose`), `useBarcodeScanner` | None |
| Create a pairing | `PUT /api/barcodes/:barcode` (`routes/barcodes.ts`, `BarcodeService.put`; household from session, header `X-Pantry-Household`) | `savePairing` in `services/barcodePairings.ts` is online only. Add a `putBarcode` kind to `QueuedMutation` (frontend) and a replay branch in `sync-engine.ts` `send`. Server route reused unchanged. |
| Pairing sync to other devices | `GET /api/sync` returns `barcodes`; `sync-engine.ts` writes them to `db.barcodes` | None |
| Add, cross off, restore on a list | `saveItem`, `queueItemUpdate` in `services/mutations.ts` (outbox kinds `putItem`, `updateItem`) | A helper to find a live item by `nameKey` in the open list |
| Save a name to Manage items | `POST /api/suggestions/preserve-batch`, local `db.preservedNames` queue drained by `flushPreservedNames` | New `source` value `'scanned'` in `db.ts` |
| Per-device setting | `services/devicePreferences.ts` (localStorage, `subscribeDevicePreferences`) | Add `scannerEnabled`, default `false` |
| Settings > Scanner page | `ScannerSettingsPage` (route `/settings/scanner`) | Add the switch |
| Header | `AppShell.tsx` (`app-header__avatar-button`) | Scanner icon left of the avatar |
| Strings | `i18n/en.ts` (only locale) | New keys |

Authorization: no new endpoint. Pairing and suggestion writes are scoped by the server to the session household and require `X-Pantry-Household` equal to it (403 otherwise). The client takes the household id from `meta.householdId` and never sends another one.

## Requirements

- REQ-SCAN-001 (Must): The system shall provide a per-device scanner setting, default off.
- REQ-SCAN-002 (Must): The system shall show a header scanner icon left of the avatar; enabled it opens the scanner, disabled it explains how to enable it.
- REQ-SCAN-003 (Must): A scan shall add, cross off or restore the paired item when a list is open, and save the name to Manage items when none is open.
- REQ-SCAN-004 (Must): An unknown barcode shall prompt for a name, save a household pairing, then apply REQ-SCAN-003.
- REQ-SCAN-005 (Must): All of the above shall work offline through the existing local stores and queues.
- REQ-SCAN-006 (Must): Strings are translated, errors are shown, and the flow is operable by keyboard and screen reader.

## Acceptance Criteria

### Setting and header icon

- AC-1 Default off. Given a device where the setting was never changed, when the app loads, then the header icon is rendered greyed out (`aria-disabled="true"`, not `disabled`), is focusable, and the Settings > Scanner switch is off.
  - Negative: a corrupt, non-boolean or unreadable stored preference yields off.
- AC-2 Disabled message. Given the scanner is disabled, when the icon is clicked or activated by Enter or Space, then a message "the scanner can be enabled in settings" with a link to `/settings/scanner` appears in an element with `role="status"` (so its text is exposed to assistive technology when it appears), no camera is requested and the scanner does not open. Merely hovering or focusing the icon shows nothing.
  - Following the link navigates to Settings > Scanner and closes the message.
  - Negative: activating the icon while the setting is off never calls `getUserMedia` and never renders the scanner.
- AC-3 Message dismissal. Given the message is showing with no hover or focus inside it, when 5 seconds pass, then it closes.
  - The timer pauses while the message has pointer hover or keyboard focus and restarts (a full 5 seconds) when both leave.
  - Escape closes it at once and returns focus to the icon.
  - Activating the icon again while open does not stack a second message (exactly one message element exists).
  - Negative: hover then leave after 3 seconds does not close it at 5 seconds from the first showing; it stays open and closes only after a full 5 seconds from the leave.
- AC-4 Enable. Given the user turns the switch on at Settings > Scanner, then the header icon becomes active without a reload and stays active after a reload. Turning it off makes the icon disabled again and closes an open scanner.
  - Negative: if the setting is turned off (for example from another tab through the `storage` event) while the scanner is open, the scanner closes and any open name prompt is discarded with nothing saved.
  - Negative: after the setting is turned off the icon is disabled again; activating it shows the AC-2 message, requests no camera and renders no scanner (covers the open-scanner-then-off sequence above).
- AC-5 Per device. Given the setting is enabled on one device, then another device or browser profile is unaffected. The value is stored locally only and is never sent to the server or synced.
  - Negative: if localStorage throws on read or write (blocked storage, quota), the setting reads as off, the switch shows off, and turning it on shows an error on the settings page (`role="alert"`, key under `settings.scanner`) instead of silently doing nothing.
- AC-6 Existing page. The "Test the scanner" button and its last-scanned status stay unchanged and work whether or not the setting is on.
  - Negative: with the setting off, "Test the scanner" still opens the scanner and a result never adds, crosses off or saves anything.
- AC-7 Replaces #85. No scan button is added next to the add control in `AddItemForm`; typing an item name continues to work unchanged (see AC-20).
  - Negative: with the setting on, `AddItemForm` renders no scanner control.

### Scanning outcomes (scanner open in repeat mode)

A "list open" means the route shows one live list (including the wide split layout's selected list). Any other screen is "no list open". Confirmations and errors appear in one on-screen status line with `role="status"` (polite) for confirmations and `role="alert"` (assertive) for errors, inside or beside the scanner so they are visible while it is open.

- AC-8 Add. Given a barcode paired with "Milk" and an open list without "Milk", when it is scanned, then "Milk" is added through the same path as typing it (`saveItem`) and a polite confirmation naming the item and the list is shown.
  - Negative: if the local save throws, the list is unchanged, no outbox entry exists for it, an assertive error is shown and the scanner stays open (see AC-19).
- AC-9 Cross off. Given an open list where "Milk" is not crossed off, when its barcode is scanned, then it is crossed off through the existing toggle path and a polite confirmation is shown.
  - Negative: if the local update throws, the item stays not crossed off, an assertive error is shown and the scanner stays open.
- AC-10 Restore. Given an open list where "Milk" is crossed off, when its barcode is scanned, then it is restored as typing its name does, and a polite confirmation is shown.
  - Negative: if the local update throws, the item stays crossed off, an assertive error is shown and the scanner stays open.
- AC-11 Matching. Items match on the shared `nameKey` (case and spacing are ignored; accents are significant as elsewhere). Only live items of the open list count; a removed item is treated as not on the list. A scan never changes a different item.
  - Edge: an empty open list, or a list whose only similar item differs by accent (for example "Café" versus "Cafe"), is treated as not containing the item, so the scan adds a new one.
- AC-12 No list open. Given a barcode paired with "Milk" and no list open, when it is scanned, then "Milk" is written to `db.preservedNames` with `source: 'scanned'`, `state: 'pending'` and the session household id, and drained through `preserve-batch`. It appears in Manage items, no list changes, and a polite confirmation says it was saved to Manage items.
  - Negative: if the local write throws, nothing is saved, an assertive error is shown and the scanner stays open.
- AC-13 Already saved. Source of truth: a name is "already saved" when its `nameKey` is present in `readKnownNames()` (`services/suggestions.ts`), which is what Manage items and the suggestion pool show: the cached server suggestions, names of items on lists (live and deleted-list) and pending or retained `preservedNames` of the household. Given the name is already known and no list is open, when it is scanned, then a polite message says it is already saved and no `preservedNames` row is created.
  - Edge: a name that exists only on a list (never preserved) counts as already saved, because Manage items already shows it.
  - Edge: a name differing only by accent is not already saved and is saved as a new name.
- AC-14 Known barcode. Given the barcode is paired in the household (locally stored, including a pairing made on another device and synced), then the saved name is used with no prompt.
  - Negative: a code that does not normalize through `normalizeBarcode` is rejected with an assertive error, no lookup, no prompt, no write and no request; the scanner stays open.
  - Negative: a pairing whose `deletedAt` is set is treated as unknown (the prompt opens).
- AC-15 Unknown barcode. Given an unknown barcode, when it is scanned, then a name prompt opens (labelled input, suggestions from `matchSuggestions`, focus moved into it). On confirm with a non-empty trimmed name the pairing is saved for the household and the name is handled by AC-8 to AC-13. A blank (empty or whitespace only) name, or a name longer than the Shared limit of 200 characters, is rejected with an inline `role="alert"` message, the prompt stays open and nothing is saved.
- AC-16 Cancel. Given the user cancels the name prompt (button or Escape), then nothing is added or saved and the scanner stays open. The same barcode can be scanned again to reopen the prompt.
  - Negative: after cancel, no `db.barcodes` row, `putBarcode` entry, item change or `preservedNames` row exists for that barcode.
- AC-17 Repeat scanning. Given several products are scanned in a row, then each is handled and confirmed in order, and the scanner stays open until the user closes it.
  - Decision: a scan that arrives while the name prompt is open is ignored. It is not queued and not applied to another item. The prompt, its typed text and its focus stay as they are, and a polite status message (key `scanner.promptOpen`, "Finish naming the current product first") is shown. After the prompt closes, the same code can be scanned again as new.
  - Negative: a second identical scan of a known code is handled again (it toggles the item again), not de-duplicated.
- AC-18 Offline and replay. Given the device is offline (or the server is unreachable), when a barcode is scanned, then known-barcode outcomes apply locally at once, and unknown barcodes can be named offline. The new pairing is written to `db.barcodes` at once and queued as a `putBarcode` outbox entry; item changes use the existing `putItem` or `updateItem` entries; saved names use `preservedNames`. All replay when back online through the sync engine. A queued pairing is sent as `PUT /api/barcodes/:barcode` with the `X-Pantry-Household` header.
  - Replay 4xx on the pairing (any 4xx except 401, 408, 429): the `putBarcode` entry is removed from the outbox (it is not retried), the optimistic local `db.barcodes` row is reverted (restored to the previous pairing if one existed, otherwise deleted), and an assertive error with the barcode and name (key `scanner.pairingRejected`) is shown in the existing app-level recovery area (the region of `PreservedNames` in `AppShell`). The local pairing never stays as if saved.
  - Previous pairing storage: when the scan overwrites an existing local row, the `putBarcode` outbox entry carries a `previous` field (the prior `{name, version}` or null). The prior row is thus held until the replay result is known, and the revert reads it from the entry before the entry is removed. A test asserts the entry holds it and that the revert restores it.
  - Rejection alert surface: this is a new alert in the recovery region, which today shows only `pending` and `review` names. It persists across reloads (stored locally) until the user dismisses it with a labelled dismiss button; it is not auto-closed. Several rejections stack, one per barcode. Tests assert `role="alert"`, the barcode and name text, and that it disappears after dismissal and stays after a reload without dismissal.
  - Replay 401 pauses sync and asks for sign-in (existing behavior); 408, 429, 5xx and network errors retry with the existing backoff and the entry stays queued.
  - A saved name (`preservedNames`, `source: 'scanned'`) that hits a 4xx moves to `state: 'review'` with `errorStatus`, as `flushPreservedNames` does today. It is shown by the existing `PreservedNames` section with edit-and-retry and cancel; it is not turned into a separate error and is not silently dropped.
  - Ordering: the pairing, the item write and the saved name are independent on the server (the item and name do not reference the pairing). They are queued in scan order: the `putBarcode` entry is enqueued before the item entry, so the outbox replays the pairing first. `preservedNames` drains in its own queue (`flushPreservedNames`, run alongside the outbox), with no ordering guarantee against the outbox. A failure of one entry never rolls back or blocks the others: if the pairing is rejected, the item stays on the list and the name stays saved.
- AC-19 Errors. Given saving fails (storage error, no household known, invalid barcode), then an assertive error is shown on screen, nothing is half-applied (the pairing is not written without the follow-up, and the follow-up is not applied without the pairing) and the scanner stays open.
  - Negative: with no `meta.householdId`, no pairing, item or name is written and no request is made; the error is shown.
  - Scope: AC-19 is the local path (the scan as it happens on the device, all or nothing). AC-25 and AC-18 are the replay path, where each queued entry succeeds or fails on its own and a partial result is allowed.

### Compatibility, quality

- AC-20 Typing an item name in the add form behaves exactly as before.
  - Negative: a scan failure or a prompt left open never changes the add form's value or submit behavior.
- AC-21 All new text comes from `i18n/en.ts` keys; no hardcoded strings.
  - Negative: a rendered component never shows a raw key (for example `scanner.promptOpen`) as text.
- AC-22 Accessibility. The icon has an accessible name and a visible focus ring; the disabled message is exposed through `role="status"`; confirmations use `role="status"` (polite) and errors `role="alert"` (assertive), each asserted by role and text in tests; the message and the prompt are reachable by keyboard; the prompt traps focus and returns it to the scanner control on close. axe checks pass on Settings > Scanner, the open message, the scanner and the name prompt, in light and dark themes.
  - Negative: an error or confirmation shown without its role (for example an error as `role="status"`) fails the role assertion.
- AC-23 Tests. The required test levels and what each covers are listed in the Test Awareness Matrix. No new integration spec is needed (AC-24 is covered by existing specs; see the matrix).
  - Negative: a story change that adds a scenario with no test at the level the matrix names is incomplete.
- AC-24 Replay idempotency. Server behavior already exists and is already tested (no backend change): see the matrix. Replaying a queued `putBarcode` is safe. Given the pairing was already created on the server (for example the first attempt succeeded but its response was lost), when the same `PUT /api/barcodes/:barcode` with the same name is sent again, then the server answers 200 (not 201), keeps the pairing version and creates no second row, and the client clears the outbox entry. If another device paired the same code with a different name meanwhile, the later `PUT` overwrites the name (last write wins; see Open Question 1).
  - Negative: a replay whose barcode fails `barcodeParamsSchema` or whose name fails `putBarcodeBodySchema` gets a 400 and follows the AC-18 4xx path.
- AC-25 Scan order and partial failure. Given an unknown barcode scanned offline on an open list, then exactly three local effects exist: a `db.barcodes` row plus a `putBarcode` entry, a `putItem` entry (or none, if the item already exists and an `updateItem` is queued instead), and no `preservedNames` row. With no list open there are a `putBarcode` entry and a `preservedNames` row and no item entry. After reconnecting, the `putBarcode` entry is sent before the item entry, and a rejection of any one leaves the other applied (AC-18).

## BDD scenarios

```gherkin
Feature: Scan a product to add it or cross it off

  Scenario: Disabled by default shows a hint on activation
    Given a device where the scanner setting was never changed
    When I activate the header scanner icon
    Then a message with a link to Settings > Scanner appears in a status region
    And no camera is requested

  Scenario: The hint closes after 5 seconds
    Given the disabled hint is showing
    When 5 seconds pass with no hover or focus
    Then the hint closes

  Scenario: The hint timer pauses while focused
    Given the disabled hint is showing
    When I focus the link inside it
    And 5 seconds pass
    Then the hint is still showing

  Scenario: The hint closes on Escape
    Given the disabled hint is showing
    When I press Escape
    Then the hint closes
    And focus returns to the icon

  Scenario: Activating the icon again does not stack a hint
    Given the disabled hint is showing
    When I activate the icon again
    Then exactly one hint is shown

  Scenario: Enable without reload
    Given I am on Settings > Scanner
    When I turn the switch on
    Then the header icon is active
    And after a reload it is still active

  Scenario: Unreadable stored preference means off
    Given the stored scanner preference is corrupt
    When the app loads
    Then the switch is off and the icon is disabled

  Scenario Outline: Scan with a list open
    Given a barcode paired with "Milk" and an open list where Milk is <state>
    When the barcode is scanned
    Then Milk is <result>
    And a polite confirmation names the item

    Examples:
      | state           | result      |
      | missing         | added       |
      | not crossed off | crossed off |
      | crossed off     | restored    |

  Scenario: Accent difference is a different item
    Given a barcode paired with "Cafe" and an open list containing "Café"
    When the barcode is scanned
    Then "Cafe" is added as a new item

  Scenario: Setting turned off while the scanner is open
    Given the scanner is open and the name prompt is open with "Oat" typed
    When the setting is turned off from another tab
    Then the scanner closes
    And the prompt is discarded
    And nothing is saved

  Scenario: Blocked storage reads as off
    Given localStorage throws on read and write
    When the app loads and I turn the switch on
    Then the switch shows off
    And an alert is shown on the settings page

  Scenario: The add form has no scanner control
    Given the setting is on
    When I view the add item form
    Then it contains no scanner control

  Scenario: Scan with no list open
    Given a barcode paired with "Milk" and the Lists overview is open
    When the barcode is scanned
    Then "Milk" appears in Manage items and no list changes

  Scenario: Saving to Manage items fails with no list open
    Given the Lists overview is open and the local write throws
    When a known barcode is scanned
    Then an assertive error is shown
    And nothing is saved
    And the scanner is still open

  Scenario: Name already saved
    Given "Milk" is known to Manage items and no list is open
    When its barcode is scanned
    Then I am told it is already saved
    And no duplicate exists

  Scenario: Name differing only by accent is saved as new
    Given "Café" is known to Manage items and no list is open
    When the barcode paired with "Cafe" is scanned
    Then "Cafe" is saved as a new name

  Scenario: A removed pairing is treated as unknown
    Given the barcode pairing has a deletedAt value
    When the barcode is scanned
    Then the name prompt opens

  Scenario: Unknown barcode
    Given an unknown barcode and an open list
    When it is scanned and I type "Oat milk" and confirm
    Then the pairing is saved for the household
    And "Oat milk" is handled by the list rules
    And the same barcode on another household device needs no prompt

  Scenario: Blank name is rejected
    Given the name prompt is open
    When I confirm with only spaces
    Then an inline alert is shown
    And the prompt stays open
    And nothing is saved

  Scenario: Over-length name is rejected
    Given the name prompt is open
    When I confirm a name of 201 characters
    Then an inline alert is shown
    And the prompt stays open
    And nothing is saved

  Scenario: A name of exactly 200 characters is accepted
    Given the name prompt is open
    When I confirm a name of 200 characters
    Then the pairing is saved

  Scenario: Cancel the prompt
    Given the name prompt is open
    When I cancel
    Then nothing is saved and the scanner is still open
    And scanning the same barcode again reopens the prompt

  Scenario: Scan while the prompt is open is ignored
    Given the name prompt is open with "Oat" typed
    When another barcode is scanned
    Then the prompt and "Oat" are unchanged
    And a polite message asks me to finish naming first
    And nothing is saved for the second barcode

  Scenario: Repeat scanning keeps the scanner open
    Given the scanner is open on a list and two known barcodes
    When I scan both in a row
    Then both are handled and confirmed in order
    And the scanner is still open

  Scenario: Save error keeps the scanner open
    Given the local store rejects the write
    When a known barcode is scanned
    Then an assertive error is shown
    And the list is unchanged
    And the scanner is still open

  Scenario: Household-less session
    Given no household id is stored
    When a barcode is scanned
    Then an error is shown
    And nothing is written
    And no request is sent

  Scenario: Invalid barcode value
    Given the scanner returns a value that cannot be normalized
    When it is reported
    Then an assertive error is shown
    And no prompt opens

  Scenario: Offline scan of an unknown barcode
    Given the device is offline and the barcode is unknown
    When I name it
    Then the item change is applied locally
    And after reconnecting the pairing is sent before the item change

  Scenario: Replay of a pairing is rejected
    Given a pairing was queued offline
    When the replay gets a 400
    Then the local pairing is reverted
    And an alert names the barcode and the name
    And the item stays on the list

  Scenario: Replay of an already created pairing
    Given a pairing was queued offline and the server already has it with the same name
    When the replay gets a 200
    Then the outbox entry is cleared
    And no error is shown

  Scenario: Rejected pairing alert persists until dismissed
    Given a pairing was rejected on replay and the alert is shown
    When I reload the app
    Then the alert is still shown
    And after I dismiss it, it is gone

  Scenario: Saved name rejected on replay
    Given a scanned name was queued offline with no list open
    When the replay gets a 400
    Then the name moves to review in the preserved names section
    And I can edit and retry or cancel it

  Scenario: Another device is unaffected
    Given the setting is on in one browser profile
    Then a second profile shows the icon disabled
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to test |
| --- | --- | --- |
| Unit Tests (Backend) | Not Applicable | No backend change. |
| Unit Tests (Frontend) | Required (Vitest) | Setting default, persistence, corrupt value, throwing localStorage, cross-tab `storage` update (AC-1, 4, 5). Icon states and message timer with fake timers (AC-2, 3). Scan outcome function: add, cross off, restore, nameKey and accent matching, removed item, empty list, save name, already-saved source (AC-8 to 14). Prompt: confirm, blank, over-length, cancel, scan during prompt (AC-15 to 17). `putBarcode` outbox kind with `previous` pairing, and `'scanned'` source (AC-18, 25). Persistent dismissible rejection alert (AC-18). AC-24 client half: entry cleared on 200, 4xx path on 400. Existing `AddItemForm` tests unchanged (AC-20). |
| API Integration Tests | Not Applicable (already covered) | AC-24 server behavior is covered by existing `src/pantry-pal/src/api.barcodes.spec.ts`: "with the same name returns 200 unchanged and the current household cursor" (200, unchanged pairing version), "with a UPC-A after an EAN-13 save of the same code replaces the single row" (no second row), the invalid-barcode table (400) and the invalid-name table (400, creates nothing, and an existing pairing stays unchanged). No new spec. The client half (entry cleared on 200, 4xx path on 400) is a frontend unit test under Offline / Sync. |
| E2E / Playwright Tests | Required (Playwright) | Enable setting; disabled hint and link; scans for add, cross off, restore, no-list save, already-saved, unknown prompt, blank, cancel, repeat scanning, second device sees the pairing, offline then sync (extend `barcode-scanner*.spec.ts`; reuse the camera or photo fake). Narrow and wide layouts. |
| Accessibility (WCAG 2.1 AA) | Required (axe inside Playwright E2E, plus Vitest role assertions) | `@axe-core/playwright` on Settings > Scanner, the open message, the scanner and the prompt, light and dark. Vitest asserts `role="status"` for the message and confirmations and `role="alert"` for errors (AC-22). E2E keyboard: icon, link, Escape, prompt focus trap and return. Disabled uses `aria-disabled`, not `disabled`; grey icon meets non-text contrast. |
| Translations / i18n | Required (Vitest unit) | A unit test renders each new component and asserts the text equals the `en.ts` value for its key (no raw keys rendered, no literal strings), and a lint-style test that every new key exists. Keys for switch, icon label, hint, confirmations, prompt, errors, `scanner.promptOpen`, `scanner.pairingRejected`. |
| Offline / Sync | Required (Vitest unit with fake Dexie and sync engine; E2E for the happy offline path) | Known scan offline; unknown scan offline; `putBarcode` replay sent before `putItem` (assert outbox order); `preservedNames` replay; reload while queued; replay 4xx for pairing (reverted row, removed entry, alert) and for a name (state `review`); 401 pause; 5xx retry; partial failure leaves the other effects (AC-18, 24, 25). |
| Role-Based / Authorization | Required (Vitest unit; server 403 already covered by existing API integration specs) | Household id taken only from `meta.householdId`; a household-less session writes nothing and sends no request (AC-19); the `X-Pantry-Household` header equals the stored id. No new role. |
| Security (OWASP) | Required (Vitest unit) | Scanned and typed text rendered as text only (assert `<img onerror>` stays as text); barcode normalized by `normalizeBarcode` before use in a URL path (assert a path-traversal value is rejected); name length and trim via the Shared schema; setting parsed defensively from localStorage (AC-1, 14, 15). |
| Performance | Recommended | Repeat scanning stays responsive; local lookup only, no network on scan. |

## Assumptions

- ASSUMPTION-1: The setting is added to `DevicePreferences` in localStorage, so it is per device and survives `localData` clears like other preferences.
- ASSUMPTION-2: The scanner uses `mode: 'repeat'` and the existing `BarcodeScanner`; the status line is a `role="status"` / `role="alert"` pair inside or beside it.
- ASSUMPTION-3: "List open" is true on the single-list route and on the wide split layout's selected list; every other route is "no list open".
- ASSUMPTION-4: The Manage items save reuses the `preservedNames` queue and `preserve-batch`, so no new server route is needed. The new `source` value `'scanned'` is local to `db.ts` and is never sent to the server. The server de-duplicates by `nameKey`.
- ASSUMPTION-5: Name matching uses `nameKey`; the pairing stores the display name as typed (trimmed, collapsed spacing).
- ASSUMPTION-6: Suggestions in the prompt come from the existing local `matchSuggestions` pool.
- ASSUMPTION-7: Only English exists (`i18n/en.ts`).
- ASSUMPTION-8: "Already saved" uses `readKnownNames` (AC-13), so an item that is only on a list counts as known. If product wants Manage items strictly as "saved", this needs a decision.
- ASSUMPTION-9: The reverted-pairing error in AC-18 uses the existing recovery area of `AppShell` as a new persistent, dismissible alert (see AC-18); the exact component and where the dismissed flag is stored are design choices for `@plan`.

## Open Questions

1. Conflict on replay: if two devices pair the same unknown barcode offline with different names, the later `PUT` overwrites (server upsert, verified in `BarcodeService.put`). Is last write wins acceptable? Assumed yes (AC-24).
2. Should the list view scroll to or highlight the affected item after a scan (there is an `ItemsPage.highlight` test)? Assumed no; not in AC.
3. Should the enabled icon also require camera support (`getUserMedia`), or is the existing camera-problem state in `BarcodeScanner` enough? Assumed the latter.
4. Should turning the setting off keep the greyed icon (as the story says) or remove it? Assumed greyed (AC-1, 4).

## Tracker verdict

**Needed.** The tracker AC are 17 broad lines; the refined set adds timer pause and Escape details, matching and "already saved" rules, blank and error cases, the ignore-during-prompt decision, offline queue, replay-failure and ordering specifics, idempotency, focus and axe requirements, and the scope finding (frontend only, no Shared change).
