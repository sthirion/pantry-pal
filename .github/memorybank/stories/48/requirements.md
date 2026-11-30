# Story 48 Requirements: Favourite items (pinned to the top of a list)

## Source and Scope

- Source of truth: `.github/memorybank/stories/48/context.md` (GitHub issue #48, including the authoritative **Refined requirements (supplement)**) and `plan.md`. Where the supplement and the seven original AC differ, the supplement wins (it only changes the reading of AC1's "top of the list's items": favourites sort first among *active* items; crossed-off items stay in their section).
- **Owner decision (approved, supersedes any contradicting wording below and in `context.md`)**: matching changes and changes to independent fields need no review. Opposing favourite intents resolve automatically by timestamp: the later intent wins, an exact tie goes to unfavourite, in either arrival order. Neither the winning nor the losing valid ordered intent goes to review. Missing ordering information still goes to review; every other actual conflict (a differing name or crossed-off value that overlaps a newer change) is preserved.
- Classification: full stack (migration, shared schemas/types, item mutation merge rules, legacy upsert, sync and tombstones, offline store and outbox, item menu, list page).
- Out of scope: favourite lists (related, same pattern, separate story), reordering (#49), and any owner-only policy.
- Overlap with #47 (migrations/shared schemas/sync) is a merge-time concern (migration number and drizzle journal renumbering); it is not a requirement.

## Existing Repository Evidence

- Shared: `itemChangesSchema` in `src/pantry-pal.Shared/src/schemas.ts` is strict and only knows `name` and `crossedOff`; `ItemField = keyof ItemChanges`; `ItemMutationConflict` is expected to be extended with a `favorite` arm so that a differing overlapping `favorite` can use the same conflict rejection (design detail, not an acceptance criterion).
- Backend: `services/item-rules.ts` (`mergeChanges`, `canonicalChanges`, `changedFields`) and `services/item-mutation.ts` (receipts and `MUTATION_ID_REUSED`, `BASE_VERSION_AHEAD`, `BASE_VERSION_EXPIRED`, 404 for a deleted item, version and journal entry only when a field changed). Routes: `PUT /api/lists/:listId/items/:itemId`, `POST .../delete-batch`, `GET /api/sync`. Legacy upsert in `services/item-service.ts` (`put`, `putExisting`, same-name merge); `deleteBatch` and `toListItem` build tombstones.
- Today any stale overlap on one field is a conflict even when the values are equal. Under the owner decision an equal-valued request is a no-op for every field (`name`, `crossedOff`, `favorite`; AC-6).
- Frontend: `services/mutations.ts` (`queueItemUpdate`, `saveItem`, `clearCrossedOff`), `outbox.ts` (blocked entries, `remapPendingIds`), `sync-engine.ts` (a 4xx on an update blocks it for review), `itemRecovery.ts` and `ItemRecovery.tsx` (only know name and crossedOff), `splitItems` (active items ordered by id), `ItemRow` (menu has Rename and Delete only), Dexie v1-v3 (the v2 upgrade resets the sync cursor so rows refill). Only `i18n/en.ts` exists (no other locale).
- Defect found: `clearCrossedOff` does `.slice(0, 500)` (`mutations.ts:198`), so only the first 500 crossed-off items are cleared. AC-11 requires clearing all of them in batches.

## Traceability: original and supplement criteria to refined AC

| Source criterion | Refined AC |
| --- | --- |
| Original AC1 (mark favourite from menu, star, whole household) | AC-3, AC-4, AC-15 |
| Original AC2 (remove favourite returns to normal group) | AC-3, AC-4 |
| Original AC3 (crossed-off favourite stays in crossed-off section, returns to top of active when restored) | AC-4 |
| Original AC4 (existing items not favourite) | AC-1 |
| Original AC5 (rename on one device and favourite on another both kept) | AC-5 (independent fields), AC-6 (same field) |
| Original AC6 (offline saved locally, syncs later) | AC-8 |
| Original AC7 (screen reader announces favourite) | AC-15 |
| Supplement 1 (household-wide, defaults, ordering, state preserved, accessible text) | AC-1, AC-3, AC-4, AC-15 |
| Supplement 2 (independent merge, no-op rules, stale equal request, review for differing) | AC-5, AC-6, AC-7 (review for differing `name`/`crossedOff` only; favourite follows the owner decision) |
| Supplement 3 (offline, same-name copies, timestamps, tie rule, equal-valued intents) | AC-8, AC-9 |
| Supplement 4 (Alex/Sam ordering example) | AC-9 |
| Supplement 5 (missing ordering information) | AC-10 |
| Supplement 6 (Clear in batches, tombstones, late update 404, re-add/restore) | AC-11, AC-12 |
| Supplement 7 (migration, legacy upsert, validation, 401/403/404, roles) | AC-1, AC-2, AC-13, AC-14 |
| "Proposed design only" section | AC-16 (design choices, not contracts) |

## Level 1: Requirements

### REQ-FAV-001: Household-wide boolean favourite on items
- Precondition: An item exists in a list of a household the user belongs to.
- Actor: Household member (owner or member).
- Requirement: The system shall store a household-wide boolean `favorite` per item, default false, and return it on item create/update, item mutation and sync responses.
- Priority: Must
- Tracker Story: 48

### REQ-FAV-002: Toggle and ordering in the UI
- Precondition: The list page shows an item.
- Actor: Household member.
- Requirement: The item menu shall offer a favourite toggle; favourites shall show a star and sort first among active items, each group in the current order; crossed-off favourites stay in the crossed-off section.
- Priority: Must
- Tracker Story: 48

### REQ-FAV-003: Field-level merge and conflict rules
- Precondition: Two devices change the same item from the same or different bases.
- Actor: Two household members (or one member on two devices).
- Requirement: `favorite` shall merge as a field of its own with rename and cross-off; a stale request whose value equals the server value is a no-op for every field; a differing overlapping `name` or `crossedOff` goes to the existing review; a differing `favorite` never does, because it is ordered by REQ-FAV-004.
- Priority: Must
- Tracker Story: 48

### REQ-FAV-004: Deterministic cross-device ordering of favourite intents
- Precondition: Offline or stale devices submit favourite intents with action times.
- Actor: Household members' devices.
- Requirement: The system shall resolve concurrent favourite intents automatically by action time: the later intent wins, equal timestamps resolve to unfavourite, in either arrival order, and neither the winning nor the losing intent is sent to review (a superseded intent is acknowledged and the item left unchanged). It shall never treat omitted/default false as an unfavourite intent. If ordering information is unavailable it shall keep the current value and surface the attempted change for review.
- Priority: Must
- Tracker Story: 48

### REQ-FAV-005: Clear, tombstones, legacy upsert
- Precondition: Crossed-off items, deleted items, or legacy upsert clients exist.
- Actor: Household member; legacy clients.
- Requirement: Clear shall remove all crossed-off items in batches of at most 500; tombstones report `favorite:false`; a late favourite update for a deleted id is a 404 for review (no resurrection); legacy upsert omission preserves the existing value.
- Priority: Must
- Tracker Story: 48

### REQ-FAV-006: Access control, validation and accessibility
- Precondition: Any item endpoint call or list page use.
- Actor: Any caller; keyboard and screen-reader users.
- Requirement: `favorite` input shall be validated as boolean; item endpoints shall keep the existing 401/403/404 behaviour; favourite state shall be available as accessible text and be keyboard operable.
- Priority: Must
- Tracker Story: 48

## Level 2: Acceptance Criteria

Terminology: "intent" is an explicit favourite or unfavourite action by a user, with the device action time. "Visible version" is the item version clients see. "Review" is the existing flow in which a rejected or blocked offline change is shown to the user (`itemRecovery`/`ItemRecovery`) and neither applied nor discarded until the user decides.
### AC-1: Data model, default and migration

Given the database contains items created before this change,
when the migration is applied and a household member loads the list or syncs,
then every pre-existing item is returned with `favorite: false`, an item created without `favorite` is stored and returned with `favorite: false`, and item create/update, item mutation and sync responses all include `favorite` as a boolean.

- Negative: Given a pre-existing item, when the migration has run, then no existing item is `favorite: true`, no response returns `favorite` as null or missing, and the migration succeeds on a database that already has item rows (including tombstoned rows).

### AC-2: Validation accepts booleans only

Given an authenticated household member with access to the list,
when a request sets `favorite` to `true` or `false` on item create, update or mutation,
then the request is accepted and the value is stored.

- Negative: Given the same member, when `favorite` is any non-boolean (`"true"`, `1`, `0`, `null`, an object, an array) in any of those requests, then the request is rejected with the existing validation-error response for invalid item input, nothing is changed, no version is advanced, and no journal entry is written. Unknown fields remain rejected as today.

### AC-3: Toggle favourite from the item menu

Given a household member viewing an active or crossed-off item on the list page,
when they choose the favourite toggle in the item's menu (the menu keeps Rename and Delete),
then the item's `favorite` becomes the opposite value, a star is shown for a favourite and removed for a non-favourite, the item version advances and a sync event is emitted so every other household member sees the change, and the item's name and crossed-off state are unchanged.

- Negative: Given the toggle request is rejected (for example 403, 404 or 409 `BASE_VERSION_EXPIRED`), when the rejection arrives, then the item is not shown as a confirmed favourite change, the attempted change is presented for review, and nothing is silently dropped. A toggle superseded by a later favourite intent is not a rejection: it is acknowledged, the item shows the server state, and nothing goes to review (AC-6, AC-9).

### AC-4: Ordering of favourites

Given a list with active favourites, active non-favourites and crossed-off items (some of them favourites),
when the list page renders,
then active favourites appear first among the active items and active non-favourites follow, each group in the current order (active items ordered by id today); crossed-off items, favourite or not, stay in the crossed-off section in their current order with the star still shown; a crossed-off favourite that is restored appears in the active favourites group (above every non-favourite) at the position the current order gives it within that group; cross-off, restore and rename never change `favorite`.

- Negative: Given a crossed-off favourite, when the list renders, then it is not shown in the active section; given an active favourite is crossed off, when it is restored, then it is not shown among the non-favourites. Given an empty list or a list with no favourites, the order is identical to today's.

### AC-5: Favourite merges independently with rename and cross-off

Given two devices hold the same item at the same base version,
when one device renames the item (or crosses it off) and the other changes `favorite`, and both changes sync in either arrival order,
then the item ends with the new name (or crossed-off state) and the new `favorite` value, both kept, with no conflict for either request.

A changed `favorite` does not alter `name` or `crossedOffAt`, does not record or update suggestions, and still advances the item version and writes the usual journal/event entry (exactly one version advance per request that changed a field).

- Negative: Given a favourite-only change, when it is applied, then `name` and `crossedOffAt` are byte-for-byte unchanged and no suggestion is recorded; given a rename-only or cross-off-only change, then `favorite` is unchanged.

### AC-6: Same-field conflicts and stale equal-value requests

Given an item whose current `favorite` value was set after the client's base version,
when a stale request from the same item sets `favorite` to the value the server already holds,
then the request is accepted without a conflict, the visible version does not change, no journal/event entry is written for the favourite field, and the client treats the change as confirmed.

- Negative: Given a stale request whose `name` or `crossedOff` value differs from the server's current value on a field changed since the client's base, when the request is evaluated, then the existing review path is used, that field is not applied, and the attempted change is presented for review. A stale request whose `name` or `crossedOff` value equals the server's value is accepted as a no-op without a conflict (matching change). A stale request whose `favorite` value differs is never a conflict: it follows the ordering rules of AC-9 (a later intent applies even though the field changed since the base; a superseded intent is acknowledged with the item, version and journal unchanged and no review). Existing receipt/idempotency rules (`MUTATION_ID_REUSED`) and `BASE_VERSION_AHEAD` still apply.

### AC-7: No-op rules and ordering metadata

Given an item that is already favourite,
when a reachable request sets `favorite: true` again,
then the item version and visible state are unchanged and no ordering metadata is added or advanced (a repeated true is never a newer ordering event).

Given an item that is already not favourite,
when a client sends an explicit unfavourite (an explicit user action, for example from a stale client that still shows the item as favourite),
then the unfavourite intent with its action time is durably recorded before the request is acknowledged, while the visible state and version stay unchanged.

- Negative (derived from the rule above that the intent is durably recorded before acknowledgement; the owner did not state this case separately): Given the unfavourite intent cannot be durably recorded, when the request is processed, then it is not acknowledged as successful; testing this needs a fault-injection seam (for example a store that fails on write) at the unit or integration level. Given a request that omits `favorite`, or sends the default false only because the client never touched the field, then no unfavourite intent is recorded.

### AC-8: Offline persistence and replay

Given a device is offline,
when the user toggles favourite (or clears crossed-off items),
then the local store shows the change immediately, the pending change, with its explicit intent and its ordering information preserved, survives page reload and app restart, and after reconnect it is sent and confirmed, after which no pending change remains.

The pending intent is preserved unchanged through queueing, reload, replay and the remapping of pending ids (for example when the item was created offline and received its server id on replay).

- Negative: Given a replayed favourite change that the server rejects with a 4xx, when the outbox processes it, then the entry is blocked and shown for review (not dropped, not retried indefinitely); given the same mutation id is replayed after a lost response, then the stored receipt answers it without a second version advance.

### AC-9: Cross-device ordering of favourite intents

Given several devices submit favourite intents for the same item, or for same-name distinct-item copies that merge,
when the server resolves them,
then the following rules decide the final value regardless of arrival order:

1. Compare eligible device action timestamps: the creation time counts only for a create-as-favourite; any other intent counts at its explicit action time.
2. The later intent wins.
3. Equal conflicting timestamps (one true, one false) resolve to unfavourite.
4. Equal-valued intents produce that value regardless of arrival order.
5. Same-name, distinct-item copies preserve a favourite unless a later explicit unfavourite supersedes it.
6. Omitted/default false is never an unfavourite intent.
7. Repeating true while already true is a no-op and does not advance ordering metadata (AC-7).
8. Device clock skew is accepted as a known risk; the system does not try to correct it.

Worked example (as stated in the issue): Alex creates a favourite copy at 10:01. Sam independently creates another copy as favourite at 10:01:30. Alex explicitly unfavourites at 10:02. A second Sam device, last synced before Sam's create and still showing false, performs Add at 10:03 with a `favorite: true` that equals the server's value when it is evaluated, so it is a reachable no-op. Result: the item is not favourite - Alex's 10:02 unfavourite beats Sam's older 10:01:30 create-as-favourite intent; Sam's 10:03 no-op does not become a newer ordering event; the result is the same whichever order the 10:01:30 and 10:02 intents arrive in.

- Negative: Given a true intent and a false intent with exactly equal timestamps, when both are resolved in either arrival order, then the result is false. Given a same-name copy that omits `favorite`, when it merges into a favourite item, then the item stays favourite. Given two valid ordered intents from one base revision, when both are submitted in either arrival order, then both are acknowledged without a conflict, neither goes to review, and the item ends at the winner's value (later wins; unfavourite wins an exact tie); equal-valued intents end at that value.

### AC-10: Missing ordering information is never applied or silently discarded

Given an offline favourite or unfavourite change whose ordering cannot be established because required information is unavailable (the trigger documented per AC-16),
when the server or client evaluates it,
then the item's current value is retained, the attempted change is presented to the user for review, and it is neither applied nor silently discarded.

- Negative: Given such a change, when it is processed, then the item's `favorite` and version are unchanged, no ordering metadata is advanced by it, and the pending change remains visible to the user until they resolve it in review (review must be able to show a `favorite` change, not only name and crossed-off).

### AC-11: Clear removes every crossed-off item in batches of at most 500

Given a list with N crossed-off items, some of them favourites,
when the user performs one Clear action,
then every crossed-off item is removed, favourites included, in batches of no more than 500 items each (N = 0 sends no request; for N = 500, 501 and 1200 every batch holds at most 500 items and together the batches remove all N; the batch size below that bound and the request mechanism are design choices, so tests assert the bound and the outcome, not an exact request count); items that were not crossed off are untouched.

A failed batch leaves its unconfirmed items visible and retryable; deletions already confirmed stay deleted.

- Negative: Given a failed batch, with earlier confirmed batches staying deleted, when the result is shown, then the items of the earlier confirmed batches remain deleted, the items of the failed batch (and any later unsent batches) remain visible and can be cleared again, and no item is silently left in a hidden or half-deleted state. The current behaviour of clearing only the first 500 is a defect.

### AC-12: Tombstones, late updates and re-adding

Given an item (favourite or not) has been deleted, including by Clear,
when a client syncs,
then the item's tombstone reports `favorite: false`.

Given a device that favourites or unfavourites that item's id after it was deleted,
when the update arrives,
then the server returns 404, the change goes to review on the device, and the item is not resurrected.

Given the item was deleted,
when a user later adds an item with the same name again, or a legacy client restores it by upserting the deleted id, in each case with a request that omits `favorite`,
then an active item is created (or the tombstone is revived) with `favorite: false`.

- Negative: Given a deleted favourite item, when it is re-added or legacy-restored with a request that omits `favorite`, then the resulting active item is not favourite and the old favourite state is not carried over. An explicit boolean `favorite` on such a request is an intent, and a create-as-favourite counts at creation time (AC-9 rule 1, AC-13).

### AC-13: Legacy upsert omission

Given a legacy client calls the existing item upsert (put, put-existing or same-name merge) without `favorite`,
when the upsert targets an existing item,
then the item's `favorite` value is preserved; when it creates a new item, `favorite` is false.

- Negative: Given an upsert that omits `favorite` (or carries the default false), when it is processed, then it is not recorded as an explicit unfavourite intent and cannot supersede a later favourite intent (AC-9 rule 6); given an upsert with explicit boolean `favorite`, then it is handled as an intent per AC-9.

### AC-14: Authentication and authorization

Given the item endpoints (`PUT /api/lists/:listId/items/:itemId`, `POST .../delete-batch`, `GET /api/sync`, and the legacy upsert),
when a favourite is read or changed,
then a request without a session is 401; a user outside the list's household is 403, decided before any item lookup; an item id absent from an authorized list is 404 without disclosing whether it exists elsewhere; household owners and members are both allowed (the existing item-endpoint rule; this story adds no owner-only policy).

- Negative: Given a user from another household, when they send a favourite change for a real item id and for a made-up item id, then both answers are identical 403 responses; given a member of the right household and a list that does not contain the item, then 404 with no item data.

### AC-15: Accessibility and keyboard use

Given a screen-reader or keyboard-only user on the list page, at phone and desktop widths,
when they move through the items and open an item's menu,
then the favourite state is available as text (for example "favourite" in the item's accessible name or state), not only as a star icon (the icon itself is decorative); the menu toggle's accessible name states the current state or action (for example "Remove favourite" / "Mark as favourite"); the toggle is operable with Enter/Space and the menu with the keyboard, focus remains on or returns to that item's menu trigger after the toggle (also when the row moves because of re-sorting), and the state change is announced.

- Negative: Given a favourite item, when it is read by assistive technology, then it must not read the same as a non-favourite item; the star must not be the only carrier of state (including colour only). All visible and accessible strings come from `i18n/en.ts`, none hard-coded.

### AC-16: Design choices are documented, not assumed

Given the items the issue marks "Proposed design only - not owner-approved",
when implementation is complete,
then each choice listed under "Design choices for implementers" below is made once, recorded in code comments, docs or the PR description, and consistent across backend, frontend and tests. The AC-10 tests must use the missing-ordering-information trigger documented here as their Given, not an assumed trigger.

- Negative: Given a design choice has no recorded decision, when the story is reviewed, then it fails this criterion; tests must not assert an undocumented wire format as if it were an owner-approved contract.
## Design choices for implementers - must be documented in code/docs/PR

The issue marks these as "Proposed design only - not owner-approved". They are not acceptance wording; the implementers choose them, record the decision (AC-16), and tests may only assert the behaviours in AC-1 to AC-15.

- Durable metadata representation of favourite ordering intent, and its retention/pruning policy.
- Timestamp transport, precision and normalization (how the device action time travels and is compared).
- Missing-history trigger scope (when ordering information counts as unavailable) and the response/status of that rejection (reusing 409 `BASE_VERSION_EXPIRED` or a new code).
- Exact API envelopes for requests and responses (beyond the approved field: optional boolean `favorite` on item create/update, item mutation and sync responses).
- Outbox entry fields, their persistence, and id remapping (must preserve explicit intent through queueing, reload and replay; do not infer a wire format from the examples).
- The request/endpoint mechanism for Clear batches (for example repeated `delete-batch` calls) and how a partial failure is shown in the UI.
- Dexie schema version and whether the upgrade resets the sync cursor so rows refill with `favorite`.

Approved contract at field level only: an item carries `"favorite": true | false` (e.g. an item `{ "id": "...", "name": "Milk", "favorite": true, "crossedOffAt": null }`), and a sync tombstone for a deleted item carries `"favorite": false`. No other shape is approved.

## Level 3: BDD Acceptance Test Scenarios

```gherkin
Feature: Favourite items pinned to the top of a list

  Scenario: Existing items are not favourites after the migration
    Given items exist from before the favourite field was added
    When the migration has run and a member loads the list
    Then every existing item has favorite false
    And item, mutation and sync responses carry favorite as a boolean

  Scenario: Non-boolean favourite values are rejected
    Given a signed-in household member with access to a list
    When the member sends favorite as "true", 1 or null on an item update
    Then the request is rejected with the existing validation error
    And the item and its version are unchanged

  Scenario: A member marks an item as a favourite from its menu
    Given an active item that is not a favourite
    When a member opens the item menu and chooses the favourite toggle
    Then the item shows a star and moves above the non-favourite active items
    And other household members see the same state after sync
    And the item version advanced once

  Scenario: Removing the favourite returns the item to the normal group
    Given an active favourite item
    When a member removes the favourite from the item menu
    Then the star is gone and the item is ordered with the non-favourites in the current order

  Scenario: Favourites keep the current order within their group
    Given three active favourites and three active non-favourites
    When the list renders
    Then the favourites come first in the current order
    And the non-favourites follow in the current order

  Scenario: A crossed-off favourite stays in the crossed-off section
    Given an active favourite item
    When a member crosses it off
    Then it appears in the crossed-off section with its star
    And it is not shown among the active items

  Scenario: A restored favourite returns to the active favourites
    Given a crossed-off favourite item
    When a member restores it
    Then it appears in the active section above every non-favourite

  Scenario: A rename and a favourite change from two devices are both kept
    Given two devices hold the same item at the same base version
    When one renames the item and the other marks it as a favourite
    Then after both sync the item has the new name and favorite true
    And neither request is a conflict

  Scenario: A cross-off and a favourite change from two devices are both kept
    Given two devices hold the same item at the same base version
    When one crosses the item off and the other marks it as a favourite
    Then after both sync the item is crossed off and favorite true

  Scenario: A favourite change does not touch name, cross-off or suggestions
    Given an item with a name and a crossed-off time
    When only favorite changes
    Then name and crossedOffAt are unchanged
    And no suggestion is recorded
    And the version advances once

  Scenario: A stale request equal to the server value is not a conflict
    Given the server has favorite true for an item after another device favourited it
    When a stale device sends favorite true for that item
    Then the request is accepted without a conflict
    And the visible version does not change

  Scenario: A stale request with a differing value goes to review
    Given another device changed the name after this device's base version
    When this device sends a different name from the older base
    Then the change is reported as a conflict with the existing conflict handling
    And it is presented for review and not applied

  Scenario: A stale request equal to the server name or cross-off state is not a conflict
    Given another device renamed or crossed off the item after this device's base version
    When this device sends the value the server already holds
    Then the request is accepted without a conflict
    And the visible version does not change

  Scenario: A stale favourite change is ordered by time, not reviewed
    Given another device changed favorite after this device's base version
    When this device sends a differing favorite from the older base
    Then a later action time applies the change and an earlier one is acknowledged without a change
    And neither outcome is presented for review

  Scenario: A reachable no-op favourite adds no ordering metadata
    Given an item that is already a favourite
    When a client sends favorite true again
    Then the version and visible state are unchanged
    And no ordering metadata is added

  Scenario: An explicit no-op unfavourite still records the intent
    Given an item that is not a favourite and a stale client that still shows it as a favourite
    When the user explicitly unfavourites it on that client
    Then the intent and its time are durably recorded before the request is acknowledged
    And the visible state and version are unchanged

  # Derived from the durable-record-before-acknowledgement rule (AC-7); needs a fault-injection seam.
  Scenario: An unfavourite that cannot be recorded is not acknowledged
    Given an explicit no-op unfavourite whose intent cannot be stored
    When the server processes it
    Then the request is not acknowledged as successful

  Scenario: A favourite toggled offline survives reload and syncs later
    Given a device is offline
    When the user marks an item as a favourite and reloads the page
    Then the item still shows as a favourite locally
    And after reconnecting the change syncs and no pending change remains

  Scenario: A rejected replay is blocked for review
    Given a pending favourite change whose replay gets a 4xx response
    When the outbox processes it
    Then the entry is blocked and shown for review
    And it is not dropped

  Scenario: Later intent wins across devices
    Given two devices change the same item's favourite value at different action times
    When both reach the server in either order
    Then the value from the later action time is the final value
    And neither request is presented for review

  Scenario: Equal conflicting timestamps resolve to unfavourite
    Given a favourite intent and an unfavourite intent with equal timestamps
    When they are resolved in either arrival order
    Then the item is not a favourite

  Scenario: Equal-valued intents give that value in any arrival order
    Given two favourite intents with different timestamps
    When they arrive in either order
    Then the item is a favourite

  Scenario: Same-name copies preserve a favourite
    Given Alex's item is a favourite and Sam adds a same-name copy without a favourite value
    When the copies merge
    Then the item remains a favourite

  Scenario: Alex and Sam ordering example
    Given Alex creates a favourite copy at 10:01
    And Sam independently creates another copy as favourite at 10:01:30
    And Alex explicitly unfavourites at 10:02
    And a second Sam device last synced before Sam's create adds the item at 10:03 with a favorite true equal to the server value
    When all changes merge in any arrival order
    Then the item is not a favourite
    And the 10:03 request is a no-op that is not a newer ordering event

  Scenario: Omitted favourite is not an unfavourite intent
    Given a favourite item and a legacy upsert that omits favorite
    When the upsert is processed
    Then the item is still a favourite
    And no unfavourite intent is recorded

  Scenario: Missing ordering information keeps the current value
    Given an offline favourite change whose ordering information is unavailable under the trigger documented per AC-16
    When the change is evaluated
    Then the item keeps its current favorite value
    And the attempted change is presented for review
    And it is neither applied nor discarded

  Scenario: Clear removes more than 500 crossed-off items
    Given a list with 1200 crossed-off items including favourites
    When the user clears crossed-off items once
    Then all 1200 are removed in batches of no more than 500
    And non-crossed-off items are untouched

  Scenario Outline: Clear batch boundaries
    Given a list with <count> crossed-off items
    When the user clears crossed-off items once
    Then every batch request carries at most 500 items
    And all <count> crossed-off items are removed
    And a request is sent: <sent>
    And no list item is left crossed off

    Examples:
      | count | sent |
      | 0     | no   |
      | 500   | yes  |
      | 501   | yes  |
      | 1200  | yes  |

  Scenario: A failed Clear batch leaves unconfirmed items retryable
    Given 1200 crossed-off items and a batch after the first one fails
    When the user clears crossed-off items
    Then the items of earlier confirmed batches stay deleted
    And the items of the failed batch and of any unsent batches stay visible and can be cleared again

  Scenario: A cleared favourite's tombstone is not a favourite
    Given a crossed-off favourite is cleared
    When another device syncs
    Then the tombstone reports favorite false

  Scenario: A late favourite update for a deleted item goes to review
    Given an item was deleted
    When a device sends a favourite update for its id
    Then the server answers 404
    And the change is presented for review
    And the item is not resurrected

  Scenario: Re-adding or restoring a deleted favourite gives a non-favourite item
    Given a deleted favourite item
    When a user adds an item with the same name, or a legacy client restores the deleted id, in each case omitting favorite
    Then an active item exists with favorite false

  Scenario: Request without a session is rejected
    Given no signed-in session
    When a favourite change is sent to the item endpoint
    Then the answer is 401

  Scenario: A user from another household is refused before the item lookup
    Given a user who is not a member of the list's household
    When they send a favourite change for an existing and for a made-up item id
    Then both answers are the same 403

  Scenario: An absent item in an authorized list is 404
    Given a member of the household and an item id that is not in the list
    When the member sends a favourite change
    Then the answer is 404 and no item data is disclosed

  Scenario Outline: Owners and members may both change a favourite
    Given a signed-in household <role>
    When they favourite an item in the household's list
    Then the change is accepted

    Examples:
      | role   |
      | owner  |
      | member |

  Scenario: Favourite state is available as text
    Given a screen-reader user on a list with a favourite and a non-favourite item
    When the user reads the two items
    Then the favourite item's accessible name or state includes "favourite"
    And the non-favourite item's does not

  Scenario: The favourite toggle works with the keyboard only
    Given a keyboard-only user on the list page at a phone width and at a desktop width
    When the user opens the item menu and activates the favourite toggle with Enter or Space
    Then the favourite state changes
    And the new state is announced
    And focus is on that item's menu trigger
```

## Test Awareness Matrix

| Category | Applicability | What to test, why, and watch-outs |
| --- | --- | --- |
| Unit Tests (Backend) | Required | What: `item-rules` merge/canonical/changed-fields for `favorite` (independent merge, equal stale value is a no-op, differing value conflicts, no version change); `item-mutation` (version/journal only on a real change, 404 for a deleted id, receipts); intent ordering (later wins, equal timestamps resolve to unfavourite, equal-valued intents arrival-order independent, omitted/default false is no intent, missing history keeps the value); `item-service` legacy upsert and same-name merge; tombstone `favorite:false`; validation. Why: AC-1, 2, 5-7, 9, 10, 12, 13. Watch out: tests for AC-9 must run both arrival orders; do not assert an unapproved metadata or wire format. |
| Unit Tests (Shared) | Required | What: `itemChangesSchema` accepts boolean `favorite` and rejects non-booleans and unknown fields; `ItemField` includes `favorite` and the existing conflict/review type can carry a `favorite` change (type design: see Existing Repository Evidence); item and tombstone schemas default to false. Why: AC-1, 2, 6. Watch out: the schema is strict, so an unlisted `favorite` is rejected today until added. |
| Unit Tests (Frontend) | Required | What: `splitItems`/items view ordering (favourites first among active, crossed-off section unchanged, restore); `mutations` (`queueItemUpdate`/`saveItem` for favourite, `clearCrossedOff` in batches of at most 500 at 0, 500, 501 and 1200, partial failure); `outbox` (explicit intent persisted, `remapPendingIds`); `sync-engine` (4xx blocks for review; equal-value acceptance); `itemRecovery` and `ItemRecovery` show a favourite change; `ItemRow` menu toggle, star and accessible text; Dexie upgrade defaults `favorite` to false. Why: AC-3, 4, 8, 10, 11, 15. Watch out: the existing `.slice(0, 500)` in `clearCrossedOff`; fake timers for action times. |
| Migration Tests | Required | What: the migration adds `items.favorite` with default false on a database with existing active and tombstoned rows and leaves them false; the drizzle journal stays consistent. Why: AC-1. Watch out: #47 also adds a migration, so the number collides at merge; keep this migration self-contained. Test level: backend unit/integration against the real schema. |
| API Integration Tests | Required (QE phase, not run in the implementation phase) | What: item create/update/mutation/sync responses carry `favorite`; 400 for non-booleans; merge with rename and cross-off; stale equal-value no-op (version unchanged); differing value conflict; explicit no-op unfavourite recorded; missing-history rejection keeps the value; delete-batch tombstones with `favorite:false`; 404 for a late favourite update on a deleted id; legacy upsert omission; Clear in batches against more than 500 items. Why: AC-1, 2, 5-7, 9-14. Watch out: use only documented behaviour, not an undocumented envelope. |
| E2E / Playwright Tests | Required (QE phase, not run locally; the parent runs it later) | What: two-context journeys: favourite from the menu appears for the second member; ordering with crossed-off; restore; rename on one device plus favourite on the other; offline favourite survives reload and syncs; Clear with more than 500 crossed-off items (one 501 case); late update after delete shows review; keyboard-only toggle (menu opened and toggled with Enter/Space, focus on the item's menu trigger afterwards); the toggle and ordering journeys at both the phone and the desktop breakpoints. Why: AC-3, 4, 5, 8, 11, 12, 15. Watch out: event-driven waits, no fixed sleeps; seed through the API. |
| Negative and Boundary Tests | Required | What: Clear at 500 and 501; equal timestamps resolve to unfavourite; non-boolean inputs; empty list and no favourites; repeated favourite true; deleted ids. Why: AC-2, 7, 9, 11, 12. Watch out: put these in the unit and integration suites above (not a separate suite). |
| Offline / Sync Tests | Required | What: outbox persistence and replay across reload, id remapping, blocked entries for 4xx, receipt replay after a lost response, Dexie upgrade and cursor refill, SSE-driven refresh of the star on another device. Why: AC-8, 10, 12. Watch out: test level is frontend unit plus E2E; the replay test must not need a real network. |
| Accessibility (WCAG 2.1 AA) | Required | What: accessible text for favourite state on the row and on the menu toggle, decorative star hidden from assistive technology, keyboard-only toggle (Enter/Space, menu, focus return), announcement on change, colour is not the only indicator, phone and desktop widths. Why: AC-15 and original AC7. Watch out: follow the existing `ItemRow` menu pattern; E2E rows must include keyboard-only and responsive checks. Test level: frontend unit (roles/names) plus E2E. |
| Translations / i18n | Required | What: every new string (toggle labels, star text, review text for a favourite change, Clear failure message) lives in `i18n/en.ts` and is used through the i18n helper; no hard-coded text. Why: AC-15. Watch out: only `en` exists; a missing key must fail a unit test. |
| Role-Based / Authorization | Required | What: 401 without a session; 403 before the item lookup for another household; 404 for an absent item in an authorized list without disclosure; owners and members both allowed. Why: AC-14. Watch out: 403 must not depend on whether the item exists. Test level: API integration (QE phase) plus backend unit. |
| Security (OWASP) | Recommended | What: strict boolean validation (no coercion), no resource disclosure through 403/404 differences, no unvalidated timestamp input trusted beyond the accepted skew risk, no mass assignment of other fields. Why: AC-2, 14, 9. Watch out: exercised through the same unit/integration tests above. |
| Performance | Not Applicable | No performance requirement in the story; the 500-item batch bound is a correctness limit (AC-11), tested under Negative and Boundary. |

## Frontend Checklist

- [ ] Item menu offers the favourite toggle next to Rename and Delete, labelled by current state (AC-3, AC-15).
- [ ] Display follows the matrix below (AC-3, AC-4, AC-15); "current order" is the existing order (ASSUMPTION-6).
- [ ] Offline toggle is shown immediately, survives reload, replays, and a 4xx blocks the entry for review (AC-8, AC-10).
- [ ] Clear sends batches of at most 500 and keeps unconfirmed items visible on failure (AC-11).
- [ ] All strings come from `i18n/en.ts` (AC-15).

Display matrix (visible results only; the star is decorative and hidden from assistive technology):

| `favorite` | Crossed off | Star | Section | Order inside the section | Accessible text |
| --- | --- | --- | --- | --- | --- |
| false | no | none | active, after all active favourites | current order | item name; no "favourite" text; menu toggle reads "Mark as favourite" |
| true | no | shown | active, above all active non-favourites | current order | item name plus "favourite" as text; menu toggle reads "Remove favourite" |
| false | yes | none | crossed-off | current order | existing crossed-off text only; menu toggle reads "Mark as favourite" |
| true | yes | shown | crossed-off (never active) | current order | existing crossed-off text plus "favourite"; menu toggle reads "Remove favourite" |

The wording shown (for example "favourite", "Mark as favourite", "Remove favourite") is illustrative; the final strings live in `i18n/en.ts`, and the requirement is that state is carried as text and differs between favourite and non-favourite.

## Backend Checklist

- [ ] Migration adds `items.favorite` boolean, default false, on existing active and tombstoned rows (AC-1).
- [ ] `favorite` is validated as a strict boolean on create, update and mutation; unknown fields still rejected (AC-2).
- [ ] Merge, no-op, stale-equal and conflict rules for `favorite` (AC-5, AC-6, AC-7); ordering rules (AC-9, AC-10).
- [ ] Tombstones report `favorite: false`; late update on a deleted id is 404; re-add or restore without `favorite` gives a non-favourite item (AC-12).
- [ ] Legacy upsert omission preserves the value (AC-13); 401/403/404 and role rules unchanged (AC-14).

Field-level snippets (non-binding; they show only the field and imply no request or response envelope, see "Design choices for implementers"):

```jsonc
// favorite as a field of an item change (envelope not implied)
{ "favorite": true }

// favorite on an item in a response (approved at field level only)
{ "id": "...", "name": "Milk", "favorite": true, "crossedOffAt": null }

// favorite on a sync tombstone (approved at field level only)
{ "id": "...", "favorite": false }
```

Validation failure example (HTTP 400): the existing validation-error shape used by the item endpoint tests (`validation()` helper in `api.items.spec.ts`), with a non-boolean `favorite` such as `"true"` or `1`. The `path` value is illustrative and depends on the request envelope the implementers choose.

```jsonc
{
  "error": {
    "code": "validation_failed",
    "message": "Request is invalid.",
    "details": [ { "path": "<path to favorite>", "message": "<boolean expected>" } ]
  }
}
```

## Assumptions

- ASSUMPTION-1 (gap: AC1 wording "top of the list's items"): the supplement's reading is used: favourites first among active items only; crossed-off items stay in their section in their current order (no favourite-first sort inside the crossed-off section).
- ASSUMPTION-2 (gap: "restore to the top of their active group"): a restored favourite joins the active favourites group above all non-favourites, at the position the current order gives it within that group.
- ASSUMPTION-3 (gap: roles): owners and members use the existing item-endpoint access rule; no owner-only policy is added (stated as an assumption in the issue).
- ASSUMPTION-4 (gap: the worked example does not state the stale Add's payload): the 10:03 Add carries an explicit `favorite: true` that equals the server's value when evaluated, so it is a reachable no-op.
- ASSUMPTION-5 (gap: tombstones for plain Delete): every deleted item's tombstone reports `favorite:false` (the issue states it for cleared items; the plain delete uses the same tombstone path).
- ASSUMPTION-6 (gap: what "current order" is): the current order is the existing sort (active items by id, as `splitItems` does today); this story does not change it (#49 owns reordering).
- ASSUMPTION-7 (gap: no-op unfavourite visibility): the explicit no-op unfavourite is reachable only from a client whose local copy still shows the item as favourite.
- ASSUMPTION-8 (gap: the review UI): the existing recovery/review flow is extended to show a `favorite` change; its visual design is the implementer's choice, following the existing patterns.

## Confirmed Decisions

- All behaviour in the issue's "Refined requirements (supplement)" is owner-approved and is binding in AC-1 to AC-15.
- The "Proposed design only" items are not approved and are design choices (see the section above).

## Open Questions

None blocking. Two choices are deliberately left to the implementers and listed under "Design choices for implementers": (1) the status/code for a missing-history rejection (reuse 409 `BASE_VERSION_EXPIRED` or a new code); (2) how a partial Clear failure is shown in the UI. Both must be documented (AC-16).

## Tracker verdict

**Tracker update verdict: Not needed.**

Reason: the issue's "Refined requirements (supplement)" is already the authoritative statement of the story and the seven original AC are kept. This document only makes them testable and adds no behaviour that differs from the issue. No tracker write is made in this run.